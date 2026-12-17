'use strict';

// Unit-style checks for SensiDose Sync. No Discord token, no network:
// the processor runs on injected fakes. Run with: npm test

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { extractUrls, parseYouTubeUrl, findYouTubeLinks, isValidVideoId } = require('../src/youtube');
const { Blocklist, normalizeText, parseLibraryBlocklist } = require('../src/blocklist');
const { Store } = require('../src/store');
const { ReviewQueue } = require('../src/queue');
const { Processor } = require('../src/processor');
const { parseRoomMention } = require('../src/config');
const { buildPairs } = require('../tools/build-known-library');

let passed = 0;
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log(`  PASS ${name}`);
    })
    .catch((err) => {
      console.error(`  FAIL ${name}\n       ${err.message}`);
      process.exitCode = 1;
    });
}

const ID_A = 'dQw4w9WgXcQ'; // 11 chars, valid shape
const ID_B = 'Tx9zMFodNtA';
const ID_C = 'ncHctrAluLM';

async function main() {
  console.log('youtube.js — extraction & normalization');
  await check('watch URL with tracking params normalizes to the bare ID', () => {
    const p = parseYouTubeUrl('https://www.youtube.com/watch?v=' + ID_A + '&list=PL123&index=4&t=42s&si=xyz');
    assert.strictEqual(p.youtubeId, ID_A);
    assert.strictEqual(p.kind, 'watch');
    assert.strictEqual(p.canonical, 'https://www.youtube.com/watch?v=' + ID_A);
  });
  await check('youtu.be share link', () => {
    const p = parseYouTubeUrl('https://youtu.be/' + ID_B + '?si=share');
    assert.strictEqual(p.youtubeId, ID_B);
    assert.strictEqual(p.kind, 'share');
  });
  await check('music.youtube.com and m.youtube.com watch links', () => {
    assert.strictEqual(parseYouTubeUrl('https://music.youtube.com/watch?v=' + ID_A).kind, 'music');
    assert.strictEqual(parseYouTubeUrl('https://m.youtube.com/watch?v=' + ID_A).kind, 'watch');
  });
  await check('shorts link is recognized as shorts', () => {
    const p = parseYouTubeUrl('https://www.youtube.com/shorts/' + ID_C);
    assert.strictEqual(p.youtubeId, ID_C);
    assert.strictEqual(p.kind, 'shorts');
  });
  await check('invalid IDs and non-YouTube URLs are rejected', () => {
    assert.strictEqual(parseYouTubeUrl('https://www.youtube.com/watch?v=tooshort'), null);
    assert.strictEqual(parseYouTubeUrl('https://www.youtube.com/watch?v=waytoolongvideoid123'), null);
    assert.strictEqual(parseYouTubeUrl('https://vimeo.com/123456789'), null);
    assert.strictEqual(parseYouTubeUrl('not a url'), null);
    assert.strictEqual(isValidVideoId('abc!defghij'), false);
  });
  await check('same link twice in one message counts once', () => {
    const links = findYouTubeLinks(`this one https://youtu.be/${ID_A} and again https://www.youtube.com/watch?v=${ID_A}&t=9`);
    assert.strictEqual(links.length, 1);
    assert.strictEqual(links[0].youtubeId, ID_A);
  });
  await check('two different videos in one message both come out', () => {
    const links = findYouTubeLinks(`https://youtu.be/${ID_A} plus https://youtu.be/${ID_B}`);
    assert.deepStrictEqual(links.map((l) => l.youtubeId), [ID_A, ID_B]);
  });
  await check('extractUrls trims trailing sentence punctuation', () => {
    const urls = extractUrls(`listen to this: https://youtu.be/${ID_A}.`);
    assert.deepStrictEqual(urls, [`https://youtu.be/${ID_A}`]);
  });

  console.log('blocklist.js — matching order');
  await check('exact ID blocks, URL entry reduces to its ID', () => {
    const bl = new Blocklist([ID_A, `https://youtu.be/${ID_B}?si=x`]);
    assert.strictEqual(bl.check({ youtubeId: ID_A }).via, 'youtubeId');
    assert.strictEqual(bl.check({ youtubeId: ID_B }).via, 'youtubeId');
    assert.strictEqual(bl.check({ youtubeId: ID_C }), null);
  });
  await check('full title matches after normalization', () => {
    const bl = new Blocklist(['Some Song (Official Video)']);
    const hit = bl.check({ youtubeId: ID_C, title: 'some song official video' });
    assert.strictEqual(hit.via, 'title');
    assert.strictEqual(bl.check({ youtubeId: ID_C, title: 'Some Song (Live)' }), null);
  });
  await check('~ phrase blocks as a substring, only when deliberate', () => {
    const bl = new Blocklist(['~nightcore remix']);
    assert.strictEqual(bl.check({ youtubeId: ID_C, title: 'A Song (Nightcore Remix)' }).via, 'phrase');
    assert.strictEqual(bl.check({ youtubeId: ID_C, title: 'A Song' }), null);
  });
  await check('normalizeText folds case, punctuation and spacing', () => {
    assert.strictEqual(normalizeText('  RÜFÜS — Innerbloom!! '), 'r f s innerbloom');
  });
  await check('parseLibraryBlocklist reads entries and skips commented lines', () => {
    const sample = [
      'const BLOCKLIST = [',
      '  "Blocked Title",',
      `  "${ID_A}",`,
      '  // "Commented Out",',
      '];',
    ].join('\n');
    assert.deepStrictEqual(parseLibraryBlocklist(sample), ['Blocked Title', ID_A]);
  });

  console.log('config.js — submissions room parsing');
  await check('room: line and bare room key both parse', () => {
    assert.strictEqual(parseRoomMention(`https://youtu.be/${ID_A}\nroom: groovin`), 'groovin');
    assert.strictEqual(parseRoomMention('space'), 'space');
    assert.strictEqual(parseRoomMention('thug-life'), 'thug-life');
    assert.strictEqual(parseRoomMention('not-a-room'), null);
    assert.strictEqual(parseRoomMention(`just a link https://youtu.be/${ID_A}`), null);
  });

  console.log('store.js + queue.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sensidose-sync-test-'));
  await check('store persists, dedupes, and lastSeen only moves forward', () => {
    const file = path.join(tmp, 'state.json');
    const s1 = new Store(file).load();
    s1.addImport('groovin', ID_A, { status: 'queued' });
    s1.setLastSeen('chan1', '200');
    s1.setLastSeen('chan1', '150'); // older — must not rewind
    s1.save();
    const s2 = new Store(file).load();
    assert.strictEqual(s2.hasImport('groovin', ID_A), true);
    assert.strictEqual(s2.hasImport('chill', ID_A), false); // different room is a different filing
    assert.strictEqual(s2.getLastSeen('chan1'), '200');
  });
  await check('seedKnown marks pairs in-library without overwriting real imports', () => {
    const s = new Store(path.join(tmp, 'state2.json')).load();
    s.addImport('groovin', ID_A, { status: 'queued' });
    const added = s.seedKnown([
      { room: 'groovin', youtubeId: ID_A },
      { room: 'chill', youtubeId: ID_A },
    ]);
    assert.strictEqual(added, 1);
    assert.strictEqual(s.getImport('groovin', ID_A).status, 'queued');
    assert.strictEqual(s.getImport('chill', ID_A).status, 'in-library');
  });
  await check('queue appends one JSONL record and one readable block', () => {
    const q = new ReviewQueue(tmp);
    q.append({ room: 'groovin', youtubeId: ID_A, title: 'T', uploader: 'U', status: 'queued', postedAt: 'x', sourceMessageId: '1' });
    const jsonl = fs.readFileSync(path.join(tmp, 'review-queue.jsonl'), 'utf8').trim().split('\n');
    assert.strictEqual(jsonl.length, 1);
    assert.strictEqual(JSON.parse(jsonl[0]).youtubeId, ID_A);
    assert.ok(fs.readFileSync(path.join(tmp, 'review-queue.md'), 'utf8').includes('groovin'));
  });

  console.log('processor.js — the pipeline (fake verify, no network)');
  const TITLES = {
    [ID_A]: { ok: true, title: 'Song A (Official Video)', uploader: 'Artist A' },
    [ID_B]: { ok: true, title: 'Song B', uploader: 'Artist B' },
    [ID_C]: { ok: true, title: 'Song C', uploader: 'Artist C' },
  };
  function makeProcessor(extra = {}) {
    const store = new Store(path.join(tmp, `state-${Math.random()}.json`)).load();
    const queueRecords = [];
    const queue = { append: (r) => queueRecords.push(r) };
    const processor = new Processor({
      store,
      queue,
      blocklist: extra.blocklist || new Blocklist([]),
      verify: extra.verify || (async (id) => TITLES[id] || { ok: false, reason: 'not-found', transient: false }),
      log: () => {},
    });
    return { processor, store, queueRecords };
  }
  const msg = (id, content, extra = {}) => ({
    id,
    guildId: '916793899895377940',
    channelId: 'chan-groovin',
    authorId: 'rich',
    isBot: false,
    content,
    createdAt: '2026-12-17T00:00:00.000Z',
    ...extra,
  });

  await check('a fresh room post imports once with a ✅', async () => {
    const { processor, queueRecords } = makeProcessor();
    const out = await processor.processMessage(msg('m1', `https://youtu.be/${ID_A}`), { room: 'groovin' });
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].status, 'imported');
    assert.strictEqual(out[0].reaction, '✅');
    assert.strictEqual(queueRecords.length, 1);
    assert.strictEqual(queueRecords[0].title, 'Song A (Official Video)');
    assert.strictEqual(queueRecords[0].status, 'queued');
  });
  await check('same video again in the same room is a 🔁 duplicate', async () => {
    const { processor } = makeProcessor();
    await processor.processMessage(msg('m1', `https://youtu.be/${ID_A}`), { room: 'groovin' });
    const out = await processor.processMessage(msg('m2', `https://www.youtube.com/watch?v=${ID_A}`), { room: 'groovin' });
    assert.strictEqual(out[0].status, 'duplicate');
    assert.strictEqual(out[0].reaction, '🔁');
  });
  await check('same video in a different room is allowed (cross-room filing)', async () => {
    const { processor } = makeProcessor();
    await processor.processMessage(msg('m1', `https://youtu.be/${ID_A}`), { room: 'groovin' });
    const out = await processor.processMessage(msg('m2', `https://youtu.be/${ID_A}`), { room: 'chill' });
    assert.strictEqual(out[0].status, 'imported');
  });
  await check('reprocessing the same message is idempotent', async () => {
    const { processor, queueRecords } = makeProcessor();
    const m = msg('m1', `https://youtu.be/${ID_A}`);
    await processor.processMessage(m, { room: 'groovin' });
    const out = await processor.processMessage(m, { room: 'groovin' });
    assert.strictEqual(out[0].status, 'already-processed');
    assert.strictEqual(out[0].reaction, null);
    assert.strictEqual(queueRecords.length, 1);
  });
  await check('a blocked ID never reaches verification or the queue', async () => {
    let verifyCalls = 0;
    const { processor, queueRecords } = makeProcessor({
      blocklist: new Blocklist([ID_A]),
      verify: async () => {
        verifyCalls++;
        return TITLES[ID_A];
      },
    });
    const out = await processor.processMessage(msg('m1', `https://youtu.be/${ID_A}`), { room: 'groovin' });
    assert.strictEqual(out[0].status, 'blocked');
    assert.strictEqual(out[0].reaction, '🚫');
    assert.strictEqual(verifyCalls, 0);
    assert.strictEqual(queueRecords.length, 0);
  });
  await check('a blocked title is caught after verification', async () => {
    const { processor, queueRecords } = makeProcessor({ blocklist: new Blocklist(['Song B']) });
    const out = await processor.processMessage(msg('m1', `https://youtu.be/${ID_B}`), { room: 'groovin' });
    assert.strictEqual(out[0].status, 'blocked');
    assert.strictEqual(queueRecords.length, 0);
  });
  await check('a private/deleted video fails verification with ⚠️ and is not queued', async () => {
    const { processor, queueRecords } = makeProcessor();
    const out = await processor.processMessage(msg('m1', 'https://youtu.be/ZZZZZZZZZZZ'), { room: 'groovin' });
    assert.strictEqual(out[0].status, 'verify-failed');
    assert.strictEqual(out[0].reaction, '⚠️');
    assert.strictEqual(queueRecords.length, 0);
  });
  await check('a transient verify failure defers, then dead-letters after 3 tries', async () => {
    const { processor } = makeProcessor({
      verify: async () => ({ ok: false, reason: 'lookup-unavailable', transient: true }),
    });
    const m = () => msg('m1', `https://youtu.be/${ID_A}`);
    assert.strictEqual((await processor.processMessage(m(), { room: 'groovin' }))[0].status, 'deferred');
    assert.strictEqual((await processor.processMessage(m(), { room: 'groovin' }))[0].status, 'deferred');
    assert.strictEqual((await processor.processMessage(m(), { room: 'groovin' }))[0].status, 'verify-failed');
    assert.strictEqual((await processor.processMessage(m(), { room: 'groovin' }))[0].status, 'already-processed');
  });
  await check('shorts are held for review with ❓, not imported as songs', async () => {
    const { processor, queueRecords } = makeProcessor();
    const out = await processor.processMessage(msg('m1', `https://www.youtube.com/shorts/${ID_C}`), { room: 'groovin' });
    assert.strictEqual(out[0].status, 'needs-review');
    assert.strictEqual(out[0].reaction, '❓');
    assert.strictEqual(queueRecords.length, 1);
    assert.strictEqual(queueRecords[0].status, 'needs-review');
  });
  await check('a submission with room: imports straight into that room', async () => {
    const { processor, queueRecords } = makeProcessor();
    const out = await processor.processMessage(msg('s1', `https://youtu.be/${ID_A}\nroom: space`), { submissions: true });
    assert.strictEqual(out[0].status, 'imported');
    assert.strictEqual(out[0].room, 'space');
    assert.strictEqual(queueRecords[0].room, 'space');
  });
  await check('a submission without a room parks as ❓, then a room reply assigns it', async () => {
    const { processor, store, queueRecords } = makeProcessor();
    const out = await processor.processMessage(msg('s1', `https://youtu.be/${ID_A}`), { submissions: true });
    assert.strictEqual(out[0].status, 'needs-room');
    assert.strictEqual(out[0].reaction, '❓');
    assert.ok(store.getPending('s1'));
    const assigned = await processor.assignPendingRoom('s1', 'matrix', msg('s2', 'matrix'));
    assert.strictEqual(assigned[0].status, 'imported');
    assert.strictEqual(assigned[0].room, 'matrix');
    assert.strictEqual(queueRecords[0].room, 'matrix');
    assert.strictEqual(store.getPending('s1'), null);
  });
  await check('bot messages and link-free messages produce no outcomes', async () => {
    const { processor } = makeProcessor();
    assert.deepStrictEqual(await processor.processMessage(msg('m1', `https://youtu.be/${ID_A}`, { isBot: true }), { room: 'groovin' }), []);
    assert.deepStrictEqual(await processor.processMessage(msg('m2', 'no links here'), { room: 'groovin' }), []);
  });

  console.log('verify.js — oEmbed mapping (stubbed fetch)');
  const { verifyVideo } = require('../src/verify');
  const fakeFetch = (status, body) => async () => ({
    status,
    json: async () => {
      if (body instanceof Error) throw body;
      return body;
    },
  });
  await check('200 with a title verifies and returns title + uploader', async () => {
    const r = await verifyVideo(ID_A, fakeFetch(200, { title: 'T', author_name: 'U' }));
    assert.deepStrictEqual(r, { ok: true, title: 'T', uploader: 'U' });
  });
  await check('404 and 400 both mean not-found', async () => {
    assert.strictEqual((await verifyVideo(ID_A, fakeFetch(404))).reason, 'not-found');
    assert.strictEqual((await verifyVideo(ID_A, fakeFetch(400))).reason, 'not-found');
  });
  await check('403 means embed-disabled-or-private', async () => {
    assert.strictEqual((await verifyVideo(ID_A, fakeFetch(403))).reason, 'embed-disabled-or-private');
  });
  await check('a network throw is a transient lookup failure', async () => {
    const r = await verifyVideo(ID_A, async () => {
      throw new Error('boom');
    });
    assert.strictEqual(r.reason, 'lookup-unavailable');
    assert.strictEqual(r.transient, true);
  });

  console.log('tools/build-known-library.js');
  await check('buildPairs keeps only the 16 Discord rooms and dedupes', () => {
    const pairs = buildPairs([
      { youtubeId: ID_A, rooms: ['groovin', 'chill', 'negative-harmony'] },
      { youtubeId: ID_A, rooms: ['groovin'] },
      { youtubeId: null, rooms: ['groovin'] },
      { youtubeId: ID_B, rooms: ['second-wind'] },
    ]);
    assert.deepStrictEqual(pairs, [
      { room: 'chill', youtubeId: ID_A },
      { room: 'groovin', youtubeId: ID_A },
    ]);
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(process.exitCode ? '\nSome checks FAILED.' : `\nAll checks passed (${passed}).`);
}

main();
