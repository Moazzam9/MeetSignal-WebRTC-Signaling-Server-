import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JoinAckPayload, PeerInfo } from '@meetsignal/shared';
import type * as MediaDevicesModule from '../rtc/media-devices';
import type { SignalingHandlers } from '../rtc/signaling-client';
import { useRoomCall } from './use-room-call';

const selfPeer: PeerInfo = {
  peerId: 'peer-host',
  displayName: 'Host',
  role: 'HOST',
  guest: false,
  audioMuted: false,
  videoMuted: false,
  state: 'connected',
};

const mocks = vi.hoisted(() => {
  const nextJoinAck: JoinAckPayload = {
    v: 1,
    ok: true,
    self: {
      peerId: 'peer-host',
      displayName: 'Host',
      role: 'HOST',
      guest: false,
      audioMuted: false,
      videoMuted: false,
      state: 'connected',
    },
    peers: [],
    locked: false,
  };
  return {
    fetchIceServers: vi.fn(),
    reportWebRtcTelemetry: vi.fn(() => Promise.resolve({ ok: true })),
    nextJoinAck,
    meshInstances: [] as Array<{
      callbacks: Record<string, (...args: unknown[]) => void>;
      setIceTransportPolicy: ReturnType<typeof vi.fn>;
      getIceTransportPolicy: ReturnType<typeof vi.fn>;
      restartIceAll: ReturnType<typeof vi.fn>;
      ensurePeer: ReturnType<typeof vi.fn>;
      removePeer: ReturnType<typeof vi.fn>;
      setSessionContext: ReturnType<typeof vi.fn>;
      syncActivePeers: ReturnType<typeof vi.fn>;
      setLocalMedia: ReturnType<typeof vi.fn>;
      replaceAudioTrack: ReturnType<typeof vi.fn>;
      replaceVideoTrack: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
      sendChatMessage: ReturnType<typeof vi.fn>;
    }>,
    signalingInstances: [] as Array<{
      handlers: SignalingHandlers;
      joinRoom: ReturnType<typeof vi.fn>;
      sendMuteState: ReturnType<typeof vi.fn>;
      leaveRoom: ReturnType<typeof vi.fn>;
      reconnectNow: ReturnType<typeof vi.fn>;
      isConnected: ReturnType<typeof vi.fn>;
      handleBrowserOffline: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }>,
  };
});

vi.mock('../lib/rtc-api', () => ({
  fetchIceServers: mocks.fetchIceServers,
  reportWebRtcTelemetry: mocks.reportWebRtcTelemetry,
}));

vi.mock('../rtc/media-devices', async (importOriginal) => {
  const actual = await importOriginal<typeof MediaDevicesModule>();
  return {
    ...actual,
    listInputDevices: vi.fn().mockResolvedValue({
      audioInputs: [{ deviceId: 'mic-2', label: 'USB Mic', kind: 'audioinput' }],
      videoInputs: [{ deviceId: 'cam-2', label: 'USB Cam', kind: 'videoinput' }],
      audioOutputs: [],
    }),
    captureSingleTrack: vi.fn((kind: 'audio' | 'video', deviceId: string) =>
      Promise.resolve({ kind, id: `track-${deviceId}`, enabled: true, stop: vi.fn() }),
    ),
  };
});

vi.mock('../rtc/webrtc-mesh', () => ({
  WebRtcMeshManager: class {
    callbacks: Record<string, (...args: unknown[]) => void>;
    private policy = 'all';
    setIceTransportPolicy = vi.fn((policy: string) => {
      this.policy = policy;
      return Promise.resolve();
    });
    getIceTransportPolicy = vi.fn(() => this.policy);
    restartIceAll = vi.fn(() => Promise.resolve());
    ensurePeer = vi.fn();
    removePeer = vi.fn();
    setSessionContext = vi.fn();
    syncActivePeers = vi.fn();
    setLocalMedia = vi.fn();
    replaceAudioTrack = vi.fn(() => Promise.resolve());
    replaceVideoTrack = vi.fn(() => Promise.resolve());
    destroy = vi.fn();
    sendChatMessage = vi.fn();

    constructor(callbacks: Record<string, (...args: unknown[]) => void>) {
      this.callbacks = callbacks;
      mocks.meshInstances.push(this);
    }
  },
}));

