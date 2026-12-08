# MeetSignal Stage 5B / 5C Production-Readiness Audit Report

**Initial Audit Date:** 2026-12-06 (Commit `bd236c5`)  
**Stage 5C Remediation Commit Head:** `a94c16f` (`main`)  
**Scope:** Architecture, WebRTC signaling, security, frontend client, observability, and load-smoke audit of MeetSignal (`apps/api`, `apps/web`, `packages/shared`), updated after Stage 5C remediation commits (`cd24e01`..`a94c16f`).

---

## 1. Executive Verdict & Readiness Score

- **Updated Readiness Score (Post-Stage 5C):** **8.4 / 10** _(Baseline Stage 5B score was **6.8 / 10**)_ — **Go for controlled single-instance production (`replicas = 1`)**; multi-instance horizontal scaling, WS `join` DB caching, and browser chaos/coturn E2E remain explicitly deferred in `docs/ARCHITECTURE.md`.
- **What Works Well:**
  - Strict versioned Socket.IO contract validated with Zod (`v === 1`, `.strict()`), authoritative server-stamped `fromPeerId`, `4`-participant room cap, handshake JWT + signed guest invite verification, HTTP `32kb` / WS `64KB` / SDP `32KB` payload bounds, and rotating Argon2id/SHA-256 refresh tokens with reuse-family revocation (`AuthService.refreshSession`).
  - Frontend separation into signaling transport (`SignalingClient`), WebRTC state engine (`WebRtcMeshManager` with serialized Perfect Negotiation, ICE buffering, `RTCRtpSender.replaceTrack` screen share, DataChannel chat, `getStats()` scoring), React state orchestrator (`useRoomCall`), and design-token UI components (`CallRoomView`, `VideoTile`, `DeviceCheckPanel`).
  - Real observability baseline: Pino JSON logging with `X-Correlation-Id` (`AsyncLocalStorage`) and secret redaction, `/health` + DB/Redis `/ready`, and Prometheus `/metrics` with custom signaling latency histograms.
- **Blocking Risks Before Multi-Instance / Broad Production:**
  1. **Single-node split-brain despite Redis Pub/Sub:** `SignalingService.rooms` (`Map`), `socketToPeer`, `kickedKeys`, `locked`, and `SocketRateLimiter.windows` all live in Node process heap (`apps/api/src/signaling/signaling.service.ts:89-90`, `socket-rate-limiter.ts:5`). Running >1 API pod with `REDIS_URL` causes split room capacities (`>4` peers total), failed peer routing across pods, and bypassed rate limits/kicks.
  2. **REST room closure does not disconnect active signaling calls:** `RoomsService.closeRoom` (`apps/api/src/rooms/rooms.service.ts:262-297`) sets DB `status = 'CLOSED'`, while `SignalingGateway` never receives an event to kick/evict connected sockets with `reason: 'room-closed'`.
  3. **Production dependency CVEs + publicly open `/metrics` default:** `npm audit --omit=dev` flags **8 high-severity vulnerabilities** including runtime `zod@3.24.2` (`GHSA-mrhx-c7xc-m3w5`); `GET /metrics` returns HTTP `200` unauthenticated whenever `METRICS_TOKEN` is unset (`apps/api/src/metrics/metrics.controller.ts:20-27`).
  4. **Ephemeral/lossy WebRTC recovery edges:** `WebRtcMeshManager.restartIce` (`apps/web/src/rtc/webrtc-mesh.ts:202-222`) calls `createOffer({ iceRestart: true })` without checking `signalingState === 'stable'` or rolling back `have-local-offer`, and browser-level network-drop recovery + real TURN relay media are **UNVERIFIED**.
  5. **In-process WS join DB latency bottleneck & security logging gap:** `SignalingService.joinRoom` executes two sequential remote PostgreSQL queries (`findUnique` + `upsert` via `PrismaService`), taking **`495.72ms` p50 (`1025.85ms` max)** under a 100-socket burst, and `SignalingGateway` omits Prometheus latency recording on `chat`, `mute-state`, `lock`, `kick`, and `leave`.

---

## 2. Architecture Assessment (Actual Codebase Inventory)

### Backend Modules & Responsibilities (`apps/api`)

- **Bootstrap & Security (`src/main.ts`, `src/app.setup.ts`, `src/app.module.ts`):** `NestFactory.create(AppModule, { bufferLogs: true, bodyParser: false })`, `configureApp` attaches `correlationMiddleware`, `helmet` (strict `defaultSrc: 'none'` JSON API CSP), `express.json({ limit: '32kb' })`, `express.urlencoded({ limit: '16kb' })`, `cookieParser`, global HTTP latency middleware, allowlist `enableCors`, strict `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`, and `HttpExceptionFilter`. Global guards (`APP_GUARD`) enforce `ThrottlerGuard` and `JwtAuthGuard`.
- **Auth & Tokens (`src/auth/`):** `AuthController` (`register`, `login`, `refresh`, `logout`, `me`), `AuthService` (Argon2id password hashing + HMAC/SHA-256 refresh tokens in `httpOnly` cookies + `tokenFamilyId` reuse detection), `InviteTokenService` (HMAC/JWT room invites carrying `{ rid, slug, jti }`).
- **Rooms (`src/rooms/`):** `RoomsController` (`POST /rooms`, `GET /rooms`, `GET /rooms/:slug/join-info`, `POST /rooms/:slug/join`, `POST /rooms/:slug/invites`, `POST /rooms/:slug/close`), `RoomsService` (PostgreSQL `Room` + `RoomMember`, slug generator, optional passcode hash, host-only invite/close enforcement).
- **RTC & Metrics (`src/rtc/`, `src/metrics/`, `src/health/`):** `RtcController.getIceServers` (`@AllowGuestInvite()`, `Throttle(15/60s)`), `TurnCredentialsService` (HMAC-SHA1 coturn REST ephemeral credentials with `TURN_TTL_SECONDS`, default `600s`), `MetricsController` (`GET /metrics`, optional bearer check via `METRICS_TOKEN`), `MetricsService` (`prom-client`), `HealthController` (`GET /health`, `GET /ready`).
- **Database Schema (`apps/api/prisma/schema.prisma`):** Models `SystemMetadata`, `User` (`email @unique`), `RefreshToken` (`tokenHash @unique`, indexes `[userId]`, `[tokenFamilyId]`), `Room` (`slug @unique`, `status OPEN|CLOSED`, `passcodeHash?`, index `[hostId]`), `RoomMember` (`@@unique([roomId, userId])`, index `[userId]`).
- **Signaling Gateway (`src/signaling/`):** `RedisIoAdapter` (`maxHttpBufferSize: 64 * 1024`, `pingInterval: 10000`, `pingTimeout: 5000`, `connectionStateRecovery` `maxDisconnectionDuration = max(SIGNALING_RECONNECT_GRACE_MS, 15000)` with `skipMiddlewares: false`), `SignalingGateway` (`afterInit`, `handleConnection`, `handleDisconnect`, `join`, `offer`, `answer`, `ice-candidate`, `chat`, `mute-state`, `lock`, `kick`, `leave`, `cleanupExpiredSessions`), `SignalingService` (runtime `RoomRuntime` & `socketToPeer` maps, `PeerSessionMachine`, `assertJoinedPeer`, `resolveTargetPeer`), `signaling.schemas.ts` (Zod schemas), `SocketRateLimiter`.

### Frontend WebRTC & State Layers (`apps/web`)

- **`src/rtc/signaling-client.ts` (`SignalingClient`):** Socket.IO wrapper (`reconnectionAttempts: 8`, `500ms-4000ms`), forwards `socket.recovered` on reconnect, explicitly clears intentional-disconnect vs server/transport disconnect flags.
- **`src/rtc/webrtc-mesh.ts` (`WebRtcMeshManager`):** `RTCPeerConnection` per peer, deterministic `polite = selfPeerId.localeCompare(remotePeerId) < 0`, per-peer serialized `signalingChain`, pre-session signaling queue (`preSessionQueue`), pre-remote-description `pendingIceCandidates` buffer, impolite peer opens ordered `'meetsignal-chat'` `RTCDataChannel`, `RTCRtpSender.replaceTrack` for mic/cam/screen-share, `restartIce()` on `failed` or `disconnected` (`1800ms` debounce), and `2500ms` `getStats()` polling (`scoreConnectionQuality`).
- **`src/state/use-room-call.ts` (`useRoomCall`):** React state machine (`pre-join | joining | in-call | left | kicked`), fetches ICE servers from `GET /rtc/ice-servers`, attaches `window` `'online'` listener, handles `resumeAfterReconnect` (either Socket.IO recovered -> `restartIceAll()`, or fresh `joinRoom` + `syncActivePeers` + `restartIceAll()`).
- **UI & Pages:** `LoginPage`, `RegisterPage`, `LobbyPage`, `StatusPage`, `RoomPage`, `DeviceCheckPanel`, `CallRoomView`, `VideoTile`, CSS/Tailwind theme tokens (`apps/web/src/styles/tokens.css`).

### Actual Implemented Signaling Flow (Verified Against Code)

