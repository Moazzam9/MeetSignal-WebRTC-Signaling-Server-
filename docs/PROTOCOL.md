# MeetSignal Signaling Protocol (v1

Versioned WebRTC signaling protocol over Socket.IO `v: 1``)

---

## 1. Transport & Handshake Authenticatio

- **\*Transport*** Socket.IO (WebSocket + HTTP polling upgrade fallback
- **\*CORS*** Enforced against the configured`CORS_ORIGIN`` allowlis
- **\*Heartbeat***`pingInterval: 10000ms``,`pingTimeout: 5000ms`
- **\*Horizontal Scaling*** Uses`@socket.io/redis-adapter`` (pub/sub via`ioredis``) when`REDIS_URL`` is configured; falls back to the built-in single-instance adapter when`REDIS_URL`` is unset

Every client**\*mus*** authenticate during the Socket.IO handshake using either a user JWT or a signed guest invite

### Option A — Registered User (JWT

```json
{
  "auth": {
    "token": "<JWT access token>"
  }
}
```

_\_(Alternatively,`Authorization: Bearer <JWT access token>`` header._

### Option B — Guest Invite Lin

```json
{
  "auth": {
    "inviteToken": "<HMAC-SHA256 signed invite token>",
    "guestName": "Guest Sam"
  }
}
```

- `guestName`` must be 2–64 characters
- Invalid, missing, or expired handshake credentials are rejected before connection with`connect_error`` `UNAUTHORIZED: ...``)

---

## 2. Per-Peer Session State Machin

```mermaid
stateDiagram-v2
    [*] --> connecting
    connecting --> connected: join succeeds
    connecting --> closed: join rejected
    connected --> reconnecting: abrupt socket disconnect
    connected --> closed: leave / kick / idle timeout / superseded
    reconnecting --> connected: same participant reconnects within grace window
    reconnecting --> closed: grace window expires (timeout)
    closed --> [*]
```

- **\*Room capacity*** Maximum**\**** active peers per room `MAX_ROOM_PARTICIPANTS = 4``)
- **\*Duplicate-tab handling*** If the same authenticated user `user:<id>``) joins the same room from a second socket while already`connected``, the server emits`error`` `DUPLICATE_SESSION``) to the previous socket, removes it from the room, and disconnects it while transferring the active peer slot to the new socket
- **\*Stale session & empty room cleanup*** A periodic sweeper closes`reconnecting`` sessions whose`SIGNALING_RECONNECT_GRACE_MS`` deadline elapsed and`connected`` sessions idle beyond`SIGNALING_SESSION_TTL_MS``, broadcasts`peer-left`` `reason: "timeout"``), and deletes empty room runtime state

---

## 3. Authorization & Rate Limiting Rule

- **\*Fail-closed room scoping*** Every event `offer``,`answer``,`ice-candidate``,`leave``,`chat``,`chat-history``,`mute-state``,`kick``,`lock``,`admit``,`deny``,`admit-all``,`set-waiting-room``,`set-role``,`mute-request``,`mute-response``,`set-permissions``,`screen-share``) verifies the socket is currently`connected`` in`payload.roomSlug``. A participant held in the**\*waiting roo*** is never`connected``, so it cannot signal, chat, or observe peers
- **\*Same-room peer targeting***`offer``,`answer``, and`ice-candidate`` verify`targetPeerId`` belongs to an active peer in the**\*sam*** room `targetPeerId !== sender.peerId``). Server overwrites/attaches authoritative`fromPeerId``
- **\*Host-only actions*** Only peers with`role: "HOST"`` may emit`lock``,`set-role``,`set-waiting-room``,`set-permissions``, or close the room via`POST /rooms/:slug/close``
- **\*Staff (host + moderator) actions***`kick``,`admit``,`deny``,`admit-all``, and`mute-request`` require`role: "HOST"``**\*o***`role: "MODERATOR"``. A moderator may only remove `kick``) or mute-request a`PARTICIPANT``; the server rejects any attempt to remove the host, a moderator, or to change roles/waiting-room/permissions
- **\*Moderation is server-authoritative per event*** Admission, role assignment, blocks, locks, permissions, and room expiry are decided and persisted server-side; clients only render the resulting broadcast events
- **\*Per-socket throttling*** Fixed-window rate limiter `SIGNALING_RATE_LIMIT_MAX`` events per`SIGNALING_RATE_LIMIT_WINDOW_MS``, default`30`` events /`5000ms``) emits`error`` `RATE_LIMITED``) when exceeded.`chat`` additionally enforces a stricter 12 messages / 10000ms per-socket rate limit and a 1000-character message limit

---

## 4. Event Catalog & Payload Schemas `v: 1``

### 4.1`join`` (Client → Server, with Ack

