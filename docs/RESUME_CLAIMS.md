# Resume Claims — Evidence Mapping

Each claim is rated **SUPPORTED** / **PARTLY SUPPORTED** / **NOT SUPPORTED** with concrete repo evidence. Verified against the code and live deployment on 2026-12-08.

---

## Claim 1

> "Built a NestJS and TypeScript signaling service using WebSockets to establish WebRTC peer sessions and manage rooms."

**Verdict: SUPPORTED**

- `apps/api` — NestJS 11 + TypeScript service exposing REST (`/auth`, `/rooms`, `/rtc/ice-servers`, `/health`, `/ready`, `/metrics`) and a Socket.IO gateway (`apps/api/src/signaling/signaling.gateway.ts`) that relays versioned (`v: 1`) SDP offer/answer and ICE candidates between peers.
- `apps/api/src/signaling/signaling.service.ts` — authoritative room/peer session state machine (`connecting → connected → reconnecting → closed`), 4-participant cap, kick/lock/waiting-room/moderator logic, and server-stamped `fromPeerId`.
- `apps/api/src/rooms/` — room CRUD, passcode rooms, signed guest invites, close lifecycle.
- `packages/shared/src/signaling.ts` — shared protocol types/schemas consumed by both sides.
- Media itself is P2P WebRTC (`apps/web/src/rtc/webrtc-mesh.ts` — Perfect Negotiation, trickle ICE, `RTCPeerConnection` per peer); the service only signals, which is the correct architecture for this claim.
- Evidence it works: `apps/api/src/test/stage5-hardening.integration.spec.ts`, `apps/web/e2e/call.spec.ts` (real two-browser call in Playwright), and live `/health` + `/ready` 200 responses on the deployed service.

## Claim 2

> "Implemented JWT authentication, session lifecycle handling, and connection recovery for reliable real-time communication."

**Verdict: SUPPORTED** (one caveat noted)

- **JWT auth:** `apps/api/src/auth/` — `@nestjs/jwt` access tokens (15 min TTL) + opaque rotating refresh tokens stored SHA-256-hashed in Postgres with token-family reuse detection; `httpOnly` cookie transport; Argon2id password hashing (`@node-rs/argon2`). WS handshake accepts JWT or signed guest invite.
- **Session lifecycle:** `PeerSessionMachine` + `SIGNALING_SESSION_TTL_MS` sweeper, `peer-joined`/`peer-left`/`timeout` reasons, duplicate-session eviction, empty-room cleanup — all covered by `signaling.service.spec.ts` and `stage5-hardening.integration.spec.ts`.
- **Connection recovery:** Socket.IO Connection State Recovery (`SIGNALING_RECONNECT_GRACE_MS`), client-side `resumeAfterReconnect` (peer resync + ICE restart), `iceconnectionstatechange` failed/disconnected handling with debounce, and the auto-reconnect overlay in `CallRoomView`. Playwright `call.spec.ts` test 2 verifies offline-mid-call recovery end-to-end.
- **Caveat for honesty:** large-scale chaos testing (sustained packet loss, multi-minute outages) is not automated; ICE-restart under real-world network failure is partially verified. Don't claim "carrier-grade" reliability — claim "implemented and tested recovery paths."

## Claim 3

> "Deployed a Node.js monorepo natively to Render with a Neon PostgreSQL database, configuring CI/CD via GitHub Actions and custom Content Security Policies."

**Verdict: SUPPORTED**

- **Native Render deploy (no Docker):** no `Dockerfile` exists in the repo; the Render web service runs `npm ci --include=dev && npm run build` → `npm run start -w @meetsignal/api`. Live verification 2026-12-08: `GET /health` → `200`, `GET /` serves the SPA, `GET /login` returns `index.html` (SPA fallback via `ServeStaticModule`).
- **Neon PostgreSQL:** Prisma schema + migrations in `apps/api/prisma/`; pooled `DATABASE_URL` + direct `DIRECT_URL` split documented; `/ready` reports `checks.database.status: "up"` live.
- **CI/CD:** `.github/workflows/ci.yml` — Postgres 16 service, `npm audit --omit=dev --audit-level=high`, format/lint/typecheck/build gates, `migrate:deploy` + `seed`, coverage-thresholded Jest/Vitest on every push to `main`.
- **Custom CSP:** `apps/api/src/app.setup.ts` Helmet config — `default-src 'self'`, `connect-src 'self' wss: ws:'`, `wasm-unsafe-eval'` for MediaPipe, `worker-src blob:`, Google Fonts allowances; verified live in response headers.
- **Extras beyond the claim:** Metered.ca TURN integration (static creds), Prometheus `/metrics` (401 without bearer in prod — verified live), GitHub repo public at the URL above.

---

## Suggested resume wording (all verified)

- "Built a NestJS + TypeScript WebRTC signaling service (Socket.IO) managing authenticated rooms, guest invites, waiting-room admission, and moderation, with a React/Vite frontend and Prisma/Neon persistence."
- "Implemented JWT auth with rotating refresh-token families, session lifecycle management, and automatic reconnect/ICE-restart recovery for resilient real-time calls."
- "Deployed a Node.js monorepo natively on Render backed by Neon PostgreSQL, with GitHub Actions CI (audit, coverage-gated tests, Prisma migrations) and a custom Helmet CSP serving the SPA same-origin."