```mermaid
sequenceDiagram
    autonumber
    participant C1 as Frontend Client A
    participant GW as SignalingGateway + Service
    participant DB as PostgreSQL (Prisma)
    participant C2 as Frontend Client B

    C1->>GW: HTTP GET /rtc/ice-servers (Bearer JWT or ?invite=)
    GW-->>C1: STUN + ephemeral HMAC TURN credentials (ttl=600s)
    C1->>GW: WS Handshake (auth.token / inviteToken+guestName)
    GW->>GW: authenticateHandshake() -> socket.data.identity
    C1->>GW: join { v:1, roomSlug, passcode? }
    GW->>DB: room.findUnique + verifySecret + roomMember.upsert
    DB-->>GW: Room (OPEN, hostId)
    GW-->>C1: JoinAck { ok:true, self, peers:[], locked, resumed }
    C2->>GW: WS Handshake + join { v:1, roomSlug }
    GW-->>C2: JoinAck { ok:true, self:B, peers:[A], locked }
    GW-->>C1: peer-joined { v:1, peer:B }
    Note over C1,C2: Perfect Negotiation: impolite peer initiates, polite yields on glare
    C1->>GW: offer { v:1, roomSlug, targetPeerId:B, sdp }
    GW->>GW: assertJoinedPeer() + resolveTargetPeer() + stamp fromPeerId=A
    GW-->>C2: offer { v:1, roomSlug, targetPeerId:B, fromPeerId:A, sdp }
    C2->>GW: answer { v:1, roomSlug, targetPeerId:A, sdp }
    GW-->>C1: answer { v:1, roomSlug, targetPeerId:A, fromPeerId:B, sdp }
    C1->>GW: ice-candidate { v:1, roomSlug, targetPeerId:B, candidate }
    GW-->>C2: ice-candidate { v:1, roomSlug, targetPeerId:B, fromPeerId:A, candidate }
    Note over C1,C2: Peer-to-peer RTP media & DataChannel "meetsignal-chat" (no media on server)
```

---

## 3. Verification Log & Stage 5 Claim Check

### 3A. Executed Checks & Real Outputs (Rule 3 a-f)

#### (a) Full Test Suite & Coverage

- **Command:** `npm test`
  - `@meetsignal/shared` (Vitest): **1 file passed, 2 tests passed** (`src/health.test.ts`).
  - `@meetsignal/api` (Jest): **11 suites passed, 45 tests passed**.
  - `@meetsignal/web` (Vitest): **1 file passed, 7 tests passed** (`src/App.test.tsx`).
- **Command:** `npm run test:cov -w @meetsignal/api` (`jest --coverage`) — **11 suites passed, 45 passed**:
  - **All files:** `87.05%` Stmts | `68.74%` Branch | `89.2%` Funcs | `86.86%` Lines (CI threshold in `apps/api/jest.config.cjs`: `80/80/80/65` — met).
  - **Lowest coverage files & untested error/failure branches:**
    1. `src/prisma/prisma.service.ts`: `21.73%` Stmts | `0%` Branch | `0%` Funcs | `14.28%` Lines (lines `14-29`: `$connect`, `$disconnect`, `ping()` DB-down/timeout paths never exercised because suites swap `PrismaService` for `InMemoryPrismaService`).
    2. `src/cache/cache.service.ts`: `54.38%` Stmts | `47.82%` Branch | `60%` Funcs | `52.72%` Lines (lines `27-36, 47-48, 56, 72-77, 86-87, 101-132`: real Redis client lifecycle, `get/set/del`, `ping()` timeout error paths untested).
    3. `src/signaling/redis-io.adapter.ts`: `63.63%` Stmts | `40%` Branch | `54.54%` Funcs | `63.63%` Lines (lines `45-64, 79, 94, 103-106`: `REDIS_URL` pub/sub adapter creation, error listeners, CORS deny callback, `close()` quit/disconnect fallback).
    4. `src/signaling/signaling.schemas.ts`: `82.6%` Stmts | `0%` Branch | `50%` Funcs | `82.6%` Lines (lines `117-120, 128`: invalid Zod schema issue formatting and `UNSUPPORTED_VERSION` return branch uncovered by unit tests).
    5. `src/signaling/signaling.gateway.ts`: `82.12%` Stmts | `53.21%` Branch | `100%` Funcs | `81.97%` Lines (unauthenticated connection drop `122-123`; error/rate-limit branches in `handleChat`, `handleMuteState`, `handleLock`, `handleKick`, `handleLeave`).
  - **Monorepo Coverage Gap:** `@meetsignal/web` (`apps/web/vite.config.ts`) and `@meetsignal/shared` have **no** coverage thresholds configured in Vitest or `.github/workflows/ci.yml`. `DeviceCheckPanel`, `LobbyPage`, `RoomPage`, `RegisterPage`, `VideoTile`, `signaling-client.ts`, and `use-room-call.ts` have zero direct unit tests.
- **Command:** `npm run test:e2e -w @meetsignal/web` (Playwright Chrome with fake media devices):
  - **Result:** **1 passed (45.5s)** (`tests/e2e/call.spec.ts`) — two separate browser contexts connect via WebRTC, exchange audio/video, mute toggles sync, DataChannel chat delivers end-to-end, screen share toggles, kick & leave update UI, `0` console/page/HTTP errors, and captures screenshots at `375px`, `768px`, `1024px`, `1440px`.

#### (b) Lint, Typecheck & Dependency Audit

- **`npm run lint`:** exited `0` (0 errors, 0 warnings across `shared`, `api`, `web`).
- **`npm run typecheck`:** exited `0` (`tsc --noEmit` clean across `shared`, `api`, `web`).
- **`npm audit` (full workspace):** **32 vulnerabilities** (`22 moderate`, `8 high`, `2 critical`).
- **`npm audit --omit=dev` (production dependency tree):** **8 high-severity vulnerabilities**, notably runtime **`zod < 4.6.6` (`GHSA-mrhx-c7xc-m3w5`)** in `apps/api/package.json` (`zod@3.24.2`, DoS / memory exhaustion on oversized collections), plus **`ws 8.0.0-8.22.2` (`GHSA-37g9-w4hg-h9qr`)** via `socket.io-client`/`engine.io-client` and **`deepmerge-ts` / `effect`** via `@prisma/config`/`prisma`.

#### (c) Two-Client Signaling Exchange (Live Server Probe)

- Executed against `node apps/api/dist/main.js` (probe script deleted immediately after; probe DB records cleaned up):

```json
{
  "joinA_ok": true,
  "joinB_ok": true,
  "offer_from": true,
  "answer_from": true,
  "ice_relayed": true,
  "leave_ok": true
}
```

Verified real `join` ACK, `peer-joined`, server-stamped `offer` (`fromPeerId`), `answer`, `ice-candidate` relay, and `leave` (`peer-left`).

#### (d) Attack Probes Against Local Running Server (Live Output)

```json
{
  "unauthHttpStatus": 401,
  "unauthWsMsg": "UNAUTHORIZED: Missing handshake credentials",
  "wrongPassJoinCode": "INVALID_PASSCODE",
  "unjoinedSignalCode": "NOT_IN_ROOM",
  "spoofCode": "INVALID_PAYLOAD",
  "bigSdpZodCode": "INVALID_PAYLOAD",
  "bigWsFrameDisconnectReason": "transport close",
  "bigHttpStatus": 413,
  "badIceCode": "INVALID_PAYLOAD",
  "duplicateOffersRelayed": 2,
  "kickedReason": "probe kick",
  "postKickSocketConnected": false,
  "rejoinAfterKickCode": "KICKED",
  "expiredJwtWsMsg": "UNAUTHORIZED: Invalid or expired access token",
  "tamperedJwtWsMsg": "UNAUTHORIZED: Invalid or expired access token",
  "wsRateLimitCode": "RATE_LIMITED",
  "http429Triggered": true,
  "iceUnauthStatus": 401,
  "iceTtlSeconds": 600,
  "iceTurnConfigured": true,
  "secretLeakedInLogs": false,
  "secretLeakedInIce": false,
  "metricsPublicStatus": 200,
  "metricsActiveRoomsSample": 1,
  "metricsConnectedSocketsSample": 2
}
```

Notice `duplicateOffersRelayed: 2` — the backend intentionally relays valid SDP offers (`SignalingGateway.relayPeerEvent`) and leaves duplicate/glare arbitration strictly to client Perfect Negotiation (`WebRtcMeshManager`). Also note `metricsPublicStatus: 200` when `METRICS_TOKEN` is unset.

#### (e) Reconnect & Stale Session Probe (Live Output)

- Executed on port `3099` with `SIGNALING_RECONNECT_GRACE_MS=800`, `SIGNALING_SESSION_TTL_MS=2500`, `SIGNALING_CLEANUP_INTERVAL_MS=200`, terminating underlying WebSocket transport mid-session:

```json
{
  "recovered": true,
  "sameSocketId": false,
  "peerIdPreserved": "peer_d14b40e4-c9e",
  "stalePeerLeftReason": "timeout",
  "stalePeerLeftId": true,
  "roomsAfterCleanup": 0
}
```

