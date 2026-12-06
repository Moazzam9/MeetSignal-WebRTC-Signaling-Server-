import { useCallback, useEffect, useState } from 'react';
import {
  ArrowsClockwiseIcon,
  BroadcastIcon,
  CheckCircleIcon,
  DatabaseIcon,
  HardDrivesIcon,
  PauseIcon,
  PlayIcon,
  ShieldCheckIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react';
import { isReadinessHealthy } from '@meetsignal/shared';
import { webEnv } from './config/env';
import { fetchPlatformTelemetry, type PlatformTelemetrySnapshot } from './lib/status-api';

const POLL_INTERVAL_MS = 10_000;

function formatTime(iso: string | undefined): string {
  if (!iso) return 'Not yet checked';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString();
}

export function App() {
  const [snapshot, setSnapshot] = useState<PlatformTelemetrySnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [autoPoll, setAutoPoll] = useState<boolean>(true);

  const loadTelemetry = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    const result = await fetchPlatformTelemetry(webEnv.VITE_API_URL, signal);
    if (!signal?.aborted) {
      setSnapshot(result);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadTelemetry(controller.signal);

    if (!autoPoll) {
      return () => {
        controller.abort();
      };
    }

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadTelemetry(controller.signal);
      }
    }, POLL_INTERVAL_MS);

    return () => {
      controller.abort();
      window.clearInterval(intervalId);
    };
  }, [autoPoll, loadTelemetry]);

  const dbCheck = snapshot?.readiness?.checks.database;
  const cacheCheck = snapshot?.readiness?.checks.cache;
  const ready = snapshot?.readiness ? isReadinessHealthy(snapshot.readiness) : false;

  return (
    <div className="min-h-screen bg-[#0F172A] text-[#F8FAFC]">
      <header className="border-b border-[#334155] bg-[#111827]/90 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#6366F1]/15 text-[#818CF8] ring-1 ring-[#6366F1]/40">
              <BroadcastIcon size={22} weight="duotone" aria-hidden="true" />
            </span>
            <div>
              <p className="text-lg font-bold tracking-tight text-[#F8FAFC]">MeetSignal</p>
              <p className="font-mono text-xs text-[#CBD5E1]">WebRTC Signaling Foundation</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setAutoPoll((prev) => !prev);
              }}
              aria-pressed={autoPoll}
              className="inline-flex cursor-pointer items-center gap-2 rounded-lg border-2 border-[#6366F1] bg-transparent px-4 py-2 text-sm font-semibold text-[#818CF8] transition-colors duration-200 hover:bg-[#6366F1]/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#6366F1]"
            >
              {autoPoll ? (
                <>
                  <PauseIcon size={16} weight="bold" aria-hidden="true" />
                  <span>Pause Live Poll</span>
                </>
              ) : (
                <>
                  <PlayIcon size={16} weight="bold" aria-hidden="true" />
                  <span>Resume Live Poll</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                void loadTelemetry();
              }}
              disabled={loading}
              className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#059669] px-4 py-2 text-sm font-semibold text-[#000000] transition-opacity duration-200 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#6366F1]"
            >
              <ArrowsClockwiseIcon size={16} weight="bold" aria-hidden="true" />
              <span>{loading ? 'Checking...' : 'Check Readiness'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-8 px-4 py-8 sm:px-6 sm:py-12">
        <section className="rounded-xl border border-[#334155] bg-[#111827] p-6 shadow-md sm:p-8">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
            <div className="max-w-2xl space-y-3">
              <div className="inline-flex items-center gap-2 rounded-full border border-[#334155] bg-[#1E293B] px-3 py-1 text-xs font-medium text-[#CBD5E1]">
                <ShieldCheckIcon size={15} className="text-[#818CF8]" aria-hidden="true" />
                <span>Stage 1 — Core Infrastructure &amp; Health Telemetry</span>
              </div>
              <h1 className="text-3xl font-bold tracking-tight text-[#F8FAFC] sm:text-4xl">
                Real-Time Signaling Service Status
              </h1>
              <p className="text-base leading-relaxed text-[#CBD5E1]">
                Live probe status from <code className="text-[#818CF8]">{webEnv.VITE_API_URL}</code>
                . Liveness (<code className="text-[#818CF8]">/health</code>) and Neon PostgreSQL +
                presence store readiness (<code className="text-[#818CF8]">/ready</code>) are
                verified directly against the API.
              </p>
            </div>

            <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 sm:min-w-64">
              <p className="text-xs font-medium uppercase tracking-wider text-[#CBD5E1]">
                Overall Readiness
              </p>
              <div className="mt-2 flex items-center gap-2">
                {ready ? (
                  <CheckCircleIcon
                    size={22}
                    weight="fill"
                    className="text-[#059669]"
                    aria-hidden="true"
                  />
                ) : (
                  <WarningCircleIcon
                    size={22}
                    weight="fill"
                    className="text-[#DC2626]"
                    aria-hidden="true"
                  />
                )}
                <span className="text-xl font-bold text-[#F8FAFC]">
                  {snapshot === null ? 'Probing...' : ready ? 'Ready' : 'Not Ready'}
                </span>
              </div>
              <p className="mt-2 font-mono text-xs text-[#CBD5E1]">
                Last checked: {formatTime(snapshot?.fetchedAt)}
              </p>
            </div>
          </div>

          {snapshot?.error ? (
            <div
              role="alert"
              className="mt-6 flex items-start gap-3 rounded-lg border border-[#DC2626]/60 bg-[#DC2626]/15 p-4 text-sm text-[#F8FAFC]"
            >
              <WarningCircleIcon
                size={20}
                weight="fill"
                className="mt-0.5 shrink-0 text-[#DC2626]"
                aria-hidden="true"
              />
              <div>
                <p className="font-semibold">API unreachable</p>
                <p className="font-mono text-xs text-[#CBD5E1]">{snapshot.error}</p>
              </div>
            </div>
          ) : null}
        </section>

        <section aria-label="Service health indicators" className="grid gap-6 md:grid-cols-3">
          <article className="rounded-xl border border-[#334155] bg-[#111827] p-6 shadow-md transition-colors duration-200 hover:border-[#6366F1]/60">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-[#CBD5E1]">
                API Liveness
              </h2>
              <BroadcastIcon size={20} className="text-[#818CF8]" aria-hidden="true" />
            </div>
            <p className="mt-4 text-2xl font-bold text-[#F8FAFC]">
              {snapshot?.health?.status === 'ok' ? 'Online' : 'Offline'}
            </p>
            <dl className="mt-4 space-y-1 font-mono text-xs text-[#CBD5E1]">
              <div className="flex justify-between">
                <dt>Endpoint</dt>
                <dd>/health</dd>
              </div>
              <div className="flex justify-between">
                <dt>Uptime</dt>
                <dd>
                  {snapshot?.health ? `${String(snapshot.health.uptimeSeconds)}s` : 'Unavailable'}
                </dd>
              </div>
            </dl>
          </article>

          <article className="rounded-xl border border-[#334155] bg-[#111827] p-6 shadow-md transition-colors duration-200 hover:border-[#6366F1]/60">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-[#CBD5E1]">
                PostgreSQL (Neon)
              </h2>
              <DatabaseIcon size={20} className="text-[#818CF8]" aria-hidden="true" />
            </div>
            <p className="mt-4 text-2xl font-bold text-[#F8FAFC]">
              {dbCheck ? (dbCheck.status === 'up' ? 'Connected' : 'Down') : 'Unknown'}
            </p>
            <dl className="mt-4 space-y-1 font-mono text-xs text-[#CBD5E1]">
              <div className="flex justify-between">
                <dt>HTTP /ready</dt>
                <dd>{snapshot?.readinessHttpStatus ?? 'N/A'}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Query Latency</dt>
                <dd>
                  {dbCheck?.latencyMs !== undefined ? `${String(dbCheck.latencyMs)} ms` : 'N/A'}
                </dd>
              </div>
            </dl>
            {dbCheck?.message ? (
              <p className="mt-3 break-words font-mono text-xs text-[#DC2626]">{dbCheck.message}</p>
            ) : null}
          </article>

          <article className="rounded-xl border border-[#334155] bg-[#111827] p-6 shadow-md transition-colors duration-200 hover:border-[#6366F1]/60">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-[#CBD5E1]">
                Presence Store
              </h2>
              <HardDrivesIcon size={20} className="text-[#818CF8]" aria-hidden="true" />
            </div>
            <p className="mt-4 text-2xl font-bold text-[#F8FAFC]">
              {cacheCheck
                ? cacheCheck.mode === 'redis'
                  ? cacheCheck.status === 'up'
                    ? 'Redis Connected'
                    : 'Redis Down'
                  : 'In-Memory Fallback'
                : 'Unknown'}
            </p>
            <dl className="mt-4 space-y-1 font-mono text-xs text-[#CBD5E1]">
              <div className="flex justify-between">
                <dt>Backend Mode</dt>
                <dd>{cacheCheck?.mode ?? 'N/A'}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Ping Latency</dt>
                <dd>
                  {cacheCheck?.latencyMs !== undefined
                    ? `${String(cacheCheck.latencyMs)} ms`
                    : 'N/A'}
                </dd>
              </div>
            </dl>
          </article>
        </section>

        <section className="rounded-xl border border-[#334155] bg-[#111827] p-6 shadow-md">
          <h2 className="text-lg font-semibold text-[#F8FAFC]">Stage 1 Foundation Architecture</h2>
          <div className="mt-4 grid gap-4 text-sm text-[#CBD5E1] sm:grid-cols-3">
            <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-4">
              <h3 className="font-semibold text-[#F8FAFC]">1. Validated Boot &amp; Logging</h3>
              <p className="mt-1 leading-relaxed">
                Zod validates environment variables on startup; Pino emits structured JSON logs with
                secret redaction.
              </p>
            </div>
            <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-4">
              <h3 className="font-semibold text-[#F8FAFC]">2. Neon PostgreSQL + Prisma</h3>
              <p className="mt-1 leading-relaxed">
                SSL-enforced pooled &amp; direct connections managed with Prisma migrations and real{' '}
                <code className="text-[#818CF8]">SELECT 1</code> readiness probes.
              </p>
            </div>
            <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-4">
              <h3 className="font-semibold text-[#F8FAFC]">3. Optional Redis Fallback</h3>
              <p className="mt-1 leading-relaxed">
                Runs seamlessly in-memory when <code className="text-[#818CF8]">REDIS_URL</code> is
                unset, or connects to Upstash Redis in production.
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

export default App;
