# MeetSignal Architecture & Decisions

MeetSignal is a full-mesh WebRTC video-room platform (`<= 4` participants per room) separating HTTP/WebSocket signaling orchestration (`apps/api`), browser peer-to-peer media/DataChannel management (`apps/web`), and shared protocol contracts (`packages/shared`).

---

## High-Level Component Topology

- **API & Signaling Service (`apps/api`):** NestJS + Express HTTP endpoints (`/auth`, `/rooms`, `/rtc/ice-servers`, `/rtc/telemetry`, `/health`, `/ready`, `/metrics`) plus Socket.IO WebSocket gateway (`SignalingGateway` / `SignalingService`) enforcing versioned `v: 1` signaling payloads, session state transitions (`connecting -> connected -> reconnecting -> closed`), bounded in-memory room chat history (`ROOM_CHAT_HISTORY_LIMIT = 50`), and room capacity caps (`MAX_ROOM_PARTICIPANTS = 4`).
- **Persistence (`Prisma` + Neon PostgreSQL):** Durable storage for `User`, `RefreshToken` (token family rotation/revocation), `Room` (including persisted `locked`, `waitingRoomEnabled`, `chatPermission`, `screenSharePermission`, and `expiresAt`), `RoomMember` (per-user `role`), `RoomBlock` (`userId`/`inviteJti`), `RoomInvite` (`jti`, `maxUses`, `uses`, `expiresAt`), `MeetingHistory` (one row per closed room with `startedAt`/`endedAt`/`durationSeconds`), and `AuditLog` (append-only moderation/security events with actor, action, JSON details).
- **Web Client (`apps/web`):** React + Tailwind design-token UI layered cleanly over `SignalingClient` (Socket.IO transport with reconnect token refresh & offline handling), `WebRtcMeshManager` (Perfect Negotiation, ICE buffering, adaptive `RTCRtpSender` bitrate control, `replaceTrack` screen sharing & device switching, `setSinkId` output selection, remote track teardown handling, automatic/manual TURN relay fallback, `meetsignal-chat` DataChannel + server history convergence, `getStats()` diagnostics & quality scoring), and `useRoomCall`.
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

## Database Schema Notes (Stage 5E)

Stage 5E adds durable room-governance state. All changes ship as Prisma migrations (`apps/api/prisma/migrations`) that apply cleanly to a fresh database and to the existing one.

| Migration                                   | Change                                                                                                                                                                |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261207120000_waiting_room`               | `rooms.waitingRoomEnabled BOOLEAN NOT NULL DEFAULT false`                                                                                                             |
| `20261207130000_moderator_role`             | `room_members.role` (`RoomRole` enum: `HOST`/`MODERATOR`/`PARTICIPANT`, default `PARTICIPANT`)                                                                        |
| `20261207140000_participant_management`     | `room_blocks` table (`userId` / `inviteJti`, unique per room) + `rooms.chatPermission` / `rooms.screenSharePermission` (`RoomPermission`: `EVERYONE`/`STAFF`)         |
| `20261207150000_room_locked_state`          | `rooms.locked BOOLEAN NOT NULL DEFAULT false`                                                                                                                         |
| `20261207160000_room_expiry`                | `rooms.expiresAt TIMESTAMP(3)` (nullable room TTL)                                                                                                                    |
| `20261207170000_invite_max_uses`            | `room_invites` table: `jti` (unique), `roomId`, `maxUses` (nullable), `uses` (default 0), `expiresAt`, `createdAt`, FK `roomId -> rooms(id) ON DELETE CASCADE`        |
| `20261207180000_demo_mode`                  | `users.isDemo` + `rooms.isSeeded` flags (demo accounts cannot change credentials or be deleted; demo users cannot close/reconfigure seeded rooms)                     |
| `20261208073740_meeting_history_audit_logs` | `meeting_history` (`roomId` unique, `startedAt`, `endedAt`, `durationSeconds`) and `audit_logs` (`roomId`, nullable `actorId`, `action`, JSON `details`, `createdAt`) |

Identity-keyed guarantees:

- **Blocks** are keyed by `userId` (registered users) or `inviteJti` (guests) — **never** by the editable `guestName` — with `@@unique([roomId, userId])` and `@@unique([roomId, inviteJti])`.
- **Invite usage** is tracked per `jti` in `room_invites.uses`, so `maxUses` caps and the resulting `INVITE_EXHAUSTED` rejection survive an API restart.
- **Moderator roles** persist in `room_members.role` and are restored when a user rejoins.

---

## Future Work (Deferred Items)

- **Multi-instance Redis signaling state:** Move `SignalingService.rooms`, `socketToPeer`, `kickedKeys`, `locked`, atomic `MAX_ROOM_PARTICIPANTS = 4` admission checks, bounded room chat history, and `SocketRateLimiter` sliding windows into Redis when `REDIS_URL` is configured, then lift the single-instance constraint (ADR-001).
- **SIP gateway / PSTN interop:** Bridge MeetSignal rooms to SIP/PSTN endpoints so external phone participants can join via a gateway (e.g. Janus/LiveKit SIP or a custom SIP UA), with DTMF and opus-only transcoding considerations.
- **True end-to-end encryption:** Today media is DTLS-SRTP encrypted browser-to-browser but keys are generated client-side without an authenticated key-exchange protocol, so a malicious signaling server could theoretically MITM keying material. E2EE would add an MLS/Double-Ratchet-style per-room key agreement verified out-of-band, plus per-sender keys so kicked participants lose access to future media.
- **WS `join` DB latency tuning:** Remove synchronous DB `roomMember.upsert` blocking from the Socket.IO `join` path (run membership persistence asynchronously or coalesce via short-lived room metadata cache invalidated on `closeRoom`, targeting `< 50ms` p95 join latency vs. `736ms` measured under burst).
- **Graceful drain:** On `SIGTERM`, notify active rooms with a typed server-draining event before shutdown.
- **Remaining Prometheus instrumentation & cardinality guard:** Instrument `chat-history`, `mute-state`, `lock`, `kick`, and `leave` WS latency histograms in `SignalingGateway`, and normalize unmatched HTTP 404 paths in `app.setup.ts` to `'unmatched'` to prevent Prometheus series explosion.
- **Transient peer presence broadcast & live coturn E2E:** Broadcast transient `reconnecting` / `resumed` peer states to room participants and run an automated CI E2E job against a live `coturn` relay container (`iceTransportPolicy: 'relay'`).
- **Cross-origin & offer idempotency refinements:** Support optional cross-site `sameSite=none` refresh cookie flags when API and web use distinct domains, and add optional idempotency deduplication on duplicate SDP offers.