Request

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "passcode": "optional-room-passcode"
}
```

Success Ack `JoinAckPayload``)

```json
{
  "ok": true,
  "v": 1,
  "roomSlug": "abc123xy",
  "locked": false,
  "self": {
    "peerId": "peer_9f8a7b6c5d4e",
    "displayName": "Alice",
    "role": "HOST",
    "guest": false,
    "audioMuted": false,
    "videoMuted": false,
    "state": "connected"
  },
  "peers": [],
  "chatHistory": []
}
```

Failure Ack

```json
{
  "ok": false,
  "v": 1,
  "error": {
    "code": "ROOM_FULL",
    "message": "Room participant limit (4) reached"
  }
}
```

The success Ack also carries the admission decision and room policy:`admission`` `"admitted" | "waiting"``),`waitingRoomEnabled``,`waitingPeers`` (staff only),`locked``, and`permissions`` `{ chat, screenShare }``). When`admission`` is`"waiting"`` the Ack contains`peers: []``,`waitingPeers: []``, and empty`chatHistory`` so a waiting guest learns nothing about the room. Joins into an expired room are rejected with`ROOM_CLOSED``; guest joins that exceed a link's`maxUses`` are rejected with`INVITE_EXHAUSTED``

### 4.2`peer-joined`` (Server → Room, excluding joining socket

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "peer": {
    "peerId": "peer_1a2b3c4d5e6f",
    "displayName": "Bob",
    "role": "PARTICIPANT",
    "guest": false,
    "audioMuted": false,
    "videoMuted": false,
    "state": "connected"
  }
}
```

### 4.3`offer`` (Client → Server → Target Peer

Client sends

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "targetPeerId": "peer_1a2b3c4d5e6f",
  "sdp": {
    "type": "offer",
    "sdp": "v=0\r\n..."
  }
}
```

Server relays to`targetPeerId`` (with authoritative`fromPeerId``)

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "targetPeerId": "peer_1a2b3c4d5e6f",
  "fromPeerId": "peer_9f8a7b6c5d4e",
  "sdp": {
    "type": "offer",
    "sdp": "v=0\r\n..."
  }
}
```

### 4.4`answer`` (Client → Server → Target Peer

Client sends

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "targetPeerId": "peer_9f8a7b6c5d4e",
  "sdp": {
    "type": "answer",
    "sdp": "v=0\r\n..."
  }
}
```

Server relays to`targetPeerId`` with`fromPeerId``

### 4.5`ice-candidate`` (Client → Server → Target Peer

Client sends

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "targetPeerId": "peer_1a2b3c4d5e6f",
  "candidate": {
    "candidate": "candidate:1 1 UDP 2122252543 ...",
    "sdpMid": "0",
    "sdpMLineIndex": 0,
    "usernameFragment": "abcd"
  }
}
```

Server relays to`targetPeerId`` with`fromPeerId``

### 4.6`chat`` (Client → Server → Room) &`chat-history`

WebRTC DataChannels remain the primary live P2P delivery path; signaling`chat`` stores messages in a bounded per-room in-memory history `ROOM_CHAT_HISTORY_LIMIT = 50``, max 1000 chars, 12 messages / 10s rate limit) and broadcasts to room peers so late joiners and peers with blocked DataChannels converge by message`id``

Client sends

```json
{
  "v": 1,
  "id": "optional-client-uuid",
  "roomSlug": "abc123xy",
  "message": "Hello everyone"
}
```

Server authorizes joined membership `assertJoinedPeer``), appends to bounded room history, and broadcasts to room

```json
{
  "v": 1,
  "id": "optional-client-uuid",
  "roomSlug": "abc123xy",
  "message": "Hello everyone",
  "fromPeerId": "peer_9f8a7b6c5d4e",
  "displayName": "Alice",
  "sentAt": "2026-12-06T11:00:00.000Z"
}
```

#### `chat-history`` (Joined Participant → Server, with Ack

Returns the bounded room history `{ ok: true, v: 1, messages }``). Non-members or sockets not joined to`roomSlug`` are rejected with`NOT_IN_ROOM``

### 4.7`mute-state`` (Client → Server → Room

Client sends

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "audioMuted": true,
  "videoMuted": false
}
```

Server updates peer state and broadcasts to room

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "peerId": "peer_9f8a7b6c5d4e",
  "audioMuted": true,
  "videoMuted": false
}
```

### 4.8`lock`` (Host → Server → Room

Host sends

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "locked": true
}
```

Server broadcasts to room

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "locked": true,
  "byPeerId": "peer_9f8a7b6c5d4e"
}
```

### 4.9`kick`` (Host → Server → Target & Room

