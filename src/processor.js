'use strict';

// The per-message pipeline (plan section 6.5):
//   extract -> shorts check -> blocklist (ID/URL) -> dedupe ->
//   verify (oEmbed) -> blocklist (title) -> queue + status reaction.
//
// Dependencies are injected ({ store, queue, blocklist, verify }) so the
// whole pipeline runs in unit checks with fakes — no Discord, no network.
//
// msg: { id, guildId, channelId, authorId, isBot, content, createdAt }
// ctx: { room: 'groovin' } for a room post, { submissions: true } for
//      the submissions channel.
// Outcome: { youtubeId, kind, room, status, reaction, title?, reason?, record? }
// status: 'imported' | 'duplicate' | 'blocked' | 'verify-failed'
//         | 'needs-room' | 'needs-review' | 'already-processed'
//         | 'deferred' (transient verify failure, will retry)

const { findYouTubeLinks } = require('./youtube');
const { parseRoomMention } = require('./config');

const REACTIONS = {
  imported: '✅',
  duplicate: '🔁',
  blocked: '🚫',
  'verify-failed': '⚠️',
  deferred: '⚠️',
  'needs-room': '❓',
  'needs-review': '❓',
};

const MAX_VERIFY_ATTEMPTS = 3; // then dead-letter: stop retrying (plan s.8)

class Processor {
  constructor({ store, queue, blocklist, verify, log }) {
    this.store = store;
    this.queue = queue;
    this.blocklist = blocklist;
    this.verify = verify;
    this.log = log || (() => {});
  }

  idempotencyKey(msg, room, youtubeId) {
    return `${msg.guildId}:${msg.id}:${room}:${youtubeId}`;
  }

  buildRecord(msg, room, youtubeId, verified, status, note) {
    return {
      schemaVersion: 1,
      source: 'discord',
      sourceGuildId: msg.guildId,
      sourceChannelId: msg.channelId,
      sourceMessageId: msg.id,
      room,
      youtubeId,
      title: verified ? verified.title : null,
      uploader: verified ? verified.uploader : null,
      postedAt: msg.createdAt || null,
      importedAt: new Date().toISOString(),
      status,
      ...(note ? { note } : {}),
    };
  }

  async processMessage(msg, ctx) {
    const outcomes = [];
    if (!msg || msg.isBot) return outcomes;
    const links = findYouTubeLinks(msg.content || '');
    if (links.length === 0) return outcomes;

    if (ctx.submissions) {
      const room = parseRoomMention(msg.content);
      if (!room) {
        // Park the links; Rich assigns a room by replying with its key.
        this.store.setPending(msg.id, {
          guildId: msg.guildId,
          channelId: msg.channelId,
          authorId: msg.authorId,
          content: msg.content,
          createdAt: msg.createdAt || null,
          links: links.map((l) => ({ youtubeId: l.youtubeId, kind: l.kind })),
        });
        this.store.save();
        for (const link of links) {
          outcomes.push({ youtubeId: link.youtubeId, kind: link.kind, room: null, status: 'needs-room', reaction: REACTIONS['needs-room'] });
        }
        return outcomes;
      }
      ctx = { room };
    }

    for (const link of links) {
      outcomes.push(await this.processLink(msg, ctx.room, link));
    }
    return outcomes;
  }