Socket.IO Connection State Recovery restored missed events and re-bound the active peer (`recoveredSocket`), while after idle/disconnect timeout expiry `cleanupExpiredSessions()` evicted the stale peer with `peer-left { reason: "timeout" }` and cleaned up empty room count to `0`.

#### (f) Load Smoke Test (100 Concurrent Sockets Across 25 Rooms x 4 Peers)

- Executed on port `3097` (script deleted after):

```json
{
  "concurrentSockets": 100,
  "rooms": 25,
  "activeRoomsDuring": 25,
  "connectedSocketsDuring": 100,
  "connectedSocketsAfter": 0,
  "rssBeforeMB": 94.84,
  "rssDuringMB": 118.54,
  "heapBeforeMB": 33.97,
  "heapDuringMB": 32.22,
  "heapAfterMB": 33.4,
  "joinLatencyMs": { "p50": 495.72, "p95": 736.22, "max": 1025.85 },
  "offerRelayLatencyMs": { "p50": 3.5, "p95": 7.81, "max": 18.05 }
}
```

Zero socket/heap leak after disconnect (`heapAfterMB: 33.4` vs `33.97`, `connectedSocketsAfter: 0`). In-memory offer relay latency stays crisp (`3.5ms` p50, `7.81ms` p95), whereas `join` takes `495.72ms` p50 (`1025.85ms` max) because `SignalingService.joinRoom` awaits two sequential remote PostgreSQL round-trips (`room.findUnique` + `roomMember.upsert`) before returning ACK.

---

### 3B. Stage 5 Claim Verification Summary

| Stage 5 Claim                                                                                 | Verdict                                                                           | Observed Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Socket.IO recovery, room resume & ICE restart "proven by tests"                               | **PARTIALLY VERIFIED** (Backend verified; Client browser recovery **UNVERIFIED**) | Backend `stage5-hardening.integration.spec.ts` + Probe (e) prove `ws.terminate()` recovery and `resumed: true` app-level rejoin. **Gap:** Playwright `tests/e2e/call.spec.ts` does NOT simulate mid-call socket/network loss or ICE restart; `apps/web/src/App.test.tsx` only mocks `RTCPeerConnection.restartIce()` directly and never tests `useRoomCall.resumeAfterReconnect` or `iceconnectionstatechange` recovery.                                                           |
| `GET /rtc/ice-servers` requires auth, short TTL, rejects expired/tampered, never leaks secret | **VERIFIED** (API/Crypto logic) / **UNVERIFIED** (Live coturn traffic)            | Probe (d): `iceUnauthStatus: 401`, `iceTtlSeconds: 600`, `secretLeakedInLogs: false`, `secretLeakedInIce: false`. `turn-credentials.service.spec.ts` covers expired/tampered rejection. Live external TURN packet relay `[INFRA/EXTERNAL]` is `UNVERIFIED`.                                                                                                                                                                                                                        |
| `/metrics` availability & exposure check                                                      | **VERIFIED (Publicly reachable by default!)**                                     | Probe (d): `metricsPublicStatus: 200` with `METRICS_TOKEN` unset, exposing `meetsignal_active_rooms`, `meetsignal_connected_sockets`, `meetsignal_active_peers`, `meetsignal_signaling_events_total`, latency histograms, HTTP request counts, and Node process stats.                                                                                                                                                                                                             |
| Stage 5 OWASP review & `SECURITY.md` completeness                                             | **FAILED on SEC-11 & missed gaps**                                                | **Disagreement:** `SECURITY.md` SEC-11 claimed `npm audit` findings were dev/build tools only, whereas `npm audit --omit=dev` proves **8 high prod vulns**, including runtime `zod@3.24.2`. **Missed gaps:** REST `closeRoom` does not evict active WS peers; non-persistent host `kickedKeys`/`locked` in heap; split-brain under multi-instance Redis; expired JWT fails Socket.IO handshake recovery cleanly; uninstrumented `chat`/`mute-state`/`lock`/`kick`/`leave` metrics. |
| Payload size limits (`32kb` HTTP, `64KB` WS, `32KB` SDP)                                      | **VERIFIED**                                                                      | Probe (d): HTTP `413`, WS oversized frame closed via `transport close`, >32KB SDP rejected by Zod with `INVALID_PAYLOAD`.                                                                                                                                                                                                                                                                                                                                                          |
| Coverage ~87% lines, ~68.7% branches                                                          | **VERIFIED** (API only)                                                           | Verified exact run: `87.05%` Stmts / `68.74%` Branches / `89.20%` Funcs / `86.86%` Lines on `@meetsignal/api`. Web (`apps/web`) and `shared` lack CI coverage enforcement.                                                                                                                                                                                                                                                                                                         |

---

## 4. Production-Readiness Checklist

All items use the strict scale: `IMPLEMENTED` | `PARTIALLY IMPLEMENTED` | `NEEDS IMPROVEMENT` | `MISSING` | `NOT APPLICABLE` | `UNVERIFIED`, with explicit layer labels (`[SIGNALING-BACKEND]`, `[FRONTEND-CLIENT]`, `[INFRA/EXTERNAL]`).

### A. Core Signaling

| #   | Item                                                              | Layer                 | Rating                  | Concrete Evidence & Notes                                                                                                                                                                                                                                                                                                      |
| --- | ----------------------------------------------------------------- | --------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A1  | SDP offer/answer relay                                            | `[SIGNALING-BACKEND]` | `IMPLEMENTED`           | `SignalingGateway.handleOffer`, `handleAnswer` (`apps/api/src/signaling/signaling.gateway.ts:257-289`); Probe (c) verified `offer_from: true`, `answer_from: true`.                                                                                                                                                            |
| A2  | ICE candidate exchange                                            | `[SIGNALING-BACKEND]` | `IMPLEMENTED`           | `SignalingGateway.handleIceCandidate` (`signaling.gateway.ts:291-322`), `iceCandidateEventSchema` (`signaling.schemas.ts:51-65`); Probe (c) verified `ice_relayed: true`.                                                                                                                                                      |
| A3  | Trickle ICE emission & handling                                   | `[FRONTEND-CLIENT]`   | `IMPLEMENTED`           | `RTCPeerConnection.onicecandidate` emits incremental candidates via `callbacks.onIceCandidate` (`apps/web/src/rtc/webrtc-mesh.ts:161-169`); Playwright `call.spec.ts` passes real media setup.                                                                                                                                 |
| A4  | ICE gathering, ICE connection & peer-connection state monitoring  | `[FRONTEND-CLIENT]`   | `PARTIALLY IMPLEMENTED` | Monitors `onconnectionstatechange` and `oniceconnectionstatechange` (`webrtc-mesh.ts:178-185`), but does NOT subscribe to `onicegatheringstatechange` or expose explicit `iceConnectionState` diagnostics beyond `connectionState`.                                                                                            |
| A5  | Mid-call renegotiation                                            | `[FRONTEND-CLIENT]`   | `PARTIALLY IMPLEMENTED` | `pc.onnegotiationneeded` queued through `enqueueSignalingTask` (`webrtc-mesh.ts:155-159, 426-439`), and screen share uses `replaceTrack` avoiding renegotiation; mid-call codec/track add renegotiation end-to-end is `UNVERIFIED` in E2E.                                                                                     |
| A6  | Connection-failure detection & auto ICE restart                   | `[FRONTEND-CLIENT]`   | `PARTIALLY IMPLEMENTED` | `handleIceOrConnectionState` triggers immediate `restartIce()` on `'failed'` and `1800ms` debounced timer on `'disconnected'` (`webrtc-mesh.ts:367-393`). `restartIce()` misses `signalingState === 'stable'` guard/rollback (`webrtc-mesh.ts:206-221`) and browser ICE restart recovery is `UNVERIFIED` in E2E.               |
| A7  | Signaling-state validation & glare handling (Perfect Negotiation) | `[FRONTEND-CLIENT]`   | `IMPLEMENTED`           | Serialized `signalingChain`, deterministic `polite = selfPeerId.localeCompare(remotePeerId) < 0`, `makingOffer`/`ignoreOffer` collision rollback (`webrtc-mesh.ts:238-261`); verified in `App.test.tsx`.                                                                                                                       |
| A8  | Out-of-order ICE candidate buffering                              | `[FRONTEND-CLIENT]`   | `IMPLEMENTED`           | Buffers both pre-session candidates (`preSessionQueue`, `webrtc-mesh.ts:89-100, 287-290`) and pre-remoteDescription candidates (`pendingIceCandidates` flushed in `flushPendingIceCandidates`, lines `297-300, 408-424`).                                                                                                      |
| A9  | Duplicate-event prevention / idempotency                          | `[SIGNALING-BACKEND]` | `NEEDS IMPROVEMENT`     | Backend has no SDP/offer deduplication or monotonic sequence number; Probe (d) observed `duplicateOffersRelayed: 2` (`SignalingGateway.relayPeerEvent`, `signaling.gateway.ts:520-554`).                                                                                                                                       |
| A10 | Payload shape & size validation (SDP, ICE, HTTP/WS frames)        | `[SIGNALING-BACKEND]` | `IMPLEMENTED`           | Zod `.strict()` schemas bound `sdp <= 32768` (`signaling.schemas.ts:31, 45`) and `candidate <= 2048` (`line 58`); `configureApp` limits JSON `32kb` (`app.setup.ts:46`); `RedisIoAdapter` sets `maxHttpBufferSize: 64 * 1024` (`redis-io.adapter.ts:83`). Verified by Probe (d) (`413`, `INVALID_PAYLOAD`, `transport close`). |