Host sends

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "targetPeerId": "peer_1a2b3c4d5e6f",
  "reason": "Removed by host"
}
```

Server emits`kick`` directly to`targetPeerId`` (adding`byPeerId``), disconnects the target socket, and broadcasts`peer-left`` `reason: "kicked"``) to remaining room peers

### 4.10`leave`` (Client → Server

```json
{
  "v": 1,
  "roomSlug": "abc123xy"
}
```

### 4.11`peer-left`` (Server → Room

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "peerId": "peer_1a2b3c4d5e6f",
  "reason": "left"
}
```

`reason`` is one of`"left" | "kicked" | "timeout" | "room-closed" | "superseded"``

### 4.12`room-closed`` (Server → Active Room Sockets on REST Close

Emitted to all active sockets in the room when the host closes the room via`POST /rooms/:slug/close``, followed immediately by socket leave, disconnection, and runtime room deletion

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "reason": "room-closed",
  "closedAt": "2026-12-06T11:30:00.000Z"
}
```

### 4.13`error`` (Server → Client

```json
{
  "v": 1,
  "code": "NOT_IN_ROOM",
  "message": "You must join this room before signaling",
  "event": "offer"
}
```

Error codes:`UNAUTHORIZED``,`FORBIDDEN``,`INVALID_PAYLOAD``,`UNSUPPORTED_VERSION``,`NOT_IN_ROOM``,`ROOM_NOT_FOUND``,`ROOM_CLOSED``,`ROOM_LOCKED``,`ROOM_FULL``,`INVALID_PASSCODE``,`INVALID_TARGET``,`RATE_LIMITED``,`DUPLICATE_SESSION``,`KICKED``,`WAITING_DENIED``,`INVITE_EXHAUSTED``

---

### 4.14 Waiting Room Admission (Stage 5E

When`waitingRoomEnabled`` is`true``, any arriving non-host, non-moderator is held in a server-side lobby instead of becoming a room member. Waiting sockets join**\*n*** Socket.IO room, receive no`peer-joined```peer-left```chat```mute-state`` traffic, and cannot relay`offer```answer```ice-candidate``,`chat``, or`chat-history`` (each of those rejects with`NOT_IN_ROOM``)

#### `waiting-updated`` (Server → Staff Sockets

Broadcast to the host and moderators whenever the wait queue changes (arrival, disconnect, admit, deny, waiting-room toggle)

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "waitingPeers": [
    {
      "peerId": "peer_77c1...",
      "displayName": "Guest Carol",
      "role": "PARTICIPANT",
      "guest": true,
      "audioMuted": false,
      "videoMuted": false,
      "state": "waiting"
    }
  ],
  "waitingRoomEnabled": true
}
```

#### `admit`` (Staff → Server) /`admit-all`` (Staff → Server

```json
{ "v": 1, "roomSlug": "abc123xy", "targetPeerId": "peer_77c1..." }
```

```json
{ "v": 1, "roomSlug": "abc123xy" }
```

Server adds the target socket(s) to the room runtime, emits`admitted`` to each admitted socket with sender param`admission: "admitted"``, broadcasts`peer-joined`` to the remaining room, and re-broadcasts`waiting-updated``.`admit```admit-all`` are restricted to staff; a non-host/non-moderator receives`FORBIDDEN``

#### `admitted`` (Server → Admitted Socket

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "self": {
    "peerId": "peer_77c1...",
    "displayName": "Guest Carol",
    "role": "PARTICIPANT",
    "guest": true,
    "audioMuted": false,
    "videoMuted": false,
    "state": "connected"
  },
  "peers": [],
  "locked": false,
  "chatHistory": [],
  "permissions": { "chat": "EVERYONE", "screenShare": "EVERYONE" }
}
```

#### `deny`` (Staff → Server) /`denied`` (Server → Denied Socket

```json
{ "v": 1, "roomSlug": "abc123xy", "targetPeerId": "peer_77c1...", "reason": "optional" }
```

The denied socket receives`denied``, is removed from the room, and disconnected `error`` code`WAITING_DENIED`` is available for clients that prefer it)

#### `set-waiting-room`` (Host → Server → Staff

```json
{ "v": 1, "roomSlug": "abc123xy", "enabled": true }
```

Host-only. Persisted to PostgreSQL. Enabling the waiting room**\*admits nobody retroactivel***; disabling it flushes the queue into the room and emits`admitted`` +`peer-joined`` for each

---

### 4.15 Moderator Role & Participant Management (Stage 5E

#### `set-role`` (Host → Server → Room) →`role-changed`

Host promotes/demotes a participant. Moderator roles persist in`room_members`` and are restored on rejoin

```json
{ "v": 1, "roomSlug": "abc123xy", "targetPeerId": "peer_aa11...", "role": "MODERATOR" }
```

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "peerId": "peer_aa11...",
  "role": "MODERATOR",
  "byPeerId": "peer_9f8a..."
}
```

