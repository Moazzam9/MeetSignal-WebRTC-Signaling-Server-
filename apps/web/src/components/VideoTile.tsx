import { useEffect, useRef, useState } from 'react';
import {
  CellSignalFullIcon,
  CellSignalLowIcon,
  CellSignalMediumIcon,
  CellSignalSlashIcon,
  DesktopIcon,
  HandWavingIcon,
  MicrophoneSlashIcon,
  PictureInPictureIcon,
  UserCircleIcon,
  VideoCameraSlashIcon,
  WarningCircleIcon,
  type Icon,
} from '@phosphor-icons/react';
import type { PeerInfo } from '@meetsignal/shared';
import { applyAudioSink } from '../rtc/media-devices';
import type { PeerQualitySnapshot, QualityTier, RemoteMediaState } from '../rtc/webrtc-mesh';

interface VideoTileProps {
  peer: PeerInfo;
  stream: MediaStream | null;
  remoteMediaState?: RemoteMediaState | undefined;
  isLocal?: boolean;
  isScreenShare?: boolean;
  quality?: PeerQualitySnapshot | undefined;
  audioSinkId?: string | undefined;
  handRaised?: boolean | undefined;
}

function qualityStyle(tier: QualityTier): { label: string; icon: Icon; iconClass: string } {
  switch (tier) {
    case 'excellent':
    case 'good':
      return { label: 'Good', icon: CellSignalFullIcon, iconClass: 'text-accent' };
    case 'fair':
      return { label: 'Fair', icon: CellSignalMediumIcon, iconClass: 'text-warning' };
    case 'poor':
      return { label: 'Poor', icon: CellSignalLowIcon, iconClass: 'text-destructive' };
    case 'connecting':
    default:
      return {
        label: 'Connecting',
        icon: CellSignalSlashIcon,
        iconClass: 'text-muted-foreground',
      };
  }
}