### B. Rooms

| #   | Item                                                                       | Layer                 | Rating              | Concrete Evidence & Notes                                                                                                                                                                                                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------- | --------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| B1  | Room create / info / join / list lifecycle                                 | `[SIGNALING-BACKEND]` | `IMPLEMENTED`       | `RoomsController` (`createRoom`, `listMyRooms`, `getJoinInfo`, `joinRoom`, `closeRoom`) + `RoomsService` (`apps/api/src/rooms/rooms.service.ts:32-297`) backed by Prisma `Room`/`RoomMember`.                                                                                                                                                                                  |
| B2  | Private / passcode room gating                                             | `[SIGNALING-BACKEND]` | `IMPLEMENTED`       | Argon2id hashed optional `passcodeHash` verified in `RoomsService.joinRoom` (`rooms.service.ts:177-185`) and `SignalingService.joinRoom` (`signaling.service.ts:194-202`); Probe (d) verified `INVALID_PASSCODE`.                                                                                                                                                              |
| B3  | Room access permissions & invite links                                     | `[SIGNALING-BACKEND]` | `IMPLEMENTED`       | Host-only invite generation (`RoomsService.createInvite`, `rooms.service.ts:226-260`) via signed HMAC/JWT `InviteTokenService` bound to `rid` + `slug`. Guests validated on REST and WS handshake (`authenticateHandshake`).                                                                                                                                                   |
| B4  | Server-side room capacity limit & concurrency safety                       | `[SIGNALING-BACKEND]` | `NEEDS IMPROVEMENT` | `MAX_ROOM_PARTICIPANTS = 4` enforced in-process in `SignalingService.joinRoom` (`signaling.service.ts:245-250`) **after** async DB await, lacking an atomic reservation lock or distributed Redis check across multi-instance nodes.                                                                                                                                           |
| B5  | Ownership & host privileges (`HOST` vs `PARTICIPANT`)                      | `[SIGNALING-BACKEND]` | `IMPLEMENTED`       | Host role derived from DB `dbRoom.hostId === identity.userId` (`signaling.service.ts:211-212`); `setRoomLock` (`line 331`), `kickPeer` (`line 350`), `RoomsService.closeRoom` (`rooms.service.ts:272`), `createInvite` (`line 240`) enforce `HOST`.                                                                                                                            |
| B6  | Participant tracking & presence (`peer-joined`, `peer-left`, `mute-state`) | `[SIGNALING-BACKEND]` | `NEEDS IMPROVEMENT` | `PeerJoinedEventPayload` and `PeerLeftEventPayload` emitted on join/leave/kick/timeout, **except** `handleDisconnect` transitions session to `'reconnecting'` without emitting any peer presence update to remaining room participants (`signaling.gateway.ts:149-154`, `signaling.service.ts:398-418`).                                                                       |
| B7  | Host kick + rejoin block + active disconnect                               | `[SIGNALING-BACKEND]` | `NEEDS IMPROVEMENT` | `SignalingGateway.handleKick` disconnects `targetSocket` and adds `participantKey` to in-memory `room.kickedKeys` (`signaling.service.ts:363`). Verified in Probe (d) (`rejoinAfterKickCode: "KICKED"`), **but** `kickedKeys` clears whenever the room empties or process restarts, and guest key includes `guestName`, letting a kicked guest rejoin by changing `guestName`. |
| B8  | Host lock                                                                  | `[SIGNALING-BACKEND]` | `NEEDS IMPROVEMENT` | `SignalingGateway.handleLock` (`signaling.gateway.ts:396-430`) blocks new non-host joins with `ROOM_LOCKED` (`signaling.service.ts:241-243`), **but** lock state is only in heap `RoomRuntime.locked` and lost on empty-room cleanup or API restart.                                                                                                                           |
| B9  | Room expiration & REST-to-WS closure sync                                  | `[SIGNALING-BACKEND]` | `NEEDS IMPROVEMENT` | `RoomsService.closeRoom` (`rooms.service.ts:262-297`) marks DB `status = 'CLOSED'` blocking future joins, **but** does NOT notify `SignalingGateway` to disconnect active in-call peers with `'room-closed'`. Rooms have no time-based auto-expiration TTL.                                                                                                                    |
| B10 | Empty-room runtime cleanup                                                 | `[SIGNALING-BACKEND]` | `IMPLEMENTED`       | `SignalingService.cleanupRoomIfEmpty` (`signaling.service.ts:526-533`) removes empty runtime rooms on leave, kick, and expiry sweeps; Probe (e) verified `roomsAfterCleanup: 0`.                                                                                                                                                                                               |
| B11 | Many concurrent rooms isolation                                            | `[SIGNALING-BACKEND]` | `IMPLEMENTED`       | Room state keyed per `slug`; Socket.IO isolates broadcasts via `client.join(result.roomSlug)`; Probe (f) verified 25 concurrent rooms x 4 peers (`100` sockets) with isolated relays and zero heap leak.                                                                                                                                                                       |
| B12 | Room state sync to late joiners / reconnectors                             | `[SIGNALING-BACKEND]` | `IMPLEMENTED`       | `join` ACK returns `peers` (`PeerInfo[]` including `role`, `audioMuted`, `videoMuted`, `state`), `self`, and `locked` (`signaling.gateway.ts:232-240`), enabling late joiners and `resumeAfterReconnect` to sync full mesh + UI state.                                                                                                                                         |

### C. Media (Frontend Client)

| #   | Item                                                                  | Layer               | Rating                  | Concrete Evidence & Notes                                                                                                                                                                                                                                       |
| --- | --------------------------------------------------------------------- | ------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | Camera & microphone capture (`getUserMedia`)                          | `[FRONTEND-CLIENT]` | `IMPLEMENTED`           | `captureLocalMedia` (`apps/web/src/rtc/media-devices.ts:39-69`) captures 1280x720 ideal video + audio with pre-join mute track states; verified by Playwright E2E (`call.spec.ts`).                                                                             |
| C2  | Audio-only / video-only / receive-only fallback                       | `[FRONTEND-CLIENT]` | `IMPLEMENTED`           | `DeviceCheckPanel` catches permission failure and allows receive-only join (`stream = null`), while `WebRtcMeshManager.ensurePeer` falls back to `pc.addTransceiver('audio'/'video', { direction: 'sendrecv' })` (`webrtc-mesh.ts:131, 140`).                   |
| C3  | Audio/video mute toggles synced across signaling                      | `[FRONTEND-CLIENT]` | `IMPLEMENTED`           | `useRoomCall.toggleAudio` / `toggleVideo` toggle `track.enabled` and send WS `mute-state` (`use-room-call.ts:414-452`); verified in E2E and `VideoTile` indicators (`VideoTile.tsx:127-142`).                                                                   |
| C4  | Screen sharing (`getDisplayMedia` + `replaceTrack`)                   | `[FRONTEND-CLIENT]` | `IMPLEMENTED`           | `captureScreenStream` (`media-devices.ts:71-76`) + `WebRtcMeshManager.replaceVideoTrack` (`webrtc-mesh.ts:315-324`) + `screenTrack.onended` camera revert (`use-room-call.ts:477-479`); verified in Playwright E2E.                                             |
| C5  | Device enumeration & pre-call selector (plus audio output / hot-plug) | `[FRONTEND-CLIENT]` | `PARTIALLY IMPLEMENTED` | `listInputDevices` + `DeviceCheckPanel` allow mic/camera selection and live RMS mic meter (`createAudioLevelMonitor`), **but** there is no speaker/audio-output selector (`setSinkId`) and no `devicechange` hot-plug listener (`DeviceCheckPanel.tsx:33-114`). |
| C6  | Remote track teardown & mute listeners                                | `[FRONTEND-CLIENT]` | `NEEDS IMPROVEMENT`     | `VideoTile` (`VideoTile.tsx:45-54`) binds `el.srcObject = stream` and gates rendering on signaling `peer.videoMuted`, with no `track.onended` / `track.onmute` / `removetrack` listeners if remote media stops without a WS `mute-state` frame.                 |
| C7  | Dynamic bitrate / resolution adaptation / simulcast                   | `[FRONTEND-CLIENT]` | `MISSING`               | `WebRtcMeshManager` sets no `RTCRtpSender.setParameters()` `maxBitrate` / `scaleResolutionDownBy` constraints for 4-way mesh fan-out and performs no adaptive degradation under packet loss.                                                                    |

### D. Network & NAT Traversal

