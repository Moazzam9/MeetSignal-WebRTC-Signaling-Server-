import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import {
  LockKeyIcon,
  MagicWandIcon,
  MicrophoneIcon,
  MicrophoneSlashIcon,
  VideoCameraIcon,
  VideoCameraSlashIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react';
import type { RoomJoinInfo } from '@meetsignal/shared';
import { VirtualBackgroundProcessor } from '../rtc/virtual-background';
import {
  captureLocalMedia,
  createAudioLevelMonitor,
  listInputDevices,
  stopMediaStream,
  subscribeDeviceChange,
  type MediaDeviceOption,
} from '../rtc/media-devices';
import { FormField } from './FormField';

interface DeviceCheckPanelProps {
  joinInfo: RoomJoinInfo;
  isJoining: boolean;
  externalError: string | null;
  onJoin: (params: {
    localStream: MediaStream | null;
    audioMuted: boolean;
    videoMuted: boolean;
    audioDeviceId?: string;
    videoDeviceId?: string;
    passcode?: string;
    guestName?: string;
    backgroundBlur?: boolean;
    backgroundProcessor?: VirtualBackgroundProcessor | null;
  }) => Promise<void>;
}

export function DeviceCheckPanel({
  joinInfo,
  isJoining,
  externalError,
  onJoin,
}: DeviceCheckPanelProps) {
  const [audioInputs, setAudioInputs] = useState<MediaDeviceOption[]>([]);
  const [videoInputs, setVideoInputs] = useState<MediaDeviceOption[]>([]);
  const [selectedAudioId, setSelectedAudioId] = useState<string>('');
  const [selectedVideoId, setSelectedVideoId] = useState<string>('');
  const [audioMuted, setAudioMuted] = useState<boolean>(false);
  const [videoMuted, setVideoMuted] = useState<boolean>(false);
  const [audioLevel, setAudioLevel] = useState<number>(0);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [blurEnabled, setBlurEnabled] = useState<boolean>(false);
  const [blurBusy, setBlurBusy] = useState<boolean>(false);
  const [passcode, setPasscode] = useState<string>('');
  const [guestName, setGuestName] = useState<string>('');
  const [fieldErrors, setFieldErrors] = useState<{ passcode?: string; guestName?: string }>({});

  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const handedOffRef = useRef<boolean>(false);
  const blurProcessorRef = useRef<VirtualBackgroundProcessor | null>(null);
  const rawVideoTrackRef = useRef<MediaStreamTrack | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const isAborted = (): boolean => controller.signal.aborted;
    let stopMeter: (() => void) | undefined;

    async function initPreview() {
      setMediaError(null);
      setBlurEnabled(false);
      void blurProcessorRef.current?.stop();
      blurProcessorRef.current = null;
      rawVideoTrackRef.current?.stop();
      rawVideoTrackRef.current = null;
      stopMediaStream(streamRef.current);
      streamRef.current = null;

      try {
        const stream = await captureLocalMedia({
          ...(selectedAudioId ? { audioDeviceId: selectedAudioId } : {}),
          ...(selectedVideoId ? { videoDeviceId: selectedVideoId } : {}),
          audioEnabled: !audioMuted,
          videoEnabled: !videoMuted,
        });

        if (isAborted()) {
          stopMediaStream(stream);
          return;
        }

        streamRef.current = stream;
        if (previewVideoRef.current) {
          previewVideoRef.current.srcObject = stream;
        }

        stopMeter = createAudioLevelMonitor(stream, (lvl) => {
          if (!isAborted()) setAudioLevel(lvl);
        });

        const devices = await listInputDevices();
        if (!isAborted()) {
          setAudioInputs(devices.audioInputs);
          setVideoInputs(devices.videoInputs);
        }
      } catch (error: unknown) {
        if (isAborted()) return;
        const message =
          error instanceof Error
            ? error.message
            : 'Camera or microphone permission unavailable. You can still join listen-only.';
        setMediaError(message);
      }
    }

    void initPreview();

    const unsubscribeDevices = subscribeDeviceChange(() => {
      void listInputDevices().then((devices) => {
        if (!isAborted()) {
          setAudioInputs(devices.audioInputs);
          setVideoInputs(devices.videoInputs);
        }
      });
    });

    return () => {
      controller.abort();
      unsubscribeDevices();
      stopMeter?.();
      if (!handedOffRef.current) {
        void blurProcessorRef.current?.stop();
        blurProcessorRef.current = null;
        rawVideoTrackRef.current?.stop();
        rawVideoTrackRef.current = null;
        stopMediaStream(streamRef.current);
        streamRef.current = null;
      }
    };
    // Re-capture when selected device IDs change; mute toggles update tracks directly below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAudioId, selectedVideoId]);

  const handleToggleMic = () => {
    const nextMuted = !audioMuted;
    setAudioMuted(nextMuted);
    for (const track of streamRef.current?.getAudioTracks() ?? []) {
      track.enabled = !nextMuted;
    }
  };

  const handleToggleCam = () => {
    const nextMuted = !videoMuted;
    setVideoMuted(nextMuted);
    for (const track of streamRef.current?.getVideoTracks() ?? []) {
      track.enabled = !nextMuted;
    }
  };

  const handleToggleBlur = async () => {
    if (blurBusy) return;
    const stream = streamRef.current;

    if (!blurEnabled) {
      if (!VirtualBackgroundProcessor.isSupported()) {
        setMediaError('Virtual background is not supported in this browser.');
        return;
      }
      const rawTrack = stream?.getVideoTracks()[0] ?? null;
      if (!stream || !rawTrack) {
        setMediaError('Turn your camera on to enable background blur.');
        return;
      }
      setBlurBusy(true);
      setMediaError(null);
      const processor = new VirtualBackgroundProcessor();
      try {
        const processedTrack = await processor.start(rawTrack);
        for (const oldTrack of stream.getVideoTracks()) {
          stream.removeTrack(oldTrack);
        }
        stream.addTrack(processedTrack);
        blurProcessorRef.current = processor;
        rawVideoTrackRef.current = rawTrack;
        setBlurEnabled(true);
      } catch (error: unknown) {
        await processor.stop();
        setMediaError(error instanceof Error ? error.message : 'Unable to enable background blur.');
      } finally {
        setBlurBusy(false);
      }
      return;
    }

    setBlurBusy(true);
    const processor = blurProcessorRef.current;
    const rawTrack = rawVideoTrackRef.current ?? processor?.rawTrack ?? null;
    blurProcessorRef.current = null;
    rawVideoTrackRef.current = null;
    if (processor) {
      await processor.stop();
    }
    if (stream && rawTrack) {
      for (const oldTrack of stream.getVideoTracks()) {
        stream.removeTrack(oldTrack);
        oldTrack.stop();
      }
      stream.addTrack(rawTrack);
      rawTrack.enabled = !videoMuted;
    }
    setBlurEnabled(false);
    setBlurBusy(false);
  };

  const handleSubmit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const errors: { passcode?: string; guestName?: string } = {};

    if (joinInfo.requiresPasscode && passcode.trim().length === 0) {
      errors.passcode = 'Enter the room passcode to join';
    }
    if (joinInfo.authMode === 'guest_invite' && guestName.trim().length < 2) {
      errors.guestName = 'Enter a display name (at least 2 characters)';
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }

    handedOffRef.current = true;
    try {
      await onJoin({
        localStream: streamRef.current,
        audioMuted,
        videoMuted,
        ...(selectedAudioId ? { audioDeviceId: selectedAudioId } : {}),
        ...(selectedVideoId ? { videoDeviceId: selectedVideoId } : {}),
        ...(joinInfo.requiresPasscode ? { passcode: passcode.trim() } : {}),
        ...(joinInfo.authMode === 'guest_invite' ? { guestName: guestName.trim() } : {}),
        ...(blurEnabled
          ? {
              backgroundBlur: true,
              backgroundProcessor: blurProcessorRef.current,
            }
          : {}),
      });
    } catch {
      handedOffRef.current = false;
    }
  };

  const roomClosed = joinInfo.status === 'CLOSED';

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <div className="grid gap-6 lg:grid-cols-12">
        <section className="space-y-4 rounded-xl border border-border bg-card p-5 shadow-md lg:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-foreground">Camera &amp; Microphone Check</h2>
            <span className="font-mono text-xs text-muted-foreground">Pre-join preview</span>
          </div>

          <div className="relative aspect-video overflow-hidden rounded-xl border border-border bg-muted">
            <video
              ref={previewVideoRef}
              autoPlay
              playsInline
              muted
              className={`h-full w-full -scale-x-100 object-cover ${videoMuted ? 'hidden' : 'block'}`}
            />
            {videoMuted ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
                <VideoCameraSlashIcon size={40} aria-hidden="true" />
                <p className="text-sm font-medium">Camera preview paused</p>
              </div>
            ) : null}
          </div>

          {mediaError ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-foreground"
            >
              <WarningCircleIcon
                size={18}
                className="mt-0.5 shrink-0 text-warning"
                aria-hidden="true"
              />
              <span>{mediaError}</span>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleToggleMic}
              aria-pressed={!audioMuted}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold transition-colors duration-200 ${
                audioMuted
                  ? 'border-destructive bg-destructive text-on-destructive'
                  : 'border-border bg-muted text-foreground hover:border-primary/60'
              }`}
            >
              {audioMuted ? (
                <MicrophoneSlashIcon size={18} aria-hidden="true" />
              ) : (
                <MicrophoneIcon size={18} aria-hidden="true" />
              )}
              <span>{audioMuted ? 'Mic Muted' : 'Mic On'}</span>
            </button>

            <button
              type="button"
              onClick={handleToggleCam}
              aria-pressed={!videoMuted}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold transition-colors duration-200 ${
                videoMuted
                  ? 'border-destructive bg-destructive text-on-destructive'
                  : 'border-border bg-muted text-foreground hover:border-primary/60'
              }`}
            >
              {videoMuted ? (
                <VideoCameraSlashIcon size={18} aria-hidden="true" />
              ) : (
                <VideoCameraIcon size={18} aria-hidden="true" />
              )}
              <span>{videoMuted ? 'Camera Off' : 'Camera On'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                void handleToggleBlur();
              }}
              disabled={blurBusy}
              aria-pressed={blurEnabled}
              aria-label={blurEnabled ? 'Disable background blur' : 'Enable background blur'}
              title={blurEnabled ? 'Virtual background is on' : 'Blur your camera background'}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold transition-colors duration-200 disabled:opacity-60 ${
                blurEnabled
                  ? 'border-accent bg-accent text-on-accent'
                  : 'border-border bg-muted text-foreground hover:border-primary/60'
              }`}
            >
              <MagicWandIcon size={18} aria-hidden="true" />
              <span>{blurEnabled ? 'Blur On' : 'Blur BG'}</span>
            </button>

            <div className="flex flex-1 items-center gap-2 min-w-[140px]">
              <span className="font-mono text-xs text-muted-foreground">Mic Level</span>
              <div
                aria-label="Microphone input level"
                className="h-2.5 flex-1 overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full rounded-full bg-accent transition-all duration-150"
                  style={{ width: `${String(audioMuted ? 0 : audioLevel)}%` }}
                />
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="mic-select"
                className="block text-xs font-semibold text-muted-foreground"
              >
                Microphone
              </label>
              <select
                id="mic-select"
                value={selectedAudioId}
                onChange={(e) => {
                  setSelectedAudioId(e.target.value);
                }}
                className="w-full min-h-[44px] rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
              >
                <option value="">Default Microphone</option>
                {audioInputs.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="cam-select"
                className="block text-xs font-semibold text-muted-foreground"
              >
                Camera
              </label>
              <select
                id="cam-select"
                value={selectedVideoId}
                onChange={(e) => {
                  setSelectedVideoId(e.target.value);
                }}
                className="w-full min-h-[44px] rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
              >
                <option value="">Default Camera</option>
                {videoInputs.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>

        <section className="flex flex-col justify-between rounded-xl border border-border bg-card p-6 shadow-md lg:col-span-5">
          <div className="space-y-5">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full px-2.5 py-0.5 font-mono text-xs font-semibold ${
                    roomClosed
                      ? 'bg-destructive/15 text-destructive'
                      : 'bg-accent/15 text-accent-text'
                  }`}
                >
                  {joinInfo.status}
                </span>
                {joinInfo.requiresPasscode ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                    <LockKeyIcon size={13} aria-hidden="true" />
                    <span>Passcode Protected</span>
                  </span>
                ) : null}
              </div>
              <h1 className="mt-3 text-2xl font-bold tracking-tight text-foreground">
                {joinInfo.title}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">
                Hosted by <strong className="text-foreground">{joinInfo.hostDisplayName}</strong> ·
                Room <code className="text-secondary">{joinInfo.slug}</code>
              </p>
            </div>

            {externalError ? (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-lg border border-destructive/50 bg-destructive/10 p-3.5 text-sm text-foreground"
              >
                <WarningCircleIcon
                  size={18}
                  weight="fill"
                  className="mt-0.5 shrink-0 text-destructive"
                  aria-hidden="true"
                />
                <span>{externalError}</span>
              </div>
            ) : null}

            <form
              id="prejoin-form"
              onSubmit={(e) => {
                void handleSubmit(e);
              }}
              className="space-y-4"
              noValidate
            >
              {joinInfo.authMode === 'guest_invite' ? (
                <FormField
                  id="guest-name"
                  label="Your Display Name"
                  placeholder="Enter your name"
                  value={guestName}
                  onChange={(e) => {
                    setGuestName(e.target.value);
                  }}
                  error={fieldErrors.guestName}
                  required
                />
              ) : null}

              {joinInfo.requiresPasscode ? (
                <FormField
                  id="room-passcode"
                  type="password"
                  label="Room Passcode"
                  placeholder="Enter room passcode"
                  value={passcode}
                  onChange={(e) => {
                    setPasscode(e.target.value);
                  }}
                  error={fieldErrors.passcode}
                  required
                />
              ) : null}

              <button
                type="submit"
                disabled={isJoining || roomClosed}
                className="w-full min-h-[48px] rounded-lg bg-accent px-5 py-3 text-base font-semibold text-on-accent shadow-sm transition-opacity duration-200 hover:opacity-90 disabled:opacity-50"
              >
                {roomClosed ? 'Room Is Closed' : isJoining ? 'Connecting...' : 'Join Meeting'}
              </button>
            </form>
          </div>

          <p className="mt-6 text-xs text-muted-foreground">
            Up to 4 active participants per mesh room. Chat runs peer-to-peer over WebRTC
            DataChannels.
          </p>
        </section>
      </div>
    </div>
  );
}
