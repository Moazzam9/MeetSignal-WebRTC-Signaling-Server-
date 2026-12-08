# MeetSignal Deployment Runbook

This documents how MeetSignal is actually deployed in production: **one Render web service** running the NestJS API which also serves the built React SPA, backed by **Neon PostgreSQL**, with **Metered.ca** TURN credentials and **GitHub Actions** CI.

- **Live URL:** https://meetsignal-webrtc-signaling-server.onrender.com
- **Repo:** https://github.com/Moazzam9/MeetSignal-WebRTC-Signaling-Server-

---

## 1. Architecture of the deployment

```
Browser ──HTTPS/WSS──> Render web service (Node.js, single instance)
                          ├── NestJS REST API  (/auth /rooms /rtc /health /ready /metrics)
                          ├── Socket.IO signaling gateway (same process)
                          └── ServeStaticModule → apps/web/dist (the React SPA, same origin)
                                    │
                                    ├── Neon PostgreSQL (pooled DATABASE_URL + direct DIRECT_URL)
                                    └── Metered.ca TURN (static username/credential via env)
```

Everything is **same-origin**: the API serves the SPA, so cookies, CSP, and Socket.IO never cross origins.

---

## 2. Neon PostgreSQL

1. Create a project at https://console.neon.tech/.
2. Keep `main` as production; create a `dev` branch for local work.
3. Copy the connection strings into the Render env vars:
   - `DATABASE_URL` — the **pooled** string (`...-pooler.<region>.aws.neon.tech/...?sslmode=require`)
   - `DIRECT_URL` — the **direct** (non-pooled) string — Prisma migrations need it
4. Migrations are applied by CI (`npm run migrate:deploy`) on every push, and `npm run seed` runs in CI too (safe — idempotent upsert; demo passwords are refused in production unless overridden).

## 3. Metered.ca TURN

1. Create an account at https://metered.ca, open the TURN dashboard, and copy the generated `urls`, `username`, and `credential`.
2. Set on Render:
   - `TURN_URLS` — comma-separated, e.g. `turn:<host>:3478?transport=udp,turns:<host>:5349?transport=tcp`
   - `TURN_USERNAME` — Metered username (often `timestamp:name`)
   - `TURN_CREDENTIAL` — Metered credential
3. **Do not set `TURN_SECRET`** — when both are present the HMAC path wins and static credentials are ignored. `TURN_SECRET` is only for coturn-style REST APIs.

## 4. Render service settings

Create a **Web Service** from the GitHub repo with:

| Setting           | Value                                     |
| ----------------- | ----------------------------------------- |
| Runtime           | Node (Native Environment — **no Docker**) |
| Root directory    | repository root                           |
| Build command     | `npm ci --include=dev && npm run build`   |
| Start command     | `npm run start -w @meetsignal/api`        |
| Instance type     | Starter (single instance — see ADR-001)   |
| Health check path | `/health`                                 |

### The `--include=dev` build fix

Render installs dependencies with `npm ci --omit=dev` by default for production services. That strips `typescript`, `@nestjs/cli`, `vite`, `prisma` (dev CLI bits), and the workspace `devDependencies` — so `npm run build` fails with errors like `nest: not found` / `tsc: not found`. The build command must explicitly keep dev dependencies for the build step:

```
npm ci --include=dev && npm run build
```

### Static file serving

`apps/api/src/app.module.ts` mounts `ServeStaticModule` with `rootPath` = `apps/web/dist` and an `exclude` list for `/auth`, `/rooms`, `/rtc`, `/health`, `/ready`, `/metrics`. Unmatched GET paths fall back to `index.html`, so client-side routes (`/login`, `/preview`, `/status`) work on refresh. `apps/web/public/` assets — including the self-hosted MediaPipe files under `/mediapipe/` — are copied into `dist` by `vite build`.

### Required environment variables (Render dashboard)

| Variable                                        | Notes                                                                                                                |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                      | `production`                                                                                                         |
| `PORT`                                          | Render injects `PORT`; the app reads it (default `3001`)                                                             |
| `DATABASE_URL` / `DIRECT_URL`                   | Neon pooled / direct strings                                                                                         |
| `JWT_ACCESS_SECRET`                             | Strong random ≥ 32 chars                                                                                             |
| `INVITE_SIGNING_SECRET`                         | Strong random ≥ 32 chars, different from JWT secret                                                                  |
| `COOKIE_SECURE`                                 | `true` (HTTPS)                                                                                                       |
| `CORS_ORIGIN`                                   | `https://meetsignal-webrtc-signaling-server.onrender.com` (or leave permissive only if same-origin)                  |
| `METRICS_TOKEN`                                 | Strong random — **required**; `/metrics` returns 401 without a matching bearer token in production                   |
| `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` | Metered.ca static credentials                                                                                        |
| `STUN_URLS`                                     | `stun:stun.l.google.com:19302`                                                                                       |
| `DEMO_MODE`                                     | `false` in production (demo accounts stay local)                                                                     |
| `VITE_API_URL`                                  | `https://meetsignal-webrtc-signaling-server.onrender.com` — **build-time** variable; changing it requires a redeploy |

> `REDIS_URL` is intentionally unset: signaling state is in-process (ADR-001), so `/ready` reports `cache.mode: "in-memory"` and the service must stay at **1 instance**.

## 5. CI/CD pipeline (`.github/workflows/ci.yml`)

On every push/PR to `main`:

1. `actions/checkout` + `setup-node@v4` (Node 20, npm cache)
2. Postgres 16 service container for tests
3. `npm ci`
4. `npm audit --omit=dev --audit-level=high` — fails the build on high+ prod vulnerabilities
5. `npm run format:check` → shared build → `npm run lint` → `npm run typecheck`
6. `npm run build` (all workspaces)
7. `npm run migrate:deploy` + `npm run seed` against the CI Postgres
8. `npm run test:cov -w @meetsignal/api` and `npm run test -w @meetsignal/shared && npm run test:cov -w @meetsignal/web` — coverage thresholds enforced

Render deploys automatically on push to `main` after CI passes (or independently — Render builds on every push regardless; keep CI green as the gate).

## 6. Deploy checklist

- [ ] `npm ci --include=dev && npm run build` succeeds on Render
- [ ] `GET /health` → `200 {"status":"ok"}`
- [ ] `GET /ready` → `200` with `checks.database.status: "up"`
- [ ] `GET /` serves the SPA; `GET /login` returns `index.html` (SPA fallback)
- [ ] `GET /metrics` → `401` without `Authorization: Bearer $METRICS_TOKEN`, `200` with it
- [ ] Signaling WSS connects (browser devtools → Network → WS, no CSP violations)
- [ ] A two-browser call connects (host + `srflx`/`relay` candidates visible on tiles)
- [ ] `Content-Security-Policy` header includes `connect-src 'self' wss: ws:` and `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'`

## 7. Rollback

Render keeps previous deploys: **Dashboard → service → Events/Deploys → select a prior deploy → Roll Back**. Database migrations are forward-only — roll back code only to a commit compatible with the current schema, or restore the Neon branch to a snapshot (Neon → Branches → instant restore).
