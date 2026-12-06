# MeetSignal Security Architecture & Threat Model

This document describes MeetSignal's security architecture, trust boundaries, threat model, implemented mitigations, and the OWASP security review conducted during Stage 5 hardening.

---

## 1. Trust Boundaries

```text
+-----------------------------------------------------------------------+
| Untrusted Public Clients (Browser Web App / Socket.IO Clients)        |
|  - Auth forms, Guest invite URLs, WebRTC SDP/ICE, P2P DataChannel chat|
+-----------------------------+----------------------+------------------+
                              | HTTPS / WSS          | ICE / STUN / DTLS-SRTP
                              v                      v
+-----------------------------+--------+   +---------+------------------+
| MeetSignal API + Signaling Gateway   |   | Hosted STUN / TURN Relay   |
|  - Helmet CSP, CORS allowlist        |   |  - Time-limited HMAC-SHA1  |
|  - 32KB JSON / 64KB WS frame limits  |   |    REST credentials (TTL)  |
|  - Global JwtAuthGuard (fail-closed) |   +----------------------------+
|  - HTTP & Socket rate limiters       |
+-------------------+------------------+
                    | TLS (`sslmode=require`)
                    v
+-------------------+------------------+
| Neon PostgreSQL (User / Session /    |
| Room / RoomMember metadata)          |
+--------------------------------------+
```

### Trust Assumptions

- **WebRTC media & DataChannel payloads** are encrypted end-to-end between peers via DTLS-SRTP / SCTP over DTLS; the MeetSignal server never terminates or inspects media streams or P2P DataChannel chat.
- **Database** connections use Neon PostgreSQL over TLS (`sslmode=require`), separated cleanly into `development` and `production` Neon branches.
- **Secret management:** `JWT_ACCESS_SECRET`, `INVITE_SIGNING_SECRET`, `TURN_SECRET`, `METRICS_TOKEN`, and `DATABASE_URL` are supplied strictly via environment variables (never committed to Git).

---

## 2. Threat Model (STRIDE Summary)