| #   | Item                                                                    | Layer                 | Rating        | Concrete Evidence & Notes                                                                                                                                                                                                                            |
| --- | ----------------------------------------------------------------------- | --------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | STUN server configuration                                               | `[SIGNALING-BACKEND]` | `IMPLEMENTED` | `TurnCredentialsService.issueIceServers` parses `STUN_URLS` (`apps/api/src/rtc/turn-credentials.service.ts:14-23`), with client fallback `stun:stun.l.google.com:19302` (`webrtc-mesh.ts:51`).                                                       |
| D2  | Ephemeral HMAC TURN credentials endpoint (`GET /rtc/ice-servers`)       | `[SIGNALING-BACKEND]` | `IMPLEMENTED` | `RtcController.getIceServers` (`rtc.controller.ts:19-34`) requires JWT or guest invite (`401` otherwise), enforces `Throttle(15/60s)`, generates `expiresAtUnix:subjectId` + HMAC-SHA1 (`TURN_TTL_SECONDS=600`). Verified by Probe (d) & unit tests. |
| D3  | Live coturn / TURN relay connectivity & symmetric NAT traversal         | `[INFRA/EXTERNAL]`    | `UNVERIFIED`  | `turn-credentials.service.spec.ts` validates credential verification logic in-app, **but** no live external `coturn` relay server was spun up or traversed during local Playwright E2E (Docker prohibited; ICE host/reflexive used locally).         |
| D4  | `iceTransportPolicy: 'relay'` diagnostic / restricted-firewall fallback | `[FRONTEND-CLIENT]`   | `MISSING`     | `new RTCPeerConnection({ iceServers: this.iceServers })` (`webrtc-mesh.ts:109`) provides no user/auto fallback toggle for `iceTransportPolicy: 'relay'` or explicit TURN-unavailable UX warning when `turnConfigured === false`.                     |

### E. Auth, Security & Abuse Prevention

| #   | Item                                                     | Layer                 | Rating                  | Concrete Evidence & Notes                                                                                                                                                                                                                                                                                                                             |
| --- | -------------------------------------------------------- | --------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1  | REST authentication & Argon2 password hashing            | `[SIGNALING-BACKEND]` | `IMPLEMENTED`           | `AuthService` uses Argon2id (`common/password.util.ts`), short-lived JWT access tokens, rotating SHA-256 refresh cookies with `tokenFamilyId` reuse detection (`apps/api/src/auth/auth.service.ts`).                                                                                                                                                  |
| E2  | WebSocket handshake authentication (JWT + guest invite)  | `[SIGNALING-BACKEND]` | `IMPLEMENTED`           | `SignalingGateway.afterInit` (`signaling.gateway.ts:82-103`) -> `SignalingService.authenticateHandshake` rejects missing, expired, or tampered JWTs (`Probe (d)` confirmed).                                                                                                                                                                          |
| E3  | Per-event authorization & anti-spoofing                  | `[SIGNALING-BACKEND]` | `IMPLEMENTED`           | `assertJoinedPeer` + `resolveTargetPeer` (`signaling.service.ts:281-312`) verify room membership; gateway overwrites `fromPeerId = sender.peerId` (`signaling.gateway.ts:267, 284, 316, 345`). Probe (d) confirmed `NOT_IN_ROOM` and spoof rejection (`INVALID_PAYLOAD`).                                                                             |
| E4  | Rate limiting (HTTP + WebSocket per-socket fixed window) | `[SIGNALING-BACKEND]` | `NEEDS IMPROVEMENT`     | Global `@Throttle` (`ThrottlerModule`) + `SocketRateLimiter` triggered HTTP `429` & WS `RATE_LIMITED` in Probe (d). **Gaps:** In-memory only (no Redis store across replicas); `SocketRateLimiter.consume` resets count cleanly on reconnect because key is ephemeral `socket.id` rather than `participantKey`/`userId`; `/metrics` skips throttling. |
| E5  | CORS allowlist & Helmet headers                          | `[SIGNALING-BACKEND]` | `IMPLEMENTED`           | Strict `allowedOrigins` Set in both Express (`app.setup.ts:24-29, 64-76`) and Socket.IO (`redis-io.adapter.ts:36-41, 70-82`), plus `helmet` CSP `defaultSrc: ['none']` & `referrerPolicy: 'no-referrer'`.                                                                                                                                             |
| E6  | Secure cookie flags across cross-origin deployment       | `[SIGNALING-BACKEND]` | `PARTIALLY IMPLEMENTED` | Refresh cookies set `httpOnly: true, sameSite: 'lax'`, `COOKIE_SECURE` env-controlled (`apps/api/src/auth/auth.controller.ts`); cross-site API/web subdomains require `sameSite: 'none'` + `secure: true` + CSRF mitigation not configurable cleanly without code adjustment.                                                                         |
| E7  | Dependency supply-chain hygiene (`npm audit --omit=dev`) | `[SIGNALING-BACKEND]` | `NEEDS IMPROVEMENT`     | `npm audit --omit=dev` flags **8 high-severity vulnerabilities**, notably runtime `zod@3.24.2` (`GHSA-mrhx-c7xc-m3w5` memory DoS) in `@meetsignal/api` and `ws` in `socket.io-client`.                                                                                                                                                                |

### F. Reliability, Scalability & State

| #   | Item                                                     | Layer                 | Rating                  | Concrete Evidence & Notes                                                                                                                                                                                                                                                                                                                              |
| --- | -------------------------------------------------------- | --------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1  | WebSocket connection recovery & app-level resume         | `[SIGNALING-BACKEND]` | `IMPLEMENTED`           | `RedisIoAdapter` (`connectionStateRecovery` >= `15s`, `skipMiddlewares: false`) + `SignalingGateway.handleConnection` (`recoveredSocket`) + `SignalingService.joinRoom` reconnecting state reuse (`resumed: true`). Verified by `stage5-hardening.integration.spec.ts` and Probe (e).                                                                  |
| F2  | Frontend signaling reconnect + ICE restart orchestration | `[FRONTEND-CLIENT]`   | `PARTIALLY IMPLEMENTED` | `useRoomCall.resumeAfterReconnect` + `window` `'online'` handler (`use-room-call.ts:86-157`) re-sync peers and invoke `restartIceAll()`, **but** if JWT access token expires during a long disconnect, `SignalingClient` reconnect handshake fails `UNAUTHORIZED` without refreshing `/auth/refresh` first, and browser reconnect E2E is `UNVERIFIED`. |
| F3  | Heartbeat & stale session sweep cleanup                  | `[SIGNALING-BACKEND]` | `IMPLEMENTED`           | `pingInterval: 10000`, `pingTimeout: 5000` (`redis-io.adapter.ts:88-89`), `cleanupExpiredSessions` sweep (`signaling.gateway.ts:105-109, 556-578`). Probe (e) verified `stalePeerLeftReason: "timeout"` and `roomsAfterCleanup: 0`.                                                                                                                    |
| F4  | Duplicate-tab handling                                   | `[SIGNALING-BACKEND]` | `IMPLEMENTED`           | `SignalingService.joinRoom` checks `existingPeer` (`signaling.service.ts:217-239`), replaces socket, emits `DUPLICATE_SESSION`, and disconnects `previousSocket` (`signaling.gateway.ts:203-215`). **Caveat:** guest key includes `guestName`, so only identical `(jti, guestName)` supersedes.                                                        |
| F5  | Multi-instance horizontal scaling (`REDIS_URL`)          | `[SIGNALING-BACKEND]` | `MISSING`               | Although `@socket.io/redis-adapter` is wired (`redis-io.adapter.ts:44-65`), all authoritative room/peer/lock/kick maps (`SignalingService.rooms`, `socketToPeer`) and rate limits (`SocketRateLimiter`) remain process-local in Node heap, causing split-brain on >=2 instances.                                                                       |
| F6  | Graceful shutdown & DB/Redis disconnect                  | `[SIGNALING-BACKEND]` | `PARTIALLY IMPLEMENTED` | `app.enableShutdownHooks()` (`app.setup.ts:87`), `SignalingGateway.onModuleDestroy` clears sweep timer, `RedisIoAdapter.close` closes pub/sub clients (`redis-io.adapter.ts:99-112`), **but** in-flight rooms do not receive an explicit `'server-restarting'` / `'room-closed'` notice before teardown.                                               |
| F7  | Join DB latency under burst load                         | `[SIGNALING-BACKEND]` | `NEEDS IMPROVEMENT`     | Probe (f) measured `joinLatencyMs` `p50: 495.72ms / p95: 736.22ms / max: 1025.85ms` due to two sequential Prisma round-trips (`room.findUnique` + `roomMember.upsert`) inside `SignalingService.joinRoom` (`signaling.service.ts:171-270`).                                                                                                            |

### G. Observability & Diagnostics

