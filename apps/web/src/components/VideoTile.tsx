import { useEffect, useRef } from 'react';
import {
  DesktopIcon,
  MicrophoneSlashIcon,
  UserCircleIcon,
  VideoCameraSlashIcon,
  WarningCircleIcon,
  WifiHighIcon,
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
}

function qualityStyle(tier: QualityTier): { label: string; dotClass: string } {
  switch (tier) {
    case 'excellent':
      return { label: 'Excellent', dotClass: 'bg-accent' };
    case 'good':
      return { label: 'Good', dotClass: 'bg-accent' };
    case 'fair':
      return { label: 'Fair', dotClass: 'bg-warning' };
    case 'poor':
      return { label: 'Poor', dotClass: 'bg-destructive' };
    case 'connecting':
    default:
      return { label: 'Connecting', dotClass: 'bg-secondary' };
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
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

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
              <span className={`h-2 w-2 rounded-full ${qInfo.dotClass}`} aria-hidden="true" />
              <WifiHighIcon size={13} aria-hidden="true" />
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
        </div>
      </div>
    </article>
  );
}
