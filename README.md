# MeetSignal

Production-grade WebRTC video-room platform monorepo built with **NestJS**, **React + Vite + Tailwind CSS**, **Prisma + Neon PostgreSQL**, and optional **Redis** (with single-instance in-memory fallback).

> **No Docker required:** All local development runs natively on Windows (PowerShell) with Node.js LTS and a free-tier **Neon** cloud PostgreSQL branch.

---

## Monorepo Structure

- `apps/api` — NestJS + TypeScript signaling & API service (`@meetsignal/api`)
- `apps/web` — React + Vite + TypeScript + Tailwind frontend (`@meetsignal/web`)
- `packages/shared` — Shared TypeScript types and helpers (`@meetsignal/shared`)
- `design-system/meetsignal` — Persisted UI/UX design system (`MASTER.md` + page overrides)

---

## Prerequisites (Windows PowerShell)

1. **Node.js 20 LTS** (`node -v` >= `20.0.0`, `npm -v` >= `10.0.0`):
   Download the Windows LTS installer from https://nodejs.org/
2. **Git for Windows**:
   Download from https://git-scm.com/download/win
3. **Neon PostgreSQL (Free Tier)**:
   - Create a project at https://console.neon.tech/
   - Keep `main` as your **production** branch and create a separate `dev` branch for **local development** (protecting live data).

---

## Fresh Clone Setup (Windows PowerShell)

### 1. Clone and install dependencies

```powershell
git clone https://github.com/Moazzam9/MeetSignal-WebRTC-Signaling-Server-.git
cd "MeetSignal-WebRTC-Signaling-Server-"
npm install
```

_(Note: `postinstall` automatically builds `@meetsignal/shared` and runs `prisma generate` for `@meetsignal/api`.)_

### 2. Configure environment files (never commit `.env`)

Copy the example files:

```powershell
Copy-Item apps/api/.env.example apps/api/.env
Copy-Item apps/web/.env.example apps/web/.env
```

Edit `apps/api/.env` and paste your **Neon `dev` branch** connection strings (with `?sslmode=require`):

- `DATABASE_URL`: Neon **pooled** connection string (used at runtime)
- `DIRECT_URL`: Neon **direct** (non-pooled) connection string (used by Prisma migrations)
- `REDIS_URL`: Leave empty locally to use the built-in in-memory fallback, or set an Upstash `rediss://` URL. _(Note: authoritative signaling room, peer session, lock/kick, and WS rate-limit state currently resides in process memory, so MeetSignal **must** run as a single API instance even when `REDIS_URL` is configured; see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).)_

### 3. Run initial migration and seed

```powershell
npm run migrate
npm run seed
```

### 4. Start API and Web dev servers

```powershell
npm run dev
```

- **Web UI:** http://localhost:5173
- **API Liveness (`GET /health`):** http://localhost:3001/health
- **API Readiness (`GET /ready`):** http://localhost:3001/ready

---

## Verifying `/ready` Behavior (DB Up vs. DB Down)

1. **With valid Neon `dev` branch credentials in `apps/api/.env`:**

   ```powershell
   Invoke-RestMethod http://localhost:3001/health
   Invoke-RestMethod http://localhost:3001/ready
   ```

   `/ready` returns HTTP `200` with `status: "ready"` and `checks.database.status: "up"`.

2. **With the database unreachable** (for example, temporarily pointing `DATABASE_URL` in a test shell to an unreachable port such as `postgresql://postgres:bad@127.0.0.1:5999/meetsignal`):
   - `GET /health` still returns HTTP `200` (`status: "ok"`).
   - `GET /ready` returns HTTP `503` (`status: "not_ready"`, `checks.database.status: "down"`).

---

## Workspace Scripts

