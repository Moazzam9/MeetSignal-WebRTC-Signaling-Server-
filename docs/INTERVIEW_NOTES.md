# MeetSignal — Design Decisions & Interview Notes

Honest engineering notes for interviews: what was built, why, what broke, and what I'd do differently.

---

## Key design decisions

### 1. Full-mesh WebRTC, not an SFU

Rooms are capped at 4 participants (`MAX_ROOM_PARTICIPANTS = 4`). A Selective Forwarding Unit (mediasoup/Janus/LiveKit) adds a always-on media server, operational cost, and a bandwidth bottleneck — unjustified at this scale. Mesh keeps media P2P (better latency, no server egress cost) at the price of O(n²) upstream bandwidth, acceptable for ≤4. The cap is enforced **server-side** in `SignalingService.joinRoom`, not just in the UI.

### 2. Socket.IO for signaling instead of raw WebSocket

Chosen for built-in rooms/namespaces, automatic reconnection with **Connection State Recovery** (missed events replayed after brief drops), heartbeat ping/pong, and `@socket.io/redis-adapter` readiness for future horizontal scaling. Trade-off: an HTTP-polling fallback path and a heavier handshake than bare WS — mitigated by `maxHttpBufferSize: 64KB` and versioned `v: 1` Zod-validated payloads.

### 3. Single-instance constraint (ADR-001)

All authoritative signaling state — room maps, peer sessions, kick/block lists, locks, rate-limit windows — lives in the Node heap. Running >1 replica causes split-brain (rooms exceeding capacity, kicks not propagating). Rather than half-migrate to Redis, the deployment pins **1 instance** and logs a warning when `REDIS_URL` is set. This is a deliberate, documented trade-off: correctness now, Redis-backed shared state as the first future-work item.

### 4. Same-origin deployment

The NestJS API serves the Vite build via `ServeStaticModule`. This eliminates the entire class of cross-origin cookie/CORS/WebSocket problems — auth cookies are first-party `httpOnly`, CSP is simple, and Socket.IO needs no extra origin config. Cost: the frontend can't be deployed to a separate CDN without revisiting `SameSite` cookie flags (noted in Future Work).

### 5. Signaling security model

- **Handshake auth:** JWT (registered users) or HMAC-signed invite token + guest name (guests) — rejected before the socket connects.
- **Server-stamped sender:** clients never assert their own `fromPeerId`; the gateway overwrites it, preventing peer-identity spoofing.
- **Bounded payloads:** 32kb HTTP JSON, 64KB WS frames, 32KB SDP caps — probed live (413 / transport close / `INVALID_PAYLOAD`).
- **Rate limits:** global ThrottlerGuard + per-socket sliding window + per-user room-creation limit.

### 6. Media plane choices

- `replaceTrack` for mic/camera/screen-share/device-switching — swaps the sender track **without renegotiation**, so toggles are instant and glitch-free.
- Perfect Negotiation (deterministic polite/impolite by peer-id sort) + serialized per-peer signaling chains + ICE candidate buffering — handles glare, out-of-order candidates, and pre-session signaling without dropping events.
- Adaptive bitrate via `RTCRtpSender.setParameters()` with hysteresis — steps down under sustained loss/high RTT instead of oscillating.
- TURN credentials: HMAC ephemeral (coturn REST style) **or** static provider creds — issued per-client by `GET /rtc/ice-servers`, never exposing the secret.

### 7. Persistence choices

- Argon2id password hashing; opaque random refresh tokens stored SHA-256-hashed with **token families** — reuse of a rotated token revokes the whole family (theft detection).
- Guest identity is keyed by signed invite `jti`, **never** display name — so kicked guests can't evade blocks by renaming.
- Room governance state (lock, waiting room, permissions, roles, blocks, invite usage, expiry) is persisted in Postgres so it survives restarts and empty-room cleanup.
- `MeetingHistory` (upsert on every close path) + append-only `AuditLog` for moderation events — fire-and-forget writes that can never block a signaling action.

---

## The three hardest bugs

### 1. Render CI: `nest: not found` during build

**Symptom:** every push failed CI at the build step with `sh: nest: not found` / `tsc: not found`.
**Root cause:** Render (and CI-like environments) install with `npm ci --omit=dev`, stripping `typescript`, `@nestjs/cli`, `vite`, and the Prisma CLI needed to compile the monorepo.
**Fix:** build command `npm ci --include=dev && npm run build` — dev dependencies are required _at build time_ even though they're absent at runtime. Documented in `docs/DEPLOYMENT.md`.

### 2. Helmet CSP silently breaking the deployed app

**Symptom:** deployed SPA loaded, but all API calls and the WebSocket failed with CSP violations; later, virtual-background blur failed because `WebAssembly.instantiate` was blocked.
**Root cause:** the API was originally a strict JSON service with `default-src 'none'`. When it began serving the SPA, the policy had to be rewritten for browser needs: `connect-src 'self' wss: ws:` (REST + Socket.IO), `media-src 'self' blob:` (camera/screen previews), `img-src data: blob:`, Google Fonts origins, `'wasm-unsafe-eval'` in `script-src` (WASM), and `worker-src blob:` (MediaPipe workers). The Stage 5 hardening spec asserting the old CSP had to be updated — a reminder that **tests encode assumptions; changing security policy means updating the tests that assert it**.

