import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VideoTile } from '../components/VideoTile';
import { WebRtcMeshManager } from './webrtc-mesh';

type ListenerFn = (evt?: unknown) => void;

class FakeMediaTrack {
  readonly id: string;
  readonly kind: 'audio' | 'video';
  readyState: MediaStreamTrackState = 'live';
  muted = false;
  enabled = true;
  private readonly listeners = new Map<string, Set<ListenerFn>>();

  constructor(id: string, kind: 'audio' | 'video') {
    this.id = id;
    this.kind = kind;
  }

  addEventListener(type: string, fn: ListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: ListenerFn): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatch(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn({});
    }
  }
}

class FakeStream {
  tracks: FakeMediaTrack[];
  private readonly listeners = new Map<string, Set<ListenerFn>>();

  constructor(tracks: FakeMediaTrack[] = []) {
    this.tracks = [...tracks];
  }

  getTracks(): FakeMediaTrack[] {
    return [...this.tracks];
  }

  getVideoTracks(): FakeMediaTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }

  getAudioTracks(): FakeMediaTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }

  addEventListener(type: string, fn: ListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: ListenerFn): void {
    this.listeners.get(type)?.delete(fn);
  }

  removeTrackAndNotify(track: FakeMediaTrack): void {
    this.tracks = this.tracks.filter((t) => t.id !== track.id);
    for (const fn of [...(this.listeners.get('removetrack') ?? [])]) {
      fn({ track });
    }
  }
}

describe('WebRtcMeshManager remote track teardown & VideoTile fallback (Stage 5D-1)', () => {
  it('handles remote track mute, unmute, ended, and stream removetrack events cleanly', () => {
    const fakePc: Record<string, unknown> = {
      signalingState: 'stable',
      connectionState: 'connected',
      iceConnectionState: 'connected',
      addTrack: vi.fn(() => ({ replaceTrack: vi.fn() })),
      addTransceiver: vi.fn(() => ({ sender: { replaceTrack: vi.fn() } })),
      createDataChannel: vi.fn(() => ({ readyState: 'open', send: vi.fn(), close: vi.fn() })),
      getStats: vi.fn(() => Promise.resolve(new Map())),
      close: vi.fn(),
    };

    const OriginalRtc = globalThis.RTCPeerConnection;
    const OriginalMediaStream = globalThis.MediaStream;
    globalThis.RTCPeerConnection = vi.fn(() => fakePc) as unknown as typeof RTCPeerConnection;
    globalThis.MediaStream = vi.fn(
      (tracks?: FakeMediaTrack[]) => new FakeStream(tracks),
    ) as unknown as typeof MediaStream;

    try {
      const onRemoteStream = vi.fn();
      const onRemoteMediaState = vi.fn();
      const mesh = new WebRtcMeshManager({
        onOffer: vi.fn(),
        onAnswer: vi.fn(),
        onIceCandidate: vi.fn(),
        onRemoteStream,
        onRemoteMediaState,
        onDataChannelMessage: vi.fn(),
        onDataChannelStateChange: vi.fn(),
        onQualityUpdate: vi.fn(),
      });

      mesh.setSessionContext('peer-a', null, null);
      mesh.ensurePeer('peer-b');

      const videoTrack = new FakeMediaTrack('v1', 'video');
      const remoteStream = new FakeStream([videoTrack]);
      const ontrack = fakePc['ontrack'] as (ev: { track: unknown; streams: unknown[] }) => void;

      ontrack({ track: videoTrack, streams: [remoteStream] });
      expect(onRemoteMediaState).toHaveBeenLastCalledWith(
        'peer-b',
        expect.objectContaining({ hasVideo: true, videoMuted: false, videoEnded: false }),
      );

      // Mute without WS mute-state
      videoTrack.muted = true;
      videoTrack.dispatch('mute');
      expect(onRemoteMediaState).toHaveBeenLastCalledWith(
        'peer-b',
        expect.objectContaining({ hasVideo: true, videoMuted: true, videoEnded: false }),
      );

      // Unmute restores active state
      videoTrack.muted = false;
      videoTrack.dispatch('unmute');
      expect(onRemoteMediaState).toHaveBeenLastCalledWith(
        'peer-b',
        expect.objectContaining({ hasVideo: true, videoMuted: false, videoEnded: false }),
      );

      // Ended removes dead track
      videoTrack.readyState = 'ended';
      videoTrack.dispatch('ended');
      expect(onRemoteMediaState).toHaveBeenLastCalledWith(
        'peer-b',
        expect.objectContaining({ hasVideo: false, videoEnded: true }),
      );

      // Stream removetrack on a second track also marks ended
      const videoTrack2 = new FakeMediaTrack('v2', 'video');
      const remoteStream2 = new FakeStream([videoTrack2]);
      ontrack({ track: videoTrack2, streams: [remoteStream2] });
      remoteStream2.removeTrackAndNotify(videoTrack2);
      expect(onRemoteMediaState).toHaveBeenLastCalledWith(
        'peer-b',
        expect.objectContaining({ hasVideo: false, videoEnded: true }),
      );

      mesh.destroy();
    } finally {
      globalThis.RTCPeerConnection = OriginalRtc;
      globalThis.MediaStream = OriginalMediaStream;
    }
  });

  it('shows accurate camera off / connection issue state on VideoTile without signaling mute-state', () => {
    const liveTrack = new FakeMediaTrack('v-live', 'video');
    const liveStream = new FakeStream([liveTrack]) as unknown as MediaStream;

    const { rerender } = render(
      <VideoTile
        peer={{
          peerId: 'peer-b',
          displayName: 'Bob',
          role: 'PARTICIPANT',
          guest: true,
          audioMuted: false,
          videoMuted: false,
          state: 'connected',
        }}
        stream={liveStream}
        remoteMediaState={{
          hasVideo: true,
          videoMuted: true,
          videoEnded: false,
          hasAudio: true,
          audioMuted: false,
          audioEnded: false,
        }}
      />,
    );

    expect(screen.getByText(/Camera off \/ connection issue/i)).toBeInTheDocument();

    rerender(
      <VideoTile
        peer={{
          peerId: 'peer-b',
          displayName: 'Bob',
          role: 'PARTICIPANT',
          guest: true,
          audioMuted: false,
          videoMuted: false,
          state: 'connected',
        }}
        stream={new FakeStream([]) as unknown as MediaStream}
        remoteMediaState={{
          hasVideo: false,
          videoMuted: false,
          videoEnded: true,
          hasAudio: true,
          audioMuted: false,
          audioEnded: false,
        }}
      />,
    );

    expect(screen.getByText(/Camera off \/ connection issue/i)).toBeInTheDocument();
  });
});