| Command                               | Description                                                          |
| ------------------------------------- | -------------------------------------------------------------------- |
| `npm run dev`                         | Run `apps/api` and `apps/web` concurrently in watch mode             |
| `npm run build`                       | Build `@meetsignal/shared`, `@meetsignal/api`, and `@meetsignal/web` |
| `npm run lint`                        | Run ESLint across all workspaces                                     |
| `npm run format:check`                | Check formatting with Prettier                                       |
| `npm run typecheck`                   | Run strict TypeScript checks (`tsc --noEmit`) across all workspaces  |
| `npm test`                            | Run Vitest (`shared`, `web`) and Jest (`api`) test suites            |
| `npm run test:cov -w @meetsignal/api` | Run API Jest tests and enforce coverage thresholds                   |
| `npm run test:cov -w @meetsignal/web` | Run Web Vitest tests and enforce `@vitest/coverage-v8` thresholds    |
| `npm run test:e2e -w @meetsignal/web` | Run two-browser Playwright WebRTC & offline-reconnect E2E tests      |
| `npm run migrate`                     | Create/apply Prisma migrations in development (`prisma migrate dev`) |
| `npm run migrate:deploy`              | Apply committed Prisma migrations (`prisma migrate deploy`)          |
| `npm run seed`                        | Run idempotent Prisma database seed                                  |

---

## Media, Resilience & Diagnostics Features

- **Remote Track Teardown:** Handles remote `ended`, `mute`, `unmute`, and `removetrack` events to surface accurate fallback states (`Camera off / connection issue`).
- **TURN Relay Fallback & Candidate Visibility:** Displays active ICE candidate type (`host`, `srflx`, `relay`) per peer tile, surfaces unconfigured TURN notices, automatically switches to `iceTransportPolicy: 'relay'` on direct ICE failure when TURN is available, and offers a manual **Force Relay** control.
- **Adaptive Mesh Bitrate Control:** Hysteresis-protected `AdaptiveBitrateController` scales outbound video bitrate via `RTCRtpSender.setParameters()` (~1200 kbps 2 peers, ~500 kbps 3 peers, ~250 kbps 4 peers) and steps down/up cleanly under sustained packet loss or high RTT.
- **Call Diagnostics & Hot-Plug Devices:** Per-peer diagnostics drawer (RTT, packet loss, jitter, bitrate, resolution, candidate type, ICE/connection state) with downloadable JSON snapshot; `devicechange` hot-plug refresh, live `replaceTrack` mic/camera switching without renegotiation, and speaker (`setSinkId`) selection with unsupported-browser fallback.
- **Chat Convergence & Client Telemetry:** Live WebRTC DataChannel delivery combined with authorized, rate-limited bounded room chat history (`ROOM_CHAT_HISTORY_LIMIT = 50`) plus authenticated `POST /rtc/telemetry` reporting into Prometheus `meetsignal_client_webrtc_errors_total`.

---

## Room Governance, Waiting Room & Moderation Features

- **Waiting Room (server-authoritative admission):** Optional per room (`waitingRoomEnabled`). Non-host arrivals are held in a lobby where they cannot signal, chat, or observe peers; hosts and moderators `admit`/`deny` individually or `admit-all`, and waiting visitors get a clear status surface (`WaitingLobbyView`) plus a denial screen.
- **Moderator Role:** The host promotes/demotes participants via `set-role` (broadcast as `role-changed`). Moderators may admit, mute-request, and remove participants, but the server forbids closing the room, changing roles, changing permissions, or removing the host.
- **Participant Management:** `kick` removes **and blocks** a participant — registered users are blocked by `userId`, guests by invite `jti` (`room_blocks`), so they cannot rejoin under a new display name. Mute is a **request** (`mute-request`/`mute-response`) the participant must accept. Per-room permissions gate who may `chat` and `screen-share` (`EVERYONE` vs `STAFF`).
- **Persistent Room State:** Locked flag, waiting-room setting, chat/screen-share permissions, moderator roles (`room_members`), and the block list persist in PostgreSQL via migrations and survive restarts and empty-room sweeps.
- **Invite Links & Room Expiry:** Guest invites carry a signed `jti` with an expiry and an optional `maxUses` cap enforced server-side (`INVITE_EXHAUSTED`); rooms accept an optional TTL (`expiresInSeconds`). Expired rooms reject joins with `ROOM_CLOSED` and evict active peers/waiters through the shared `room-closed` eviction path.
