# AI YouTube Summarizer

> A self-hosted app that watches the YouTube channels I follow, summarizes new uploads with Gemini, emails me the summary, and keeps everything in a searchable web app.

[![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Python](https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![React](https://img.shields.io/badge/React-TypeScript-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
[![Google Gemini](https://img.shields.io/badge/Gemini-4285F4?logo=google&logoColor=white)](https://ai.google.dev/)

---

## Why I built this

I follow a lot of channels and don't have time to watch everything, so I wanted a short (or detailed, depending on the video) summary in my inbox whenever something new comes out. The first version did that, but it fetched every video back to back whenever a cron job told it to, and it ran into YouTube's rate limits pretty quickly.

So I rewrote it. **v2** (in [`youtube-summarizer-v2/`](youtube-summarizer-v2)) is the version I run now. The big change is that the app controls all of its own timing, so requests are spread out instead of arriving in bursts, and it backs off on its own when YouTube pushes back. It also stores every transcript and summary so I can go back and search them later instead of digging through old emails.

---

## Features

### **Channel Monitoring**
- Add channels from the web app
- Checks each channel's public RSS feed every 30 minutes to find new uploads (lightweight, no video data needed)
- Per-channel title filters (only include or exclude videos whose title contains certain words)
- Only processes uploads that come out *after* a channel is added, so adding a channel doesn't trigger a huge backfill
- Skips Shorts (< 60s by default, adjustable on the Settings page), live streams and anything over 5 hours, and retries upcoming premieres once they've aired

### **Paced Fetching**
- New videos aren't fetched right away. Each one is scheduled at a random time within the next ~30 minutes, so a channel dropping several videos at once doesn't turn into a burst of requests
- A single worker handles all YouTube requests one at a time, with a short gap between them
- Uses `yt-dlp` to grab metadata and captions, signed in with a separate Google account I use just for this

### **Rate Limits & Fallback**
- If YouTube starts rejecting requests (rate limits, sign-in prompts, etc.), the app pauses `yt-dlp` for a day instead of retrying over and over
- While it's paused, videos still get summarized: Gemini reads the video directly from its URL instead of from a downloaded transcript
- Repeat failures make the pause longer (1 day → 2 → 4 → 7) and it resets after the first successful fetch. The state is stored in the database, so it survives restarts
- I can also start a manual cooldown (up to 30 days) from the web app

### **AI Summaries**
- Three detail levels: **Overview**, **Thorough** (the default) and **Expert**
- Long transcripts (and long videos in the direct-from-URL mode) are split into chunks, summarized separately, then combined
- Goes through a chain of Gemini models, tracking each one's daily request limit, and moves to the next model before hitting a limit
- Summaries support Markdown tables and LaTeX math

### **Email Alerts**
- Each summary is emailed to me through Gmail (OAuth2), rendered from Markdown to HTML
- Every email has an "Open in app" link to the full summary, transcript and quiz
- I also get an email when something fails, so problems don't go unnoticed

### **Web App**
- **Library:** search across titles, channels, summaries and transcripts at once, with matching words highlighted. It supports `"exact phrases"`, `-excluded` words, `python OR rust` and `prefix*`, plus filters for channel, date, length, detail level and quiz, and several sort options
- **Video page:** the summary, the full transcript (with search matches highlighted and jump-to-match) and a link to the video
- **Quizzes:** generate a multiple-choice quiz on any video to test what I actually remember
- **Summarize now:** paste any YouTube URL and it jumps to the front of the queue
- **Status menu:** in the header on every page, it shows what's queued, what's coming up next and whether fetching is paused, with options to scan channels now, remove queued videos or pause fetching
- **System page:** health checks, Gemini usage for the day, the job queue, an event log, a per-video trace of everything that happened to it, and a one-click fix for stuck jobs
- Failed videos show up under "Needs attention", where I can retry or dismiss them

### **Browser Extension**
- [`extension/`](extension) is a Chrome extension for v2: right-click any video link or thumbnail to summarize it, or use the toolbar popup on a video page (it's greyed out on other sites)
- Both show which model will be used and let me pick a different one, plus the summary depth. It can also add a channel and manage channels and filters
- Setup: `chrome://extensions` → Developer mode → **Load unpacked** → pick `extension/`. In its settings, enter the server's Tailscale address (e.g. `http://mini-pc.your-tailnet.ts.net:8000`) and `API_AUTH_TOKEN` (not needed with `AUTH_DISABLED=true`)

---

## Deployment / Usage

>I have this deployed on a mini PC at home running Debian, using Docker. A Cloudflare tunnel exposes it securely to the internet without any port forwarding on my local network. Since this is just for me (low traffic), this setup works nicely.

- **No external scheduler needed anymore.** v1 relied on [a separate service](https://github.com/apalecz2/home-server-scheduler) hitting `/poll` every half hour. v2 runs its own scheduler inside the app.
- **Deploys are automatic.** Pushing to `main` runs a GitHub Actions workflow ([`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)) that joins my Tailscale network, SSHes into the mini PC, pulls the latest code and rebuilds the container.
- **yt-dlp stays current.** It's installed in its own Docker layer that gets refreshed on every deploy, since YouTube breaks it pretty often and fixes come out every few weeks.

---

## How It Works

```
                    ┌───────────────────────────┐
  every 30 min ───► │  Discovery (RSS feeds)    │  lightweight check for uploads
                    └────────────┬──────────────┘
                                 │ new video → job scheduled at a random time
                                 ▼
                    ┌───────────────────────────┐
                    │  Job queue (SQLite)       │ ◄── "Summarize now" (jumps the queue)
                    └────────────┬──────────────┘
                                 │ one at a time, random gaps
                                 ▼
                    ┌───────────────────────────┐
                    │  Worker                   │
                    │   ├─ gate: paused?  ──────┼──► yes: Gemini reads the video URL
                    │   ├─ yt-dlp metadata      │
                    │   ├─ transcript download  │
                    │   └─ Gemini summary       │
                    └────────────┬──────────────┘
                                 │
                 ┌───────────────┼────────────────┐
                 ▼               ▼                ▼
          SQLite (+ FTS5)    Gmail email     React web app
          transcripts,       with summary    (Library, quizzes,
          summaries          + app link      System page)
```

Everything that touches YouTube goes through the single worker and the "gate" that tracks failures. That's what keeps the pacing and backoff consistent. [`ARCHITECTURE.md`](youtube-summarizer-v2/ARCHITECTURE.md) goes into more detail.

---

## Tech Stack

| Category | Technology |
|----------|-----------|
| **Backend** | FastAPI, Uvicorn, APScheduler |
| **Language** | Python 3.11, TypeScript |
| **Frontend** | React, React Router, Vite |
| **AI** | Google Gemini (model fallback chain) |
| **Database** | SQLite (WAL mode) with FTS5 full-text search |
| **YouTube** | `yt-dlp` (metadata + subtitles), RSS feeds (discovery) |
| **Email** | Gmail OAuth2 (SMTP) |
| **Deployment** | Docker, Docker Compose, GitHub Actions, Tailscale, Cloudflare Tunnel |

---

## Quick Start

### Prerequisites

- Docker & Docker Compose (or Python 3.11+ and Node 20.19+ to run it without Docker)
- A Google Gemini API key
- Gmail OAuth2 credentials (Client ID, Secret, Refresh Token). See [`docs/OAuth.md`](docs/OAuth.md)
- A separate Google account to export YouTube cookies from (I wouldn't use your main one)

### Docker (what I use)

1. **Create the env file:**
   ```bash
   cd youtube-summarizer-v2/backend
   cp .env.example .env
   ```
   Then fill it in (see below).

2. **Add the cookies:** log into YouTube with that account, export the cookies in Netscape format (e.g. with the "Get cookies.txt" extension) and save them as `backend/data/cookies.txt`.

3. **Build and run:**
   ```bash
   cd youtube-summarizer-v2
   docker compose up -d --build
   ```
   The web app and API are both served at `http://localhost:8000`.

4. **View logs:**
   ```bash
   docker logs -f youtube-summarizer-v2
   ```

### Required `.env` values

| Variable | What it's for |
|----------|---------------|
| `APP_PASSWORD_SHA256` | SHA-256 hash of the web app password |
| `SESSION_SECRET` | Any long random string (signs the login cookie) |
| `API_AUTH_TOKEN` | Random string scripts send as `X-API-Key` |
| `AUTH_DISABLED` | *(optional)* `true` turns off the login. Only for private-network access (e.g. Tailscale), never with a public tunnel |
| `GEMINI_API_KEY` | Google Gemini API key |
| `EMAIL_USERNAME`, `EMAIL_SENDTO` | Gmail account to send from, and where to send summaries |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | Gmail OAuth2 credentials |
| `YTDLP_COOKIES_FILE` | Path to the exported cookies (default `data/cookies.txt`) |
| `APP_BASE_URL` | *(optional)* Public URL of the app, used for the "Open in app" link in emails. Leave blank to omit the link |

To generate the password hash:
```bash
python -c "import hashlib;print(hashlib.sha256(b'YOUR_PASSWORD').hexdigest())"
```

Everything else (poll interval, fetch spread, delay between requests, pause schedule, Gemini model chain, proxy settings, etc.) has sensible defaults. It's documented in [`.env.example`](youtube-summarizer-v2/backend/.env.example), with [`config.py`](youtube-summarizer-v2/backend/app/config.py) as the full list.

### Local Development

Backend:
```bash
cd youtube-summarizer-v2/backend
python -m venv venv
source venv/bin/activate          # On Windows: venv\Scripts\activate
pip install -r requirements.txt
pip install -U yt-dlp             # not in requirements on purpose, always want the latest
uvicorn app.main:app --reload     # http://localhost:8000
```

Frontend (in a second terminal):
```bash
cd youtube-summarizer-v2/frontend
npm install
npm run dev                       # http://localhost:5173
```

Vite proxies `/api` to the backend, so logging in works the same as in production.

---

## API

Everything is under `/api` and requires either the web login (session cookie) or an `X-API-Key` header. `GET /health` is open.

| Area | Endpoints |
|------|-----------|
| **Channels & filters** | `GET/POST /api/channels`, `DELETE /api/channels/{id}`, `GET/POST /api/channels/{id}/filters`, `DELETE /api/channels/filters/{filter_id}` |
| **Summarize & poll** | `POST /api/summarize` (form: `url`, optional `detail` 1–3), `POST /api/poll` (check channels now) |
| **Browse & search** | `GET /api/library` (search + filters + sorting), `GET /api/library/facets`, `GET /api/videos`, `GET /api/videos/{id}`, `GET /api/summaries`, `GET /api/transcripts/{id}` |
| **Quizzes** | `GET/POST /api/videos/{id}/quiz` |
| **Status & control** | `GET /api/status`, `POST/DELETE /api/cooldown`, `DELETE /api/queue/{video_id}`, retry/dismiss failed videos |
| **Diagnostics** | `GET /api/diagnostics`, `GET /api/events`, `GET /api/jobs`, `GET /api/videos/{id}/trace`, `POST /api/diagnostics/fix-stuck` |
| **Auth** | `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` |

Example: summarize a video:
```bash
curl -X POST http://localhost:8000/api/summarize \
  -H "X-API-Key: your-token" \
  -F "url=https://www.youtube.com/watch?v=VIDEO_ID" \
  -F "detail=2"
```

---

## Repo Layout

```
├── youtube-summarizer-v2/     ← the current version (this is what I run)
│   ├── backend/               FastAPI app: API, scheduler, worker, SQLite
│   ├── frontend/              React + TypeScript web app
│   ├── ARCHITECTURE.md        design notes
│   ├── Dockerfile             builds the frontend, then the Python image that serves both
│   └── docker-compose.yml
├── youtube-summary-service/   v1, kept for reference
├── extension/                 Chrome extension (right-click / toolbar summarize)
├── client/                    old static HTML test client from v1
├── docs/                      Gmail OAuth setup notes
└── Version2.md                the original feature list I wrote for v2
```

---

## What's Next

Two features from my original v2 list aren't built yet, but the app is set up for them:
- **Channel deep dive:** an agent that goes through a channel's back catalog and writes up a condensed overview
- **Topic research:** ask a question and have it find, summarize and combine relevant videos

Both would run as new job types through the same queue and gate, so they'd get the pacing and backoff for free.

---

## Notes

- This is meant for **personal, low-volume use**: a handful of channels for one person, not something to scale up.
- I use a **separate Google account** for the cookies so my main account is never involved in automated requests.
