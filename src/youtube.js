'use strict';

// YouTube link extraction and normalization.
// Pure functions only — no I/O — so the unit checks in test/ can cover them.

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

function isValidVideoId(id) {
  return typeof id === 'string' && VIDEO_ID_RE.test(id);
}

function canonicalUrl(youtubeId) {
  return `https://www.youtube.com/watch?v=${youtubeId}`;
}

// Pull every http(s) URL out of free message text.
function extractUrls(text) {
  if (!text) return [];
  const re = /https?:\/\/[^\s<>()\[\]{}"']+/g;
  const out = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    // A URL at the end of a sentence often drags punctuation with it.
    out.push(m[0].replace(/[.,;:!?]+$/, ''));
  }
  return out;
}

// Parse one URL. Returns { youtubeId, kind, canonical } or null.
// kind: 'watch' | 'music' | 'share' | 'shorts' | 'live' | 'embed'
// Playlist, index, timestamp and tracking params never affect identity.
function parseYouTubeUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, '').toLowerCase();
  let id = null;
  let kind = null;

  if (host === 'youtu.be') {
    id = url.pathname.split('/').filter(Boolean)[0] || null;
    kind = 'share';
  } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    if (url.pathname === '/watch') {
      id = url.searchParams.get('v');
      kind = host === 'music.youtube.com' ? 'music' : 'watch';
    } else if (url.pathname.startsWith('/shorts/')) {
      id = url.pathname.split('/')[2] || null;
      kind = 'shorts';
    } else if (url.pathname.startsWith('/live/')) {
      id = url.pathname.split('/')[2] || null;
      kind = 'live';
    } else if (url.pathname.startsWith('/embed/')) {
      id = url.pathname.split('/')[2] || null;
      kind = 'embed';
    }
  }

  if (!id || !isValidVideoId(id)) return null;
  return { youtubeId: id, kind, canonical: canonicalUrl(id) };
}

// Every distinct YouTube video linked in a message, first occurrence wins.
// The same link pasted twice in one message is one song (plan section 6.8).
function findYouTubeLinks(text) {
  const seen = new Set();
  const out = [];
  for (const raw of extractUrls(text)) {
    const parsed = parseYouTubeUrl(raw);
    if (!parsed) continue;
    if (seen.has(parsed.youtubeId)) continue;
    seen.add(parsed.youtubeId);
    out.push(parsed);
  }
  return out;
}

module.exports = { isValidVideoId, canonicalUrl, extractUrls, parseYouTubeUrl, findYouTubeLinks };
