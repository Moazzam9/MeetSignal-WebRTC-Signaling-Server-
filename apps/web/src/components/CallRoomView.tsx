import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type SyntheticEvent,
} from 'react';
import {
  ArrowsClockwiseIcon,
  ChatCircleTextIcon,
  CheckIcon,
  CopyIcon,
  DesktopIcon,
  FileArrowUpIcon,
  HandWavingIcon,
  HourglassIcon,
  InfoIcon,
  LockKeyIcon,
  LockOpenIcon,
  MagicWandIcon,
  MicrophoneIcon,
  MicrophoneSlashIcon,
  PaperPlaneRightIcon,
  PhoneDisconnectIcon,
  PulseIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SpeakerHighIcon,
  SquaresFourIcon,
  SubtitlesIcon,
  UserMinusIcon,
  UsersThreeIcon,
  VideoCameraIcon,
  VideoCameraSlashIcon,
  WarningCircleIcon,
  WifiSlashIcon,
  XIcon,
} from '@phosphor-icons/react';
import type { AssignableRoomRole, PeerInfo, RoomPermission } from '@meetsignal/shared';
import type { RoomCallState } from '../state/use-room-call';
import { useLiveCaptions } from '../lib/use-live-captions';
import { CallDiagnosticsPanel } from './CallDiagnosticsPanel';
import { FileShareBubble } from './FileShareBubble';
import { VideoTile } from './VideoTile';

interface CallRoomViewProps {
  roomTitle: string;
  roomSlug: string;
  previewNotice?: string;
  localStream: MediaStream | null;
  callState: RoomCallState;
  onToggleAudio: () => void;
  onToggleVideo: () => void;
  onToggleScreenShare: () => Promise<void>;
  onToggleForceRelay?: () => Promise<void>;
  onSwitchAudioInput?: (deviceId: string) => Promise<void>;
  onSwitchVideoInput?: (deviceId: string) => Promise<void>;
  onSelectAudioOutput?: (deviceId: string) => void;
  onSendChat: (text: string) => boolean;
  onSendFile?: (file: File) => Promise<string | null>;
  onToggleRaiseHand?: () => void;
  onToggleBackgroundBlur?: () => Promise<void>;
  onToggleLayout?: () => void;
  onLeave: () => Promise<void>;
  onKickPeer: (peerId: string) => Promise<void>;
  onSetRole?: (peerId: string, role: AssignableRoomRole) => Promise<void>;
  onRequestMute?: (peerId: string) => Promise<void>;
  onRespondToMute?: (accepted: boolean) => Promise<void>;
  onSetPermissions?: (chat: RoomPermission, screenShare: RoomPermission) => Promise<void>;
  onToggleLock: () => Promise<void>;
  onAdmitPeer?: (peerId: string) => Promise<void>;
  onDenyPeer?: (peerId: string) => Promise<void>;
  onAdmitAllWaiting?: () => Promise<void>;
  onToggleWaitingRoom?: () => Promise<void>;
  onCopyInvite?: () => Promise<void>;
  onCloseRoom?: () => Promise<void>;
  onRetryReconnect?: () => void;
}

type SidePanelTab = 'chat' | 'participants' | 'stats' | 'devices' | null;

