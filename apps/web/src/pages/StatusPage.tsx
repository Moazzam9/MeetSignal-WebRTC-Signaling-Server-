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
import { webEnv } from '../config/env';
import { fetchPlatformTelemetry, type PlatformTelemetrySnapshot } from '../lib/status-api';

const POLL_INTERVAL_MS = 10_000;

function formatTime(iso: string | undefined): string {
  if (!iso) return 'Not yet checked';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString();
}

export function StatusPage() {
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
    <main className="mx-auto max-w-6xl space-y-8 px-4 py-8 sm:px-6 sm:py-12">
      <section className="rounded-xl border border-border bg-card p-6 shadow-md sm:p-8">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-2xl space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-border bg-muted px-3 py-1 text-xs font-medium text-muted-foreground">
              <ShieldCheckIcon size={15} className="text-secondary" aria-hidden="true" />
              <span>Real-Time Platform Telemetry</span>
            </div>
            <h1 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
              Signaling Service Status
            </h1>
            <p className="text-base leading-relaxed text-muted-foreground">
              Live probe status from <code className="text-secondary">{webEnv.VITE_API_URL}</code>.
              Liveness (<code className="text-secondary">/health</code>) and Neon PostgreSQL +
              presence store readiness (<code className="text-secondary">/ready</code>).
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setAutoPoll((prev) => !prev);
                }}
                aria-pressed={autoPoll}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border-2 border-primary bg-transparent px-4 py-2 text-sm font-semibold text-secondary transition-colors duration-200 hover:bg-primary/10"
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
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent transition-opacity duration-200 hover:opacity-90 disabled:opacity-60"
              >
                <ArrowsClockwiseIcon size={16} weight="bold" aria-hidden="true" />
                <span>{loading ? 'Checking...' : 'Check Readiness'}</span>
              </button>
            </div>
          </div>

          <div className="rounded-lg border border-border bg-muted p-4 sm:min-w-64">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Overall Readiness
            </p>
            <div className="mt-2 flex items-center gap-2">
              {ready ? (
                <CheckCircleIcon
                  size={22}
                  weight="fill"
                  className="text-accent-text"
                  aria-hidden="true"
                />
              ) : (
                <WarningCircleIcon
                  size={22}
                  weight="fill"
                  className="text-destructive"
                  aria-hidden="true"
                />
              )}
              <span className="text-xl font-bold text-foreground">
                {snapshot === null ? 'Probing...' : ready ? 'Ready' : 'Not Ready'}
              </span>
            </div>
            <p className="mt-2 font-mono text-xs text-muted-foreground">
              Last checked: {formatTime(snapshot?.fetchedAt)}
            </p>
          </div>
        </div>

        {snapshot?.error ? (
          <div
            role="alert"
            className="mt-6 flex items-start gap-3 rounded-lg border border-destructive/60 bg-destructive/15 p-4 text-sm text-foreground"
          >
            <WarningCircleIcon
              size={20}
              weight="fill"
              className="mt-0.5 shrink-0 text-destructive"
              aria-hidden="true"
            />
            <div>
              <p className="font-semibold">API unreachable</p>
              <p className="font-mono text-xs text-muted-foreground">{snapshot.error}</p>
            </div>
          </div>
        ) : null}
      </section>

      <section aria-label="Service health indicators" className="grid gap-6 md:grid-cols-3">
        <article className="rounded-xl border border-border bg-card p-6 shadow-md transition-colors duration-200 hover:border-primary/60">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              API Liveness
            </h2>
            <BroadcastIcon size={20} className="text-secondary" aria-hidden="true" />
          </div>
          <p className="mt-4 text-2xl font-bold text-foreground">
            {snapshot?.health?.status === 'ok' ? 'Online' : 'Offline'}
          </p>
          <dl className="mt-4 space-y-1 font-mono text-xs text-muted-foreground">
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

        <article className="rounded-xl border border-border bg-card p-6 shadow-md transition-colors duration-200 hover:border-primary/60">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              PostgreSQL (Neon)
            </h2>
            <DatabaseIcon size={20} className="text-secondary" aria-hidden="true" />
          </div>
          <p className="mt-4 text-2xl font-bold text-foreground">
            {dbCheck ? (dbCheck.status === 'up' ? 'Connected' : 'Down') : 'Unknown'}
          </p>
          <dl className="mt-4 space-y-1 font-mono text-xs text-muted-foreground">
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
        </article>

        <article className="rounded-xl border border-border bg-card p-6 shadow-md transition-colors duration-200 hover:border-primary/60">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Presence Store
            </h2>
            <HardDrivesIcon size={20} className="text-secondary" aria-hidden="true" />
          </div>
          <p className="mt-4 text-2xl font-bold text-foreground">
            {cacheCheck
              ? cacheCheck.mode === 'redis'
                ? cacheCheck.status === 'up'
                  ? 'Redis Connected'
                  : 'Redis Down'
                : 'In-Memory Fallback'
              : 'Unknown'}
          </p>
          <dl className="mt-4 space-y-1 font-mono text-xs text-muted-foreground">
            <div className="flex justify-between">
              <dt>Backend Mode</dt>
              <dd>{cacheCheck?.mode ?? 'N/A'}</dd>
            </div>
            <div className="flex justify-between">
              <dt>Ping Latency</dt>
              <dd>
                {cacheCheck?.latencyMs !== undefined ? `${String(cacheCheck.latencyMs)} ms` : 'N/A'}
              </dd>
            </div>
          </dl>
        </article>
      </section>
    </main>
  );
}
