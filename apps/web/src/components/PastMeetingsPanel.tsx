import { useCallback, useEffect, useState } from 'react';
import { ClockCounterClockwiseIcon, WarningCircleIcon, XIcon } from '@phosphor-icons/react';
import type { AuditLogEntry, MeetingHistoryEntry } from '@meetsignal/shared';
import { ApiClientError } from '../lib/api-client';
import { getAuditLogs, listMeetingHistory } from '../lib/rooms-api';
import { useAuth } from '../state/use-auth';

function formatDuration(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${String(hours)}h ${String(minutes)}m`;
  }
  if (minutes > 0) {
    return `${String(minutes)}m ${String(seconds)}s`;
  }
  return `${String(seconds)}s`;
}

function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function detailString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function describeAuditAction(entry: AuditLogEntry): string {
  const actor = entry.actorName ?? 'Someone';
  const target = detailString(entry.details?.targetName) ?? 'a participant';
  const toRole = detailString(entry.details?.toRole);
  const fromRole = detailString(entry.details?.fromRole);
  const count = typeof entry.details?.count === 'number' ? entry.details.count : null;

  switch (entry.action) {
    case 'participant.kicked':
      return `${actor} kicked ${target}`;
    case 'participant.admitted':
      return `${actor} admitted ${target} from the waiting room`;
    case 'participant.denied':
      return `${actor} denied ${target}`;
    case 'participants.admitted_all':
      return `${actor} admitted everyone from the waiting room${count !== null ? ` (${String(count)})` : ''}`;
    case 'participant.role_changed':
      return `${actor} changed ${target}'s role${fromRole && toRole ? ` from ${fromRole} to ${toRole}` : ''}`;
    case 'room.locked':
      return `${actor} locked the room`;
    case 'room.unlocked':
      return `${actor} unlocked the room`;
    case 'room.closed':
      return `${actor} ended the meeting`;
    case 'waiting_room.toggled':
      return `${actor} ${entry.details?.enabled === true ? 'enabled' : 'disabled'} the waiting room`;
    case 'permissions.changed':
      return `${actor} updated room permissions`;
    default:
      return `${actor}: ${entry.action}`;
  }
}

function AuditLogModal({
  slug,
  title,
  onClose,
}: {
  slug: string;
  title: string;
  onClose: () => void;
}) {
  const { withFreshToken } = useAuth();
  const [logs, setLogs] = useState<AuditLogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void withFreshToken((token) => getAuditLogs(token, slug))
      .then((data) => {
        if (!cancelled) setLogs(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof ApiClientError ? err.message : 'Failed to load audit logs');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [slug, withFreshToken]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Audit logs for ${title}`}
      onClick={onClose}
    >
      <div
        className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-xl border border-border bg-card shadow-xl"
        onClick={(e) => {
          e.stopPropagation();
        }}
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h3 className="truncate text-base font-bold text-foreground">Audit Logs</h3>
            <p className="truncate text-xs text-muted-foreground">{title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close audit logs"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <XIcon size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {error ? (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-foreground"
            >
              <WarningCircleIcon
                size={18}
                weight="fill"
                className="shrink-0 text-destructive"
                aria-hidden="true"
              />
              <span>{error}</span>
            </div>
          ) : logs === null ? (
            <div className="space-y-2" aria-busy="true">
              <div className="h-10 animate-pulse rounded-lg bg-muted" />
              <div className="h-10 animate-pulse rounded-lg bg-muted" />
              <div className="h-10 animate-pulse rounded-lg bg-muted" />
            </div>
          ) : logs.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No moderation or security events were recorded for this meeting.
            </p>
          ) : (
            <ul className="space-y-2">
              {logs.map((log) => (
                <li
                  key={log.id}
                  className="rounded-lg border border-border bg-muted/40 px-3 py-2.5"
                >
                  <p className="text-sm font-medium text-foreground">{describeAuditAction(log)}</p>
                  <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                    {formatTimestamp(log.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

export function PastMeetingsPanel() {
  const { withFreshToken } = useAuth();
  const [entries, setEntries] = useState<MeetingHistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [modalTarget, setModalTarget] = useState<MeetingHistoryEntry | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await withFreshToken((token) => listMeetingHistory(token));
      setEntries(data);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load meeting history');
    }
  }, [withFreshToken]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="rounded-xl border border-border bg-card p-6 shadow-md">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold text-foreground">
          <ClockCounterClockwiseIcon size={20} aria-hidden="true" />
          <span>Past Meetings</span>
        </h2>
        <button
          type="button"
          onClick={() => {
            void load();
          }}
          className="min-h-[44px] rounded-lg border border-border bg-muted px-3.5 py-1.5 text-xs font-semibold text-foreground transition-colors duration-200 hover:border-primary/60"
        >
          Refresh
        </button>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        Meetings you hosted that have ended, with security and moderation audit trails.
      </p>

      {error ? (
        <div
          role="alert"
          className="mt-4 flex items-center gap-2 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-foreground"
        >
          <WarningCircleIcon
            size={18}
            weight="fill"
            className="shrink-0 text-destructive"
            aria-hidden="true"
          />
          <span>{error}</span>
        </div>
      ) : null}

      {entries === null && !error ? (
        <div className="mt-5 space-y-3" aria-busy="true">
          <div className="h-16 animate-pulse rounded-lg bg-muted" />
          <div className="h-16 animate-pulse rounded-lg bg-muted" />
        </div>
      ) : entries !== null && entries.length === 0 ? (
        <div className="mt-6 rounded-lg border border-dashed border-border bg-muted/40 p-8 text-center">
          <p className="text-sm font-semibold text-foreground">No past meetings yet</p>
          <p className="mt-1 text-xs text-muted-foreground">
            When you close a room, it will appear here with its duration and audit log.
          </p>
        </div>
      ) : (
        <ul className="mt-5 space-y-3">
          {entries?.map((entry) => (
            <li
              key={entry.id}
              className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-muted/40 p-4 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 space-y-1">
                <h3 className="truncate text-base font-bold text-foreground">{entry.title}</h3>
                <p className="font-mono text-xs text-muted-foreground">
                  /{entry.slug} · {formatTimestamp(entry.endedAt)} ·{' '}
                  {formatDuration(entry.durationSeconds)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setModalTarget(entry);
                }}
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-lg border border-border bg-card px-3.5 py-1.5 text-xs font-semibold text-foreground transition-colors duration-200 hover:border-primary/60"
              >
                View Audit Logs
              </button>
            </li>
          ))}
        </ul>
      )}

      {modalTarget ? (
        <AuditLogModal
          slug={modalTarget.slug}
          title={modalTarget.title}
          onClose={() => {
            setModalTarget(null);
          }}
        />
      ) : null}
    </section>
  );
}
