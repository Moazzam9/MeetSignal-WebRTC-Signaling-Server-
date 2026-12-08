import { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeftIcon, WarningCircleIcon } from '@phosphor-icons/react';
import type { RoomJoinInfo } from '@meetsignal/shared';
import { CallRoomView } from '../components/CallRoomView';
import { DeviceCheckPanel } from '../components/DeviceCheckPanel';
import { WaitingLobbyView } from '../components/WaitingLobbyView';
import { ApiClientError } from '../lib/api-client';
import { closeRoom, createRoomInvite, getRoomJoinInfo } from '../lib/rooms-api';
import { stopMediaStream } from '../rtc/media-devices';
import type { VirtualBackgroundProcessor } from '../rtc/virtual-background';
import { useAuth } from '../state/use-auth';
import { useRoomCall } from '../state/use-room-call';

export function RoomPage() {
  const { slug = '' } = useParams<{ slug: string }>();
  const [searchParams] = useSearchParams();
  const inviteToken = searchParams.get('invite');

  const { user, accessToken, isInitializing, withFreshToken, refreshAccessToken } = useAuth();

  const [joinInfo, setJoinInfo] = useState<RoomJoinInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(true);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);

  const {
    state: callState,
    joinCall,
    retryReconnect,
    leaveCall,
    toggleAudio,
    toggleVideo,
    toggleScreenShare,
    toggleForceRelay,
    switchAudioInput,
    switchVideoInput,
    selectAudioOutput,
    sendChatMessage,
    sendFileShare,
    toggleRaiseHand,
    toggleBackgroundBlur,
    toggleLayout,
    kickPeer,
    setRole,
    requestMute,
    respondToMute,
    setPermissions,
    toggleLock,
    admitPeer,
    denyPeer,
    admitAllWaiting,
    toggleWaitingRoom,
  } = useRoomCall(slug);

  const loadJoinInfo = useCallback(async () => {
    if (!slug) {
      setInfoError('Missing room slug');
      setLoadingInfo(false);
      return;
    }

    if (isInitializing) return;

    if (!user && !inviteToken) {
      setLoadingInfo(false);
      setJoinInfo(null);
      return;
    }

    setLoadingInfo(true);
    setInfoError(null);
    try {
      const info = user
        ? await withFreshToken((token) => getRoomJoinInfo(slug, { accessToken: token }))
        : await getRoomJoinInfo(slug, { inviteToken });
      setJoinInfo(info);
    } catch (err: unknown) {
      setInfoError(err instanceof ApiClientError ? err.message : 'Unable to load room');
      setJoinInfo(null);
    } finally {
      setLoadingInfo(false);
    }
  }, [slug, inviteToken, user, isInitializing, withFreshToken]);

  useEffect(() => {
    void loadJoinInfo();
  }, [loadJoinInfo]);

  useEffect(() => {
    return () => {
      stopMediaStream(localStream);
    };
  }, [localStream]);

  const handleJoinFromDeviceCheck = async (params: {
    localStream: MediaStream | null;
    audioMuted: boolean;
    videoMuted: boolean;
    audioDeviceId?: string;
    videoDeviceId?: string;
    passcode?: string;
    guestName?: string;
    backgroundBlur?: boolean;
    backgroundProcessor?: VirtualBackgroundProcessor | null;
  }) => {
    setLocalStream(params.localStream);

    if (user) {
      const freshToken = await withFreshToken((token) => Promise.resolve(token));
      await joinCall({
        roomSlug: slug,
        auth: {
          token: freshToken || accessToken || '',
          refreshToken: async () => (await refreshAccessToken()) ?? '',
        },
        ...(params.passcode ? { passcode: params.passcode } : {}),
        ...(params.audioDeviceId ? { audioDeviceId: params.audioDeviceId } : {}),
        ...(params.videoDeviceId ? { videoDeviceId: params.videoDeviceId } : {}),
        localStream: params.localStream,
        audioMuted: params.audioMuted,
        videoMuted: params.videoMuted,
        ...(params.backgroundBlur
          ? {
              backgroundBlur: true,
              backgroundProcessor: params.backgroundProcessor ?? null,
            }
          : {}),
      });
      return;
    }

    if (inviteToken && params.guestName) {
      await joinCall({
        roomSlug: slug,
        auth: { inviteToken, guestName: params.guestName },
        ...(params.passcode ? { passcode: params.passcode } : {}),
        ...(params.audioDeviceId ? { audioDeviceId: params.audioDeviceId } : {}),
        ...(params.videoDeviceId ? { videoDeviceId: params.videoDeviceId } : {}),
        localStream: params.localStream,
        audioMuted: params.audioMuted,
        videoMuted: params.videoMuted,
        ...(params.backgroundBlur
          ? {
              backgroundBlur: true,
              backgroundProcessor: params.backgroundProcessor ?? null,
            }
          : {}),
      });
    }
  };

  const handleCopyInvite = async () => {
    const invite = await withFreshToken((token) => createRoomInvite(token, slug));
    const url = `${window.location.origin}${invite.invitePath}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Clipboard API may be unavailable in non-secure test contexts
    }
  };

  const handleCloseRoom = async () => {
    await withFreshToken((token) => closeRoom(token, slug));
    await leaveCall();
  };

  if (loadingInfo || isInitializing) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-12 text-center text-sm text-muted-foreground">
        Loading room details...
      </main>
    );
  }

  if (!user && !inviteToken) {
    const redirectPath = `/rooms/${slug}`;
    return (
      <main className="mx-auto max-w-lg px-4 py-12">
        <div className="rounded-xl border border-border bg-card p-6 text-center shadow-md sm:p-8">
          <h1 className="text-xl font-bold text-foreground">Authentication Required</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Sign in with your account or open a signed guest invite link to join room{' '}
            <code className="text-secondary">{slug}</code>.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link
              to={`/login?redirect=${encodeURIComponent(redirectPath)}`}
              className="inline-flex min-h-[44px] items-center rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-on-accent"
            >
              Sign In to Join
            </Link>
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-border bg-muted px-4 py-2.5 text-sm font-semibold text-foreground"
            >
              Back to Lobby
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (infoError || !joinInfo) {
    return (
      <main className="mx-auto max-w-lg px-4 py-12">
        <div
          role="alert"
          className="rounded-xl border border-destructive/50 bg-card p-6 text-center shadow-md"
        >
          <WarningCircleIcon
            size={36}
            weight="fill"
            className="mx-auto text-destructive"
            aria-hidden="true"
          />
          <h1 className="mt-3 text-xl font-bold text-foreground">Unable to Open Room</h1>
          <p className="mt-2 text-sm text-muted-foreground">{infoError ?? 'Room not found'}</p>
          <Link
            to="/"
            className="mt-6 inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-border bg-muted px-4 py-2 text-sm font-semibold text-foreground"
          >
            <ArrowLeftIcon size={16} aria-hidden="true" />
            <span>Back to Lobby</span>
          </Link>
        </div>
      </main>
    );
  }

  if (callState.phase === 'kicked') {
    stopMediaStream(localStream);
    return (
      <main className="mx-auto max-w-lg px-4 py-12">
        <div
          role="alert"
          className="rounded-xl border border-destructive/50 bg-card p-6 text-center shadow-md"
        >
          <WarningCircleIcon
            size={36}
            weight="fill"
            className="mx-auto text-destructive"
            aria-hidden="true"
          />
          <h1 className="mt-3 text-xl font-bold text-foreground">Removed from Meeting</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {callState.kickedReason ?? 'You were removed by the room host.'}
          </p>
          <Link
            to="/"
            className="mt-6 inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-on-accent"
          >
            <ArrowLeftIcon size={16} aria-hidden="true" />
            <span>Return to Lobby</span>
          </Link>
        </div>
      </main>
    );
  }

  if (callState.phase === 'left') {
    stopMediaStream(localStream);
    return (
      <main className="mx-auto max-w-lg px-4 py-12">
        <div className="rounded-xl border border-border bg-card p-6 text-center shadow-md sm:p-8">
          <h1 className="text-xl font-bold text-foreground">You left {joinInfo.title}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Camera and microphone tracks have been released cleanly.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => {
                window.location.reload();
              }}
              className="inline-flex min-h-[44px] items-center rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-on-accent"
            >
              Rejoin Room
            </button>
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-border bg-muted px-4 py-2.5 text-sm font-semibold text-foreground"
            >
              Return to Lobby
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (callState.phase === 'in-call') {
    return (
      <CallRoomView
        roomTitle={joinInfo.title}
        roomSlug={joinInfo.slug}
        localStream={localStream}
        callState={callState}
        onToggleAudio={toggleAudio}
        onToggleVideo={toggleVideo}
        onToggleScreenShare={toggleScreenShare}
        onToggleForceRelay={toggleForceRelay}
        onSwitchAudioInput={switchAudioInput}
        onSwitchVideoInput={async (deviceId) => {
          const next = await switchVideoInput(deviceId);
          if (next) setLocalStream(next);
        }}
        onSelectAudioOutput={selectAudioOutput}
        onSendChat={sendChatMessage}
        onSendFile={sendFileShare}
        onToggleRaiseHand={toggleRaiseHand}
        onToggleBackgroundBlur={toggleBackgroundBlur}
        onToggleLayout={toggleLayout}
        onLeave={async () => {
          await leaveCall();
          stopMediaStream(localStream);
          setLocalStream(null);
        }}
        onKickPeer={kickPeer}
        onSetRole={setRole}
        onRequestMute={requestMute}
        onRespondToMute={respondToMute}
        onSetPermissions={setPermissions}
        onToggleLock={toggleLock}
        onAdmitPeer={admitPeer}
        onDenyPeer={denyPeer}
        onAdmitAllWaiting={admitAllWaiting}
        onToggleWaitingRoom={toggleWaitingRoom}
        onRetryReconnect={retryReconnect}
        {...(user && joinInfo.callerRole === 'HOST'
          ? { onCopyInvite: handleCopyInvite, onCloseRoom: handleCloseRoom }
          : {})}
      />
    );
  }

  if (callState.phase === 'waiting') {
    return (
      <WaitingLobbyView
        roomTitle={joinInfo.title}
        onLeave={async () => {
          await leaveCall();
          stopMediaStream(localStream);
          setLocalStream(null);
        }}
      />
    );
  }

  if (callState.phase === 'denied') {
    stopMediaStream(localStream);
    return (
      <main className="mx-auto max-w-lg px-4 py-12">
        <div
          role="alert"
          className="rounded-xl border border-destructive/50 bg-card p-6 text-center shadow-md"
        >
          <WarningCircleIcon
            size={36}
            weight="fill"
            className="mx-auto text-destructive"
            aria-hidden="true"
          />
          <h1 className="mt-3 text-xl font-bold text-foreground">Admission declined</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {callState.deniedReason ?? 'The host declined your request to join this meeting.'}
          </p>
          <Link
            to="/"
            className="mt-6 inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-on-accent"
          >
            <ArrowLeftIcon size={16} aria-hidden="true" />
            <span>Return to lobby</span>
          </Link>
        </div>
      </main>
    );
  }

  return (
    <DeviceCheckPanel
      joinInfo={joinInfo}
      isJoining={callState.phase === 'joining'}
      externalError={callState.callError}
      onJoin={handleJoinFromDeviceCheck}
    />
  );
}
