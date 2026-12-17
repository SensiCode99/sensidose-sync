'use strict';

// Public/embeddable verification through YouTube oEmbed — no API key.
// oEmbed answers 200 only for videos that exist, are public, and allow
// embedding; it also returns the real title and uploader, so the bot
// never invents metadata (plan section 6.7).
//
// Result: { ok: true, title, uploader }
//         { ok: false, reason, transient, detail? }
// reason: 'not-found' | 'embed-disabled-or-private' | 'no-title'
//         | 'lookup-unavailable' (transient — safe to retry later)

const { canonicalUrl } = require('./youtube');

async function verifyVideo(youtubeId, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  const url =
    'https://www.youtube.com/oembed?url=' +
    encodeURIComponent(canonicalUrl(youtubeId)) +
    '&format=json';

  let res;
  try {
    res = await doFetch(url);
  } catch (err) {
    return { ok: false, reason: 'lookup-unavailable', transient: true, detail: String((err && err.message) || err) };
  }

  if (res.status === 200) {
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!data || !data.title) return { ok: false, reason: 'no-title', transient: false };
    return { ok: true, title: data.title, uploader: data.author_name || '' };
  }
  // oEmbed answers 404 for deleted videos and 400 for IDs that do not
  // resolve at all; IDs reaching this point are always syntactically
  // valid, so both mean "not found" (verified live against YouTube).
  if (res.status === 404 || res.status === 400) return { ok: false, reason: 'not-found', transient: false };
  if (res.status === 401 || res.status === 403) {
    return { ok: false, reason: 'embed-disabled-or-private', transient: false };
  }
  return { ok: false, reason: 'lookup-unavailable', transient: true, detail: `HTTP ${res.status}` };
}

module.exports = { verifyVideo };
