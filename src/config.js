'use strict';

// Loads .env (hand-rolled, no dependency) and config/channels.json.
// The bot maps channel IDs to room keys — never display names — so a
// rename in Discord cannot break sync (plan sections 2 and 6.4).

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// The sixteen stable SensiDose room keys fed by Discord rooms.
const ROOM_KEYS = [
  'mellow', 'energetic', 'upbeat', 'downbeat',
  'chill', 'groovin', 'thug-life',
  'dance', 'floored', 'rolling-balls',
  'matrix', 'shaman', 'space',
  'calm', 'trippy', 'rockstar',
];

function loadEnv(envPath) {
  const env = {};
  const file = envPath || path.join(ROOT, '.env');
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      env[key] = value;
    }
  }
  // Real environment variables win over the file.
  return Object.assign(env, process.env);
}

function isPlaceholder(id) {
  return !id || typeof id !== 'string' || id.startsWith('REPLACE_ME');
}

function loadChannels(configPath) {
  const file = configPath || path.join(ROOT, 'config', 'channels.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));

  const roomByChannel = new Map();
  const skipped = [];
  for (const [channelId, entry] of Object.entries(raw.rooms || {})) {
    if (!entry || entry.enabled === false) continue;
    if (isPlaceholder(channelId)) {
      skipped.push(entry.room || channelId);
      continue;
    }
    if (!ROOM_KEYS.includes(entry.room)) {
      throw new Error(`config/channels.json: unknown room key "${entry.room}" for channel ${channelId}`);
    }
    roomByChannel.set(channelId, { room: entry.room, label: entry.label || entry.room });
  }

  return {
    guildId: raw.guildId,
    roomByChannel,
    skippedRooms: skipped,
    submissionsChannelId: isPlaceholder(raw.submissionsChannelId) ? null : raw.submissionsChannelId,
    syncLogChannelId: isPlaceholder(raw.syncLogChannelId) ? null : raw.syncLogChannelId,
  };
}

// Find a room named in a submissions message: a "room: groovin" line,
// or a bare room key as the whole (trimmed) text — the reply shortcut.
function parseRoomMention(text) {
  if (!text) return null;
  const labeled = text.match(/room\s*:\s*([a-z][a-z-]*)/i);
  if (labeled && ROOM_KEYS.includes(labeled[1].toLowerCase())) {
    return labeled[1].toLowerCase();
  }
  const bare = text.trim().toLowerCase();
  if (ROOM_KEYS.includes(bare)) return bare;
  return null;
}

module.exports = { ROOT, ROOM_KEYS, loadEnv, loadChannels, parseRoomMention, isPlaceholder };
