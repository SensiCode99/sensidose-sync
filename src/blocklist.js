'use strict';

// Rich's blocklist is law at intake (plan section 6.9).
//
// Entry forms, strongest match first:
//   1. A YouTube video ID            e.g. "dQw4w9WgXcQ"
//   2. A YouTube URL (any form)       reduced to its video ID
//   3. A full song title              matched after normalization
//   4. A phrase starting with "~"     substring match on the normalized
//                                     title — only for deliberate broad
//                                     blocks Rich types on purpose.
//
// Entries come from config/blocklist.json, and optionally from the
// BLOCKLIST array inside a SensiDose library.js (BLOCKLIST_LIBRARY_PATH).

const fs = require('fs');
const { parseYouTubeUrl, isValidVideoId } = require('./youtube');

function normalizeText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

// Best-effort extraction of the string entries inside
// `const BLOCKLIST = [ ... ];` in a library.js file. Commented-out
// lines (starting with //) are switched off in that file, so skip them.
function parseLibraryBlocklist(text) {
  const entries = [];
  if (!text) return entries;
  const start = text.indexOf('const BLOCKLIST');
  if (start === -1) return entries;
  const open = text.indexOf('[', start);
  const close = text.indexOf('];', open);
  if (open === -1 || close === -1) return entries;
  const body = text.slice(open + 1, close);
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//')) continue;
    const m = trimmed.match(/^"([^"]+)"\s*,?\s*(\/\/.*)?$/) || trimmed.match(/^'([^']+)'\s*,?\s*(\/\/.*)?$/);
    if (m) entries.push(m[1]);
  }
  return entries;
}

class Blocklist {
  constructor(entries = []) {
    this.ids = new Set();
    this.titles = new Set();
    this.phrases = []; // { raw, normalized }
    for (const e of entries) this.add(e);
  }

  add(raw) {
    if (typeof raw !== 'string') return;
    const entry = raw.trim();
    if (!entry) return;
    if (entry.startsWith('~')) {
      const normalized = normalizeText(entry.slice(1));
      if (normalized) this.phrases.push({ raw: entry, normalized });
      return;
    }
    const asUrl = parseYouTubeUrl(entry);
    if (asUrl) {
      this.ids.add(asUrl.youtubeId);
      return;
    }
    if (isValidVideoId(entry)) {
      this.ids.add(entry);
      return;
    }
    const normalized = normalizeText(entry);
    if (normalized) this.titles.add(normalized);
  }

  get size() {
    return this.ids.size + this.titles.size + this.phrases.length;
  }

  // check({ youtubeId, title }) -> { matched, via } when blocked, else null.
  // Title checks only work once a title is known (after verification).
  check({ youtubeId, title } = {}) {
    if (youtubeId && this.ids.has(youtubeId)) {
      return { matched: youtubeId, via: 'youtubeId' };
    }
    const nt = normalizeText(title);
    if (nt) {
      if (this.titles.has(nt)) return { matched: title, via: 'title' };
      for (const p of this.phrases) {
        if (nt.includes(p.normalized)) return { matched: p.raw, via: 'phrase' };
      }
    }
    return null;
  }
}

function loadBlocklist({ jsonPath, libraryPath } = {}) {
  const entries = [];
  if (jsonPath && fs.existsSync(jsonPath)) {
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    if (Array.isArray(parsed)) entries.push(...parsed);
  }
  if (libraryPath && fs.existsSync(libraryPath)) {
    entries.push(...parseLibraryBlocklist(fs.readFileSync(libraryPath, 'utf8')));
  }
  return new Blocklist(entries);
}

module.exports = { Blocklist, normalizeText, parseLibraryBlocklist, loadBlocklist };
