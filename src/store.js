'use strict';

// Small local state store (one JSON file, atomic writes — no native
// dependencies, so `npm install` stays painless on any PC).
//
// Tracks, per plan section 8:
//   - processedKeys: idempotency keys already handled (restart-safe)
//   - lastSeen:      last scanned message ID per channel (catch-up scan)
//   - imports:       "room:youtubeId" -> import record (dedupe + audit)
//   - pending:       submissions waiting for a room assignment
//   - failures:      verify-failure counts per idempotency key

const fs = require('fs');
const path = require('path');

const EMPTY = () => ({ processedKeys: {}, lastSeen: {}, imports: {}, pending: {}, failures: {} });

class Store {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = EMPTY();
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      this.data = Object.assign(EMPTY(), parsed);
    } catch {
      this.data = EMPTY();
    }
    return this;
  }

  save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.filePath);
  }

  // --- idempotency ---
  hasProcessed(key) {
    return Object.prototype.hasOwnProperty.call(this.data.processedKeys, key);
  }
  markProcessed(key, info) {
    this.data.processedKeys[key] = info || true;
  }

  // --- catch-up scan position ---
  getLastSeen(channelId) {
    return this.data.lastSeen[channelId] || null;
  }
  setLastSeen(channelId, messageId) {
    if (!messageId) return;
    const current = this.data.lastSeen[channelId];
    // Discord IDs are snowflakes: numerically bigger = newer.
    if (!current || BigInt(messageId) > BigInt(current)) {
      this.data.lastSeen[channelId] = messageId;
    }
  }

  // --- dedupe: (room, youtubeId) ---
  importKey(room, youtubeId) {
    return `${room}:${youtubeId}`;
  }
  hasImport(room, youtubeId) {
    return Object.prototype.hasOwnProperty.call(this.data.imports, this.importKey(room, youtubeId));
  }
  getImport(room, youtubeId) {
    return this.data.imports[this.importKey(room, youtubeId)] || null;
  }
  addImport(room, youtubeId, record) {
    this.data.imports[this.importKey(room, youtubeId)] = record;
  }
  // Seed pairs that are already in the live library, so posting one of
  // them again correctly reads as a duplicate instead of a new import.
  seedKnown(pairs) {
    let added = 0;
    for (const pair of pairs || []) {
      if (!pair || !pair.room || !pair.youtubeId) continue;
      if (!this.hasImport(pair.room, pair.youtubeId)) {
        this.data.imports[this.importKey(pair.room, pair.youtubeId)] = {
          status: 'in-library',
          source: 'library-seed',
          room: pair.room,
          youtubeId: pair.youtubeId,
        };
        added++;
      }
    }
    return added;
  }

  // --- submissions waiting for a room ---
  setPending(messageId, entry) {
    this.data.pending[messageId] = entry;
  }
  getPending(messageId) {
    return this.data.pending[messageId] || null;
  }
  clearPending(messageId) {
    delete this.data.pending[messageId];
  }

  // --- verify failure bookkeeping (dead-letter after maxAttempts) ---
  bumpFailure(key) {
    const n = (this.data.failures[key] || 0) + 1;
    this.data.failures[key] = n;
    return n;
  }
  clearFailure(key) {
    delete this.data.failures[key];
  }
}

module.exports = { Store };