  async processLink(msg, room, link) {
    const { youtubeId, kind } = link;
    const key = this.idempotencyKey(msg, room, youtubeId);
    const base = { youtubeId, kind, room };

    if (this.store.hasProcessed(key)) {
      return { ...base, status: 'already-processed', reaction: null };
    }

    // Blocklist checkpoint 1: ID / canonical URL — before anything else.
    const idBlock = this.blocklist.check({ youtubeId });
    if (idBlock) {
      this.store.markProcessed(key, { status: 'blocked', via: idBlock.via });
      this.store.save();
      this.log(`🚫 blocked ${youtubeId} in ${room} (matched ${idBlock.via}: ${idBlock.matched})`);
      return { ...base, status: 'blocked', reaction: REACTIONS.blocked, via: idBlock.via };
    }

    // Dedupe on (room, youtubeId). The same video in a DIFFERENT room is
    // a deliberate cross-room filing and is allowed through (plan s.6.8).
    if (this.store.hasImport(room, youtubeId)) {
      this.store.markProcessed(key, { status: 'duplicate' });
      this.store.save();
      this.log(`🔁 duplicate ${youtubeId} already in ${room}`);
      return { ...base, status: 'duplicate', reaction: REACTIONS.duplicate };
    }

    // Verify the video is public, embeddable, and has a real title.
    const verified = await this.verify(youtubeId);
    if (!verified.ok) {
      if (verified.transient) {
        const attempts = this.store.bumpFailure(key);
        if (attempts < MAX_VERIFY_ATTEMPTS) {
          this.store.save();
          this.log(`⚠️ verify deferred for ${youtubeId} (${verified.reason}, attempt ${attempts})`);
          return { ...base, status: 'deferred', reaction: REACTIONS.deferred, reason: verified.reason };
        }
        this.log(`⚠️ verify dead-lettered for ${youtubeId} after ${attempts} attempts (${verified.reason})`);
      }
      this.store.markProcessed(key, { status: 'verify-failed', reason: verified.reason });
      this.store.clearFailure(key);
      this.store.save();
      this.log(`⚠️ verify failed for ${youtubeId} (${verified.reason})`);
      return { ...base, status: 'verify-failed', reaction: REACTIONS['verify-failed'], reason: verified.reason };
    }
    this.store.clearFailure(key);

    // Blocklist checkpoint 2: the real title, now that we have it.
    const titleBlock = this.blocklist.check({ youtubeId, title: verified.title });
    if (titleBlock) {
      this.store.markProcessed(key, { status: 'blocked', via: titleBlock.via });
      this.store.save();
      this.log(`🚫 blocked "${verified.title}" in ${room} (matched ${titleBlock.via}: ${titleBlock.matched})`);
      return { ...base, status: 'blocked', reaction: REACTIONS.blocked, via: titleBlock.via, title: verified.title };
    }

    // Shorts are held for review instead of auto-imported as songs
    // (plan section 6.6, decision 5).
    if (kind === 'shorts') {
      const record = this.buildRecord(msg, room, youtubeId, verified, 'needs-review', 'youtube-shorts');
      this.store.addImport(room, youtubeId, record);
      this.store.markProcessed(key, { status: 'needs-review' });
      this.queue.append(record);
      this.store.save();
      this.log(`❓ shorts held for review: "${verified.title}" -> ${room}`);
      return { ...base, status: 'needs-review', reaction: REACTIONS['needs-review'], title: verified.title, record };
    }

    // Accepted: one import record into the local review queue.
    const record = this.buildRecord(msg, room, youtubeId, verified, 'queued');
    this.store.addImport(room, youtubeId, record);
    this.store.markProcessed(key, { status: 'queued' });
    this.queue.append(record);
    this.store.save();
    this.log(`✅ queued "${verified.title}" -> ${room}`);
    return { ...base, status: 'imported', reaction: REACTIONS.imported, title: verified.title, record };
  }

  // A reply in submissions that names a room key assigns the parked
  // submission and runs its links through the normal pipeline.
  async assignPendingRoom(pendingMessageId, room, replyMsg) {
    const pending = this.store.getPending(pendingMessageId);
    if (!pending) return [];
    const original = {
      id: pendingMessageId,
      guildId: pending.guildId,
      channelId: pending.channelId,
      authorId: pending.authorId,
      isBot: false,
      content: pending.content,
      createdAt: pending.createdAt,
    };
    const outcomes = [];
    for (const link of pending.links) {
      outcomes.push(await this.processLink(original, room, link));
    }
    this.store.clearPending(pendingMessageId);
    this.store.save();
    this.log(`📥 submission ${pendingMessageId} assigned to ${room} by reply from message ${replyMsg ? replyMsg.id : '?'}`);
    return outcomes;
  }
}

module.exports = { Processor, REACTIONS, MAX_VERIFY_ATTEMPTS };