| Category                   | Threat                                                                                                         | Control / Mitigation                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Spoofing**               | Forged JWTs, forged guest invite links, email enumeration on login                                             | Short-lived HS256 JWTs (`>= 32`-char secret) verified fail-closed in `JwtAuthGuard` and Socket.IO handshake middleware; HMAC-SHA256 signed guest invites verified with `crypto.timingSafeEqual`; dummy Argon2id verification on unknown email in `AuthService.login`.                                                                                                                                            |
| **Tampering**              | Cross-room signaling injection, peer impersonation, open redirect phishing                                     | Every `offer`, `answer`, `ice-candidate`, `mute-state`, `lock`, `kick`, `leave` passes Zod schema validation + protocol version (`v: 1`) + `SignalingService.assertJoinedPeer` + `resolveTargetPeer` (room-scoped); server overwrites `fromPeerId` / `peerId` / `byPeerId` from authenticated socket state; `sanitizeRedirectPath` blocks `//` and `\` open redirects.                                           |
| **Repudiation**            | Inability to trace abusive or failing requests/ws sessions across logs                                         | Every HTTP request and Socket.IO handshake binds a sanitized `X-Correlation-Id` (`AsyncLocalStorage` + Pino structured JSON + `HttpExceptionFilter` `requestId`), with passwords/cookies/tokens redacted.                                                                                                                                                                                                        |
| **Information Disclosure** | Secret leaks in logs/errors, cross-tenant room access, unauthorized `/metrics` or `/rtc/ice-servers` access    | Pino redacts `authorization`, `cookie`, `set-cookie`, `password`, `passcode`, `inviteToken`; `Room` queries authorize host vs participant roles; `/rtc/ice-servers` requires user JWT or valid guest invite; `/metrics` supports optional constant-time `METRICS_TOKEN`.                                                                                                                                         |
| **Denial of Service**      | Large HTTP/WS payloads, HTTP credential stuffing, WebSocket signaling floods, long-lived TURN credential abuse | Express `32kb` JSON / `16kb` URL-encoded body limits (`413 Payload Too Large` on violation); Socket.IO `maxHttpBufferSize: 64 * 1024`; Zod `sdp <= 32KB` and `candidate <= 2KB`; `@nestjs/throttler` route limits (`10/min` auth, `15/min` TURN & room join, `60/min` global) + `SocketRateLimiter` (`30 events / 5s`); `MAX_ROOM_PARTICIPANTS = 4`; ephemeral TURN credentials expire after `TURN_TTL_SECONDS`. |
| **Elevation of Privilege** | Participant kicking/locking/closing rooms, duplicate session hijack, kicked peer re-entry                      | `HOST`-only guards enforced both on REST (`close`, `invites`) and WebSocket (`kick`, `lock`); duplicate-tab connections supersede prior socket (`DUPLICATE_SESSION`); kicked `participantKey` is blocked from rejoining the room; Socket.IO `connectionStateRecovery` runs with `skipMiddlewares: false` so expired credentials cannot recover.                                                                  |

---

## 3. OWASP Codebase Security Review (Findings & Resolutions)

| ID         | OWASP Area                       | Finding                                                                                                                                                                                                                                                       | Resolution / Justification                                                                                                                                                                                                                                                            |
| ---------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SEC-01** | Authentication (A07)             | `AuthService.login` returned immediately when email did not exist vs running Argon2id verification for existing emails, creating a measurable timing side-channel.                                                                                            | **Fixed:** `AuthService.login` now executes `verifySecret(DUMMY_ARGON2ID_HASH, dto.password)` before returning generic `401 Invalid email or password`.                                                                                                                               |
| **SEC-02** | Access Control / Redirects (A01) | `LoginPage` and `RegisterPage` checked `redirectTarget.startsWith('/')`, which passes protocol-relative payloads like `//evil.com`.                                                                                                                           | **Fixed:** Added `sanitizeRedirectPath()` rejecting non-`/` prefixes, `//`, and `/\` before passing to `navigate()`.                                                                                                                                                                  |
| **SEC-03** | DoS / Resource Limits (A04/A05)  | Express used Nest's default `100kb` JSON limit, Socket.IO defaulted `maxHttpBufferSize` to `1MB`, SDP Zod max was `64KB`, and `body-parser` `PayloadTooLargeError` mapped to HTTP `500` in `HttpExceptionFilter`.                                             | **Fixed:** Enforced `express.json({ limit: '32kb' })`, `urlencoded({ limit: '16kb' })`, Socket.IO `maxHttpBufferSize: 64 * 1024`, Zod `sdp <= 32768` / `candidate <= 2048`, and updated `HttpExceptionFilter` to return `413` cleanly.                                                |
| **SEC-04** | Brute-Force Protection (A07)     | Global `60 req/min` throttle applied uniformly to room passcode joins (`/rooms/:slug/join`) and ICE/TURN credential issuance (`/rtc/ice-servers`).                                                                                                            | **Fixed:** Added `@Throttle` bounds of `15 req/min` on `/rooms/:slug/join` and `/rtc/ice-servers`, and `20 req/min` on `/rooms/:slug` and `/rooms/:slug/invites`.                                                                                                                     |
| **SEC-05** | Security Headers (A05)           | `helmet()` used default directives without strict API-only CSP (`default-src 'none'`, `frame-ancestors 'none'`) or `Referrer-Policy: no-referrer`.                                                                                                            | **Fixed:** Hardened `helmet` configuration in `apps/api/src/app.setup.ts`.                                                                                                                                                                                                            |
| **SEC-06** | Logging & Secrets (A09)          | Pino redacted auth headers & cookies, but did not explicitly redact `req.body.password`, `req.body.passcode`, or `req.body.inviteToken`, and lacked HTTP/WS correlation IDs.                                                                                  | **Fixed:** Added `correlationMiddleware`, Socket handshake `x-correlation-id` propagation via `AsyncLocalStorage`, and expanded Pino `redact` paths.                                                                                                                                  |
| **SEC-07** | TURN Relay Abuse (A04)           | Long-lived or unauthenticated TURN usage permits open-relay bandwidth amplification.                                                                                                                                                                          | **Fixed:** Implemented `TurnCredentialsService` issuing HMAC-SHA1 time-limited credentials (`TURN_TTL_SECONDS`, default `600s`) only to authenticated users or verified guest invites (`timingSafeEqual` verification + timestamp expiry check).                                      |
| **SEC-08** | Observability Access (A01)       | Prometheus `/metrics` needs to be scrapable locally/in CI while remaining lockable in production.                                                                                                                                                             | **Fixed:** `/metrics` supports optional `METRICS_TOKEN` verified via `crypto.timingSafeEqual`; documented production protection requirement below.                                                                                                                                    |
| **SEC-09** | XSS / Injection (A03)            | Reviewed React frontend (`apps/web/src`) and Prisma queries (`apps/api/src`) for HTML injection or raw SQL.                                                                                                                                                   | **Justified Safe:** Zero `dangerouslySetInnerHTML`, `eval`, or `innerHTML` uses exist; all Prisma queries are parameterized; Helmet + DTO `whitelist: true, forbidNonWhitelisted: true` + Zod `.strict()` enforce schema boundaries.                                                  |
| **SEC-10** | Refresh Token Storage (A02/A07)  | Refresh token cookies use `sameSite: 'lax'`, `httpOnly: true`, `path: '/auth'`, `COOKIE_SECURE` (`true` in production), opaque 48-byte tokens SHA-256 hashed at rest with reuse family revocation.                                                            | **Justified Safe:** Verified by `auth.service.spec.ts` and `auth-rooms.integration.spec.ts`; remember to set `COOKIE_SECURE=true` behind TLS in production deployments.                                                                                                               |
| **SEC-11** | Dependency Audit (`npm audit`)   | `npm audit --omit=dev` previously flagged 8 high-severity production vulnerabilities (`zod < 4.6.6` `GHSA-mrhx-c7xc-m3w5`, `ws < 8.22.3` `GHSA-37g9-w4hg-h9qr` in `engine.io-client`, plus `deepmerge-ts < 8.0.0` / `effect <= 3.22.0` via `@prisma/config`). | **Fixed:** Upgraded `zod` to `^4.6.7`, pinned transitive `ws@^8.23.1`, `deepmerge-ts@^8.0.2`, and `effect@^3.22.6` via root npm `overrides`, verified `npm audit --omit=dev --audit-level=high` reports 0 vulnerabilities, and enforced the check in CI (`.github/workflows/ci.yml`). |

---

## 4. Production Deployment Security Checklist

1. Set `NODE_ENV=production` and `COOKIE_SECURE=true` (HTTPS + WSS termination required).
2. Generate distinct cryptographically random `>= 32`-character secrets for `JWT_ACCESS_SECRET`, `INVITE_SIGNING_SECRET`, `TURN_SECRET`, and `METRICS_TOKEN`.
3. Restrict `CORS_ORIGIN` to the exact production web origin(s) (never `*`).
4. Run MeetSignal as a **single API instance** (`replicas = 1`): authoritative signaling room state (`SignalingService`), peer session tracking, lock/kick sets, and `SocketRateLimiter` counters currently reside in process memory; configuring `REDIS_URL` (`rediss://...`) only enables Socket.IO adapter pub/sub and logs a single-instance warning until distributed Redis signaling state is built (see `docs/ARCHITECTURE.md`).
5. Configure hosted TURN (`TURN_URLS` + `TURN_SECRET`) with `TURN_TTL_SECONDS <= 900`.
6. Enforce `METRICS_TOKEN` (`>= 16` chars, mandatory when `NODE_ENV=production`) and protect `/metrics` at the ingress/Prometheus scraper.