| #   | Item                                                     | Layer                 | Rating                  | Concrete Evidence & Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | -------------------------------------------------------- | --------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1  | Structured JSON logging with correlation IDs & redaction | `[SIGNALING-BACKEND]` | `IMPLEMENTED`           | `nestjs-pino` (`apps/api/src/app.module.ts:35-74`) injects `correlationId` (`common/correlation.ts` + `SignalingGateway.measureAsyncEvent`/`afterInit`) and redacts `authorization`, `cookie`, `set-cookie`, `password`, `passcode`, `inviteToken`.                                                                                                                                                                                                                             |
| G2  | Prometheus `/metrics` endpoint & signaling telemetry     | `[SIGNALING-BACKEND]` | `NEEDS IMPROVEMENT`     | `MetricsController.getMetrics` + `MetricsService` (`metrics.service.ts:18-71`) expose active rooms/sockets/peers and latencies, **but** (1) `METRICS_TOKEN` is optional so Probe (d) read `200` unauthenticated; (2) `chat`/`mute-state`/`lock`/`kick`/`leave` are NOT measured in `SignalingGateway` (`signaling.gateway.ts:324-518`); (3) HTTP fallback route normalization (`app.setup.ts:55-58`) risks cardinality explosion on 404 paths `<8` chars or multi-segment URLs. |
| G3  | Health & readiness probes (`/health`, `/ready`)          | `[SIGNALING-BACKEND]` | `PARTIALLY IMPLEMENTED` | `HealthController.getReady` checks Postgres (`prisma.ping`) and Redis/in-memory cache (`cache.ping`) (`health.controller.ts:33-61`); `PrismaService.ping` & `CacheService.ping` timeout error paths are lightly tested (`14.28%` / `52.72%` lines).                                                                                                                                                                                                                             |
| G4  | Client connection quality & `getStats()` diagnostics     | `[FRONTEND-CLIENT]`   | `IMPLEMENTED`           | `WebRtcMeshManager.pollStats` (`webrtc-mesh.ts:484-550`) inspects `candidate-pair.nominated` RTT and `inbound-rtp` packet loss every `2500ms` via `scoreConnectionQuality`; rendered in `VideoTile`.                                                                                                                                                                                                                                                                            |
| G5  | Real-time frontend error / telemetry reporting           | `[FRONTEND-CLIENT]`   | `PARTIALLY IMPLEMENTED` | Surfaces UI `callError` banners (`CallRoomView.tsx:215-230`), **but** catches and ignores DataChannel JSON errors, offer/answer failures lack structured client diagnostics or beacon upload.                                                                                                                                                                                                                                                                                   |

### H. DataChannels & In-Call Collaboration

| #   | Item                                                    | Layer                 | Rating                  | Concrete Evidence & Notes                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------- | --------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | P2P WebRTC DataChannel text chat                        | `[FRONTEND-CLIENT]`   | `IMPLEMENTED`           | Impolite peer creates ordered `RTCDataChannel('meetsignal-chat')` (`webrtc-mesh.ts:144-153`); `sendChatMessage` & `bindDataChannel` deliver JSON payloads; verified end-to-end in `call.spec.ts`.                                                          |
| H2  | Signaling WebSocket fallback chat & history consistency | `[SIGNALING-BACKEND]` | `PARTIALLY IMPLEMENTED` | Backend implements WS `chat` (`signaling.gateway.ts:324-356`), while frontend only uses DataChannel (`use-room-call.ts:495-521`), so late joiners or peers with blocked UDP/DataChannel receive zero chat history and WS `chat` goes unused by `apps/web`. |

### I. Performance & Resource Management

| #   | Item                                                         | Layer                 | Rating        | Concrete Evidence & Notes                                                                                                                                                                                       |
| --- | ------------------------------------------------------------ | --------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | Full-mesh CPU/bandwidth boundary (`MAX_ROOM_PARTICIPANTS=4`) | `[SIGNALING-BACKEND]` | `IMPLEMENTED` | Explicitly capped at 4 peers (`N*(N-1)/2 <= 6` P2P links) to match full-mesh topology limits without transcoding.                                                                                               |
| I2  | Heap/socket leak resistance under churn                      | `[SIGNALING-BACKEND]` | `IMPLEMENTED` | Probe (f) (`100` concurrent sockets, `25` rooms): heap returned cleanly (`33.97 MB -> 32.22 MB -> 33.40 MB`) and `connectedSocketsAfter: 0` on teardown.                                                        |
| I3  | WebRTC media & timer cleanup on unmount/leave                | `[FRONTEND-CLIENT]`   | `IMPLEMENTED` | `useRoomCall.cleanupResources` (`use-room-call.ts:71-78`) destroys `WebRtcMeshManager` (`clearInterval(statsTimer)`, closes PCs/DCs), disconnects socket, stops `screenStream`; `RoomPage` stops `localStream`. |
| I4  | Client media bitrate/resolution ceiling controls             | `[FRONTEND-CLIENT]`   | `MISSING`     | `captureLocalMedia` requests `1280x720` (`media-devices.ts:51-54`) without adaptive `RTCRtpSender.setParameters` caps when scaling from 2 to 4 peers.                                                           |

### J. UX, Accessibility & Design System

| #   | Item                                                                  | Layer               | Rating        | Concrete Evidence & Notes                                                                                                                                                                                                                      |
| --- | --------------------------------------------------------------------- | ------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| J1  | Tokenized CSS/Tailwind styling & light/dark modes                     | `[FRONTEND-CLIENT]` | `IMPLEMENTED` | CSS custom properties (`:root` / `:root.dark`) mapped via `@theme` (`apps/web/src/index.css:4-93`) plus `ThemeProvider`; zero inline hardcoded hex colors in inspected call components.                                                        |
| J2  | Responsive grid & side panel (`375px`, `768px`, `1024px`, `1440px`)   | `[FRONTEND-CLIENT]` | `IMPLEMENTED` | `CallRoomView` adapts grid (`grid-cols-1 md:grid-cols-2`, mobile overlay drawer vs `lg:w-88` sidebar); Playwright E2E verifies `375px`–`1440px` layouts with `0` console/HTTP errors.                                                          |
| J3  | Accessibility (keyboard, ARIA live regions, reduced motion, contrast) | `[FRONTEND-CLIENT]` | `IMPLEMENTED` | `44px` minimum touch targets, `aria-pressed`/`aria-label`, `role="status"`/`role="alert"`, `Escape` closes drawers (`CallRoomView.tsx:65-76`), `:focus-visible` outlines, and `@media (prefers-reduced-motion: reduce)` (`index.css:129-138`). |
| J4  | Reconnecting & connection-lost UI feedback                            | `[FRONTEND-CLIENT]` | `IMPLEMENTED` | Distinct `reconnecting` banner (`attempt N`, `Auto-resume active`) and `lost` banner with accessible `Retry Connection` button (`CallRoomView.tsx:156-213`).                                                                                   |

### K. Testing & CI/CD Gates

| #   | Item                                                      | Layer                 | Rating                  | Concrete Evidence & Notes                                                                                                                                                                                                                                   |
| --- | --------------------------------------------------------- | --------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K1  | Backend unit + integration + e2e suite & CI coverage gate | `[SIGNALING-BACKEND]` | `PARTIALLY IMPLEMENTED` | `11` Jest suites (`45` tests) pass with `86.86%` lines / `68.74%` branches meeting CI (`80/80/80/65`), **but** `prisma.service.ts` (`14.28%`), `cache.service.ts` (`52.72%`), and `redis-io.adapter.ts` (`63.63%`) error/Redis paths lack coverage.         |
| K2  | Frontend unit + real-browser Playwright WebRTC E2E        | `[FRONTEND-CLIENT]`   | `PARTIALLY IMPLEMENTED` | `App.test.tsx` (`7` tests) + `call.spec.ts` (`45.5s` real Chrome 2-peer media + chat + screen share + kick/leave) pass, **but** no CI/Vitest coverage threshold exists for `@meetsignal/web` and browser reconnect / ICE restart is untested in Playwright. |
| K3  | Documentation parity (`docs/PROTOCOL.md`, `SECURITY.md`)  | `[SIGNALING-BACKEND]` | `PARTIALLY IMPLEMENTED` | `PROTOCOL.md` accurately matches Socket.IO events (`v: 1`), while `SECURITY.md` SEC-11 falsely dismisses production runtime vulnerabilities (`zod@3.24.2`).                                                                                                 |

### L. Advanced / Enterprise & SFU-Readiness Assessment (Step 3)

_(Rule 5 note: Small full-mesh `<=4` rooms do not require an SFU; items below assess readiness if MeetSignal grows beyond 4 peers or adds enterprise compliance.)_

| #   | Item                                                      | Layer                 | Rating                  | Concrete Evidence & Notes                                                                                                                                                                                                                                                                                                                        |
| --- | --------------------------------------------------------- | --------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| L1  | SFU-readiness & signaling abstraction boundary            | `[SIGNALING-BACKEND]` | `PARTIALLY IMPLEMENTED` | Signaling (`SignalingGateway` / `SignalingClient`) and media (`WebRtcMeshManager`) are cleanly decoupled in `apps/web/src/rtc/`, **but** wire events (`offer`/`answer`/`ice-candidate`) strictly require `targetPeerId` (`signaling.schemas.ts:27, 41, 55`) and peer-to-peer routing without room-level SFU producer/consumer transport schemas. |
| L2  | Real Redis adapter & cache integration under failure      | `[INFRA/EXTERNAL]`    | `UNVERIFIED`            | `RedisIoAdapter` (`redis-io.adapter.ts`) and `CacheService` fallback are present, **but** live Redis pub/sub failover and reconnect behavior were not run locally (no Docker).                                                                                                                                                                   |
| L3  | Server-side media recording / SIP gateway / transcription | `[INFRA/EXTERNAL]`    | `NOT APPLICABLE`        | Out of scope for pure peer-to-peer signaling + WebRTC full-mesh MVP; no server media pipeline exists.                                                                                                                                                                                                                                            |

