# MeetSignal Troubleshooting

Real failure modes observed during development and deployment, with the actual fixes that worked.

---

## 1. Browser blocks API/WebSocket requests — Content Security Policy

**Symptom:** Frontend loads but every `fetch` to the API and the Socket.IO connection fail in devtools with `Refused to connect ... violates Content Security Policy directive: connect-src`.

**Cause:** Helmet's default JSON-API CSP is `default-src 'none'`. When the API started serving the SPA (`ServeStaticModule`), the strict policy blocked same-origin fetches, `ws:`/`wss:` upgrades, `blob:` media, Google Fonts, and MediaPipe WASM.

**Fix (already applied in `apps/api/src/app.setup.ts`):**

```
default-src 'self'
connect-src 'self' wss: ws:
script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'
worker-src 'self' blob:
style-src 'self' 'unsafe-inline' https://fonts.googleapis.com
font-src 'self' https://fonts.gstatic.com data:
img-src 'self' data: blob:
media-src 'self' blob:
```

- `wasm-unsafe-eval` is required or Chrome refuses `WebAssembly.instantiate` → virtual-background blur silently fails.
- `worker-src blob:` is required for MediaPipe's blob workers.
- If you add a new third-party origin (fonts, CDN), extend the matching directive — do **not** widen `default-src`.

## 2. Cookie / auth problems ("I'm logged in but the API says 401")

- **`COOKIE_SECURE=true` over plain HTTP** — the refresh cookie is `Secure`; browsers drop it on `http://localhost`. Keep `false` in dev, `true` only behind HTTPS (Render).
- **Cross-origin cookies** — if the frontend is served from a different origin than the API, cookies need `SameSite=None; Secure`. MeetSignal avoids this entirely by serving the SPA from the API (same origin); don't split them without revisiting this.
- **Expired access token mid-call** — the client refreshes via `/auth/refresh` automatically; if refresh also fails the session is gone and the user lands on login. Check `JWT_ACCESS_TTL_SECONDS` and clock skew.

## 3. WebSocket / Socket.IO failures

| Symptom                                                       | Likely cause                                        | Fix                                                                                                                       |
| ------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `connect_error UNAUTHORIZED`                                  | Missing/expired JWT or guest invite at handshake    | Re-login or use a fresh invite link; check `JWT_ACCESS_SECRET` wasn't rotated without redeploy                            |
| WS connects then drops every ~60s                             | Proxy idle timeout (Render/nginx)                   | Socket.IO `pingInterval: 10000`/`pingTimeout: 5000` keeps it alive — if still dropping, check the platform's WS timeout   |
| `RATE_LIMITED` on join/chat                                   | `SIGNALING_RATE_LIMIT_MAX` per-socket window        | Normal under bursts; clients auto-backoff. Raise only if legitimate traffic exceeds it                                    |
| `DUPLICATE_SESSION`                                           | Same user joined the room from a second tab/device  | Expected behavior — the older socket is evicted                                                                           |
| `ROOM_CLOSED` / `KICKED` / `ROOM_LOCKED` / `INVALID_PASSCODE` | Server-side room state                              | Not a bug — check room lock, block list (`room_blocks`), expiry                                                           |
| Events not arriving after reconnect                           | Connection State Recovery disabled or grace expired | `SIGNALING_RECONNECT_GRACE_MS` (15s) must exceed typical network blips; beyond that the client re-joins and resyncs peers |

## 4. TURN relay errors / calls fail on restrictive NAT

- **Banner:** "TURN relay is not configured" → set `TURN_URLS` + credentials and redeploy. Verify with `GET /rtc/ice-servers` (authenticated): `iceTurnConfigured` should be `true`.
- **Wrong credential mode:** static Metered creds require `TURN_USERNAME` + `TURN_CREDENTIAL` and **no** `TURN_SECRET`. If `TURN_SECRET` is also set, HMAC wins and static creds are ignored — remove `TURN_SECRET`.
- **Candidates all `host`/`srflx`, no media on strict NAT** (mobile data, corporate firewalls): the automatic relay fallback only engages after an ICE `failed`/`disconnected` state; the manual **Force Relay** toggle in the footer forces `iceTransportPolicy: 'relay'`. Test on mobile data — **this path is UNVERIFIED in CI** (see AUDIT_REPORT).
- **TURN works but video is choppy:** Mesh Bitrate Controller steps down under loss/RTT; check the diagnostics panel for per-peer packet loss.

## 5. Cold starts / first-load timeouts (Render + Neon)

- First request after idle can take 30–60s (Render sleep + Neon compute resume). `/health` may time out once, then recover — retry.
- `/ready` returns `503` while Neon wakes; that's correct behavior, not a crash.
- If the SPA loads but login fails once then works — same cause.

## 6. Prisma / database errors

- **`P1001` / `Can't reach database server`** — check `DATABASE_URL` vs `DIRECT_URL`: runtime uses the **pooled** string, migrations need the **direct** one. Both need `?sslmode=require` for Neon.
- **`migrate dev` says "Already in sync" but you expected changes** — the migration was already applied (possibly by CI's `migrate:deploy` on push). Check `prisma/migrations/` and `_prisma_migrations` table.
- **`EPERM` rename error during `prisma generate` on Windows** — antivirus/OneDrive locking `node_modules/.prisma`; close editors and retry `npm run prisma:generate -w @meetsignal/api`.
- **Seed refuses in production** — intentional: default demo passwords are local-only. Set `DEMO_*_PASSWORD` overrides or run seed only against the dev branch.

## 7. MediaPipe / virtual background issues

- **Blur toggle does nothing / console CSP error** — `script-src` must include `'wasm-unsafe-eval'` and `worker-src 'self' blob:'` (see §1). Assets must exist under `apps/web/public/mediapipe/` — they're self-hosted; a missing file 404s the wasm loader.
- **High CPU / low fps** — segmentation runs at ≤640px/30fps by design; weak machines may struggle. Toggle off via the footer button.
- **Blur lost after camera switch** — expected: switching cameras disables blur (the processor is bound to the original track); re-enable it.

## 8. Live captions issues

- **CC button disabled** — browser lacks `SpeechRecognition`/`webkitSpeechRecognition` (Firefox). Use Chrome/Edge.
- **No transcript** — captions only run while unmuted and require mic permission; browser vendors may route audio to their speech service (privacy note in README).
- **Captions lag/stop** — recognition auto-restarts on `onend`; long silence clears the overlay after ~8s by design.

## 9. Build/deploy errors on Render

- **`nest: not found` / `tsc: not found` during build** — Render's `npm ci --omit=dev` strips build tools. Use `npm ci --include=dev && npm run build` (see DEPLOYMENT.md §4).
- **`Cannot find module '@meetsignal/shared'`** — `postinstall` builds shared; if it was skipped, run `npm run build -w @meetsignal/shared` first.
- **404 on refresh of `/login` etc.** — should not happen (`ServeStaticModule` falls back to `index.html`); if it does, `apps/web/dist` wasn't built before API start — check build order.
