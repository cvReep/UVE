# Ultimate Video Editor

**Study the edits you admire. Make your own, better.**

Give it your raw footage and a reference video. It breaks the reference down shot by shot, turns its craft into an
editable **recipe**, generates several **distinct first cuts** of *your* footage (reframed, captioned, sound-designed),
lets you refine them on a real **multitrack timeline**, renders a verified export, and helps you **publish** to
Instagram and YouTube with explicit confirmation.

![Editor](docs/screenshots/editor.jpg)

---

## Quick start

Requirements: **Node 20+**, **Python 3.10+**, **ffmpeg** (macOS `brew install ffmpeg` · Ubuntu `sudo apt install ffmpeg` · Windows `winget install ffmpeg`).

```bash
npm run setup          # Node deps, Python worker venv, Whisper model, .env  (one time, ~1–2 min)
npm run dev            # → http://localhost:5173
```

Load the demo project (CC-BY Blender Foundation films) in a second terminal while the app is running:

```bash
npm run samples        # downloads ~80 MB of openly licensed sample media
npm run demo -- --export
```

Production mode (single port, built UI): `npm start` → http://localhost:4317

---

## What works

| | Feature | Status |
|---|---|---|
| **Analyze** | Upload a reference (rights confirmation) or paste a link (direct media downloads; YouTube/TikTok links use official oEmbed / Data API metadata only) | ✅ |
| | Shot detection (hard cuts, dissolves, fades through black/white — tuned to catch same-set retakes) | ✅ |
| | Faces + active speaker (YuNet), framing classes, motion, colour palette per shot | ✅ |
| | On-screen text OCR (titles/captions, position, case, size, text colour) | ✅ |
| | Audio: EBU R128 loudness, silences, onsets, tempo & beat grid, music likelihood, music changes, transient hits | ✅ |
| | Word-level transcript (faster-whisper; PocketSphinx fallback) | ✅ |
| | Visual timeline: beats, shot thumbnails, pacing, on-screen text, speech, audio lanes; click-to-seek | ✅ |
| | Insights split into **Observed** (measured, with evidence) vs **Inference** (hypothesis + confidence) | ✅ |
| **Recipe** | Structured, editable recipe (hook, sections + timing ranges, captions, typography, pacing, sound, colour, ending) with form + JSON editor; 4 built-in presets | ✅ |
| **First cuts** | Strategies: Cold Open, Story Arc, Rapid Fire, Recipe Match, Explainer, Highlight Reel, Repurposed Clips | ✅ |
| | Best-take selection across retakes, hook scoring, dead-air + filler removal, alternating punch-ins to hide jump cuts | ✅ |
| | Speaker-aware 9:16 / 1:1 / 4:5 / 16:9 reframing (cuts between speakers like a two-camera edit) | ✅ |
| | Hook titles that add information (never duplicate the caption), lower thirds, chapter titles, CTA cards | ✅ |
| | Original generated music beds (4 moods) and SFX, music ducked under speech | ✅ |
| | B-roll suggestions as clearly labelled placeholders (never exported unless you opt in) | ✅ |
| | Per-shot exposure/colour correction suggestions + looks | ✅ |
| | "Why this cut" rationale; provenance on every item | ✅ |
| **Editor** | Media bin, live preview, multitrack timeline (filmstrips, waveforms, markers, beat grid), properties, captions panel | ✅ |
| | Trim, split, move (incl. across tracks), ripple edit/delete/trim, snapping (edges, playhead, markers, beats), zoom, undo/redo, multi-select | ✅ |
| | Framing keyframes, colour, audio level + fades, voice enhancement, transitions, text styling & animation | ✅ |
| | Word-level caption editing (text, hide, emphasis, line breaks); captions follow clips when you trim/move | ✅ |
| | Compare cuts side by side, duplicate, reframe to a new aspect, **regenerate only a selected section** (keeps your edits) | ✅ |
| | Hook A/B variants + a results table | ✅ |
| | Autosave with revision history and merge-on-conflict; keyboard shortcuts (`?`) | ✅ |
| **Export** | Presets: Instagram Reels, YouTube Shorts, YouTube 16:9, Square, ProRes master, Custom | ✅ |
| | Pre-export checks: aspect, resolution/upscaling, missing media, placeholders, gaps, duration limits, clipping, caption safe areas, attribution | ✅ |
| | Same React composition renders preview and export (Remotion); two-pass EBU R128 loudness master to −14 LUFS / −1 dBTP; ffprobe verification; SRT export | ✅ |
| **Publish** | Editable title / description / caption / hashtags, rendered thumbnail picker, posting-time guidance (measured only when you have data) | ✅ |
| | YouTube (OAuth 2.0 + PKCE, resumable upload, thumbnail, processing status) | ✅ built — needs your Google OAuth client |
| | Instagram Reels (Instagram Login OAuth, resumable upload, container status, publish, permalink confirmation) | ✅ built — needs your Meta app |
| | Explicit typed confirmation; "published" only after the platform returns an id; copy-ready fallback when not connected | ✅ |
| **Trend Lab** | Recurring components across your library with prevalence, evidence, sources, dates, niche, confidence | ✅ |
| | Measured comparison only with real data (CSV import, YouTube Analytics, Instagram Insights) — labelled as correlation | ✅ |
| | Turn patterns into an original template recipe | ✅ |
| **Trust** | Encrypted token vault (AES-256-GCM), CSRF + Host-header protection, single-use OAuth state, no open redirects, deletion controls | ✅ |
| **Creative model** | Claude (`claude-opus-5-5`) for hook titles & post copy when `ANTHROPIC_API_KEY` is set; heuristic engine otherwise (labelled) | ✅ |

