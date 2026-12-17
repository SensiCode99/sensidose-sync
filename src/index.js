'use strict';

// SensiDose Sync — entry point.
//   node src/index.js                  run the bot
//   node src/index.js --list-channels  print the guild's channel IDs
//                                      (for filling config/channels.json)

const fs = require('fs');
const path = require('path');
const { ROOT, loadEnv, loadChannels } = require('./config');
const { loadBlocklist } = require('./blocklist');
const { Store } = require('./store');
const { ReviewQueue } = require('./queue');
const { Processor } = require('./processor');
const { verifyVideo } = require('./verify');
const { createLogger } = require('./log');
const { startBot, listChannels } = require('./bot');

async function main() {
  const dataDir = path.join(ROOT, 'data');
  const log = createLogger(path.join(dataDir, 'logs'));
  const env = loadEnv();

  const token = env.DISCORD_TOKEN;
  if (!token || token === 'paste-your-bot-token-here') {
    log('❌ No bot token yet. Copy .env.example to ".env" and paste your token after DISCORD_TOKEN=, then run me again.');
    process.exit(1);
  }

  const channels = loadChannels();

  if (process.argv.includes('--list-channels')) {
    await listChannels({ token, guildId: channels.guildId, log });
    return;
  }

  const store = new Store(path.join(dataDir, 'state.json')).load();

  // Seed the dedupe table with the songs already in the live library,
  // so reposting one reads as 🔁 instead of a fresh import.
  const knownPath = path.join(ROOT, 'config', 'known-library.json');
  if (fs.existsSync(knownPath)) {
    try {
      const known = JSON.parse(fs.readFileSync(knownPath, 'utf8'));
      const added = store.seedKnown(known.pairs || []);
      if (added > 0) log(`Seeded ${added} already-in-library (room, song) pairs.`);
    } catch (err) {
      log(`⚠️ Could not read config/known-library.json: ${err.message}`);
    }
  }
  store.save();

  const blocklist = loadBlocklist({
    jsonPath: path.join(ROOT, 'config', 'blocklist.json'),
    libraryPath: env.BLOCKLIST_LIBRARY_PATH || null,
  });
  log(`Blocklist loaded: ${blocklist.size} entr${blocklist.size === 1 ? 'y' : 'ies'}.`);

  const processor = new Processor({
    store,
    queue: new ReviewQueue(dataDir),
    blocklist,
    verify: (id) => verifyVideo(id),
    log,
  });

  await startBot({ token, channels, processor, store, log });
}

main().catch((err) => {
  console.error(`SensiDose Sync stopped: ${err.message}`);
  if (/disallowed intents/i.test(err.message)) {
    console.error('The Message Content Intent is OFF. Developer Portal -> your app -> Bot -> Privileged Gateway Intents -> turn ON "Message Content Intent", then run me again. Do NOT reset the token for this.');
  }
  if (/invalid token/i.test(err.message) || /401/.test(err.message)) {
    console.error('Discord rejected the token. Check the token in .env was pasted whole, with no spaces or quotes, before resetting anything.');
  }
  process.exit(1);
});