vi.mock('../rtc/signaling-client', () => ({
  SignalingClient: class {
    handlers: SignalingHandlers = {};
    joinRoom = vi.fn(() => Promise.resolve(mocks.nextJoinAck));
    sendMuteState = vi.fn();
    sendChat = vi.fn();
    leaveRoom = vi.fn(() => Promise.resolve());
    reconnectNow = vi.fn();
    isConnected = vi.fn(() => true);
    handleBrowserOffline = vi.fn();
    disconnect = vi.fn();

    constructor() {
      mocks.signalingInstances.push(this);
    }

    connect(_auth: unknown, handlers: SignalingHandlers): Promise<void> {
      this.handlers = handlers;
      return Promise.resolve();
    }
  },
}));

describe('useRoomCall resilience & relay fallback', () => {
  beforeEach(() => {
    mocks.meshInstances.length = 0;
    mocks.signalingInstances.length = 0;
    mocks.fetchIceServers.mockReset();
    mocks.reportWebRtcTelemetry.mockClear();
    mocks.nextJoinAck = {
      v: 1,
      ok: true,
      self: selfPeer,
      peers: [],
      locked: false,
    };
  });

  it('auto-falls back to TURN relay when direct connectivity fails and toggles force relay cleanly', async () => {
    mocks.fetchIceServers.mockResolvedValue({
      turnConfigured: true,
      ttlSeconds: 300,
      iceServers: [{ urls: 'turns:turn.meetsignal.test:443', username: 'u', credential: 'c' }],
    });

    const { result } = renderHook(() => useRoomCall('room-alpha'));

    await act(async () => {
      await result.current.joinCall({
        roomSlug: 'room-alpha',
        auth: { token: 'jwt-1' },
        localStream: null,
        audioMuted: false,
        videoMuted: false,
      });
    });

    expect(result.current.state.phase).toBe('in-call');
    expect(result.current.state.turnConfigured).toBe(true);
    expect(result.current.state.iceTransportPolicy).toBe('all');

    const mesh = mocks.meshInstances[0];
    if (!mesh) throw new Error('Expected mesh instance');
    act(() => {
      mesh.callbacks['onConnectivityFailed']?.('peer-guest');
    });

    expect(result.current.state.iceTransportPolicy).toBe('relay');
    expect(result.current.state.relayNotice).toContain('TURN relay mode');
    expect(mesh.setIceTransportPolicy).toHaveBeenCalledWith('relay');
    expect(mocks.reportWebRtcTelemetry).toHaveBeenCalledWith(
      { accessToken: 'jwt-1' },
      expect.objectContaining({ kind: 'ice_failed', roomSlug: 'room-alpha' }),
    );

    await act(async () => {
      await result.current.toggleForceRelay();
    });
    expect(result.current.state.iceTransportPolicy).toBe('all');
    expect(mesh.setIceTransportPolicy).toHaveBeenCalledWith('all');

    const origMediaStream = globalThis.MediaStream;
    globalThis.MediaStream = vi.fn((tracks?: MediaStreamTrack[]) => ({
      getAudioTracks: () => (tracks ?? []).filter((t) => t.kind === 'audio'),
      getVideoTracks: () => (tracks ?? []).filter((t) => t.kind === 'video'),
      getTracks: () => tracks ?? [],
      addTrack: vi.fn(),
      removeTrack: vi.fn(),
    })) as unknown as typeof MediaStream;

    try {
      await act(async () => {
        await result.current.switchAudioInput('mic-2');
        await result.current.switchVideoInput('cam-2');
      });
      expect(mesh.replaceAudioTrack).toHaveBeenCalledTimes(1);
      expect(mesh.replaceVideoTrack).toHaveBeenCalledTimes(1);
      expect(result.current.state.selectedAudioDeviceId).toBe('mic-2');
      expect(result.current.state.selectedVideoDeviceId).toBe('cam-2');
    } finally {
      globalThis.MediaStream = origMediaStream;
    }

    await act(async () => {
      await result.current.leaveCall();
    });
    expect(result.current.state.phase).toBe('left');
  });

  it('handles browser offline/online transitions and full room re-join when socket recovery lapses', async () => {
    mocks.fetchIceServers.mockResolvedValue({
      turnConfigured: false,
      ttlSeconds: 0,
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });

    const { result } = renderHook(() => useRoomCall('room-beta'));

    await act(async () => {
      await result.current.joinCall({
        roomSlug: 'room-beta',
        auth: { token: 'jwt-1' },
        localStream: null,
        audioMuted: false,
        videoMuted: false,
      });
    });

    expect(result.current.state.relayNotice).toContain('TURN relay is not configured');

    await act(async () => {
      await result.current.toggleForceRelay();
    });
    expect(result.current.state.relayNotice).toContain('cannot force relay-only mode');

    const signaling = mocks.signalingInstances[0];
    const mesh = mocks.meshInstances[0];
    if (!signaling || !mesh) throw new Error('Expected signaling and mesh instances');

    act(() => {
      signaling.isConnected.mockReturnValue(false);
      window.dispatchEvent(new Event('offline'));
      signaling.handlers.onReconnecting?.(2);
    });
    expect(signaling.handleBrowserOffline).toHaveBeenCalledTimes(1);
    expect(result.current.state.connectionStatus).toBe('reconnecting');
    expect(result.current.state.reconnectAttempt).toBe(2);

    const restoredGuest: PeerInfo = {
      peerId: 'peer-guest-2',
      displayName: 'Bob',
      role: 'PARTICIPANT',
      guest: true,
      audioMuted: false,
      videoMuted: false,
      state: 'connected',
    };
    mocks.nextJoinAck = {
      v: 1,
      ok: true,
      self: selfPeer,
      peers: [restoredGuest],
      locked: true,
    };

    act(() => {
      window.dispatchEvent(new Event('online'));
      signaling.isConnected.mockReturnValue(true);
      signaling.handlers.onReconnected?.(false);
    });

    await waitFor(() => {
      expect(result.current.state.connectionStatus).toBe('connected');
      expect(result.current.state.peers).toHaveLength(1);
      expect(result.current.state.locked).toBe(true);
    });
    expect(signaling.reconnectNow).toHaveBeenCalled();
    expect(mesh.syncActivePeers).toHaveBeenCalledWith(['peer-guest-2']);
    expect(mesh.restartIceAll).toHaveBeenCalled();

    // Chat convergence: same ID delivered by DataChannel + Socket.IO chat deduplicates cleanly
    act(() => {
      mesh.callbacks['onDataChannelMessage']?.({
        id: 'conv-1',
        senderPeerId: 'peer-guest-2',
        senderName: 'Bob',
        text: 'Dual delivery test',
        sentAt: '2026-12-06T23:00:00.000Z',
      });
      signaling.handlers.onChat?.({
        v: 1,
        id: 'conv-1',
        roomSlug: 'room-beta',
        message: 'Dual delivery test',
        fromPeerId: 'peer-guest-2',
        displayName: 'Bob',
        sentAt: '2026-12-06T23:00:00.000Z',
      });
      signaling.handlers.onChat?.({
        v: 1,
        id: 'conv-2',
        roomSlug: 'room-beta',
        message: 'Fallback-only message',
        fromPeerId: 'peer-guest-2',
        displayName: 'Bob',
        sentAt: '2026-12-06T23:00:01.000Z',
      });
    });

    expect(result.current.state.chatMessages.map((m) => m.id)).toEqual(['conv-1', 'conv-2']);
  });

  it('holds a waiting join until admitted and surfaces denial without entering the call', async () => {
    mocks.fetchIceServers.mockResolvedValue({
      turnConfigured: false,
      ttlSeconds: 0,
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    mocks.nextJoinAck = {
      v: 1,
      ok: true,
      admission: 'waiting',
      self: {
        peerId: 'wait-guest',
        displayName: 'Pat',
        role: 'PARTICIPANT',
        guest: true,
        audioMuted: false,
        videoMuted: false,
        state: 'waiting',
      },
      peers: [],
      locked: false,
      waitingRoomEnabled: true,
      waitingPeers: [],
      chatHistory: [],
    };

    const { result } = renderHook(() => useRoomCall('wait-room'));
    await act(async () => {
      await result.current.joinCall({
        roomSlug: 'wait-room',
        auth: { inviteToken: 'invite', guestName: 'Pat' },
        localStream: null,
        audioMuted: false,
        videoMuted: false,
      });
    });

    expect(result.current.state.phase).toBe('waiting');
    expect(result.current.state.peers).toHaveLength(0);

    const signaling = mocks.signalingInstances[0];
    if (!signaling) throw new Error('Expected signaling instance');

    act(() => {
      signaling.handlers.onAdmitted?.({
        v: 1,
        roomSlug: 'wait-room',
        self: {
          peerId: 'peer-guest',
          displayName: 'Pat',
          role: 'PARTICIPANT',
          guest: true,
          audioMuted: false,
          videoMuted: false,
          state: 'connected',
        },
        peers: [selfPeer],
        locked: false,
        chatHistory: [],
        permissions: { chat: 'EVERYONE', screenShare: 'EVERYONE' },
      });
    });

    expect(result.current.state.phase).toBe('in-call');
    expect(result.current.state.peers).toHaveLength(1);

    act(() => {
      signaling.handlers.onDenied?.({
        v: 1,
        roomSlug: 'wait-room',
        reason: 'Admission denied',
      });
    });
    expect(result.current.state.phase).toBe('denied');
    expect(result.current.state.deniedReason).toBe('Admission denied');
  });
});
