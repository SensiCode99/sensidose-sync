'use strict';

// Discord wiring: live message events + the startup catch-up scan.
// All decisions live in processor.js; this file only moves messages
// in and reactions/log lines out.

const { Client, GatewayIntentBits } = require('discord.js');

const CATCHUP_PAGE = 100;
const CATCHUP_MAX_PER_CHANNEL = 500; // safety cap per startup, per channel

function toMsg(message) {
  return {
    id: message.id,
    guildId: message.guildId,
    channelId: message.channelId,
    authorId: message.author ? message.author.id : null,
    isBot: Boolean(message.author && message.author.bot),
    content: message.content || '',
    createdAt: message.createdAt ? message.createdAt.toISOString() : null,
  };
}

async function applyOutcomes(message, outcomes, syncLog) {
  const reactions = new Set();
  for (const outcome of outcomes) {
    if (outcome.reaction) reactions.add(outcome.reaction);
  }
  for (const emoji of reactions) {
    try {
      await message.react(emoji);
    } catch (err) {
      // Missing Add Reactions permission should be loud, not fatal.
      console.error(`Could not react ${emoji} on message ${message.id}: ${err.message}`);
    }
  }
  if (syncLog && outcomes.length > 0) {
    const lines = outcomes
      .filter((o) => o.status !== 'already-processed')
      .map((o) => {
        const label = o.title ? `"${o.title}"` : o.youtubeId;
        return `${o.reaction || '•'} ${o.room || 'submissions'} · ${label} · https://www.youtube.com/watch?v=${o.youtubeId} · <#${message.channelId}>`;
      });
    if (lines.length > 0) {
      try {
        await syncLog.send(lines.join('\n').slice(0, 1900));
      } catch (err) {
        console.error(`Could not write to the sync-log channel: ${err.message}`);
      }
    }
  }
}

async function catchUpChannel(channel, ctx, processor, store, syncLog, log) {
  const lastSeen = store.getLastSeen(channel.id);
  const fetched = [];
  let after = lastSeen || undefined;
  let capped = false;

  for (;;) {
    const options = after ? { limit: CATCHUP_PAGE, after } : { limit: CATCHUP_PAGE };
    const batch = await channel.messages.fetch(options);
    if (batch.size === 0) break;
    const page = [...batch.values()];
    fetched.push(...page);
    after = page.reduce((a, b) => (BigInt(a.id) > BigInt(b.id) ? a : b)).id;
    if (fetched.length >= CATCHUP_MAX_PER_CHANNEL) {
      capped = true;
      break;
    }
    if (batch.size < CATCHUP_PAGE) break;
  }

  // Oldest first, so the library order follows posting order.
  fetched.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  let handled = 0;
  for (const message of fetched) {
    if (message.author && message.author.bot) continue;
    const outcomes = await processor.processMessage(toMsg(message), ctx);
    if (outcomes.length > 0) {
      await applyOutcomes(message, outcomes, syncLog);
      handled++;
    }
    store.setLastSeen(channel.id, message.id);
  }
  store.save();
  if (fetched.length > 0) {
    log(
      `Catch-up #${channel.name}: scanned ${fetched.length} message(s)` +
        `${lastSeen ? '' : ' (first run: latest page only)'}, ${handled} with links` +
        `${capped ? ` — capped at ${CATCHUP_MAX_PER_CHANNEL}, the rest lands next start` : ''}.`
    );
  }
  return fetched.length;
}