`role`` is`"MODERATOR" | "PARTICIPANT"``. Rejected with`FORBIDDEN`` for non-hosts and for attempts to change the host role `INVALID_TARGET```FORBIDDEN``)

#### `mute-request`` (Staff → Target) →`mute-response`` (Target → Room

```json
{ "v": 1, "roomSlug": "abc123xy", "targetPeerId": "peer_1a2b..." }
```

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "targetPeerId": "peer_1a2b...",
  "byPeerId": "peer_9f8a...",
  "byName": "Alice"
}
```

The target must**\*accep***; the server never force-mutes

```json
{ "v": 1, "roomSlug": "abc123xy", "accepted": true }
```

#### `set-permissions`` (Host → Server → Room) →`permissions-changed`

```json
{ "v": 1, "roomSlug": "abc123xy", "chat": "STAFF", "screenShare": "EVERYONE" }
```

```json
{
  "v": 1,
  "roomSlug": "abc123xy",
  "chat": "STAFF",
  "screenShare": "EVERYONE",
  "byPeerId": "peer_9f8a..."
}
```

`chat```screenShare`` are`"EVERYONE" | "STAFF"``. Host-only, persisted to PostgreSQL. Non-staff`chat`` is rejected server-side;`screen-share`` is gated by the same permission

---

### 4.16 Invite Expiry, Max-Uses & Room TTL (Stage 5E

- **\*Guest invite link*** `POST /rooms/:slug/invites``) carry a signed`jti``. Each redemption is recorded in`room_invites`` `uses`` incremented). When a link declares`maxUses``, further redemptions with that`jti`` are rejected with`INVITE_EXHAUSTED`` —**\*even under a new`guestName`*** — and this survives API restarts
- **\*Kicking a guest blocks the invite`jti`***; kicking a registered user blocks their`userId`` `room_blocks``). Blocked identities cannot rejoin under any new display name
- **\*Room TTL***`POST /rooms`` accepts an optional`expiresInSeconds`` (300–604800). Expired rooms reject`join`` with`ROOM_CLOSED``, and the periodic sweep evicts every active peer and waiter via the same`room-closed`` eviction path used by REST close

---

## 5. Sequence Diagram

### 5.1 Two-Peer Join & WebRTC Offer / Answer / ICE Exchang

```mermaid
sequenceDiagram
    participant A as Peer A (Host)
    participant GW as SignalingGateway
    participant B as Peer B (Participant)

    A->>GW: Socket.IO Handshake (auth.token)
    GW-->>A: Connected
    A->>GW: join { v: 1, roomSlug }
    GW-->>A: Ack { ok: true, self, peers: [] }

    B->>GW: Socket.IO Handshake (auth.token or inviteToken)
    GW-->>B: Connected
    B->>GW: join { v: 1, roomSlug, passcode }
    GW-->>B: Ack { ok: true, self, peers: [A] }
    GW-->>A: peer-joined { v: 1, roomSlug, peer: B }

    A->>GW: offer { v: 1, roomSlug, targetPeerId: B, sdp }
    GW-->>B: offer { v: 1, roomSlug, targetPeerId: B, fromPeerId: A, sdp }
    B->>GW: answer { v: 1, roomSlug, targetPeerId: A, sdp }
    GW-->>A: answer { v: 1, roomSlug, targetPeerId: A, fromPeerId: B, sdp }
    A->>GW: ice-candidate { v: 1, roomSlug, targetPeerId: B, candidate }
    GW-->>B: ice-candidate { v: 1, roomSlug, targetPeerId: B, fromPeerId: A, candidate }
```

### 5.2 Host Lock / Kick & Abrupt Disconnect Cleanu

```mermaid
sequenceDiagram
    participant H as Host
    participant GW as SignalingGateway
    participant P as Participant

    H->>GW: lock { v: 1, roomSlug, locked: true }
    GW-->>H: lock { v: 1, roomSlug, locked: true, byPeerId: H }
    GW-->>P: lock { v: 1, roomSlug, locked: true, byPeerId: H }

    H->>GW: kick { v: 1, roomSlug, targetPeerId: P }
    GW-->>P: kick { v: 1, roomSlug, targetPeerId: P, byPeerId: H }
    GW--xP: Disconnect socket
    GW-->>H: peer-left { v: 1, roomSlug, peerId: P, reason: "kicked" }

    Note over H,GW: If Host disconnects abruptly,<br/>session moves connected -> reconnecting.<br/>After grace window expires:
    GW->>GW: sweepExpiredSessions() -> closed & cleanup empty room
```