---

## 5. Rating Tally & Prioritized Findings (Codebase-Specific)

### Rating Tally (68 Audited Items)

| Rating                  |  Count |
| ----------------------- | -----: |
| `IMPLEMENTED`           | **36** |
| `PARTIALLY IMPLEMENTED` | **14** |
| `NEEDS IMPROVEMENT`     | **11** |
| `MISSING`               |  **4** |
| `NOT APPLICABLE`        |  **1** |
| `UNVERIFIED`            |  **2** |
| **Total**               | **68** |

### Prioritized Findings & Remediation Roadmap (With Stage 5C Resolution Status)

| ID        | Priority | Layer                 | Finding & Target Files                                                                                                                     | Resolved (Commit & Verification Test / Deferred)                                                                                                                                                                                                                                                                                                                                                                                               |
| --------- | -------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **P0-1**  | P0       | `[SIGNALING-BACKEND]` | Redis vs. in-memory split-brain across replicas (`signaling.service.ts`, `socket-rate-limiter.ts`, `redis-io.adapter.ts`)                  | **Resolved (Doc + ADR + Warning):** Commit `a94c16f` — documented single API instance constraint in `README.md`, `SECURITY.md`, and `docs/ARCHITECTURE.md` (ADR-001); boot warning verified by `SignalingService boot warning (P0-1)` in `apps/api/src/signaling/signaling.service.spec.ts`. Distributed Redis room state **Deferred** (`docs/ARCHITECTURE.md` Future Work).                                                                   |
| **P0-2**  | P0       | `[SIGNALING-BACKEND]` | 8 high-severity production runtime CVEs (`zod@3.24.2`, nested `ws`, `@prisma/config` deps; wrong SEC-11 justification)                     | **Resolved:** Commit `cd24e01` — upgraded `zod@^4.6.7`, pinned `ws@^8.23.1`, `deepmerge-ts@^8.0.2`, `effect@^3.22.6` via overrides, corrected `SECURITY.md` SEC-11, and enforced `npm audit --omit=dev --audit-level=high` in `.github/workflows/ci.yml` (verified: `found 0 vulnerabilities`).                                                                                                                                                |
| **P0-3**  | P0       | `[SIGNALING-BACKEND]` | `/metrics` returned HTTP `200` unauthenticated by default and skipped throttling (`env.ts`, `metrics.controller.ts`)                       | **Resolved:** Commit `2666dd0` — `validateEnv` refuses production boot without `METRICS_TOKEN`, `MetricsController` enforces fail-closed bearer check in prod + `@Throttle(30/60s)`; verified by `env.spec.ts` (`throws in production when METRICS_TOKEN is missing`) and `stage5-hardening.integration.spec.ts` (`protects /metrics with METRICS_TOKEN when configured and enforces throttling`).                                             |
| **P1-4**  | P1       | `[SIGNALING-BACKEND]` | `POST /rooms/:slug/close` left connected WS participants in live room (`rooms.service.ts`, `signaling.gateway.ts`, `signaling.service.ts`) | **Resolved:** Commit `8e12fd0` — `RoomsService.closeRoom` invokes `SignalingGateway.evictRoomOnClose` emitting typed `room-closed` (`packages/shared`), disconnects sockets, deletes runtime room, updates `SignalingClient`/`useRoomCall` & `docs/PROTOCOL.md`; verified by `signaling.e2e.spec.ts` (`evicts all active sockets with room-closed and deletes runtime room when closed via REST`).                                             |
| **P1-5**  | P1       | `[SIGNALING-BACKEND]` | High DB latency on WS `join` (`495.72ms` p50 / `1025.85ms` max under burst in `SignalingService.joinRoom`)                                 | **Deferred** (per Stage 5C scope; listed in `docs/ARCHITECTURE.md` Future Work).                                                                                                                                                                                                                                                                                                                                                               |
| **P1-6**  | P1       | `[SIGNALING-BACKEND]` | Reconnect presence blind spot + ephemeral `kickedKeys`/`locked` in heap (`signaling.service.ts`)                                           | **Deferred** (per Stage 5C scope; listed in `docs/ARCHITECTURE.md` Future Work).                                                                                                                                                                                                                                                                                                                                                               |
| **P1-7**  | P1       | `[FRONTEND-CLIENT]`   | `WebRtcMeshManager.restartIce` lacked `signalingState === 'stable'` guard; `SignalingClient` used static JWT on reconnect                  | **Resolved:** Commit `e6779e9` — `restartIce` defers when `signalingState !== 'stable'` and flushes on return to `'stable'`; `SignalingClient` uses Socket.IO `auth: (cb) => ...` calling `AuthContext.refreshAccessToken`; verified by `App.test.tsx` (`defers restartIce until RTCPeerConnection signalingState returns to stable`) and `signaling-client.test.ts` (`uses an auth callback that fetches a fresh access token on reconnect`). |
| **P2-8**  | P2       | `[SIGNALING-BACKEND]` | Uninstrumented WS handlers (`chat`/`mute-state`/`lock`/`kick`/`leave`) & HTTP 404 route cardinality                                        | **Deferred** (`docs/ARCHITECTURE.md` Future Work).                                                                                                                                                                                                                                                                                                                                                                                             |
| **P2-9**  | P2       | `[FRONTEND-CLIENT]`   | `VideoTile` track `ended`/`mute` handlers & `DeviceCheckPanel` speaker (`setSinkId`) / hot-plug listener                                   | **Deferred** (`docs/ARCHITECTURE.md` Future Work).                                                                                                                                                                                                                                                                                                                                                                                             |
| **P2-10** | P2       | `[FRONTEND-CLIENT]`   | Browser mid-call reconnect Playwright E2E + `@meetsignal/web` Vitest CI coverage gate                                                      | **Deferred** (`docs/ARCHITECTURE.md` Future Work).                                                                                                                                                                                                                                                                                                                                                                                             |
| **P3-11** | P3       | `[SIGNALING-BACKEND]` | Duplicate SDP offer idempotency & DataChannel vs. WS `chat` convergence                                                                    | **Deferred** (`docs/ARCHITECTURE.md` Future Work).                                                                                                                                                                                                                                                                                                                                                                                             |
| **P3-12** | P3       | `[INFRA/EXTERNAL]`    | Live external coturn relay & multi-node Redis cluster staging verification                                                                 | **Deferred** (`docs/ARCHITECTURE.md` Future Work).                                                                                                                                                                                                                                                                                                                                                                                             |

---

## 6. Security Review Delta (vs. Stage 5 `SECURITY.md`)

- **Reverted Finding (`SEC-11`):** Stage 5 marked `npm audit` findings as "dev tooling only." Independent execution of `npm audit --omit=dev` on commit `bd236c5` proves **8 high-severity vulnerabilities in production dependencies**, led by runtime `zod@3.24.2` (`GHSA-mrhx-c7xc-m3w5`), which processes untrusted HTTP/WS payloads directly in production.
- **Unflagged Findings Missed by Stage 5:**
  - Unauthenticated `/metrics` default (`METRICS_TOKEN` optional) leaking room/peer activity and bypassing `@Throttle`.
  - Unbounded Prometheus route-label cardinality for 404 requests without matched `req.route` (`app.setup.ts:58`).
  - Stale-room persistence gap where `POST /rooms/:slug/close` leaves already-joined WS sockets live indefinitely until disconnect/timeout.
  - Per-socket rate limiting (`SocketRateLimiter`) resetting cleanly when an attacker reconnects with a fresh `socket.id`, instead of keying throttles by authenticated `userId` / `jti` + IP.

---

## 7. Top 5 High-Leverage Additions for Interviews & Portfolio

1. **Redis-Backed Authoritative Room State + Lua 4-Peer Lock:** Replacing in-memory `SignalingService.rooms` and `SocketRateLimiter` with atomic Redis Lua scripts demonstrates true multi-pod distributed WebRTC signaling architecture (`RedisIoAdapter` + state store parity).
2. **Chaos E2E Test Harness (`setOffline` + Coturn Relay Mode):** A Playwright CI test forcing `iceTransportPolicy: 'relay'` against coturn + mid-call network blackout recovery turns **UNVERIFIED** Stage 5 recovery claims into deterministic proof.
3. **Closed-Room Instant Eviction & Graceful Drain:** Wiring `RoomsService.closeRoom` and `SIGTERM` shutdown hooks to emit typed `room-closed` / `server-draining` events makes signaling lifecycle airtight.
4. **Adaptive Full-Mesh Bitrate Controller (`RTCRtpSender.setParameters`):** Dynamically scaling camera outbound bitrate (`1200kbps -> 500kbps -> 250kbps`) as room peer count rises from 2 to 4 and packet loss exceeds 2% showcases real media-plane WebRTC mastery.
5. **Prometheus + OpenTelemetry Trace Correlation Dashboard:** Mapping `X-Correlation-Id` across HTTP `GET /rtc/ice-servers`, Socket.IO `join`/`offer`/`ice-candidate`, and client `getStats()` RTT distributions creates an impressive end-to-end observability demo.

---