export function CallRoomView({
  roomTitle,
  roomSlug,
  previewNotice,
  localStream,
  callState,
  onToggleAudio,
  onToggleVideo,
  onToggleScreenShare,
  onToggleForceRelay,
  onSwitchAudioInput,
  onSwitchVideoInput,
  onSelectAudioOutput,
  onSendChat,
  onSendFile,
  onToggleRaiseHand,
  onToggleBackgroundBlur,
  onToggleLayout,
  onLeave,
  onKickPeer,
  onSetRole,
  onRequestMute,
  onRespondToMute,
  onSetPermissions,
  onToggleLock,
  onAdmitPeer,
  onDenyPeer,
  onAdmitAllWaiting,
  onToggleWaitingRoom,
  onCopyInvite,
  onCloseRoom,
  onRetryReconnect,
}: CallRoomViewProps) {
  const [activeTab, setActiveTab] = useState<SidePanelTab>(null);
  const [chatDraft, setChatDraft] = useState('');
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [fileShareError, setFileShareError] = useState<string | null>(null);
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(false);
  const captions = useLiveCaptions();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fileErrorTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!activeTab) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setActiveTab(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeTab]);

  const captionsActive = captionsOn && captions.supported && !callState.audioMuted;
  const { start: startCaptions, stop: stopCaptions } = captions;
  useEffect(() => {
    if (captionsActive) {
      startCaptions();
    } else {
      stopCaptions();
    }
  }, [captionsActive, startCaptions, stopCaptions]);

  const selfPeer: PeerInfo = callState.selfPeer ?? {
    peerId: 'local',
    displayName: 'You',
    role: 'PARTICIPANT',
    guest: false,
    audioMuted: callState.audioMuted,
    videoMuted: callState.videoMuted,
    state: 'connected',
  };

  const isHost = selfPeer.role === 'HOST';
  const isModerator = selfPeer.role === 'MODERATOR';
  const isStaff = isHost || isModerator;
  const canChat = callState.permissions.chat === 'EVERYONE' || isStaff;
  const canScreenShare = callState.permissions.screenShare === 'EVERYONE' || isStaff;
  const waitingCount = callState.waitingPeers.length;
  const totalPeers = 1 + callState.peers.length;
  const localDisplayedStream =
    callState.screenSharing && callState.screenStream ? callState.screenStream : localStream;

  const gridColsClass =
    totalPeers <= 1 ? 'grid-cols-1 max-w-4xl mx-auto' : 'grid-cols-1 md:grid-cols-2';

  const speakerLayout = callState.layout === 'speaker';
  const [speakerFocusId, setSpeakerFocusId] = useState<string | null>(null);

  useEffect(() => {
    if (!speakerLayout) return;
    let bestId: string | null = null;
    let bestLevel = 0.02;
    for (const peer of callState.peers) {
      const level = callState.qualities[peer.peerId]?.audioLevel ?? 0;
      if (level > bestLevel) {
        bestLevel = level;
        bestId = peer.peerId;
      }
    }
    setSpeakerFocusId((prev) => {
      if (bestId) return bestId;
      if (prev && callState.peers.some((p) => p.peerId === prev)) return prev;
      return callState.peers[0]?.peerId ?? null;
    });
  }, [speakerLayout, callState.peers, callState.qualities]);

  const screenSharingPeer = callState.peers.find((p) =>
    Boolean(callState.remoteScreenSharing[p.peerId]),
  );
  const primaryPeer = speakerLayout
    ? callState.screenSharing
      ? selfPeer
      : (screenSharingPeer ??
        callState.peers.find((p) => p.peerId === speakerFocusId) ??
        callState.peers[0] ??
        selfPeer)
    : null;
  const speakerThumbPeers = speakerLayout
    ? [selfPeer, ...callState.peers].filter((p) => p.peerId !== primaryPeer?.peerId)
    : [];

  const renderTile = (peer: PeerInfo, isLocal: boolean) =>
    isLocal ? (
      <VideoTile
        peer={peer}
        stream={localDisplayedStream}
        isLocal
        isScreenShare={callState.screenSharing}
        handRaised={selfHandRaised}
      />
    ) : (
      <VideoTile
        peer={peer}
        stream={callState.remoteStreams[peer.peerId] ?? null}
        remoteMediaState={callState.remoteMediaStates[peer.peerId]}
        quality={callState.qualities[peer.peerId]}
        audioSinkId={callState.selectedAudioOutputId}
        handRaised={Boolean(callState.raisedHands[peer.peerId])}
      />
    );

  const handleSendChat = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (onSendChat(chatDraft)) {
      setChatDraft('');
    }
  };

  const handleCopyInvite = async () => {
    if (!onCopyInvite) return;
    await onCopyInvite();
    setCopiedInvite(true);
    window.setTimeout(() => {
      setCopiedInvite(false);
    }, 2000);
  };

  useEffect(() => {
    return () => {
      if (fileErrorTimerRef.current !== null) {
        window.clearTimeout(fileErrorTimerRef.current);
      }
    };
  }, []);

  const selfHandRaised = Boolean(callState.raisedHands[selfPeer.peerId]);

  const chatTimeline = [
    ...callState.chatMessages.map((m) => ({
      type: 'text' as const,
      id: m.id,
      sentAt: m.sentAt,
      message: m,
    })),
    ...callState.fileShares.map((f) => ({
      type: 'file' as const,
      id: f.id,
      sentAt: f.sentAt,
      file: f,
    })),
  ].sort((a, b) => a.sentAt.localeCompare(b.sentAt));

  const showFileError = (message: string) => {
    setFileShareError(message);
    if (fileErrorTimerRef.current !== null) {
      window.clearTimeout(fileErrorTimerRef.current);
    }
    fileErrorTimerRef.current = window.setTimeout(() => {
      setFileShareError(null);
    }, 5000);
  };

  const handleSendFile = async (file: File | null | undefined) => {
    if (!file || !onSendFile) return;
    const error = await onSendFile(file);
    if (error) {
      showFileError(error);
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    void handleSendFile(file);
  };

  const handleChatDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!onSendFile) return;
    event.preventDefault();
    setIsFileDragOver(true);
  };

  const handleChatDragLeave = () => {
    setIsFileDragOver(false);
  };

  const handleChatDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsFileDragOver(false);
    void handleSendFile(event.dataTransfer.files[0]);
  };

  return (
    <div className="flex min-h-[calc(100vh-4.25rem)] flex-col bg-background">
      {callState.connectionStatus === 'reconnecting' ? (
        <div
          role="alert"
          aria-live="assertive"
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 px-4 backdrop-blur-sm"
        >
          <div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-2xl border border-border bg-card p-8 text-center shadow-2xl">
            <ArrowsClockwiseIcon
              size={40}
              weight="bold"
              className="animate-spin text-warning"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-lg font-bold text-foreground">Connection lost</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Reconnecting to the signaling server
                {callState.reconnectAttempt > 0
                  ? ` (attempt ${String(callState.reconnectAttempt)})`
                  : ''}
                . Your call will resume automatically.
              </p>
            </div>
          </div>
        </div>
      ) : null}

      <div className="border-b border-border bg-card/80 px-4 py-2.5 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-base font-bold text-foreground sm:text-lg">{roomTitle}</h1>
            <code className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-xs text-secondary">
              {roomSlug}
            </code>
            <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 font-mono text-xs text-muted-foreground">
              {String(totalPeers)} / 4 Peers
            </span>
            {callState.locked ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2.5 py-0.5 text-xs font-semibold text-warning">
                <LockKeyIcon size={13} aria-hidden="true" />
                <span>Locked</span>
              </span>
            ) : null}
            {callState.waitingRoomEnabled ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs font-semibold text-secondary">
                <HourglassIcon size={13} aria-hidden="true" />
                <span>Waiting room</span>
              </span>
            ) : null}
          </div>

          {isHost && onCopyInvite ? (
            <button
              type="button"
              onClick={() => {
                void handleCopyInvite();
              }}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-primary/50 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-secondary transition-colors duration-200 hover:bg-primary/20"
            >
              {copiedInvite ? (
                <>
                  <CheckIcon size={15} weight="bold" aria-hidden="true" />
                  <span>Invite Copied</span>
                </>
              ) : (
                <>
                  <CopyIcon size={15} aria-hidden="true" />
                  <span>Copy Guest Invite</span>
                </>
              )}
            </button>
          ) : null}
        </div>
      </div>

      {previewNotice ? (
        <div
          role="status"
          className="mx-auto mt-3 flex w-full max-w-7xl items-center gap-2 px-4 sm:px-6"
        >
          <div className="flex w-full items-center gap-2 rounded-lg border border-primary/50 bg-primary/10 px-4 py-2.5 text-sm text-foreground">
            <InfoIcon
              size={18}
              weight="fill"
              className="shrink-0 text-primary"
              aria-hidden="true"
            />
            <span>{previewNotice}</span>
          </div>
        </div>
      ) : null}

      {callState.connectionStatus === 'reconnecting' ? (
        <div
          role="status"
          aria-live="polite"
          className="mx-auto mt-3 flex w-full max-w-7xl items-center px-4 sm:px-6"
        >
          <div className="flex w-full items-center justify-between gap-3 rounded-lg border border-warning/60 bg-warning/15 px-4 py-2.5 text-sm text-foreground">
            <div className="flex items-center gap-2.5">
              <ArrowsClockwiseIcon
                size={18}
                weight="bold"
                className="shrink-0 animate-spin text-warning"
                aria-hidden="true"
              />
              <span>
                Reconnecting to signaling server
                {callState.reconnectAttempt > 0
                  ? ` (attempt ${String(callState.reconnectAttempt)})`
                  : ''}
                ...
              </span>
            </div>
            <span className="font-mono text-xs text-muted-foreground">Auto-resume active</span>
          </div>
        </div>
      ) : null}

      {callState.connectionStatus === 'lost' ? (
        <div role="alert" className="mx-auto mt-3 flex w-full max-w-7xl items-center px-4 sm:px-6">
          <div className="flex w-full flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/60 bg-destructive/15 px-4 py-3 text-sm text-foreground">
            <div className="flex items-center gap-2.5">
              <WifiSlashIcon
                size={18}
                weight="bold"
                className="shrink-0 text-destructive"
                aria-hidden="true"
              />
              <div>
                <p className="font-semibold">Connection lost</p>
                <p className="text-xs text-muted-foreground">
                  Automatic signaling retries stopped. Reconnect to resume your call and restart ICE
                  media paths.
                </p>
              </div>
            </div>
            {onRetryReconnect ? (
              <button
                type="button"
                onClick={onRetryReconnect}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-on-accent transition-opacity duration-200 hover:opacity-90"
              >
                <ArrowsClockwiseIcon size={16} weight="bold" aria-hidden="true" />
                <span>Retry Connection</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {callState.callError && callState.connectionStatus !== 'lost' ? (
        <div
          role="alert"
          className="mx-auto mt-3 flex w-full max-w-7xl items-center gap-2 px-4 sm:px-6"
        >
          <div className="flex w-full items-center gap-2 rounded-lg border border-destructive/50 bg-destructive/10 px-4 py-2.5 text-sm text-foreground">
            <WarningCircleIcon
              size={18}
              weight="fill"
              className="shrink-0 text-destructive"
              aria-hidden="true"
            />
            <span>{callState.callError}</span>
          </div>
        </div>
      ) : null}

      {callState.relayNotice ? (
        <div
          role="status"
          aria-live="polite"
          className="mx-auto mt-3 flex w-full max-w-7xl items-center gap-2 px-4 sm:px-6"
        >
          <div
            className={`flex w-full items-center gap-2 rounded-lg border px-4 py-2 text-xs text-foreground ${
              callState.iceTransportPolicy === 'relay'
                ? 'border-accent/50 bg-accent/10'
                : 'border-warning/50 bg-warning/10'
            }`}
          >
            <ShieldCheckIcon
              size={16}
              weight="bold"
              className={`shrink-0 ${
                callState.iceTransportPolicy === 'relay' ? 'text-accent-text' : 'text-warning'
              }`}
              aria-hidden="true"
            />
            <span>{callState.relayNotice}</span>
          </div>
        </div>
      ) : null}

      {callState.muteRequest && onRespondToMute ? (
        <div role="alert" className="mx-auto mt-3 flex w-full max-w-7xl items-center px-4 sm:px-6">
          <div className="flex w-full flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/50 bg-primary/10 px-4 py-2.5 text-sm text-foreground">
            <div className="flex items-center gap-2.5">
              <MicrophoneSlashIcon
                size={18}
                weight="bold"
                className="shrink-0 text-secondary"
                aria-hidden="true"
              />
              <span>
                <span className="font-semibold">{callState.muteRequest.byName}</span> asked you to
                mute your microphone.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void onRespondToMute(true);
                }}
                className="inline-flex min-h-[44px] items-center rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-on-accent transition-opacity duration-200 hover:opacity-90"
              >
                Mute my mic
              </button>
              <button
                type="button"
                onClick={() => {
                  void onRespondToMute(false);
                }}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-border bg-muted px-4 py-2 text-xs font-semibold text-foreground transition-colors duration-200 hover:border-primary/60"
              >
                Keep talking
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="mx-auto flex w-full max-w-7xl flex-1 gap-4 p-4 sm:p-6">
        <main className="flex-1">
          {speakerLayout && primaryPeer ? (
            <div className="flex h-full min-h-0 flex-col gap-4 lg:flex-row">
              <div className="min-h-0 min-w-0 flex-1">
                {primaryPeer.peerId === selfPeer.peerId
                  ? renderTile(selfPeer, true)
                  : renderTile(primaryPeer, false)}
              </div>
              <div className="flex gap-3 overflow-x-auto pb-1 lg:w-60 lg:flex-col lg:overflow-x-hidden lg:overflow-y-auto lg:pb-0">
                {speakerThumbPeers.map((peer) => (
                  <div key={peer.peerId} className="w-44 shrink-0 lg:w-full">
                    {peer.peerId === selfPeer.peerId
                      ? renderTile(selfPeer, true)
                      : renderTile(peer, false)}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className={`grid gap-4 ${gridColsClass}`}>
              {renderTile(selfPeer, true)}
              {callState.peers.map((peer) => (
                <div key={peer.peerId}>{renderTile(peer, false)}</div>
              ))}
            </div>
          )}
        </main>

        {activeTab ? (
          <aside
            aria-label={
              activeTab === 'chat'
                ? 'In-call chat'
                : activeTab === 'stats'
                  ? 'Call diagnostics'
                  : activeTab === 'devices'
                    ? 'In-call devices'
                    : 'Participants and host controls'
            }
            className="fixed inset-x-3 bottom-24 top-20 z-30 flex flex-col rounded-xl border border-border bg-card shadow-xl lg:static lg:inset-auto lg:w-88 lg:shrink-0"
          >
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-foreground">
                  {activeTab === 'chat'
                    ? 'DataChannel Chat'
                    : activeTab === 'stats'
                      ? 'Call Diagnostics'
                      : activeTab === 'devices'
                        ? 'Media Devices'
                        : 'Participants'}
                </h2>
                {activeTab === 'chat' ? (
                  <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                    {String(callState.dataChannelOpenCount)} P2P open
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                aria-label="Close side panel"
                onClick={() => {
                  setActiveTab(null);
                }}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-muted-foreground transition-colors duration-200 hover:bg-muted hover:text-foreground"
              >
                <XIcon size={18} aria-hidden="true" />
              </button>
            </div>

            {activeTab === 'devices' ? (
              <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
                <p className="text-xs text-muted-foreground">
                  Switching microphone or camera uses live{' '}
                  <code className="text-secondary">replaceTrack</code> without renegotiation.
                </p>

                <div className="space-y-1">
                  <label
                    htmlFor="incall-mic-select"
                    className="block text-xs font-semibold text-muted-foreground"
                  >
                    Microphone
                  </label>
                  <select
                    id="incall-mic-select"
                    value={callState.selectedAudioDeviceId ?? ''}
                    onChange={(e) => {
                      void onSwitchAudioInput?.(e.target.value);
                    }}
                    className="w-full min-h-[44px] rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                  >
                    <option value="">Default Microphone</option>
                    {(callState.devices?.audioInputs ?? []).map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="incall-cam-select"
                    className="block text-xs font-semibold text-muted-foreground"
                  >
                    Camera
                  </label>
                  <select
                    id="incall-cam-select"
                    value={callState.selectedVideoDeviceId ?? ''}
                    onChange={(e) => {
                      void onSwitchVideoInput?.(e.target.value);
                    }}
                    className="w-full min-h-[44px] rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                  >
                    <option value="">Default Camera</option>
                    {(callState.devices?.videoInputs ?? []).map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="incall-speaker-select"
                    className="block text-xs font-semibold text-muted-foreground"
                  >
                    Speaker Output
                  </label>
                  {callState.audioOutputSupported ? (
                    <select
                      id="incall-speaker-select"
                      value={callState.selectedAudioOutputId ?? ''}
                      onChange={(e) => {
                        onSelectAudioOutput?.(e.target.value);
                      }}
                      className="w-full min-h-[44px] rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                    >
                      <option value="">System Default Speaker</option>
                      {(callState.devices?.audioOutputs ?? []).map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p
                      role="status"
                      className="rounded-lg border border-border bg-muted/60 px-3 py-2 text-xs text-muted-foreground"
                    >
                      Speaker output selection (setSinkId) is not supported in this browser; using
                      system default audio output.
                    </p>
                  )}
                </div>
              </div>
            ) : activeTab === 'stats' ? (
              <CallDiagnosticsPanel
                roomSlug={roomSlug}
                peers={callState.peers}
                qualities={callState.qualities}
                iceTransportPolicy={callState.iceTransportPolicy}
                turnConfigured={callState.turnConfigured}
              />
            ) : activeTab === 'chat' ? (
              <div className="flex flex-1 flex-col overflow-hidden">
                <div
                  className={`relative flex-1 space-y-3 overflow-y-auto p-4 ${
                    isFileDragOver ? 'bg-primary/5' : ''
                  }`}
                  onDragOver={handleChatDragOver}
                  onDragLeave={handleChatDragLeave}
                  onDrop={handleChatDrop}
                >
                  {isFileDragOver ? (
                    <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-lg border-2 border-dashed border-primary/60 bg-card/90 text-sm font-semibold text-secondary">
                      Drop file to share (max 5 MB)
                    </div>
                  ) : null}
                  {chatTimeline.length === 0 ? (
                    <p className="text-center text-xs text-muted-foreground">
                      No messages yet. Messages deliver over WebRTC DataChannels with room history
                      fallback. You can also share files up to 5 MB.
                    </p>
                  ) : (
                    chatTimeline.map((item) => {
                      if (item.type === 'file') {
                        return (
                          <FileShareBubble
                            key={item.id}
                            file={item.file}
                            isSelf={item.file.senderPeerId === selfPeer.peerId}
                            senderName={item.file.senderName}
                            sentAt={item.file.sentAt}
                          />
                        );
                      }
                      const msg = item.message;
                      const isSelf = msg.senderPeerId === selfPeer.peerId;
                      return (
                        <div
                          key={item.id}
                          className={`rounded-lg border px-3 py-2 text-sm ${
                            isSelf
                              ? 'ml-6 border-primary/40 bg-primary/10'
                              : 'mr-6 border-border bg-muted'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                            <span className="font-semibold text-foreground">{msg.senderName}</span>
                            <span className="font-mono">
                              {new Date(msg.sentAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>
                          <p className="mt-1 break-words text-foreground">{msg.text}</p>
                        </div>
                      );
                    })
                  )}
                </div>

                {fileShareError ? (
                  <p
                    role="alert"
                    className="border-t border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive"
                  >
                    {fileShareError}
                  </p>
                ) : null}

                {!canChat ? (
                  <p
                    role="status"
                    className="border-t border-border bg-muted/60 px-4 py-2 text-xs text-muted-foreground"
                  >
                    The host has restricted chat to the host and moderators.
                  </p>
                ) : null}
                <form
                  onSubmit={handleSendChat}
                  className="flex items-center gap-2 border-t border-border p-3"
                >
                  {onSendFile ? (
                    <>
                      <input
                        ref={fileInputRef}
                        type="file"
                        className="hidden"
                        aria-hidden="true"
                        tabIndex={-1}
                        onChange={handleFileInputChange}
                      />
                      <button
                        type="button"
                        aria-label="Share a file (max 5 MB)"
                        title="Share a file (max 5 MB)"
                        disabled={!canChat}
                        onClick={() => {
                          fileInputRef.current?.click();
                        }}
                        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-border bg-muted text-foreground transition-colors duration-200 hover:border-primary/60 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <FileArrowUpIcon size={18} aria-hidden="true" />
                      </button>
                    </>
                  ) : null}
                  <label htmlFor="chat-input" className="sr-only">
                    Chat message
                  </label>
                  <input
                    id="chat-input"
                    type="text"
                    value={chatDraft}
                    onChange={(e) => {
                      setChatDraft(e.target.value);
                    }}
                    placeholder={canChat ? 'Send a P2P message...' : 'Chat is staff-only'}
                    maxLength={1000}
                    disabled={!canChat}
                    className="min-h-[44px] flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground disabled:cursor-not-allowed disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    aria-label="Send chat message"
                    disabled={!canChat}
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-accent px-3 text-on-accent transition-opacity duration-200 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <PaperPlaneRightIcon size={18} weight="bold" aria-hidden="true" />
                  </button>
                </form>
              </div>
            ) : (
              <div className="flex flex-1 flex-col justify-between overflow-y-auto p-4">
                {isStaff && waitingCount > 0 ? (
                  <div className="mb-4 space-y-2.5 rounded-lg border border-primary/40 bg-primary/5 p-3">
                    <p
                      role="status"
                      aria-atomic="true"
                      className="text-xs font-semibold uppercase tracking-wide text-secondary"
                    >
                      {waitingCount === 1
                        ? '1 person waiting'
                        : `${String(waitingCount)} people waiting`}
                    </p>
                    <ul className="space-y-2">
                      {callState.waitingPeers.map((waiter) => (
                        <li
                          key={waiter.peerId}
                          className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-foreground">
                              {waiter.displayName}
                            </p>
                            <p className="font-mono text-xs text-muted-foreground">
                              {waiter.guest ? 'Guest' : 'Participant'} · waiting
                            </p>
                          </div>
                          <div className="flex items-center gap-1">
                            {onAdmitPeer ? (
                              <button
                                type="button"
                                onClick={() => {
                                  void onAdmitPeer(waiter.peerId);
                                }}
                                aria-label={`Admit ${waiter.displayName}`}
                                className="inline-flex min-h-[44px] items-center rounded-md bg-accent px-3 py-1 text-xs font-semibold text-on-accent transition-opacity duration-200 hover:opacity-90"
                              >
                                Admit
                              </button>
                            ) : null}
                            {onDenyPeer ? (
                              <button
                                type="button"
                                onClick={() => {
                                  void onDenyPeer(waiter.peerId);
                                }}
                                aria-label={`Deny ${waiter.displayName}`}
                                className="inline-flex min-h-[44px] items-center rounded-md border border-destructive/50 bg-destructive/10 px-3 py-1 text-xs font-semibold text-destructive transition-colors duration-200 hover:bg-destructive/20"
                              >
                                Deny
                              </button>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                    {onAdmitAllWaiting ? (
                      <button
                        type="button"
                        onClick={() => {
                          void onAdmitAllWaiting();
                        }}
                        className="flex w-full min-h-[44px] items-center justify-center rounded-lg border border-primary/50 bg-primary/10 px-3 py-2 text-sm font-semibold text-secondary transition-colors duration-200 hover:bg-primary/20"
                      >
                        Admit all
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <ul className="space-y-2.5">
                  {[selfPeer, ...callState.peers].map((p) => {
                    const isSelf = p.peerId === selfPeer.peerId;
                    const canManageRole =
                      isHost && !isSelf && p.role !== 'HOST' && Boolean(onSetRole);
                    const canKick =
                      !isSelf &&
                      p.role !== 'HOST' &&
                      (isHost || (isModerator && p.role === 'PARTICIPANT'));
                    const canRequestMute =
                      !isSelf &&
                      p.role !== 'HOST' &&
                      (isHost || (isModerator && p.role === 'PARTICIPANT')) &&
                      Boolean(onRequestMute);
                    const isSharingScreen = isSelf
                      ? callState.screenSharing
                      : Boolean(callState.remoteScreenSharing[p.peerId]);
                    return (
                      <li
                        key={p.peerId}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/60 px-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-foreground">
                            {p.displayName} {isSelf ? '(You)' : ''}
                          </p>
                          <p className="font-mono text-xs text-muted-foreground">
                            {p.role} {p.guest ? '· Guest' : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {isSharingScreen ? (
                            <DesktopIcon
                              size={16}
                              className="text-accent-text"
                              aria-label="Sharing screen"
                            />
                          ) : null}
                          {callState.raisedHands[p.peerId] ? (
                            <HandWavingIcon
                              size={16}
                              weight="fill"
                              className="text-warning"
                              aria-label="Hand raised"
                            />
                          ) : null}
                          {p.audioMuted ? (
                            <MicrophoneSlashIcon
                              size={16}
                              className="text-destructive"
                              aria-label="Muted"
                            />
                          ) : null}
                          {canManageRole && onSetRole ? (
                            <button
                              type="button"
                              onClick={() => {
                                void onSetRole(
                                  p.peerId,
                                  p.role === 'MODERATOR' ? 'PARTICIPANT' : 'MODERATOR',
                                );
                              }}
                              aria-label={
                                p.role === 'MODERATOR'
                                  ? `Demote ${p.displayName} to participant`
                                  : `Promote ${p.displayName} to moderator`
                              }
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-md border border-primary/50 bg-primary/10 px-3 py-1 text-xs font-semibold text-secondary transition-colors duration-200 hover:bg-primary/20"
                            >
                              <ShieldCheckIcon size={14} aria-hidden="true" />
                              <span>{p.role === 'MODERATOR' ? 'Demote' : 'Promote'}</span>
                            </button>
                          ) : null}
                          {canRequestMute && onRequestMute ? (
                            <button
                              type="button"
                              onClick={() => {
                                void onRequestMute(p.peerId);
                              }}
                              aria-label={`Ask ${p.displayName} to mute`}
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-md border border-border bg-card px-3 py-1 text-xs font-semibold text-foreground transition-colors duration-200 hover:border-primary/60"
                            >
                              <MicrophoneSlashIcon size={14} aria-hidden="true" />
                              <span>Ask to mute</span>
                            </button>
                          ) : null}
                          {canKick ? (
                            <button
                              type="button"
                              onClick={() => {
                                void onKickPeer(p.peerId);
                              }}
                              aria-label={`Kick ${p.displayName}`}
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-md bg-destructive px-3 py-1 text-xs font-semibold text-on-destructive transition-opacity duration-200 hover:opacity-90"
                            >
                              <UserMinusIcon size={14} aria-hidden="true" />
                              <span>Kick</span>
                            </button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>

                {isHost ? (
                  <div className="mt-6 space-y-2 border-t border-border pt-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Host Controls
                    </p>
                    {onSetPermissions ? (
                      <div className="space-y-2 rounded-lg border border-border bg-muted/60 p-3">
                        <p className="text-xs font-semibold text-muted-foreground">
                          Participant permissions
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            void onSetPermissions(
                              callState.permissions.chat === 'STAFF' ? 'EVERYONE' : 'STAFF',
                              callState.permissions.screenShare,
                            );
                          }}
                          aria-pressed={callState.permissions.chat === 'STAFF'}
                          className="flex w-full min-h-[44px] items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold text-foreground transition-colors duration-200 hover:border-primary/60"
                        >
                          <span className="inline-flex items-center gap-2">
                            <ChatCircleTextIcon size={16} aria-hidden="true" />
                            <span>Chat</span>
                          </span>
                          <span className="font-mono text-xs text-muted-foreground">
                            {callState.permissions.chat === 'STAFF' ? 'Staff only' : 'Everyone'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void onSetPermissions(
                              callState.permissions.chat,
                              callState.permissions.screenShare === 'STAFF' ? 'EVERYONE' : 'STAFF',
                            );
                          }}
                          aria-pressed={callState.permissions.screenShare === 'STAFF'}
                          className="flex w-full min-h-[44px] items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold text-foreground transition-colors duration-200 hover:border-primary/60"
                        >
                          <span className="inline-flex items-center gap-2">
                            <DesktopIcon size={16} aria-hidden="true" />
                            <span>Screen share</span>
                          </span>
                          <span className="font-mono text-xs text-muted-foreground">
                            {callState.permissions.screenShare === 'STAFF'
                              ? 'Staff only'
                              : 'Everyone'}
                          </span>
                        </button>
                      </div>
                    ) : null}
                    {onToggleWaitingRoom ? (
                      <button
                        type="button"
                        onClick={() => {
                          void onToggleWaitingRoom();
                        }}
                        aria-pressed={callState.waitingRoomEnabled}
                        className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-sm font-semibold text-foreground transition-colors duration-200 hover:border-primary/60"
                      >
                        <HourglassIcon size={16} aria-hidden="true" />
                        <span>
                          {callState.waitingRoomEnabled
                            ? 'Disable waiting room'
                            : 'Enable waiting room'}
                        </span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => {
                        void onToggleLock();
                      }}
                      className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-sm font-semibold text-foreground transition-colors duration-200 hover:border-primary/60"
                    >
                      {callState.locked ? (
                        <>
                          <LockOpenIcon size={16} aria-hidden="true" />
                          <span>Unlock Room</span>
                        </>
                      ) : (
                        <>
                          <LockKeyIcon size={16} aria-hidden="true" />
                          <span>Lock Room</span>
                        </>
                      )}
                    </button>
                    {onCloseRoom ? (
                      <button
                        type="button"
                        onClick={() => {
                          void onCloseRoom();
                        }}
                        className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-lg bg-destructive px-3 py-2 text-sm font-semibold text-on-destructive transition-opacity duration-200 hover:opacity-90"
                      >
                        <span>End Meeting for All</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
          </aside>
        ) : null}
      </div>

      {captionsOn && (captions.transcript || captions.error) ? (
        <div
          aria-live="polite"
          className="pointer-events-none fixed bottom-24 left-1/2 z-30 w-full max-w-3xl -translate-x-1/2 px-4"
        >
          <div className="rounded-xl border border-border/60 bg-scrim/80 px-4 py-3 text-center shadow-lg backdrop-blur-sm">
            {captions.error ? (
              <p className="text-sm text-on-scrim/90">{captions.error}</p>
            ) : (
              <p className="text-lg font-medium leading-snug text-on-scrim">
                {captions.transcript}
              </p>
            )}
          </div>
        </div>
      ) : null}

      <footer className="sticky bottom-0 z-20 border-t border-border bg-card/95 px-4 py-3 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-center gap-2 sm:gap-2.5">
          <button
            type="button"
            onClick={onToggleAudio}
            aria-pressed={!callState.audioMuted}
            aria-label={callState.audioMuted ? 'Unmute microphone' : 'Mute microphone'}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors duration-200 ${
              callState.audioMuted
                ? 'border-destructive bg-destructive text-on-destructive'
                : 'border-border bg-muted text-foreground hover:border-primary/60'
            }`}
          >
            {callState.audioMuted ? (
              <MicrophoneSlashIcon size={18} aria-hidden="true" />
            ) : (
              <MicrophoneIcon size={18} aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{callState.audioMuted ? 'Unmute' : 'Mute'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleVideo}
            aria-pressed={!callState.videoMuted}
            aria-label={callState.videoMuted ? 'Turn camera on' : 'Turn camera off'}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors duration-200 ${
              callState.videoMuted
                ? 'border-destructive bg-destructive text-on-destructive'
                : 'border-border bg-muted text-foreground hover:border-primary/60'
            }`}
          >
            {callState.videoMuted ? (
              <VideoCameraSlashIcon size={18} aria-hidden="true" />
            ) : (
              <VideoCameraIcon size={18} aria-hidden="true" />
            )}
            <span className="hidden sm:inline">
              {callState.videoMuted ? 'Start Video' : 'Stop Video'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              void onToggleScreenShare();
            }}
            aria-pressed={callState.screenSharing}
            aria-label={callState.screenSharing ? 'Stop screen share' : 'Share screen'}
            disabled={!canScreenShare}
            title={canScreenShare ? undefined : 'The host restricted screen sharing to staff'}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-60 ${
              callState.screenSharing
                ? 'border-accent bg-accent text-on-accent'
                : 'border-border bg-muted text-foreground hover:border-primary/60'
            }`}
          >
            <DesktopIcon size={18} aria-hidden="true" />
            <span className="hidden sm:inline">
              {callState.screenSharing ? 'Stop Share' : 'Share Screen'}
            </span>
          </button>

          {onToggleRaiseHand ? (
            <button
              type="button"
              onClick={onToggleRaiseHand}
              aria-pressed={selfHandRaised}
              aria-label={selfHandRaised ? 'Lower hand' : 'Raise hand'}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors duration-200 ${
                selfHandRaised
                  ? 'border-warning bg-warning/15 text-warning'
                  : 'border-border bg-muted text-foreground hover:border-primary/60'
              }`}
            >
              <HandWavingIcon
                size={18}
                weight={selfHandRaised ? 'fill' : 'regular'}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">
                {selfHandRaised ? 'Lower Hand' : 'Raise Hand'}
              </span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => {
              setCaptionsOn((prev) => !prev);
            }}
            aria-pressed={captionsOn}
            aria-label={captionsOn ? 'Turn off live captions' : 'Turn on live captions'}
            disabled={!captions.supported}
            title={
              captions.supported
                ? captionsActive
                  ? 'Live captions are listening'
                  : callState.audioMuted
                    ? 'Unmute your microphone to enable captions'
                    : 'Toggle live captions'
                : 'Live captions are not supported in this browser'
            }
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-60 ${
              captionsOn
                ? 'border-accent bg-accent text-on-accent'
                : 'border-border bg-muted text-foreground hover:border-primary/60'
            }`}
          >
            <SubtitlesIcon size={18} aria-hidden="true" />
            <span className="hidden sm:inline">CC</span>
          </button>

          {onToggleBackgroundBlur ? (
            <button
              type="button"
              onClick={() => {
                void onToggleBackgroundBlur();
              }}
              aria-pressed={callState.backgroundBlur}
              aria-label={
                callState.backgroundBlur ? 'Disable background blur' : 'Enable background blur'
              }
              title={
                callState.backgroundBlur
                  ? 'Virtual background is on'
                  : 'Blur your camera background'
              }
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors duration-200 ${
                callState.backgroundBlur
                  ? 'border-accent bg-accent text-on-accent'
                  : 'border-border bg-muted text-foreground hover:border-primary/60'
              }`}
            >
              <MagicWandIcon size={18} aria-hidden="true" />
              <span className="hidden sm:inline">
                {callState.backgroundBlur ? 'Blur On' : 'Blur BG'}
              </span>
            </button>
          ) : null}

          {onToggleLayout ? (
            <button
              type="button"
              onClick={onToggleLayout}
              aria-pressed={callState.layout === 'speaker'}
              aria-label={
                callState.layout === 'speaker' ? 'Switch to grid view' : 'Switch to speaker view'
              }
              title={
                callState.layout === 'speaker'
                  ? 'Speaker view: focus on active speaker or screen share'
                  : 'Grid view: equal-sized tiles'
              }
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors duration-200 ${
                callState.layout === 'speaker'
                  ? 'border-accent bg-accent text-on-accent'
                  : 'border-border bg-muted text-foreground hover:border-primary/60'
              }`}
            >
              {callState.layout === 'speaker' ? (
                <SquaresFourIcon size={18} aria-hidden="true" />
              ) : (
                <SpeakerHighIcon size={18} aria-hidden="true" />
              )}
              <span className="hidden sm:inline">
                {callState.layout === 'speaker' ? 'Grid' : 'Speaker'}
              </span>
            </button>
          ) : null}

          {onToggleForceRelay ? (
            <button
              type="button"
              onClick={() => {
                void onToggleForceRelay();
              }}
              aria-pressed={callState.iceTransportPolicy === 'relay'}
              aria-label={
                callState.iceTransportPolicy === 'relay'
                  ? 'Disable force TURN relay'
                  : 'Force TURN relay mode'
              }
              title={
                callState.turnConfigured
                  ? 'Force WebRTC media over TURN relay'
                  : 'TURN server not configured'
              }
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors duration-200 ${
                callState.iceTransportPolicy === 'relay'
                  ? 'border-accent bg-accent text-on-accent'
                  : 'border-border bg-muted text-foreground hover:border-primary/60'
              }`}
            >
              <ShieldCheckIcon size={18} aria-hidden="true" />
              <span className="hidden sm:inline">
                {callState.iceTransportPolicy === 'relay' ? 'Relay Only' : 'Force Relay'}
              </span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => {
              setActiveTab((prev) => (prev === 'chat' ? null : 'chat'));
            }}
            aria-pressed={activeTab === 'chat'}
            aria-label="Toggle chat panel"
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors duration-200 ${
              activeTab === 'chat'
                ? 'border-primary bg-primary text-on-primary'
                : 'border-border bg-muted text-foreground hover:border-primary/60'
            }`}
          >
            <ChatCircleTextIcon size={18} aria-hidden="true" />
            <span className="hidden sm:inline">Chat</span>
            {callState.chatMessages.length > 0 ? (
              <span className="rounded-full bg-card px-1.5 py-0.5 font-mono text-xs text-foreground">
                {String(callState.chatMessages.length)}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab((prev) => (prev === 'participants' ? null : 'participants'));
            }}
            aria-pressed={activeTab === 'participants'}
            aria-label="Toggle participants panel"
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors duration-200 ${
              activeTab === 'participants'
                ? 'border-primary bg-primary text-on-primary'
                : 'border-border bg-muted text-foreground hover:border-primary/60'
            }`}
          >
            <UsersThreeIcon size={18} aria-hidden="true" />
            <span className="hidden sm:inline">People</span>
            {isStaff && waitingCount > 0 ? (
              <span className="rounded-full bg-accent px-1.5 py-0.5 font-mono text-xs text-on-accent">
                {String(waitingCount)}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab((prev) => (prev === 'stats' ? null : 'stats'));
            }}
            aria-pressed={activeTab === 'stats'}
            aria-label="Toggle diagnostics panel"
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors duration-200 ${
              activeTab === 'stats'
                ? 'border-primary bg-primary text-on-primary'
                : 'border-border bg-muted text-foreground hover:border-primary/60'
            }`}
          >
            <PulseIcon size={18} aria-hidden="true" />
            <span className="hidden sm:inline">Stats</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab((prev) => (prev === 'devices' ? null : 'devices'));
            }}
            aria-pressed={activeTab === 'devices'}
            aria-label="Toggle device settings panel"
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors duration-200 ${
              activeTab === 'devices'
                ? 'border-primary bg-primary text-on-primary'
                : 'border-border bg-muted text-foreground hover:border-primary/60'
            }`}
          >
            <SlidersHorizontalIcon size={18} aria-hidden="true" />
            <span className="hidden sm:inline">Devices</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void onLeave();
            }}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-destructive px-4 py-2 text-sm font-semibold text-on-destructive transition-opacity duration-200 hover:opacity-90"
          >
            <PhoneDisconnectIcon size={18} weight="bold" aria-hidden="true" />
            <span>Leave</span>
          </button>
        </div>
      </footer>
    </div>
  );
}
