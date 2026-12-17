'use strict';

// V1 publishing path (plan section 7, queue mode): verified finds are
// appended to a local review queue — nothing is published to the live
// site automatically. Rich (or RichGPT) reviews the queue and folds it
// into music/library.js through the usual branch + PR flow.
//
// Two files, both under data/:
//   review-queue.jsonl — one JSON import record per line (machine copy)
//   review-queue.md    — the same finds in plain readable form

const fs = require('fs');
const path = require('path');

const STATUS_EMOJI = {
  queued: '✅',
  'pending-room': '❓',
  'needs-review': '❓',
};

class ReviewQueue {
  constructor(dir) {
    this.dir = dir;
    this.jsonlPath = path.join(dir, 'review-queue.jsonl');
    this.mdPath = path.join(dir, 'review-queue.md');
  }

  append(record) {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.appendFileSync(this.jsonlPath, JSON.stringify(record) + '\n');

    const emoji = STATUS_EMOJI[record.status] || '•';
    const lines = [
      `## ${emoji} ${record.room || '(no room yet)'} — ${record.title || record.youtubeId}`,
      `- Video: https://www.youtube.com/watch?v=${record.youtubeId}`,
    ];
    if (record.uploader) lines.push(`- Uploader: ${record.uploader}`);
    lines.push(`- Status: ${record.status}${record.note ? ` (${record.note})` : ''}`);
    lines.push(`- Posted: ${record.postedAt || '?'} · Discord message: ${record.sourceMessageId || '?'}`);
    lines.push('');
    fs.appendFileSync(this.mdPath, lines.join('\n'));
  }
}

module.exports = { ReviewQueue, STATUS_EMOJI };