## 8. Stage 5C Post-Fix Re-Verification Results

- **`npm audit --omit=dev --audit-level=high`:** `found 0 vulnerabilities` (exit `0`).
- **Tests & Coverage (Post-Stage 5C):**
  - `@meetsignal/shared` (Vitest): `1 file, 2 passed`
  - `@meetsignal/api` (`jest --coverage`): `12 suites, 49 passed` (`87.26%` Stmts | `69.23%` Branch | `89.32%` Funcs | `87.09%` Lines — exceeds CI thresholds `80/65/80/80`)
  - `@meetsignal/web` (Vitest): `2 files, 9 passed`
  - `npm run lint` & `npm run typecheck`: exited `0` (0 errors, 0 warnings)
- **Production Boot Fail-Closed Check (`NODE_ENV=production`, `METRICS_TOKEN` unset):** Exited with status `1` (`Error: Invalid environment configuration: METRICS_TOKEN: must be set when NODE_ENV is production`).
- **Live Two-Client Exchange & Attack Probes (Post-Fix Server Output):**

```json
{
  "exchangeResult": {
    "joinA_ok": true,
    "joinB_ok": true,
    "offer_from": true,
    "answer_from": true,
    "ice_relayed": true,
    "leave_ok": true
  },
  "attackProbes": {
    "unauthHttpStatus": 401,
    "unauthWsMsg": "UNAUTHORIZED: Missing handshake credentials",
    "wrongPassJoinCode": "INVALID_PASSCODE",
    "unjoinedSignalCode": "NOT_IN_ROOM",
    "spoofCode": "INVALID_PAYLOAD",
    "bigSdpZodCode": "INVALID_PAYLOAD",
    "bigWsFrameDisconnectReason": "transport close",
    "bigHttpStatus": 413,
    "badIceCode": "INVALID_PAYLOAD",
    "kickedReason": "probe kick",
    "postKickSocketConnected": false,
    "rejoinAfterKickCode": "KICKED",
    "expiredJwtWsMsg": "UNAUTHORIZED: Invalid or expired access token",
    "tamperedJwtWsMsg": "UNAUTHORIZED: Invalid or expired access token",
    "wsRateLimitCode": "RATE_LIMITED",
    "http429Triggered": true,
    "iceUnauthStatus": 401,
    "iceTtlSeconds": 600,
    "iceTurnConfigured": true,
    "secretLeakedInLogs": false,
    "secretLeakedInIce": false,
    "metricsUnauthStatus": 401,
    "metricsWrongTokenStatus": 401,
    "metricsAuthStatus": 200,
    "metrics429Triggered": true,
    "closeRoomHttpStatus": 200,
    "closeRoomWsReason": "room-closed",
    "closeRoomSocketDisconnected": true
  }
}
```

---

# Final Production-Readiness Audit (Stage 6+ — 2026-12-08)

**Scope:** Full docs rewrite, fresh-clone verification, full suite, secrets scan, and live re-test of the deployed service at `https://meetsignal-webrtc-signaling-server.onrender.com`.

## Final Readiness Score: **8.8 / 10** — Go for single-instance production

_(Prior Stage 5C score: 8.4/10. Raised for: meeting history + audit logs, live captions, virtual background, PiP, speaker view, file share, raise hand, health bars, reconnect overlay, refreshed docs, and a clean `npm audit --omit=dev` result — lowered slightly pending deploy of the `/call/` route fix below.)_

## Verification results (real output)

| Check                                                                 | Result                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`                                                        | PASS (0 errors)                                                                                                                                                                                                                                                                                                                                                                                           |
| `npm run typecheck`                                                   | PASS (all 3 workspaces)                                                                                                                                                                                                                                                                                                                                                                                   |
| `npm run format:check`                                                | PASS                                                                                                                                                                                                                                                                                                                                                                                                      |
| `npm test`                                                            | PASS — shared 2/2, API Jest **96/96** (13 suites), web Vitest **24/24** (6 files)                                                                                                                                                                                                                                                                                                                         |
| `npm audit --omit=dev --audit-level=high`                             | **0 vulnerabilities**                                                                                                                                                                                                                                                                                                                                                                                     |
| `npm run build`                                                       | PASS (all workspaces)                                                                                                                                                                                                                                                                                                                                                                                     |
| Fresh clone (`git clone` → `npm install` → `migrate` → `seed` → boot) | PASS — `npm install` (incl. `postinstall` shared build + `prisma generate`), `migrate` "Already in sync" (migrations already applied to Neon dev), `seed` "3 demo users, 3 seeded rooms", API booted on alt port with all routes mapped + Postgres connected, web served 200 on `/` and `/login`                                                                                                          |
| Secrets scan (tracked files + `apps/web/dist` bundle)                 | CLEAN — no `.env` tracked, no private keys/tokens/passwords in source or bundle; only public schema/doc URLs                                                                                                                                                                                                                                                                                              |
| Playwright E2E (local, fake media)                                    | PASS — all 3 `call.spec.ts` tests + `demo.spec.ts` pass **when given ≥ ~2 min/test** (the committed 90s timeout is too tight on this machine/Neon latency; tests pass at `--timeout=240000–300000`). Two-browser call covers register→create→guest invite→A/V→mute→P2P chat→screen share→diagnostics→kick→leave with zero console errors; offline-mid-call recovery and waiting-room admit/deny also pass |
| Live `GET /health`                                                    | 200 `{"status":"ok"}`                                                                                                                                                                                                                                                                                                                                                                                     |
| Live `GET /ready`                                                     | 200 — `database.status: "up"` (38ms), `cache.mode: "in-memory"`                                                                                                                                                                                                                                                                                                                                           |
| Live `GET /` and `/login`                                             | 200 `text/html` (SPA + fallback)                                                                                                                                                                                                                                                                                                                                                                          |
| Live `GET /metrics`                                                   | **401** without token (METRICS_TOKEN enforced in prod)                                                                                                                                                                                                                                                                                                                                                    |
| Live CSP header                                                       | Verified — matches `app.setup.ts` incl. `wasm-unsafe-eval`, `worker-src blob:`, `connect-src 'self' wss: ws:`; HSTS present                                                                                                                                                                                                                                                                               |
| Live `/auth/demo-config`                                              | `demoMode:false` — demo UI intentionally disabled in prod                                                                                                                                                                                                                                                                                                                                                 |
| Live two-browser call (Playwright vs Render)                          | PARTIAL — host register→create→join→invite mint→guest page load all worked; **guest invite navigation exposed a real bug (below)**; media path not fully exercised before the run was stopped                                                                                                                                                                                                             |

## Critical finding & fix (this audit)

**Guest invite links and room-page refreshes were broken in production.** The SPA route `/rooms/:slug` collided with the REST route `GET /rooms/:slug`, and `ServeStaticModule` excludes `/rooms/{*any}` — so top-level navigation to `/rooms/<slug>?invite=...` returned raw JSON instead of `index.html` (confirmed live: guest page rendered join-info JSON). Room-page refresh had the same problem.

**Fix applied (uncommitted):** SPA route moved to `/call/:slug` — `apps/web/src/App.tsx`, `LobbyPage.tsx` (create/join/link/paste handling, accepts legacy `/rooms/` links), `RoomPage.tsx` redirect, and API `invitePath` in `rooms.service.ts`. Verified: `GET /call/x` → 200 HTML, `GET /rooms/x` → 401 JSON (API intact); `rooms.service.spec` 8/8 and `App.test.tsx` 8/8 pass; typecheck/lint/build clean. **Requires deploy + live re-verification of the guest-invite flow.**

## UNVERIFIED items (require manual/external checks)

- **TURN relay media path** — Metered credentials are configured (`iceTurnConfigured` expected true) but actual relay media requires a restrictive-NAT client (e.g., mobile data). Two local browsers connect via host/srflx candidates; the `relay` candidate path is implemented + unit-covered but not proven end-to-end.
- **Live captions** — requires real microphone speech; browser SpeechRecognition also routes audio through the browser vendor.
- **Virtual background blur** — MediaPipe wasm loads same-origin (CSP allows `wasm-unsafe-eval`); GPU/CPU behavior on real cameras unverified in CI.
- **P2P file share > trivial sizes** — protocol implemented + chunked; large-file transfer over real WAN unverified.
- **Picture-in-Picture** — browser support varies; implemented with feature-detection.
- **Multi-user live call on Render** — signaling verified to the invite-navigation step; full in-call media on the live deployment pending the `/call/` fix deploy.
- **Demo mode on live** — `demoMode:false` by design; demo credentials only work locally/with `DEMO_MODE=true`.

## Docs status

`README.md` (rewritten: screenshots refreshed from current UI, feature list, Mermaid architecture, multi-OS setup, env tables, testing/design), `docs/DEPLOYMENT.md`, `docs/MAINTENANCE.md`, `docs/TROUBLESHOOTING.md`, `docs/INTERVIEW_NOTES.md`, `docs/RESUME_CLAIMS.md` created; `docs/ARCHITECTURE.md` updated (MeetingHistory/AuditLog models, demo migration, Future Work = Redis multi-instance, SIP gateway, true E2EE). Every README claim was checked against the code.
