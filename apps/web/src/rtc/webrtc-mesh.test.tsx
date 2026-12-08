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

describe('WebRtcMeshManager TURN relay mode & candidate-type inspection (Stage 5D-2)', () => {
  it('extracts candidateType (host, srflx, relay) from getStats() and displays it next to VideoTile quality', async () => {
    const statsMap = new Map<string, Record<string, unknown>>([
      ['cand-relay-1', { id: 'cand-relay-1', type: 'local-candidate', candidateType: 'relay' }],
      [
        'pair-1',
        {
          id: 'pair-1',
          type: 'candidate-pair',
          nominated: true,
          state: 'succeeded',
          localCandidateId: 'cand-relay-1',
          currentRoundTripTime: 0.045,
        },
      ],
      ['in-1', { id: 'in-1', type: 'inbound-rtp', packetsLost: 0, packetsReceived: 200 }],
    ]);

    const fakePc: Record<string, unknown> = {
      signalingState: 'stable',
      connectionState: 'connected',
      iceConnectionState: 'connected',
      addTrack: vi.fn(() => ({ replaceTrack: vi.fn() })),
      addTransceiver: vi.fn(() => ({ sender: { replaceTrack: vi.fn() } })),
      createDataChannel: vi.fn(() => ({ readyState: 'open', send: vi.fn(), close: vi.fn() })),
      setConfiguration: vi.fn(),
      restartIce: vi.fn(),
      createOffer: vi.fn(() => Promise.resolve({ type: 'offer', sdp: 'v=0\r\n' })),
      setLocalDescription: vi.fn(() => Promise.resolve(undefined)),
      getStats: vi.fn(() => Promise.resolve(statsMap)),
      close: vi.fn(),
    };

    const OriginalRtc = globalThis.RTCPeerConnection;
    const OriginalMediaStream = globalThis.MediaStream;
    globalThis.RTCPeerConnection = vi.fn(() => fakePc) as unknown as typeof RTCPeerConnection;
    globalThis.MediaStream = vi.fn(
      (tracks?: FakeMediaTrack[]) => new FakeStream(tracks),
    ) as unknown as typeof MediaStream;

    try {
      const onQualityUpdate = vi.fn();
      const mesh = new WebRtcMeshManager(
        {
          onOffer: vi.fn(),
          onAnswer: vi.fn(),
          onIceCandidate: vi.fn(),
          onRemoteStream: vi.fn(),
          onDataChannelMessage: vi.fn(),
          onDataChannelStateChange: vi.fn(),
          onQualityUpdate,
        },
        [{ urls: 'turns:turn.meetsignal.test:443', username: 'u', credential: 'c' }],
      );

      mesh.setSessionContext('peer-a', null, null);
      mesh.ensurePeer('peer-b');
      (fakePc['onconnectionstatechange'] as () => void)();

      await vi.waitFor(() => {
        expect(onQualityUpdate).toHaveBeenCalled();
        const latestSnapshot = onQualityUpdate.mock.calls.at(-1)?.[0] as
          | Record<string, { tier: string; rttMs: number | null; candidateType: string | null }>
          | undefined;
        expect(latestSnapshot?.['peer-b']).toMatchObject({
          tier: 'excellent',
          rttMs: 45,
          candidateType: 'relay',
        });
      });

      await mesh.setIceTransportPolicy('relay');
      expect(fakePc['setConfiguration']).toHaveBeenCalledWith(
        expect.objectContaining({ iceTransportPolicy: 'relay' }),
      );
      expect(fakePc['createOffer']).toHaveBeenCalledWith({ iceRestart: true });

      mesh.destroy();
    } finally {
      globalThis.RTCPeerConnection = OriginalRtc;
      globalThis.MediaStream = OriginalMediaStream;
    }

    render(
      <VideoTile
        peer={{
          peerId: 'peer-b',
          displayName: 'Bob',
          role: 'PARTICIPANT',
          guest: false,
          audioMuted: false,
          videoMuted: false,
          state: 'connected',
        }}
        stream={null}
        quality={{
          tier: 'excellent',
          rttMs: 45,
          packetLossPct: 0,
          jitterMs: 2.1,
          bitrateKbps: 900,
          audioLevel: 0.3,
          resolution: '1280x720',
          targetBitrateKbps: 1200,
          connectionState: 'connected',
          iceConnectionState: 'connected',
          candidateType: 'relay',
        }}
      />,
    );

    expect(screen.getByTestId('candidate-type-peer-b')).toHaveTextContent('relay');
  });

  it('invokes onConnectivityFailed on failed peer state for automatic TURN relay fallback', () => {
    const fakePc: Record<string, unknown> = {
      signalingState: 'stable',
      connectionState: 'failed',
      iceConnectionState: 'failed',
      addTrack: vi.fn(() => ({ replaceTrack: vi.fn() })),
      addTransceiver: vi.fn(() => ({ sender: { replaceTrack: vi.fn() } })),
      createDataChannel: vi.fn(() => ({ readyState: 'open', send: vi.fn(), close: vi.fn() })),
      setConfiguration: vi.fn(),
      restartIce: vi.fn(),
      createOffer: vi.fn(() => Promise.resolve({ type: 'offer', sdp: 'v=0\r\n' })),
      setLocalDescription: vi.fn(() => Promise.resolve(undefined)),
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
      const onConnectivityFailed = vi.fn(() => {
        // Simulate caller switching to relay mode
        void mesh.setIceTransportPolicy('relay');
      });
      const mesh = new WebRtcMeshManager({
        onOffer: vi.fn(),
        onAnswer: vi.fn(),
        onIceCandidate: vi.fn(),
        onRemoteStream: vi.fn(),
        onConnectivityFailed,
        onDataChannelMessage: vi.fn(),
        onDataChannelStateChange: vi.fn(),
        onQualityUpdate: vi.fn(),
      });
      mesh.setSessionContext('peer-a', null, null);
      mesh.ensurePeer('peer-b');
      (fakePc['onconnectionstatechange'] as () => void)();

      expect(onConnectivityFailed).toHaveBeenCalledWith('peer-b');
      expect(mesh.getIceTransportPolicy()).toBe('relay');
      expect(fakePc['setConfiguration']).toHaveBeenCalledWith(
        expect.objectContaining({ iceTransportPolicy: 'relay' }),
      );
      mesh.destroy();
    } finally {
      globalThis.RTCPeerConnection = OriginalRtc;
      globalThis.MediaStream = OriginalMediaStream;
    }
  });

  it('suppresses polite initial glare offer until remote offer is answered and syncs unmuted state on connect', async () => {
    const fakePc: Record<string, unknown> = {
      signalingState: 'stable',
      connectionState: 'connecting',
      iceConnectionState: 'checking',
      remoteDescription: null,
      localDescription: null,
      addTrack: vi.fn(() => ({ replaceTrack: vi.fn() })),
      addTransceiver: vi.fn(() => ({ sender: { replaceTrack: vi.fn() } })),
      createDataChannel: vi.fn(() => ({ readyState: 'open', send: vi.fn(), close: vi.fn() })),
      setRemoteDescription: vi.fn((desc: { type: string; sdp: string }) => {
        fakePc['remoteDescription'] = desc;
        fakePc['signalingState'] = 'have-remote-offer';
        return Promise.resolve(undefined);
      }),
      setLocalDescription: vi.fn(() => {
        fakePc['localDescription'] = { type: 'answer', sdp: 'v=0\r\na=answer\r\n' };
        fakePc['signalingState'] = 'stable';
        return Promise.resolve(undefined);
      }),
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
      const onOffer = vi.fn();
      const onAnswer = vi.fn();
      const onRemoteMediaState = vi.fn();
      const mesh = new WebRtcMeshManager({
        onOffer,
        onAnswer,
        onIceCandidate: vi.fn(),
        onRemoteStream: vi.fn(),
        onRemoteMediaState,
        onDataChannelMessage: vi.fn(),
        onDataChannelStateChange: vi.fn(),
        onQualityUpdate: vi.fn(),
      });

      mesh.setSessionContext('peer-a', null, null);
      mesh.ensurePeer('peer-b'); // peer-a < peer-b => polite

      (fakePc['onnegotiationneeded'] as () => void)();
      await Promise.resolve();
      expect(onOffer).not.toHaveBeenCalled();

      const mutedVideo = new FakeMediaTrack('v-init', 'video');
      mutedVideo.muted = true;
      const remoteStream = new FakeStream([mutedVideo]);
      const ontrack = fakePc['ontrack'] as (ev: { track: unknown; streams: unknown[] }) => void;
      ontrack({ track: mutedVideo, streams: [remoteStream] });

      await mesh.handleRemoteOffer('peer-b', 'v=0\r\na=offer\r\n');
      expect(onAnswer).toHaveBeenCalledWith('peer-b', 'v=0\r\na=answer\r\n');

      // Track unmutes without dispatching event before connectionState transitions to connected
      mutedVideo.muted = false;
      fakePc['connectionState'] = 'connected';
      (fakePc['onconnectionstatechange'] as () => void)();

      expect(onRemoteMediaState).toHaveBeenLastCalledWith(
        'peer-b',
        expect.objectContaining({ hasVideo: true, videoMuted: false }),
      );

      mesh.destroy();
    } finally {
      globalThis.RTCPeerConnection = OriginalRtc;
      globalThis.MediaStream = OriginalMediaStream;
    }
  });
});
