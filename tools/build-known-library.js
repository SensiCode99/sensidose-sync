'use strict';

// Builds config/known-library.json from the SensiDose Master Catalog:
// every (room, youtubeId) pair already in the library, limited to the
// sixteen Discord-fed rooms. The bot seeds its dedupe table with these
// so a song that is already live reads as a duplicate (🔁), not a
// fresh import.
//
// Usage: node tools/build-known-library.js [path-to-master-catalog.json]

const fs = require('fs');
const path = require('path');
const { ROOM_KEYS } = require('../src/config');

function buildPairs(catalog) {
  const seen = new Set();
  const pairs = [];
  for (const entry of catalog) {
    if (!entry || !entry.youtubeId || !Array.isArray(entry.rooms)) continue;
    for (const room of entry.rooms) {
      if (!ROOM_KEYS.includes(room)) continue;
      const key = `${room}:${entry.youtubeId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ room, youtubeId: entry.youtubeId });
    }
  }
  pairs.sort((a, b) => a.room.localeCompare(b.room) || a.youtubeId.localeCompare(b.youtubeId));
  return pairs;
}

if (require.main === module) {
  const catalogPath = process.argv[2];
  if (!catalogPath) {
    console.error('Usage: node tools/build-known-library.js <path-to-master-catalog.json>');
    process.exit(1);
  }
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const pairs = buildPairs(catalog);
  const out = {
    generatedFrom: path.basename(catalogPath),
    generatedAt: new Date().toISOString(),
    pairs,
  };
  const outPath = path.join(__dirname, '..', 'config', 'known-library.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n');
  console.log(`Wrote ${pairs.length} (room, youtubeId) pairs to ${outPath}`);
}

module.exports = { buildPairs };
