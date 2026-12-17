# SensiDose Sync 🎧

A small self-hosted Discord bot. It lives on your own computer — no third-party bot hosts, no dashboards, your token never leaves your machine.

Built for the **SensiDose** Discord server, the curation community behind [SensiDose](https://sensidose.sensicode99.com). Separate from SensiReacts on purpose: different token, different permissions, and a music-sync hiccup can never touch the reaction bot.

## What it does

- **Watches the sixteen music rooms** (by channel ID, never by name — renames can't break it)
- **Finds YouTube links** in new posts and edits: `youtube.com/watch`, `m.youtube.com`, `music.youtube.com`, `youtu.be` — playlist/timestamp/tracking junk is stripped, the song is the video ID
- **Verifies every video** through YouTube oEmbed: it must exist, be public, be embeddable, and have a real title. The bot never invents metadata
- **Enforces the blocklist at intake** — a blocked song never enters the queue
- **Dedupes per room**: same video + same room = duplicate. Same video in a *different* room is a deliberate cross-room filing and is allowed
- **Knows the current library**: `config/known-library.json` seeds it with the 903 (room, song) pairs already live on SensiDose, so reposting a classic reads as a duplicate, not a new find
- **Queues, never publishes (V1)**: accepted songs are appended to a local review queue (`data/review-queue.md` + `.jsonl`). Nothing touches the live site automatically — the queue gets folded into `music/library.js` through the normal review + PR flow
- **Catches up after downtime**: on every start it rescans each room from the last message it saw, so songs posted while your PC was off still land. Rescanning is idempotent — restarts never double-import
- **YouTube Shorts are held for review** (❓), not auto-imported as songs
- **Deleting a Discord message never removes a song.** Removal stays deliberate: the blocklist

## What the reactions mean

| Reaction | Meaning |
|---|---|
| ✅ | Accepted — it's in the review queue |
| 🔁 | Already in that room |
| 🚫 | On the blocklist |
| ⚠️ | Could not verify (private, deleted, embedding off, or YouTube unreachable) |
| ❓ | Needs a human call — a submission with no room yet, or a Short held for review |

Every outcome also gets one compact line in the 🧾┃sync-log channel (if configured).

## Submissions

Post a link in 📥┃submissions with a `room: groovin` line and it imports straight into that room. No room named? It parks with a ❓ — **reply to that message with just the room key** (e.g. `space`) and the bot assigns it and runs the normal checks.

## Setup

You need [Node.js](https://nodejs.org) (LTS is fine — you already have Node for wrangler) and a Discord bot application. Follow these in order; the token sequence matters: **create the app, turn on the intent, invite, paste the token once, then check the sign-in.** Don't reset the token while an untested one is sitting in your file — a reset kills the pasted one.

1. **Create the app** at the [Discord Developer Portal](https://discord.com/developers/applications) → New Application → name it **SensiDose Sync**
2. **Bot page → Privileged Gateway Intents → turn ON "Message Content Intent"** (without it the bot can log in but can't read a single link). Server Members Intent stays off
3. **Invite it to the SensiDose server only**, with permissions View Channel + Read Message History + Send Messages + Add Reactions + Embed Links (permission integer `85056`):
   `https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&permissions=85056&integration_type=0&scope=bot`
   (swap in your app's ID from the General Information page). Send Messages + Embed Links are only actually used in the sync-log channel
4. **Give the bot's role sight**: in the server, make sure the bot's role can see the music categories, 📥┃submissions, and 🧾┃sync-log
5. **Token, once**: copy `.env.example` to a new file named `.env`, then Bot page → Reset Token → Copy → paste the whole token after `DISCORD_TOKEN=`. Keep `.env` on your PC only — never share it, never commit it (it's gitignored)
6. **Fill in the channel IDs**: run `npm run list-channels` — it prints every text channel in the server with its ID. Paste each ID into `config/channels.json`, replacing the `REPLACE_ME_...` placeholders next to their rooms (and the submissions + sync-log IDs at the bottom). Rooms left as placeholders are simply skipped
7. **Run it**:
   - **Windows:** double-click `run-sensidose-sync.bat` (installs dependencies on first run, restarts the bot if it ever exits — close the window to stop it for good)
   - **Anywhere else:** `npm install` once, then `npm start`
8. **Check the sign-in**: the bot shows online in the server and the console says `SensiDose Sync is online`. Post a link that's already in a room (say, Innerbloom in 🌧️┃downbeat) as your first test — you should get a 🔁 and no queue entry

For start-at-login: press Win+R, type `shell:startup`, and drop a shortcut to `run-sensidose-sync.bat` in that folder.

## If it won't sign in

Read the console error first — it names the cause. In order:

1. **"disallowed intents"** → the Message Content Intent is off (step 2). Turn it on; do **not** reset the token for this
2. **Token rejected** → check the `.env` paste is the whole token, no spaces, no quotes — before resetting anything
3. **Bot online but silent** → it can't see the channel (step 4) or that room's ID in `config/channels.json` is still a placeholder

Only after a failed sign-in *and* ruling out the pasted value, the intent, and the invite should you reset the token — and then the new one is the only valid one.

## The blocklist

Two sources, both checked at intake (and titles are re-checked after verification):

- `config/blocklist.json` — a plain list. Entries can be a YouTube ID, any YouTube URL, an exact song title, or a `~phrase` for a deliberate broad block (e.g. `"~nightcore remix"`)
- Optionally, point `BLOCKLIST_LIBRARY_PATH` in `.env` at a SensiDose `library.js` and its `BLOCKLIST` array is enforced too

## Files

- `src/` — the bot: `index.js` (entry), `bot.js` (Discord events + catch-up scan), `processor.js` (the pipeline), `youtube.js` (link extraction/normalization), `verify.js` (oEmbed), `blocklist.js`, `store.js` (local state), `queue.js` (review queue), `config.js`, `log.js`
- `config/channels.json` — channel ID → room map (versioned; IDs only, no secrets)
- `config/known-library.json` — the already-live (room, song) pairs; rebuild anytime with `node tools/build-known-library.js <path-to-master-catalog.json>`
- `config/blocklist.json` — your local blocklist entries
- `data/` — runtime only, gitignored: `state.json` (what's been processed), `review-queue.md` / `.jsonl` (the finds awaiting review), `logs/` (daily logs)
- `test/run-tests.js` — `npm test`: 34 checks over link parsing, blocklist matching, dedupe, and the full pipeline with a fake verifier. No token or network needed

## Notes

- Minimum permissions only — no Administrator, no Manage anything
- The bot never edits or deletes messages; it only reads, reacts, and (in sync-log) posts its own lines
- V1 is queue mode on purpose. The fully automatic Worker API publishing path comes later, once the SensiDose live worker is deployed — queue mode stays as the fallback
