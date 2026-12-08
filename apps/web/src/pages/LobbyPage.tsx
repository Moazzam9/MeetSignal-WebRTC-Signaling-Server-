import { useCallback, useEffect, useState, type SyntheticEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRightIcon,
  CheckIcon,
  CopyIcon,
  LockKeyIcon,
  PlusCircleIcon,
  ProhibitIcon,
  VideoCameraIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react';
import type { RoomSummary } from '@meetsignal/shared';
import { FormField } from '../components/FormField';
import { PastMeetingsPanel } from '../components/PastMeetingsPanel';
import { ApiClientError } from '../lib/api-client';
import { closeRoom, createRoom, createRoomInvite, listMyRooms } from '../lib/rooms-api';
import { useAuth } from '../state/use-auth';

export function LobbyPage() {
  const { user, isInitializing, withFreshToken } = useAuth();
  const navigate = useNavigate();

  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [roomsError, setRoomsError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [passcode, setPasscode] = useState('');
  const [waitingRoomEnabled, setWaitingRoomEnabled] = useState(false);
  const [createErrors, setCreateErrors] = useState<{ title?: string; passcode?: string }>({});
  const [creating, setCreating] = useState(false);
  const [createBannerError, setCreateBannerError] = useState<string | null>(null);

  const [joinInput, setJoinInput] = useState('');
  const [joinError, setJoinError] = useState<string | undefined>(undefined);
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);

  const loadRooms = useCallback(async () => {
    if (!user) return;
    setLoadingRooms(true);
    setRoomsError(null);
    try {
      const data = await withFreshToken((token) => listMyRooms(token));
      setRooms(data);
    } catch (err: unknown) {
      setRoomsError(err instanceof ApiClientError ? err.message : 'Unable to load rooms');
    } finally {
      setLoadingRooms(false);
    }
  }, [user, withFreshToken]);

  useEffect(() => {
    if (user) {
      void loadRooms();
    } else {
      setRooms([]);
    }
  }, [user, loadRooms]);

  const handleCreateRoom = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    setCreateBannerError(null);
    const errors: { title?: string; passcode?: string } = {};
    if (title.trim().length < 2) {
      errors.title = 'Room title must be at least 2 characters';
    }
    if (passcode.trim().length > 0 && passcode.trim().length < 4) {
      errors.passcode = 'Optional passcode must be at least 4 characters';
    }
    setCreateErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setCreating(true);
    try {
      const created = await withFreshToken((token) =>
        createRoom(token, {
          title: title.trim(),
          ...(passcode.trim() ? { passcode: passcode.trim() } : {}),
          ...(waitingRoomEnabled ? { waitingRoomEnabled: true } : {}),
        }),
      );
      setTitle('');
      setPasscode('');
      setWaitingRoomEnabled(false);
      setRooms((prev) => [created, ...prev]);
      void navigate(`/call/${created.slug}`);
    } catch (err: unknown) {
      setCreateBannerError(err instanceof ApiClientError ? err.message : 'Failed to create room');
    } finally {
      setCreating(false);
    }
  };

  const handleJoinByCode = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const raw = joinInput.trim();
    if (!raw) {
      setJoinError('Paste a room code or invite link');
      return;
    }
    setJoinError(undefined);

    try {
      if (raw.startsWith('http://') || raw.startsWith('https://')) {
        const parsed = new URL(raw);
        const pathMatch = parsed.pathname.match(/\/(?:call|rooms)\/([^/]+)/);
        const slug = pathMatch?.[1];
        if (!slug) {
          setJoinError('Could not find a room code in that URL');
          return;
        }
        const invite = parsed.searchParams.get('invite');
        void navigate(`/call/${slug}${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`);
        return;
      }

      if (raw.startsWith('/call/') || raw.startsWith('/rooms/')) {
        const slugMatch = raw.match(/\/(?:call|rooms)\/([^/?#]+)/);
        const slug = slugMatch?.[1];
        if (!slug) {
          setJoinError('Could not find a room code in that URL');
          return;
        }
        const inviteMatch = raw.match(/[?&]invite=([^&#]+)/);
        const invite = inviteMatch?.[1] ? decodeURIComponent(inviteMatch[1]) : null;
        void navigate(`/call/${slug}${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`);
        return;
      }

      void navigate(`/call/${encodeURIComponent(raw)}`);
    } catch {
      setJoinError('Enter a valid room slug or invite link');
    }
  };

  const handleCopyGuestInvite = async (slug: string) => {
    try {
      const invite = await withFreshToken((token) => createRoomInvite(token, slug));
      const fullUrl = `${window.location.origin}${invite.invitePath}`;
      try {
        await navigator.clipboard.writeText(fullUrl);
      } catch {
        // Clipboard API may be unavailable in non-secure test contexts
      }
      setCopiedSlug(slug);
      window.setTimeout(() => {
        setCopiedSlug((prev) => (prev === slug ? null : prev));
      }, 2500);
    } catch (err: unknown) {
      setRoomsError(err instanceof ApiClientError ? err.message : 'Failed to create invite');
    }
  };

  const handleCloseRoom = async (slug: string) => {
    try {
      const updated = await withFreshToken((token) => closeRoom(token, slug));
      setRooms((prev) => prev.map((r) => (r.slug === slug ? updated : r)));
    } catch (err: unknown) {
      setRoomsError(err instanceof ApiClientError ? err.message : 'Failed to close room');
    }
  };

  return (
    <main className="mx-auto max-w-6xl space-y-8 px-4 py-12 sm:px-6 sm:py-16">
      <section className="rounded-xl border border-border bg-card p-6 shadow-md sm:p-8">
        <div className="grid gap-6 lg:grid-cols-12 lg:items-center">
          <div className="space-y-3 lg:col-span-7">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-3 py-1 font-mono text-xs font-medium text-secondary">
              <VideoCameraIcon size={14} aria-hidden="true" />
              <span>Full-Mesh WebRTC · Up to 4 Peers</span>
            </span>
            <h1 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
              Low-latency video rooms with signed guest invites
            </h1>
            <p className="text-base leading-relaxed text-muted-foreground">
              Start an instant room, protect it with an optional passcode, share a signed guest
              link, and collaborate with P2P DataChannel chat and screen sharing.
            </p>
          </div>

          <form
            onSubmit={handleJoinByCode}
            className="space-y-3 rounded-xl border border-border bg-muted/60 p-4 lg:col-span-5"
            noValidate
          >
            <FormField
              id="quick-join-input"
              label="Join with Room Code or Invite URL"
              placeholder="e.g. a1b2c3d4 or https://.../call/...?invite=..."
              value={joinInput}
              onChange={(e) => {
                setJoinInput(e.target.value);
              }}
              error={joinError}
            />
            <button
              type="submit"
              className="inline-flex w-full min-h-[44px] items-center justify-center gap-2 rounded-lg border-2 border-primary bg-transparent px-4 py-2 text-sm font-semibold text-secondary transition-colors duration-200 hover:bg-primary/10"
            >
              <span>Go to Room</span>
              <ArrowRightIcon size={16} weight="bold" aria-hidden="true" />
            </button>
          </form>
        </div>
      </section>

      {isInitializing ? (
        <section className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          Checking session...
        </section>
      ) : !user ? (
        <section className="rounded-xl border border-border bg-card p-6 text-center shadow-md sm:p-10">
          <h2 className="text-xl font-bold text-foreground">Ready to host a meeting?</h2>
          <p className="mx-auto mt-2 max-w-lg text-sm text-muted-foreground">
            Registered hosts can create rooms, lock rooms, kick participants, and mint signed guest
            invite links. Guests can join directly using an invite URL above.
          </p>
          <div className="mt-6 flex justify-center">
            <Link
              to="/login"
              className="inline-flex min-h-[46px] items-center gap-2 rounded-lg bg-accent px-6 py-2.5 text-sm font-semibold text-on-accent transition-opacity duration-200 hover:opacity-90"
            >
              <span>Get Started</span>
              <ArrowRightIcon size={16} weight="bold" aria-hidden="true" />
            </Link>
          </div>

          <div className="mt-6 border-t border-border pt-6">
            <p className="text-sm font-semibold text-foreground">
              Just exploring? No account needed.
            </p>
            <p className="mx-auto mt-1 max-w-lg text-xs text-muted-foreground">
              Open the in-call interface with your own camera to try mute, camera toggle, screen
              sharing, and device switching — nothing is shared and no room is created.
            </p>
            <Link
              to="/preview"
              data-testid="lobby-preview-link"
              className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-lg border-2 border-primary bg-transparent px-5 py-2.5 text-sm font-semibold text-secondary transition-colors duration-200 hover:bg-primary/10"
            >
              <VideoCameraIcon size={18} aria-hidden="true" />
              <span>Preview the call experience</span>
            </Link>
          </div>
        </section>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          <section className="rounded-xl border border-border bg-card p-6 shadow-md lg:col-span-5">
            <h2 className="text-lg font-bold text-foreground">Create a New Room</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              You join as Host with lock, kick, and invite controls.
            </p>

            {createBannerError ? (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-foreground"
              >
                <WarningCircleIcon
                  size={18}
                  weight="fill"
                  className="mt-0.5 shrink-0 text-destructive"
                  aria-hidden="true"
                />
                <span>{createBannerError}</span>
              </div>
            ) : null}

            <form
              onSubmit={(e) => {
                void handleCreateRoom(e);
              }}
              className="mt-5 space-y-4"
              noValidate
            >
              <FormField
                id="create-room-title"
                label="Room Title"
                placeholder="Architecture Sync"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                }}
                error={createErrors.title}
              />

              <FormField
                id="create-room-passcode"
                type="password"
                label="Optional Passcode"
                placeholder="Leave blank for open invite"
                hint="Minimum 4 characters if set."
                value={passcode}
                onChange={(e) => {
                  setPasscode(e.target.value);
                }}
                error={createErrors.passcode}
              />

              <label
                htmlFor="create-room-waiting"
                className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border border-border bg-muted/60 px-3 py-2.5"
              >
                <input
                  id="create-room-waiting"
                  type="checkbox"
                  checked={waitingRoomEnabled}
                  onChange={(e) => {
                    setWaitingRoomEnabled(e.target.checked);
                  }}
                  className="mt-1 h-4 w-4 shrink-0 accent-primary"
                />
                <span>
                  <span className="block text-sm font-semibold text-foreground">
                    Enable waiting room
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Non-host arrivals wait until you admit them. They cannot see peers or signal
                    until admitted.
                  </span>
                </span>
              </label>

              <button
                type="submit"
                disabled={creating}
                className="inline-flex w-full min-h-[46px] items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent transition-opacity duration-200 hover:opacity-90 disabled:opacity-60"
              >
                <PlusCircleIcon size={18} weight="bold" aria-hidden="true" />
                <span>{creating ? 'Creating room...' : 'Create & Enter Room'}</span>
              </button>
            </form>
          </section>

          <section className="rounded-xl border border-border bg-card p-6 shadow-md lg:col-span-7">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-foreground">Your Rooms</h2>
              <button
                type="button"
                onClick={() => {
                  void loadRooms();
                }}
                disabled={loadingRooms}
                className="min-h-[44px] rounded-lg border border-border bg-muted px-3.5 py-1.5 text-xs font-semibold text-foreground transition-colors duration-200 hover:border-primary/60"
              >
                {loadingRooms ? 'Refreshing...' : 'Refresh'}
              </button>
            </div>

            {roomsError ? (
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
                <span>{roomsError}</span>
              </div>
            ) : null}

            {loadingRooms && rooms.length === 0 ? (
              <div className="mt-5 space-y-3" aria-busy="true">
                <div className="h-20 animate-pulse rounded-lg bg-muted" />
                <div className="h-20 animate-pulse rounded-lg bg-muted" />
              </div>
            ) : rooms.length === 0 ? (
              <div className="mt-6 rounded-lg border border-dashed border-border bg-muted/40 p-8 text-center">
                <p className="text-sm font-semibold text-foreground">No rooms yet</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Create your first room on the left to start a call or generate a guest invite.
                </p>
              </div>
            ) : (
              <ul className="mt-5 space-y-3">
                {rooms.map((room) => (
                  <li
                    key={room.id}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-muted/40 p-4 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-base font-bold text-foreground">
                          {room.title}
                        </h3>
                        <span
                          className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${
                            room.status === 'OPEN'
                              ? 'bg-accent/15 text-accent-text'
                              : 'bg-destructive/15 text-destructive'
                          }`}
                        >
                          {room.status}
                        </span>
                        {room.requiresPasscode ? (
                          <LockKeyIcon
                            size={14}
                            className="text-muted-foreground"
                            aria-label="Passcode protected"
                          />
                        ) : null}
                      </div>
                      <p className="font-mono text-xs text-muted-foreground">
                        /{room.slug} · Role: {room.role}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {room.role === 'HOST' && room.status === 'OPEN' ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              void handleCopyGuestInvite(room.slug);
                            }}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground transition-colors duration-200 hover:border-primary/60"
                          >
                            {copiedSlug === room.slug ? (
                              <>
                                <CheckIcon size={14} weight="bold" aria-hidden="true" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <CopyIcon size={14} aria-hidden="true" />
                                <span>Invite</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void handleCloseRoom(room.slug);
                            }}
                            className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs font-semibold text-destructive transition-colors duration-200 hover:bg-destructive hover:text-on-destructive"
                          >
                            <ProhibitIcon size={14} aria-hidden="true" />
                            <span>Close</span>
                          </button>
                        </>
                      ) : null}

                      <Link
                        to={`/call/${room.slug}`}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-on-accent transition-opacity duration-200 hover:opacity-90"
                      >
                        <span>{room.status === 'OPEN' ? 'Enter' : 'View'}</span>
                        <ArrowRightIcon size={14} weight="bold" aria-hidden="true" />
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {user ? <PastMeetingsPanel /> : null}
    </main>
  );
}