export function VideoTile({
  peer,
  stream,
  remoteMediaState,
  isLocal = false,
  isScreenShare = false,
  quality,
  audioSinkId,
  handRaised = false,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isPip, setIsPip] = useState(false);
  const [pipSupported, setPipSupported] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const supported = typeof el.requestPictureInPicture === 'function';
    setPipSupported(supported);
    if (!supported) return;

    const syncPipState = () => {
      setIsPip(document.pictureInPictureElement === el);
    };
    const onEnter = () => {
      setIsPip(true);
    };
    const onLeave = () => {
      setIsPip(false);
    };
    syncPipState();
    el.addEventListener('enterpictureinpicture', onEnter);
    el.addEventListener('leavepictureinpicture', onLeave);
    return () => {
      el.removeEventListener('enterpictureinpicture', onEnter);
      el.removeEventListener('leavepictureinpicture', onLeave);
    };
  }, []);

  const handleTogglePip = () => {
    const el = videoRef.current;
    if (!el || typeof el.requestPictureInPicture !== 'function') return;
    if (document.pictureInPictureElement === el) {
      void document.exitPictureInPicture().catch(() => undefined);
      return;
    }
    void el.requestPictureInPicture().catch(() => undefined);
  };

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
      if (stream && typeof el.play === 'function') {
        void Promise.resolve(el.play()).catch(() => undefined);
      }
    }
  }, [stream]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || isLocal || !audioSinkId) return;
    void applyAudioSink(el, audioSinkId);
  }, [audioSinkId, isLocal]);

  const liveVideoTracks = (stream?.getVideoTracks() ?? []).filter((t) => t.readyState !== 'ended');
  const isConnecting = quality?.tier === 'connecting';
  const hasTrackIssue =
    !isLocal &&
    !isScreenShare &&
    !peer.videoMuted &&
    !isConnecting &&
    ((remoteMediaState?.videoEnded ?? false) ||
      (remoteMediaState?.videoMuted ?? false) ||
      (stream !== null && liveVideoTracks.length === 0));
  const hasVideo = liveVideoTracks.length > 0 && !peer.videoMuted && !hasTrackIssue;
  const qInfo = quality ? qualityStyle(quality.tier) : null;
  const QualityIcon = qInfo?.icon;

  return (
    <article
      data-testid={isLocal ? 'video-tile-local' : `video-tile-${peer.peerId}`}
      className="relative flex aspect-video w-full flex-col justify-between overflow-hidden rounded-xl border border-border bg-card shadow-md"
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={isLocal}
        className={`h-full w-full object-cover ${isLocal && !isScreenShare ? '-scale-x-100' : ''} ${
          hasVideo || isScreenShare ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {!hasVideo && !isScreenShare ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-muted/90 p-4">
          {hasTrackIssue ? (
            <WarningCircleIcon
              size={52}
              weight="duotone"
              className="text-warning"
              aria-hidden="true"
            />
          ) : (
            <UserCircleIcon
              size={56}
              weight="duotone"
              className="text-secondary"
              aria-hidden="true"
            />
          )}
          <p className="text-sm font-semibold text-foreground">{peer.displayName}</p>
          <p
            className={`text-xs ${hasTrackIssue ? 'font-medium text-warning' : 'text-muted-foreground'}`}
          >
            {hasTrackIssue ? 'Camera off / connection issue' : 'Camera off'}
          </p>
        </div>
      ) : null}

      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-2 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {peer.role === 'HOST' ? (
            <span className="rounded-md bg-primary px-2 py-0.5 text-xs font-semibold text-on-primary shadow-sm">
              Host
            </span>
          ) : null}
          {isScreenShare ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-accent px-2 py-0.5 text-xs font-semibold text-on-accent shadow-sm">
              <DesktopIcon size={13} aria-hidden="true" />
              <span>Sharing</span>
            </span>
          ) : null}
          {handRaised ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-warning/50 bg-warning/15 px-2 py-0.5 text-xs font-semibold text-warning shadow-sm">
              <HandWavingIcon size={13} weight="bold" aria-hidden="true" />
              <span>Hand raised</span>
            </span>
          ) : null}
        </div>

        {qInfo ? (
          <div className="inline-flex items-center gap-1.5">
            {quality?.candidateType ? (
              <span
                data-testid={isLocal ? undefined : `candidate-type-${peer.peerId}`}
                title={`ICE candidate type: ${quality.candidateType}`}
                className="rounded-md border border-border bg-muted px-2 py-1 font-mono text-[11px] font-semibold uppercase tracking-wide text-foreground shadow-sm"
              >
                {quality.candidateType}
              </span>
            ) : null}
            <div
              title={
                quality?.rttMs !== null && quality?.rttMs !== undefined
                  ? `${qInfo.label} (${String(quality.rttMs)} ms RTT)`
                  : qInfo.label
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card/90 px-2 py-1 font-mono text-xs text-foreground shadow-sm"
            >
              {QualityIcon ? (
                <QualityIcon
                  size={14}
                  weight="bold"
                  className={qInfo.iconClass}
                  aria-hidden="true"
                />
              ) : null}
              <span>
                {quality?.rttMs !== null && quality?.rttMs !== undefined
                  ? `${String(quality.rttMs)}ms`
                  : qInfo.label}
              </span>
            </div>
          </div>
        ) : null}
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-scrim to-transparent px-3 py-2.5">
        <p className="truncate text-sm font-semibold text-on-scrim">
          {peer.displayName} {isLocal ? '(You)' : ''}
        </p>
        <div className="flex items-center gap-1.5">
          {peer.audioMuted ? (
            <span
              aria-label={`${peer.displayName} microphone muted`}
              className="flex h-7 w-7 items-center justify-center rounded-md bg-destructive text-on-destructive"
            >
              <MicrophoneSlashIcon size={15} weight="bold" aria-hidden="true" />
            </span>
          ) : null}
          {peer.videoMuted && !isScreenShare ? (
            <span
              aria-label={`${peer.displayName} camera off`}
              className="flex h-7 w-7 items-center justify-center rounded-md bg-card text-foreground"
            >
              <VideoCameraSlashIcon size={15} weight="bold" aria-hidden="true" />
            </span>
          ) : null}
          {pipSupported && (hasVideo || isScreenShare) ? (
            <button
              type="button"
              onClick={handleTogglePip}
              aria-label={
                isPip
                  ? `Exit picture-in-picture for ${peer.displayName}`
                  : `Picture-in-picture for ${peer.displayName}`
              }
              aria-pressed={isPip}
              title={isPip ? 'Exit Picture-in-Picture' : 'Picture-in-Picture'}
              className={`pointer-events-auto flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                isPip ? 'bg-accent text-on-accent' : 'bg-card/90 text-foreground hover:bg-card'
              }`}
            >
              <PictureInPictureIcon size={15} weight="bold" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
