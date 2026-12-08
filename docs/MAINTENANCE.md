# MeetSignal Maintenance Runbook

Operational procedures for the production deployment (Render + Neon + Metered.ca). See [DEPLOYMENT.md](DEPLOYMENT.md) for initial setup.

---

## 1. Rotating secrets

All secrets are environment variables — rotate by changing the value in the Render dashboard and redeploying. There are **no secrets in the repo or the frontend bundle** (verified by audit; `VITE_*` vars are public by design).

| Secret                   | Env var(s)                                                           | Impact of rotation                                                                                                                          | Procedure                                                                                                                                   |
| ------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| JWT access-token signing | `JWT_ACCESS_SECRET`                                                  | Access tokens invalidate instantly; refresh tokens are opaque DB-hashed values and survive, so clients re-auth silently via `/auth/refresh` | Generate `openssl rand -hex 32`, set var, redeploy.                                                                                         |
| Guest invite signing     | `INVITE_SIGNING_SECRET`                                              | **Invalidates all outstanding invite links**                                                                                                | Generate new value, redeploy. Previously shared invite URLs stop working (`INVALID_INVITE`); mint new ones after.                           |
| Metrics scrape auth      | `METRICS_TOKEN`                                                      | Prometheus scrape breaks until updated                                                                                                      | Update Render env **and** the Prometheus scrape config together, then redeploy.                                                             |
| TURN credentials         | `TURN_USERNAME` / `TURN_CREDENTIAL` (static) or `TURN_SECRET` (HMAC) | New calls get new ICE servers; in-flight calls keep their already-issued credentials until they expire/reconnect                            | Rotate in the Metered.ca dashboard (or coturn `static-auth-secret`), update env, redeploy. Prefer Metered's credential rotation if offered. |
| Database credentials     | `DATABASE_URL` / `DIRECT_URL`                                        | Full outage if mismatched                                                                                                                   | Rotate in Neon console (reset password), update both env vars together — they share credentials — then redeploy.                            |

Generate secrets locally:

```bash
openssl rand -hex 32   # or: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

> Never reuse `JWT_ACCESS_SECRET` for `INVITE_SIGNING_SECRET` or `METRICS_TOKEN`.

## 2. Database backup & restore (Neon)

Neon provides **point-in-time restore / instant branching** — there are no manual dumps to run:

- **Backup:** Neon retains continuous WAL history; the `main` branch _is_ the backup. Optionally create a scheduled branch snapshot via the Neon console (Branches → New branch from `main`).
- **Restore:** Neon console → Project → Branches → select `main` → **Restore** to a timestamp, or create a branch from an earlier timestamp and repoint `DATABASE_URL`/`DIRECT_URL`.
- **Logical dump (optional):** `pg_dump "$DATABASE_URL" > backup.sql` works against the direct (non-pooled) `DIRECT_URL`.

## 3. Monitoring

| Endpoint       | Purpose                          | Expected                                                                |
| -------------- | -------------------------------- | ----------------------------------------------------------------------- |
| `GET /health`  | Liveness — process up            | `200 {"status":"ok"}`                                                   |
| `GET /ready`   | Readiness — DB + cache reachable | `200` ready / `503` not_ready (`checks.database.status`)                |
| `GET /metrics` | Prometheus scrape                | `401` without bearer; `200` with `Authorization: Bearer $METRICS_TOKEN` |

Key metrics exposed: `meetsignal_active_rooms`, `meetsignal_connected_sockets`, `meetsignal_active_peers`, `meetsignal_signaling_events_total`, HTTP request counters, and signaling latency histograms.

External checks worth wiring: Render health check on `/health`, a UptimeRobot/BetterStack probe on `/ready`, and Prometheus scraping `/metrics` with the bearer token.

## 4. Cold starts

Render's free/starter instances sleep after ~15 min idle; the first request can take **30–60 s** (Neon also suspends idle compute). Mitigations already in the code:

- `READINESS_TIMEOUT_MS=5000` default accommodates Neon cold queries; `/ready` returns 503 (not hang) while the DB wakes.
- Keep-alive ping: Render health checks hit `/health` periodically, which usually prevents deep sleep on paid instances.
- If you see `fetch failed` on first load, retry after ~30 s — this is expected, not an outage.

## 5. Reseeding demo data

```bash
cd apps/api
npm run seed        # = tsx prisma/seed.ts (uses apps/api/.env DATABASE_URL)
```

Idempotent upsert-only: safe to re-run. Creates/updates the 3 demo users (`demo-host@`, `demo-moderator@`, `demo-guest@meetsignal.dev`) and 3 rooms (`demo-open-room`, `demo-waiting-room`, `demo-passcode-room` = `demo1234`). In production the seed **refuses** to run with default demo passwords unless `DEMO_*_PASSWORD` env overrides are set — and `DEMO_MODE=false` means the demo UI is hidden regardless.

## 6. Routine ops

- **Logs:** Render dashboard → Logs (Pino JSON; filter by `correlationId` to trace a request end-to-end).
- **Dependency updates:** `npm audit` before bumping; CI enforces `npm audit --omit=dev --audit-level=high` on every push.
- **Schema changes:** edit `apps/api/prisma/schema.prisma` → `npm run migrate -w @meetsignal/api -- --name <change>` locally against the dev branch → commit the generated migration → CI applies it to prod via `migrate:deploy` on push. Never edit applied migrations.
- **Restart:** Render dashboard → Manual Deploy → "Restart" (or push an empty commit). In-flight calls drop; clients auto-reconnect within the grace window.
