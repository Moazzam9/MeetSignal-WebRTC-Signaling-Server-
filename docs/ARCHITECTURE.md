# MeetSignal Architecture & Decisions

MeetSignal is a full-mesh WebRTC video-room platform (`<= 4` participants per room) separating HTTP/WebSocket signaling orchestration (`apps/api`), browser peer-to-peer media/DataChannel management (`apps/web`), and shared protocol contracts (`packages/shared`).

---

## High-Level Component Topology

- **API & Signaling Service (`apps/api`):** NestJS + Express HTTP endpoints (`/auth`, `/rooms`, `/rtc/ice-servers`, `/health`, `/ready`, `/metrics`) plus Socket.IO WebSocket gateway (`SignalingGateway` / `SignalingService`) enforcing versioned `v: 1` signaling payloads, session state transitions (`connecting -> connected -> reconnecting -> closed`), and room capacity caps (`MAX_ROOM_PARTICIPANTS = 4`).
- **Persistence (`Prisma` + Neon PostgreSQL):** Durable storage for `User`, `RefreshToken` (token family rotation/revocation), `Room`, and `RoomMember`.
- **Web Client (`apps/web`):** React + Tailwind design-token UI layered cleanly over `SignalingClient` (Socket.IO transport with reconnect token refresh), `WebRtcMeshManager` (Perfect Negotiation, ICE buffering, `replaceTrack` screen sharing, `meetsignal-chat` DataChannel, `getStats()` scoring), and `useRoomCall`.
- **Media Plane (P2P + External STUN/TURN):** Audio, video, screen share, and DataChannel text flow peer-to-peer between browsers using STUN and time-limited HMAC TURN credentials issued by `/rtc/ice-servers`; no media passes through the backend.

---

## ADR-001: Single-Instance In-Memory Signaling State

- **Status:** Accepted (Active constraint for Stage 5C deployment)
- **Context:** During Stage 3 and Stage 5, `RedisIoAdapter` (`@socket.io/redis-adapter`) and `CacheService` were added for optional `REDIS_URL` support, while authoritative runtime signaling structures — `SignalingService.rooms` (`RoomRuntime` maps, `kickedKeys`, `locked`, `peersByPeerId`), `socketToPeer`, and `SocketRateLimiter.windows` — remained stored in Node.js heap memory. Deploying multiple API replicas behind a load balancer when state is heap-local causes split-brain room counts (`> 4` participants total), cross-pod `resolveTargetPeer` lookup failures, inconsistent kicks/locks, and per-pod WebSocket throttle resets.
- **Decision:** Run MeetSignal strictly as a **single API instance (`replicas = 1`)** until distributed Redis-backed signaling state is implemented. When `REDIS_URL` is configured, `SignalingService.onModuleInit()` and `RedisIoAdapter.connectToRedisIfConfigured()` log an explicit startup warning reminding operators that signaling state remains in process memory.
- **Consequences:**
  - Single-instance deployments support ~100+ concurrent sockets cleanly with sub-5ms signaling offer relays and zero heap leaks, plus deterministic room closure eviction (`RoomsService.closeRoom -> SignalingGateway.evictRoomOnClose`).
  - Horizontal scaling across multiple API pods is explicitly unsupported until the Redis shared-state work below is completed.

---

## Future Work (Deferred from Stage 5C Audit)

- **Distributed multi-instance signaling state:** Move `SignalingService.rooms`, `socketToPeer`, `kickedKeys`, `locked`, atomic Lua `MAX_ROOM_PARTICIPANTS = 4` admission checks, and `SocketRateLimiter` sliding windows into Redis when `REDIS_URL` is configured.
- **WS `join` DB latency tuning:** Remove synchronous DB `roomMember.upsert` blocking from the Socket.IO `join` path (run membership persistence asynchronously or coalesce via short-lived room metadata cache invalidated on `closeRoom`, targeting `< 50ms` p95 join latency vs. `736ms` measured under burst).
- **Persistent host kick / lock state & guest kick evasion hardening:** Persist room lock and kicked user/invite identifiers in DB/Redis across empty-room sweeps and restarts, and key guest kicks beyond editable `guestName` (e.g., per-invite `jti` revocation or signed guest session IDs).
- **Complete Prometheus instrumentation & cardinality guard:** Instrument `chat`, `mute-state`, `lock`, `kick`, and `leave` WS handlers in `SignalingGateway`, and normalize unmatched HTTP 404 paths in `app.setup.ts` to `'unmatched'` to prevent Prometheus series explosion.
- **Reconnection peer presence & client resilience polish:** Broadcast transient `reconnecting` / `resumed` peer states to room participants, handle remote `track.onended`/`onmute` teardown in `VideoTile`, add speaker (`setSinkId`) + `devicechange` listeners in `DeviceCheckPanel`, and enforce adaptive `RTCRtpSender.setParameters()` bitrates in 4-way meshes.
- **Browser reconnect E2E & frontend coverage gates:** Add Playwright chaos E2E (`setOffline` + WebSocket drop recovery and live coturn relay verification) plus `@vitest/coverage-v8` thresholds in `apps/web/vite.config.ts` and `.github/workflows/ci.yml`.
- **Protocol & cross-origin refinements:** Converge DataChannel vs. WS `chat` history semantics, support optional cross-site `sameSite=none` refresh cookie flags when API and web use distinct domains, and add optional idempotency deduplication on duplicate SDP offers.