async function startBot({ token, channels, processor, store, log }) {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent, // privileged — must be ON in the Developer Portal
      GatewayIntentBits.GuildMessageReactions,
    ],
  });

  const watched = new Map(); // channelId -> ctx
  for (const [channelId, entry] of channels.roomByChannel) {
    watched.set(channelId, { room: entry.room });
  }
  if (channels.submissionsChannelId) {
    watched.set(channels.submissionsChannelId, { submissions: true });
  }

  let syncLog = null;

  client.once('clientReady', async () => {
    log(`SensiDose Sync is online as ${client.user.tag}.`);
    const guild = client.guilds.cache.get(channels.guildId);
    if (!guild) {
      log(`⚠️ I cannot see guild ${channels.guildId}. Is the bot invited to MUSIC IN THE WHOLE WORLD?`);
      return;
    }
    if (channels.syncLogChannelId) {
      syncLog = guild.channels.cache.get(channels.syncLogChannelId) || null;
      if (!syncLog) log('⚠️ Sync-log channel not found — check syncLogChannelId in config/channels.json.');
    }
    if (channels.skippedRooms.length > 0) {
      log(`ℹ️ Rooms not watched yet (channel ID still a placeholder): ${channels.skippedRooms.join(', ')}`);
    }
    if (!channels.submissionsChannelId) {
      log('ℹ️ Submissions channel not configured yet (placeholder ID) — submissions are off.');
    }

    // Offline catch-up scan: anything posted while the bot was off is
    // picked up here, oldest first, and idempotency makes it safe.
    for (const [channelId, ctx] of watched) {
      const channel = guild.channels.cache.get(channelId);
      if (!channel || !channel.isTextBased()) {
        log(`⚠️ Watched channel ${channelId} not found in the guild — check config/channels.json.`);
        continue;
      }
      try {
        await catchUpChannel(channel, ctx, processor, store, syncLog, log);
      } catch (err) {
        log(`⚠️ Catch-up failed for #${channel.name}: ${err.message}`);
      }
    }
    log('Catch-up scan complete. Watching for new posts.');
  });

  client.on('messageCreate', async (message) => {
    try {
      if (!message.guildId || message.guildId !== channels.guildId) return;
      if (message.author && message.author.bot) return;

      // Room assignment: a reply in submissions whose whole text is a
      // room key assigns the parked submission it replies to.
      if (channels.submissionsChannelId && message.channelId === channels.submissionsChannelId) {
        const { parseRoomMention } = require('./config');
        const referencedId = message.reference && message.reference.messageId;
        const room = parseRoomMention(message.content);
        if (referencedId && room && store.getPending(referencedId)) {
          const outcomes = await processor.assignPendingRoom(referencedId, room, toMsg(message));
          const original = await message.channel.messages.fetch(referencedId).catch(() => null);
          if (original) {
            const question = original.reactions.cache.get('❓');
            if (question) await question.users.remove(client.user.id).catch(() => {});
            await applyOutcomes(original, outcomes, syncLog);
          }
          return;
        }
      }

      const ctx = watched.get(message.channelId);
      if (!ctx) return;
      const outcomes = await processor.processMessage(toMsg(message), ctx);
      if (outcomes.length > 0) await applyOutcomes(message, outcomes, syncLog);
      store.setLastSeen(message.channelId, message.id);
      store.save();
    } catch (err) {
      log(`⚠️ messageCreate handler error: ${err.message}`);
    }
  });

  // Edits reprocess idempotently: a fixed link gets picked up, an
  // already-handled one is skipped by its idempotency key.
  client.on('messageUpdate', async (oldMessage, newMessage) => {
    try {
      if (!newMessage.guildId || newMessage.guildId !== channels.guildId) return;
      if (newMessage.author && newMessage.author.bot) return;
      if (oldMessage.content === newMessage.content) return;
      const ctx = watched.get(newMessage.channelId);
      if (!ctx) return;
      const outcomes = await processor.processMessage(toMsg(newMessage), ctx);
      if (outcomes.length > 0) await applyOutcomes(newMessage, outcomes, syncLog);
    } catch (err) {
      log(`⚠️ messageUpdate handler error: ${err.message}`);
    }
  });

  // Deleting a Discord message never removes a song (plan section 6.5):
  // the blocklist is the removal mechanism, so there is deliberately
  // no messageDelete handler.

  await client.login(token);
  return client;
}

// Setup helper: print every text channel in the guild with its ID, so
// Rich can paste the real IDs into config/channels.json.
async function listChannels({ token, guildId, log }) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  await client.login(token);
  try {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      log(`I cannot see guild ${guildId}. Invite the bot to the server first, then run this again.`);
      return;
    }
    const channels = [...guild.channels.cache.values()]
      .filter((c) => c.isTextBased())
      .sort((a, b) => (a.parent ? a.parent.position : 0) - (b.parent ? b.parent.position : 0) || a.position - b.position);
    log(`Text channels in ${guild.name} (${guildId}):`);
    for (const c of channels) {
      log(`  ${c.id}  #${c.name}${c.parent ? `  (in ${c.parent.name})` : ''}`);
    }
    log('Paste each ID into config/channels.json next to its room, replacing the REPLACE_ME placeholder.');
  } finally {
    client.destroy();
  }
}

module.exports = { startBot, listChannels, catchUpChannel };