**Tests:** `npm test` → 78 tests (timeline ops, captions, engine on real fixtures, render config & preflight, publishing authorization & token security, project merging, Trend Lab statistics). `node scripts/ui-check.cjs` drives the real editor in Chromium (16 interaction checks).

---

## Connecting publishing accounts

Both integrations are fully built; they only need your own developer credentials. Without them, export and copy-ready
post details work normally.

### YouTube
1. [Google Cloud Console](https://console.cloud.google.com/) → create a project → **APIs & Services → Library** → enable **YouTube Data API v3** and **YouTube Analytics API**.
2. **OAuth consent screen** → External → add yourself as a **test user**; add scopes `youtube.upload`, `youtube.readonly`, `yt-analytics.readonly`.
3. **Credentials → Create credentials → OAuth client ID → Web application** → Authorized redirect URI:
   `http://localhost:4317/api/connections/youtube/callback`
4. Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`, restart, open **Connections → Connect YouTube**.
5. Note: until Google audits your API project, videos uploaded through the API are **locked to private** (you can change visibility in YouTube Studio). Each upload costs ~1,600 of the default 10,000 daily quota units.

### Instagram (Reels)
1. Make your Instagram account **Professional** (Creator or Business).
2. [developers.facebook.com](https://developers.facebook.com/) → **Create app** → add the **Instagram** product → **API setup with Instagram login**.
3. Meta requires an **HTTPS** redirect URI. Run a tunnel (e.g. `cloudflared tunnel --url http://localhost:4317`) and set `UVE_PUBLIC_BASE_URL=https://<your-tunnel>` in `.env`. Register
   `https://<your-tunnel>/api/connections/instagram/callback` under **Business login settings → OAuth redirect URIs**.
4. **App roles → Instagram Testers** → add your account, then accept in Instagram (**Settings → Apps and websites**).
5. Put the **Instagram app ID / secret** in `INSTAGRAM_APP_ID` / `INSTAGRAM_APP_SECRET`, restart, **Connections → Connect Instagram**.
   Permissions requested: `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_insights`. Going public beyond testers requires Meta App Review.

### Claude (optional)
Set `ANTHROPIC_API_KEY` in `.env` for model-written hook titles and post copy (`UVE_CLAUDE_MODEL`, default `claude-opus-5-5`). Analysis numbers are always measured locally.

---

## Architecture

```
src/shared/      One project model for everything: types, timeline ops (immutable, undo-safe), captions,
                 audio envelopes, presets, preflight checks
src/shared/engine  breakdown (observations vs inferences) · recipe · first-cut engine (units, takes, reframing,
                 strategies, regeneration) · copy · Trend Lab statistics
src/remotion/    THE composition — rendered by @remotion/player for preview and @remotion/renderer for export
src/server/      Fastify API · job queue + SSE progress · media pipeline · render + loudness mastering ·
                 creative provider (Claude / heuristic) · publishing (vault, YouTube, Instagram) · Trend store
src/web/         React editor (Vite, Zustand): projects, brief, media, analyze, recipe, cuts, edit, export, publish,
                 library, Trend Lab, connections, storage
worker/          Python media worker: probe, proxies/filmstrips/waveforms, shots, faces (YuNet), OCR (RapidOCR),
                 audio analysis, Whisper transcription, voice enhancement, original SFX/music synthesis
data/            Your projects, media, analyses, renders, analytics, encrypted tokens (git-ignored)
```

Design decisions: the preview and the export run the **same React components** so typography, captions, reframing,
colour and audio envelopes match; heavy signal extraction is Python (OpenCV/Whisper/numpy), interpretation is
TypeScript so it's testable and clearly labelled; everything is local-first plain JSON.

## Privacy & data

All media, analyses, projects and tokens stay in `data/` on your machine. Tokens are encrypted with a key in
`data/secrets/master.key` (0600) or `UVE_SECRET_KEY`. **Storage & privacy** shows usage per file and offers per-file
deletion and a full wipe. References are analyzed for craft only — their footage, music and graphics are never placed
in your cuts. Platform links use official metadata endpoints; the app never downloads YouTube/Instagram videos.

## Licensing notes

- **Remotion** is free for individuals and companies of up to 3 people; larger companies need a [Remotion company license](https://www.remotion.dev/license).
- Inter / Inter Display / JetBrains Mono are bundled under the SIL Open Font License (`assets/fonts/LICENSES.txt`).
- YuNet face detector (`worker/models/`) — MIT, from OpenCV Zoo. Whisper models — MIT (downloaded at setup).
- Sample media: CC-BY, © Blender Foundation (see `samples/README.md`). The generated music beds and SFX are original and royalty-free.

## Honest limitations

- Speech-to-text defaults to Whisper `base.en` (fast on CPU, English). Set `UVE_WHISPER_MODEL=small.en` (or a multilingual model like `small`) for higher accuracy.
- Music likelihood, sound-effect hits and B-roll ideas are estimates and are labelled as such; song identification is not attempted.
- The heuristic creative engine is solid but plain — Claude writes noticeably better hooks and copy.
- Render speed depends on CPU (≈ 30 s clip renders in ~1–2 min on 4 cores).
- Platform safe zones are approximations of current app UI.
