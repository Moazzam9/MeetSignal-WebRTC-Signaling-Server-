# MeetSignal

**Live App:** [https://meetsignal-webrtc-signaling-server.onrender.com](https://meetsignal-webrtc-signaling-server.onrender.com)

![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?style=flat-square&logo=typescript&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-E0234E?style=flat-square&logo=nestjs&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?style=flat-square&logo=react&logoColor=61DAFB)
![WebRTC](https://img.shields.io/badge/WebRTC-333333?style=flat-square&logo=webrtc&logoColor=white)
![Socket.IO](https://img.shields.io/badge/Socket.IO-010101?style=flat-square&logo=socketdotio&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-3982CE?style=flat-square&logo=Prisma&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-316192?style=flat-square&logo=postgresql&logoColor=white)

MeetSignal is a production-grade, full-mesh WebRTC video-room platform. It pairs a **NestJS + TypeScript** signaling service (REST + Socket.IO) with a **React + Vite + Tailwind CSS** frontend and **Prisma + Neon PostgreSQL** persistence — deployed as a single same-origin service on Render with P2P media relayed only for signaling; audio, video, screen share, and chat never pass through the server.

> **No Docker required.** Local development runs natively on Windows, macOS, or Linux with Node.js LTS and a free-tier [Neon](https://neon.tech) PostgreSQL database.

### 🛠️ Tech Stack

- **Frontend:** React, Vite, Tailwind CSS, WebRTC, MediaPipe, Web Speech API
- **Backend:** NestJS, Socket.IO, Prisma ORM
- **Database:** PostgreSQL (Neon Serverless)
- **Deployment:** Render (Single-instance native Node.js), Metered.ca (TURN Relay)

---

## Screenshots

Captured from the current UI at four viewports (375px mobile, 768px tablet, 1024px, 1440px desktop). Sources live in `docs/screenshots/`.

### Landing & authentication

| Page               | 375px (mobile)                                              | 768px (tablet)                                              | 1024px                                                        | 1440px (desktop)                                              |
| ------------------ | ----------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------- |
| Lobby (signed out) | ![lobby 375](docs/screenshots/stage-6/lobby-anon-375px.png) | ![lobby 768](docs/screenshots/stage-6/lobby-anon-768px.png) | ![lobby 1024](docs/screenshots/stage-6/lobby-anon-1024px.png) | ![lobby 1440](docs/screenshots/stage-6/lobby-anon-1440px.png) |
| Login + demo card  | ![login 375](docs/screenshots/stage-6/login-demo-375px.png) | ![login 768](docs/screenshots/stage-6/login-demo-768px.png) | ![login 1024](docs/screenshots/stage-6/login-demo-1024px.png) | ![login 1440](docs/screenshots/stage-6/login-demo-1440px.png) |

### In-call experience

| View                    | Screenshots                                                                                                                                                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active call (grid view) | ![incall 375](docs/screenshots/stage-5e/incall-375px.png) ![incall 768](docs/screenshots/stage-5e/incall-768px.png) ![incall 1024](docs/screenshots/stage-5e/incall-1024px.png) ![incall 1440](docs/screenshots/stage-5e/incall-1440px.png) |
| Waiting room — guest    | ![waiting guest 1440](docs/screenshots/stage-5e/waiting-room-guest-1440px.png) (+ 375/768/1024 variants in the same folder)                                                                                                                 |
| Waiting room — host     | ![waiting host 1440](docs/screenshots/stage-5e/waiting-room-host-panel-1440px.png) (+ 375/768/1024 variants in the same folder)                                                                                                             |
| Solo preview            | ![preview 1440](docs/screenshots/stage-6/preview-1440px.png) (+ 375/768/1024 variants in the same folder)                                                                                                                                   |

> **Recapturing screenshots:** `cd apps/web && MEETSIGNAL_SCREENSHOT_DIR=<output-dir> npx playwright test e2e/demo.spec.ts e2e/call.spec.ts` regenerates the login/lobby/preview set and the in-call/waiting-room set (requires the API + web servers reachable, see [Local Setup](#local-setup)).

---

## Feature List

Only features that are implemented and covered by tests or manual verification are listed.

### Core calling

- **WebRTC mesh video calls** — up to 4 participants per room (`MAX_ROOM_PARTICIPANTS = 4`), Perfect Negotiation with deterministic polite/impolite roles, serialized per-peer signaling chains, pre-session signaling queue, and pre-remote-description ICE buffering.
- **STUN + TURN** — Google STUN by default; ephemeral HMAC TURN credentials (`TURN_SECRET`) **or** static username/credential (`TURN_USERNAME`/`TURN_CREDENTIAL`, e.g. Metered.ca) issued by `GET /rtc/ice-servers`; per-peer candidate-type badges (`host`/`srflx`/`relay`), automatic relay fallback on ICE failure, and a manual **Force Relay** toggle.
- **Adaptive bitrate** — hysteresis-protected `AdaptiveBitrateController` scales outbound video via `RTCRtpSender.setParameters()` based on peer count, RTT, and packet loss.
- **Screen share** — `getDisplayMedia` + `replaceTrack` (no renegotiation), auto-reverts to camera on `ended`, promoted to primary tile in Speaker view.
- **Mute/camera toggles** — synced to all peers via `mute-state` signaling; host can send a **mute request** the participant must accept.
- **Grid & Speaker layouts** — toggle in the call footer; Speaker view promotes the screen sharer, else the active speaker (highest `audioLevel` from `getStats()` with hysteresis), into a large primary tile with a thumbnail strip. Responsive: thumbnails scroll horizontally on mobile, dock as a side column on desktop.
- **Picture-in-Picture** — per-tile PiP button using `requestPictureInPicture()` where supported.
- **Connection health bars** — per-remote-peer signal bars driven by the 2.5s `getStats()` quality poll (tier: excellent/good/fair/poor) with RTT tooltip.
- **Auto-reconnect overlay** — full-screen "Connection lost — Reconnecting…" while Socket.IO reconnects; resume via Connection State Recovery or fresh rejoin + ICE restart.
- **Raise hand** — `raise-hand` signaling event broadcast to the room, notification sound, "Hand raised" badge on the tile and in the participants list.
- **Live captions (CC)** — Web Speech API (`SpeechRecognition`/`webkitSpeechRecognition`, continuous + interim results) with a floating transcript overlay; toggled from the footer, auto-starts when unmuted. _Note: browser speech recognition may route audio through the browser vendor's service._
- **Virtual background blur** — MediaPipe Selfie Segmentation (`@mediapipe/selfie_segmentation`, self-hosted wasm/model assets under `/mediapipe/`) composited onto a canvas; `replaceTrack` swaps the camera track with the processed stream. Toggle in Device Check (pre-join) and the call footer.
- **P2P file sharing** — drag-and-drop or attach files (≤ 5 MB) chunked over the `meetsignal-chat` DataChannel; recipients download via object-URL blobs in the chat timeline.
- **In-call chat** — ordered `RTCDataChannel` text chat plus authorized server-side room history (`ROOM_CHAT_HISTORY_LIMIT = 50`) for late joiners.
- **Device management** — mic/camera/speaker selection, `devicechange` hot-plug refresh, live `replaceTrack` switching without renegotiation, mic level meter, graceful permission-denied/receive-only fallback.
- **Call diagnostics** — per-peer RTT, packet loss, jitter, bitrate, resolution, candidate type, ICE/connection state, downloadable JSON snapshot.

### Rooms & governance

- **Accounts** — Argon2id password hashing, JWT access tokens + rotating refresh-token families with reuse detection (`httpOnly` cookies).
- **Guest invites** — signed HMAC/JWT invite links (`jti`, optional `maxUses` cap, expiry) letting guests join without an account.
- **Waiting room** — server-authoritative admission: non-host arrivals wait in a lobby, host/moderator admit/deny individually or admit-all; denial screen for rejected guests.
- **Roles** — `HOST` / `MODERATOR` / `PARTICIPANT`; moderators can admit, mute-request, and kick (cannot close rooms, change roles/permissions, or remove the host).
- **Moderation** — kick (blocks rejoin by `userId` or invite `jti`, never by display name), room lock, per-room chat/screen-share permissions.
- **Room expiry & caps** — optional room TTL, visitor-room caps (`MAX_ROOMS_PER_USER`, `MAX_TOTAL_VISITOR_ROOMS`, `VISITOR_ROOM_TTL_SECONDS`), rate limits on auth and room creation.
- **Meeting history & audit logs** — `MeetingHistory` row per closed room (duration) and append-only `AuditLog` entries for kicks, admits/denies, role changes, lock, permission changes, and room close; host-only `GET /rooms/history` and `GET /rooms/:slug/audit-logs`, surfaced in the Lobby "Past Meetings" panel with an audit-log modal.

### Platform

- **Demo mode** — `DEMO_MODE=true` + `npm run seed` provisions demo accounts (`demo-host@` / `demo-moderator@` / `demo-guest@meetsignal.dev`, local-only default passwords) and seeded rooms; one-click sign-in on the login page; solo **Preview** page exercises the real call UI alone. Production refuses default demo passwords.
- **Observability** — Pino JSON logging with correlation IDs and secret redaction; `GET /health` (liveness), `GET /ready` (DB/Redis readiness, 503 on failure), Prometheus `GET /metrics` (bearer-protected in production via `METRICS_TOKEN`), custom signaling latency histograms.
- **Security** — Helmet CSP tuned for the SPA + Socket.IO + MediaPipe WASM, CORS allowlist, `32kb` HTTP / `64KB` WS payload limits, Zod-validated versioned (`v: 1`) signaling schemas, global + per-socket rate limiting, Argon2id hashing.
- **Responsive UI** — mobile hamburger nav, stacked layouts at 375px, theme tokens in `design-system/meetsignal` + `apps/web/src/styles/tokens.css`.

---

## Architecture

```mermaid
flowchart LR
    subgraph Browser["Browser (apps/web — React + Vite)"]
        UI["CallRoomView / Lobby / Auth"]
        Mesh["WebRtcMeshManager<br/>(Perfect Negotiation, replaceTrack,<br/>DataChannel, getStats)"]
        Sig["SignalingClient<br/>(Socket.IO client)"]
        UI --- Mesh
        UI --- Sig
    end

    subgraph Render["Render — single API instance (apps/api — NestJS)"]
        HTTP["REST controllers<br/>/auth /rooms /rtc /health /ready /metrics"]
        GW["SignalingGateway<br/>+ SignalingService (v:1 Zod schemas,<br/>waiting room, roles, audit log)"]
        Static["ServeStaticModule<br/>serves apps/web/dist (SPA)"]
        HTTP --- GW
        Static --- HTTP
    end

    subgraph Data["Neon PostgreSQL (Prisma)"]
        PG[("users, refresh_tokens,<br/>rooms, room_members,<br/>room_invites, room_blocks,<br/>meeting_history, audit_logs")]
    end

    subgraph Media["WebRTC media plane (P2P — no server media)"]
        STUN["STUN (Google)"]
        TURN["TURN relay<br/>(HMAC ephemeral or static creds<br/>via GET /rtc/ice-servers)"]
    end

    Sig <-->|"Socket.IO (WSS, same origin)"| GW
    UI <-->|"REST + static assets (HTTPS, same origin)"| HTTP
    GW <-->|"Prisma"| PG
    Mesh <-->|"RTP/DTLS/SCTP<br/>audio · video · screen · DataChannel"| Mesh2(("Remote peers"))
    Mesh -.->|"ICE candidates"| STUN
    Mesh -.->|"relay candidates"| TURN
```

**Key decisions** (see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for full ADRs):

- **Full mesh, not SFU** — rooms cap at 4 participants; an SFU adds a media server cost/complexity the product doesn't need yet.
- **Socket.IO for signaling** — rooms/namespaces, automatic reconnect with Connection State Recovery, and `@socket.io/redis-adapter` ready for multi-instance.
- **Single instance** — authoritative room/peer/kick/lock/rate-limit state lives in process memory; the API must run `replicas = 1` until Redis-backed shared state lands.
- **Same-origin deployment** — the API serves the built SPA via `ServeStaticModule`, so CSP, cookies, and Socket.IO all stay first-party.

---

## Local Setup

### Prerequisites (all OSes)

1. **Node.js ≥ 20 LTS** and **npm ≥ 10** — https://nodejs.org/ (`node -v`, `npm -v` to verify)
2. **Git** — https://git-scm.com/
3. **Neon PostgreSQL** (free tier) — create a project at https://console.neon.tech/. Use the `main` branch for production and create a separate `dev` branch for local development.

### 1. Clone and install

```bash
git clone https://github.com/Moazzam9/MeetSignal-WebRTC-Signaling-Server-.git
cd MeetSignal-WebRTC-Signaling-Server-
npm install
```

`postinstall` builds `@meetsignal/shared` and runs `prisma generate` automatically.

### 2. Configure environment files

```bash
# macOS / Linux
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env

# Windows (PowerShell)
Copy-Item apps/api/.env.example apps/api/.env
Copy-Item apps/web/.env.example apps/web/.env
```

Edit `apps/api/.env`:

- `DATABASE_URL` — Neon **pooled** connection string (`...-pooler.<region>.aws.neon.tech/...?sslmode=require`)
- `DIRECT_URL` — Neon **direct** (non-pooled) connection string for migrations
- `JWT_ACCESS_SECRET`, `INVITE_SIGNING_SECRET` — generate strong random values ≥ 32 chars
- `REDIS_URL` — leave empty for the built-in in-memory fallback
- `DEMO_MODE=true` — enables the demo accounts/one-click sign-in (local only)
- `TURN_URLS` + either `TURN_SECRET` (HMAC) or `TURN_USERNAME`/`TURN_CREDENTIAL` (static, e.g. Metered.ca) — optional but recommended for restrictive NATs

Edit `apps/web/.env`: `VITE_API_URL=http://localhost:3001` (already the default).

### 3. Migrate and seed

```bash
npm run migrate   # prisma migrate dev — applies pending migrations
npm run seed      # idempotent: demo users + demo rooms (dev only)
```

### 4. Run

```bash
npm run dev
```

- **Web UI:** http://localhost:5173
- **API health:** http://localhost:3001/health
- **API readiness:** http://localhost:3001/ready

> Windows note: if port 5173 is taken, stop the other dev server first — Vite is started with `--strictPort` semantics via the workspace script.

---

## Environment Variables

### `apps/api/.env`

| Variable                                                                 | Purpose                                                               | Example / default                                                                |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `NODE_ENV`                                                               | `development` / `test` / `production`                                 | `development`                                                                    |
| `PORT`                                                                   | API listen port                                                       | `3001`                                                                           |
| `LOG_LEVEL`                                                              | Pino log level                                                        | `debug`                                                                          |
| `CORS_ORIGIN`                                                            | Allowed frontend origin(s)                                            | `http://localhost:5173`                                                          |
| `DATABASE_URL`                                                           | Neon pooled Postgres URL (runtime)                                    | `postgresql://user:pass@host-pooler.region.aws.neon.tech/neondb?sslmode=require` |
| `DIRECT_URL`                                                             | Neon direct Postgres URL (migrations)                                 | `postgresql://user:pass@host.region.aws.neon.tech/neondb?sslmode=require`        |
| `REDIS_URL`                                                              | Optional Redis/Upstash URL; empty = in-memory                         | `rediss://default:pass@host.upstash.io:6379`                                     |
| `READINESS_TIMEOUT_MS`                                                   | `/ready` DB check timeout (250–15000)                                 | `5000`                                                                           |
| `JWT_ACCESS_SECRET`                                                      | Access-token signing secret (≥32 chars)                               | random hex                                                                       |
| `JWT_ACCESS_TTL_SECONDS`                                                 | Access-token lifetime                                                 | `900`                                                                            |
| `REFRESH_TOKEN_TTL_DAYS`                                                 | Refresh-token lifetime                                                | `7`                                                                              |
| `INVITE_SIGNING_SECRET`                                                  | Guest-invite HMAC secret (≥32 chars)                                  | random hex                                                                       |
| `COOKIE_SECURE`                                                          | `true` when serving over HTTPS                                        | `false` (dev) / `true` (prod)                                                    |
| `THROTTLE_TTL_MS` / `THROTTLE_LIMIT`                                     | Global HTTP rate limit                                                | `60000` / `60`                                                                   |
| `SIGNALING_*`                                                            | WS grace/session/cleanup/rate-limit tuning                            | see `.env.example`                                                               |
| `STUN_URLS`                                                              | Comma-separated STUN URLs                                             | `stun:stun.l.google.com:19302`                                                   |
| `TURN_URLS`                                                              | Comma-separated TURN/TURNS URLs                                       | `turn:host:3478?transport=udp,turns:host:5349?transport=tcp`                     |
| `TURN_SECRET`                                                            | HMAC shared secret (coturn REST / Option A)                           | random secret — **mutually exclusive with static creds**                         |
| `TURN_USERNAME` / `TURN_CREDENTIAL`                                      | Static TURN credentials (Option B, e.g. Metered)                      | from provider dashboard                                                          |
| `TURN_TTL_SECONDS`                                                       | HMAC credential TTL (Option A only)                                   | `600`                                                                            |
| `METRICS_TOKEN`                                                          | Bearer token required for `/metrics`                                  | random secret — **required in production**                                       |
| `DEMO_MODE`                                                              | Enables demo UI/accounts                                              | `false` (prod) / `true` (demo)                                                   |
| `DEMO_HOST_PASSWORD` / `DEMO_MODERATOR_PASSWORD` / `DEMO_GUEST_PASSWORD` | Demo account passwords (local defaults; non-default required in prod) | `Demo-Host-2026` etc.                                                            |
| `MAX_ROOMS_PER_USER`                                                     | Per-user room cap                                                     | `10`                                                                             |
| `MAX_TOTAL_VISITOR_ROOMS`                                                | Instance-wide visitor room cap                                        | `100`                                                                            |
| `VISITOR_ROOM_TTL_SECONDS`                                               | Visitor room lifetime                                                 | `7200`                                                                           |
| `ROOM_CREATE_RATE_LIMIT_PER_MINUTE`                                      | Per-user room-create rate limit                                       | `30`                                                                             |

### `apps/web/.env`

| Variable       | Purpose                                  | Example                                                             |
| -------------- | ---------------------------------------- | ------------------------------------------------------------------- |
| `VITE_API_URL` | API base URL — inlined at **build time** | `http://localhost:3001` (dev) / `https://<app>.onrender.com` (prod) |

---

## Testing & Design

### Test suites

```bash
npm test                                  # shared (Vitest) + api (Jest) + web (Vitest)
npm run test:cov -w @meetsignal/api        # API coverage (enforced thresholds)
npm run test:cov -w @meetsignal/web        # Web coverage (enforced thresholds)
npm run test:e2e -w @meetsignal/web        # Playwright: two-browser call, waiting room, demo mode
npm run lint && npm run typecheck && npm run format:check && npm run build
```

CI (`.github/workflows/ci.yml`) runs `npm ci` → `npm audit --omit=dev --audit-level=high` → format → lint → typecheck → build → `migrate:deploy` → `seed` → coverage-gated tests on every push/PR to `main`.

### Design system

- **`design-system/meetsignal/MASTER.md`** — the persisted UI/UX source of truth (page-level overrides alongside it).
- **`apps/web/src/styles/tokens.css`** — CSS custom properties for color, spacing, radius, and typography consumed by Tailwind utilities (`bg-card`, `text-foreground`, `border-border`, `accent`, etc.).
- Components follow a consistent pattern: Phosphor icons, `min-h-[44px]` touch targets, `aria-pressed`/`aria-label` on icon buttons, and responsive `sm:`/`md:`/`lg:` breakpoints with mobile-first stacking.

---

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — component topology, ADRs, schema notes, deferred work
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — Render + Neon + Metered.ca deployment runbook
- [docs/MAINTENANCE.md](docs/MAINTENANCE.md) — secrets rotation, backups, monitoring, reseed
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) — known failure modes and fixes
- [docs/PROTOCOL.md](docs/PROTOCOL.md) — v1 signaling protocol reference
- [docs/INTERVIEW_NOTES.md](docs/INTERVIEW_NOTES.md) — design decisions and trade-offs
- [docs/AUDIT_REPORT.md](docs/AUDIT_REPORT.md) — production-readiness audit
- [docs/RESUME_CLAIMS.md](docs/RESUME_CLAIMS.md) — resume-claim evidence mapping