### 3. HMAC vs. static TURN credentials

**Symptom:** deployed app showed "TURN relay is not configured" despite the user having Metered.ca credentials.
**Root cause:** `issueIceServers` only enabled TURN when `TURN_URLS` **and** `TURN_SECRET` were set — it generates time-limited HMAC credentials (coturn REST API style). Metered provides a **static** username/credential pair that the code had nowhere to put.
**Fix:** added `TURN_USERNAME`/`TURN_CREDENTIAL` env vars and a fallback path — HMAC when `TURN_SECRET` exists, static creds otherwise, `turnConfigured` true for either. Key detail: when **both** are set, HMAC wins — documented so operators don't set conflicting vars.

---

## Trade-offs I'm upfront about

- **In-memory signaling state** means no horizontal scaling yet — honest limitation, mitigated by the 1-instance pin and ADR.
- **Live captions** use the browser SpeechRecognition API — convenient but routes audio through the browser vendor (Chrome → Google). Not suitable where audio privacy is mandated; a self-hosted Whisper/WebRTC-inserted pipeline would be the upgrade path.
- **MediaPipe blur** is CPU/GPU-heavy (canvas compositing at ≤640px/30fps) — fine for laptops, heavy on weak devices; it's opt-in per call.
- **No SFU** means mesh bandwidth grows quadratically — fine at 4 peers, would need revisiting at 6–8+.
- **File share over DataChannel** is P2P and capped at 5MB — no server storage, no persistence; large files need a different design.
- **`'unsafe-inline'` in script-src/style-src** weakens CSP vs. a nonce/hash-based policy — acceptable for the Vite bundle today, tighten later.

---

## 15 likely interview questions

1. **Why full mesh instead of an SFU?** — ≤4 participants; mesh = lower latency, zero media-server cost; SFU complexity unjustified. Cap enforced server-side.
2. **How do you prevent two peers from glare-negotiating at once?** — Perfect Negotiation: deterministic polite/impolite by peer-id comparison, `makingOffer` rollback, serialized per-peer signaling chain.
3. **What happens when a user's socket drops mid-call?** — Session → `reconnecting` within `SIGNALING_RECONNECT_GRACE_MS`; Socket.IO Connection State Recovery replays missed events; client resumes peers + ICE restart, or re-joins fresh and resyncs.
4. **How is room capacity enforced safely?** — Server-side check in `joinRoom` before ACK; single-instance heap state makes it atomic enough today (multi-instance needs Redis — documented).
5. **How do guest invites work without accounts?** — HMAC-SHA256 signed token binding `{roomId, slug, jti}` with expiry + optional `maxUses`; guests get a signed `jti` identity used for blocks (not display name).
6. **How do you stop a kicked user rejoining?** — `room_blocks` keyed by `userId` (registered) or `inviteJti` (guest) — survives restart, immune to rename evasion.
7. **Why Argon2id and opaque refresh tokens?** — Argon2id for password hashing; refresh tokens are random opaque values stored SHA-256-hashed with token families — DB leak doesn't expose usable tokens, and reuse revokes the family.
8. **How does TURN credential issuance avoid leaking secrets?** — `/rtc/ice-servers` returns either short-lived HMAC credentials (coturn REST style, `TURN_TTL_SECONDS`) or provider static creds scoped to TURN only; the signing secret never leaves the server.
9. **What does your CSP allow and why?** — `'self'` + `wss:/ws:` for same-origin API+Socket.IO, `blob:`/`data:` for media/canvas, Google Fonts origins, `wasm-unsafe-eval` + `worker-src blob:` for MediaPipe. Trade-off: `unsafe-inline` for Vite output.
10. **How do you handle device switching mid-call?** — `RTCRtpSender.replaceTrack()` — no renegotiation; `devicechange` listener refreshes enumerations; speaker via `setSinkId` with fallback.
11. **How does adaptive bitrate work?** — `getStats()` every 2.5s → hysteresis controller → `setParameters()` target bitrate scaled by peer count/loss/RTT; steps down/up cleanly.
12. **What's your observability story?** — Pino JSON + correlation IDs + secret redaction, `/health`+`/ready`, Prometheus `/metrics` (bearer in prod), client telemetry endpoint.
13. **How do you test WebRTC without flaky browsers?** — Playwright with fake media devices runs real two-context calls (SDP/ICE/DataChannel/chat/screen-share/kick) in CI; unit tests cover the mesh state machine with mocked `RTCPeerConnection`.
14. **What breaks if you deploy 2 replicas today?** — Split-brain: heap-local room/peer/kick/lock/rate-limit state diverges; >4 peers per room possible; cross-pod routing fails. Hence `replicas = 1` + ADR-001; Redis migration is the fix.
15. **What would you build next?** — Redis-backed signaling state for horizontal scale, SIP gateway for PSTN interop, true E2EE (per-room key agreement) — in that order of user value vs. cost.
