import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CallRoomView } from './components/CallRoomView';
import { sanitizeRedirectPath } from './lib/auth-redirect';
import { LoginPage } from './pages/LoginPage';
import { StatusPage } from './pages/StatusPage';
import { scoreConnectionQuality, WebRtcMeshManager } from './rtc/webrtc-mesh';
import { AuthProvider } from './state/auth-context';
import { ThemeProvider } from './state/theme-context';

describe('StatusPage & WebRTC helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders live telemetry from /health and /ready', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/health')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              status: 'ok',
              service: 'api',
              version: '0.1.0',
              uptimeSeconds: 42,
              timestamp: '2026-12-06T09:00:00.000Z',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }

      return Promise.resolve(
        new Response(
          JSON.stringify({
            status: 'ready',
            service: 'api',
            timestamp: '2026-12-06T09:00:00.000Z',
            checks: {
              database: { status: 'up', latencyMs: 11 },
              cache: { status: 'in-memory', mode: 'in-memory', latencyMs: 0 },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });

    render(
      <MemoryRouter>
        <StatusPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Ready')).toBeInTheDocument();
    });
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('In-Memory Fallback')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('scores WebRTC connection quality tiers accurately', () => {
    expect(scoreConnectionQuality(35, 0)).toBe('excellent');
    expect(scoreConnectionQuality(110, 0.2)).toBe('good');
    expect(scoreConnectionQuality(180, 1.0)).toBe('fair');
    expect(scoreConnectionQuality(350, 0.5)).toBe('poor');
    expect(scoreConnectionQuality(40, 6.0)).toBe('poor');
  });

  it('shows accessible inline and summary validation errors on LoginPage', async () => {
    render(
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter>
            <LoginPage />
          </MemoryRouter>
        </AuthProvider>
      </ThemeProvider>,
    );

    const submit = await screen.findByRole('button', { name: 'Sign In' });
    fireEvent.click(submit);

    expect(screen.getByText('Please fix the highlighted fields')).toBeInTheDocument();
    expect(screen.getAllByRole('alert').length).toBe(3);
    expect(screen.getAllByText('Enter a valid email address').length).toBe(2);
    expect(screen.getAllByText('Enter your password').length).toBe(2);
  });

  it('renders CallRoomView controls, host invite button, and toggles side panels', () => {
    const onSendChat = vi.fn(() => true);
    render(
      <CallRoomView
        roomTitle="Architecture Sync"
        roomSlug="arch-sync-1"
        localStream={null}
        callState={{
          phase: 'in-call',
          connectionStatus: 'connected',
          reconnectAttempt: 0,
          selfPeer: {
            peerId: 'peer-host',
            displayName: 'Moazzam',
            role: 'HOST',
            guest: false,
            audioMuted: false,
            videoMuted: false,
            state: 'connected',
          },
          peers: [
            {
              peerId: 'peer-guest',
              displayName: 'Alex Guest',
              role: 'PARTICIPANT',
              guest: true,
              audioMuted: true,
              videoMuted: false,
              state: 'connected',
            },
          ],
          remoteStreams: {},
          remoteMediaStates: {},
          qualities: {
            'peer-guest': {
              tier: 'excellent',
              rttMs: 22,
              packetLossPct: 0,
              jitterMs: 1.5,
              bitrateKbps: 1100,
              audioLevel: 0.4,
              resolution: '1280x720',
              targetBitrateKbps: 1200,
              connectionState: 'connected',
              iceConnectionState: 'connected',
              candidateType: 'host',
            },
          },
          chatMessages: [],
          dataChannelOpenCount: 1,
          locked: false,
          waitingRoomEnabled: true,
          waitingPeers: [
            {
              peerId: 'wait-1',
              displayName: 'Casey Waiter',
              role: 'PARTICIPANT',
              guest: true,
              audioMuted: false,
              videoMuted: false,
              state: 'waiting',
            },
          ],
          permissions: { chat: 'EVERYONE', screenShare: 'EVERYONE' },
          muteRequest: null,
          remoteScreenSharing: {},
          raisedHands: {},
          fileShares: [],
          audioMuted: false,
          videoMuted: false,
          screenSharing: false,
          screenStream: null,
          turnConfigured: true,
          iceTransportPolicy: 'all',
          relayNotice: 'Force Relay mode test notice',
          callError: null,
          kickedReason: null,
          deniedReason: null,
          backgroundBlur: false,
          layout: 'grid',
        }}
        onToggleAudio={vi.fn()}
        onToggleVideo={vi.fn()}
        onToggleScreenShare={vi.fn(() => Promise.resolve(undefined))}
        onToggleForceRelay={vi.fn(() => Promise.resolve(undefined))}
        onSendChat={onSendChat}
        onLeave={vi.fn(() => Promise.resolve(undefined))}
        onKickPeer={vi.fn(() => Promise.resolve(undefined))}
        onToggleLock={vi.fn(() => Promise.resolve(undefined))}
        onAdmitPeer={vi.fn(() => Promise.resolve(undefined))}
        onDenyPeer={vi.fn(() => Promise.resolve(undefined))}
        onAdmitAllWaiting={vi.fn(() => Promise.resolve(undefined))}
        onToggleWaitingRoom={vi.fn(() => Promise.resolve(undefined))}
        onCopyInvite={vi.fn(() => Promise.resolve(undefined))}
      />,
    );

    expect(screen.getByText('2 / 4 Peers')).toBeInTheDocument();
    expect(screen.getByText('22ms')).toBeInTheDocument();
    expect(screen.getByTestId('candidate-type-peer-guest')).toHaveTextContent('host');
    expect(screen.getByText('Force Relay mode test notice')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Force TURN relay mode' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy Guest Invite' })).toBeInTheDocument();
    expect(screen.getByText('Waiting room')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Toggle participants panel' }));
    expect(screen.getByText('1 person waiting')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Admit Casey Waiter' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny Casey Waiter' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Admit all' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close side panel' }));

    fireEvent.click(screen.getByRole('button', { name: 'Toggle chat panel' }));
    expect(screen.getByText('DataChannel Chat')).toBeInTheDocument();
    const input = screen.getByPlaceholderText('Send a P2P message...');
    fireEvent.change(input, { target: { value: 'Hello P2P' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send chat message' }));
    expect(onSendChat).toHaveBeenCalledWith('Hello P2P');

    const createObjectUrl = vi.fn(() => 'blob:mock-diagnostics');
    const revokeObjectUrl = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: createObjectUrl,
      revokeObjectURL: revokeObjectUrl,
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    fireEvent.click(screen.getByRole('button', { name: 'Toggle diagnostics panel' }));
    expect(screen.getByText('Call Diagnostics')).toBeVisible();
    expect(screen.getByText('1280x720')).toBeVisible();
    expect(screen.getByText('1.5 ms')).toBeVisible();
    expect(screen.getByText('1100 kbps / 1200')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Download JSON Snapshot' }));
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    clickSpy.mockRestore();
    vi.unstubAllGlobals();

    fireEvent.click(screen.getByRole('button', { name: 'Toggle device settings panel' }));
    expect(screen.getByText('Media Devices')).toBeVisible();
    expect(
      screen.getByText(/Speaker output selection \(setSinkId\) is not supported/i),
    ).toBeVisible();
  });

  it('implements Perfect Negotiation collision handling in WebRtcMeshManager', async () => {
    const fakePc = {
      signalingState: 'have-local-offer',
      connectionState: 'connected',
      localDescription: null as RTCSessionDescriptionInit | null,
      addTrack: vi.fn(() => ({ replaceTrack: vi.fn() })),
      addTransceiver: vi.fn(() => ({ sender: { replaceTrack: vi.fn() } })),
      createDataChannel: vi.fn(() => ({
        readyState: 'open',
        send: vi.fn(),
        close: vi.fn(),
      })),
      setRemoteDescription: vi.fn(() => Promise.resolve(undefined)),
      setLocalDescription: vi.fn(() => Promise.resolve(undefined)),
      addIceCandidate: vi.fn(() => Promise.resolve(undefined)),
      getStats: vi.fn(() => Promise.resolve(new Map())),
      close: vi.fn(),
    };

    const OriginalRtc = globalThis.RTCPeerConnection;
    const OriginalMediaStream = globalThis.MediaStream;
    globalThis.RTCPeerConnection = vi.fn(() => fakePc) as unknown as typeof RTCPeerConnection;
    globalThis.MediaStream = vi.fn(() => ({
      getTracks: () => [],
      getAudioTracks: () => [],
      getVideoTracks: () => [],
      addTrack: vi.fn(),
    })) as unknown as typeof MediaStream;

    try {
      const onAnswer = vi.fn();
      const mesh = new WebRtcMeshManager({
        onOffer: vi.fn(),
        onAnswer,
        onIceCandidate: vi.fn(),
        onRemoteStream: vi.fn(),
        onDataChannelMessage: vi.fn(),
        onDataChannelStateChange: vi.fn(),
        onQualityUpdate: vi.fn(),
      });

      // peer-z > peer-a, so peer-z is impolite and ignores colliding offers
      mesh.setSessionContext('peer-z', null, null);
      await mesh.handleRemoteOffer('peer-a', 'v=0...');
      expect(fakePc.setRemoteDescription).not.toHaveBeenCalled();

      // peer-a < peer-z, so peer-a is polite, rolls back local offer, and accepts colliding offer
      mesh.setSessionContext('peer-a', null, null);
      await mesh.handleRemoteOffer('peer-z', 'v=0...');
      expect(fakePc.setLocalDescription).toHaveBeenNthCalledWith(1, { type: 'rollback' });
      expect(fakePc.setRemoteDescription).toHaveBeenCalledTimes(1);
      expect(fakePc.setLocalDescription).toHaveBeenCalledTimes(2);
      mesh.destroy();
    } finally {
      globalThis.RTCPeerConnection = OriginalRtc;
      globalThis.MediaStream = OriginalMediaStream;
    }
  });

  it('triggers ICE restart offers on restartIceAll() and renders reconnecting/lost call UI states', async () => {
    const fakePc = {
      signalingState: 'stable',
      connectionState: 'disconnected',
      iceConnectionState: 'disconnected',
      localDescription: { type: 'offer', sdp: 'v=0\r\no=- ice-restart-1\r\n' },
      addTrack: vi.fn(() => ({ replaceTrack: vi.fn() })),
      addTransceiver: vi.fn(() => ({ sender: { replaceTrack: vi.fn() } })),
      createDataChannel: vi.fn(() => ({
        readyState: 'open',
        send: vi.fn(),
        close: vi.fn(),
      })),
      createOffer: vi.fn(() =>
        Promise.resolve({ type: 'offer', sdp: 'v=0\r\no=- ice-restart-1\r\n' }),
      ),
      restartIce: vi.fn(),
      setRemoteDescription: vi.fn(() => Promise.resolve(undefined)),
      setLocalDescription: vi.fn(() => Promise.resolve(undefined)),
      addIceCandidate: vi.fn(() => Promise.resolve(undefined)),
      getStats: vi.fn(() => Promise.resolve(new Map())),
      close: vi.fn(),
    };

    const OriginalRtc = globalThis.RTCPeerConnection;
    const OriginalMediaStream = globalThis.MediaStream;
    globalThis.RTCPeerConnection = vi.fn(() => fakePc) as unknown as typeof RTCPeerConnection;
    globalThis.MediaStream = vi.fn(() => ({
      getTracks: () => [],
      getAudioTracks: () => [],
      getVideoTracks: () => [],
      addTrack: vi.fn(),
    })) as unknown as typeof MediaStream;

    try {
      const onOffer = vi.fn();
      const mesh = new WebRtcMeshManager({
        onOffer,
        onAnswer: vi.fn(),
        onIceCandidate: vi.fn(),
        onRemoteStream: vi.fn(),
        onDataChannelMessage: vi.fn(),
        onDataChannelStateChange: vi.fn(),
        onQualityUpdate: vi.fn(),
      });
      mesh.setSessionContext('peer-a', null, null);
      mesh.ensurePeer('peer-b');

      await mesh.restartIceAll();
      expect(fakePc.restartIce).toHaveBeenCalledTimes(1);
      expect(fakePc.createOffer).toHaveBeenCalledWith({ iceRestart: true });
      expect(onOffer).toHaveBeenCalledWith('peer-b', 'v=0\r\no=- ice-restart-1\r\n');
      mesh.destroy();
    } finally {
      globalThis.RTCPeerConnection = OriginalRtc;
      globalThis.MediaStream = OriginalMediaStream;
    }

    const onRetryReconnect = vi.fn();
    const { rerender } = render(
      <CallRoomView
        roomTitle="Sync"
        roomSlug="sync-1"
        localStream={null}
        callState={{
          phase: 'in-call',
          connectionStatus: 'reconnecting',
          reconnectAttempt: 3,
          selfPeer: null,
          peers: [],
          remoteStreams: {},
          remoteMediaStates: {},
          qualities: {},
          chatMessages: [],
          dataChannelOpenCount: 0,
          locked: false,
          waitingRoomEnabled: false,
          waitingPeers: [],
          permissions: { chat: 'EVERYONE', screenShare: 'EVERYONE' },
          muteRequest: null,
          remoteScreenSharing: {},
          raisedHands: {},
          fileShares: [],
          audioMuted: false,
          videoMuted: false,
          screenSharing: false,
          screenStream: null,
          turnConfigured: true,
          iceTransportPolicy: 'all',
          relayNotice: null,
          callError: null,
          kickedReason: null,
          deniedReason: null,
          backgroundBlur: false,
          layout: 'grid',
        }}
        onToggleAudio={vi.fn()}
        onToggleVideo={vi.fn()}
        onToggleScreenShare={vi.fn(() => Promise.resolve(undefined))}
        onSendChat={vi.fn(() => true)}
        onLeave={vi.fn(() => Promise.resolve(undefined))}
        onKickPeer={vi.fn(() => Promise.resolve(undefined))}
        onToggleLock={vi.fn(() => Promise.resolve(undefined))}
        onRetryReconnect={onRetryReconnect}
      />,
    );

    expect(screen.getByText(/Reconnecting to signaling server \(attempt 3\)/i)).toBeInTheDocument();

    rerender(
      <CallRoomView
        roomTitle="Sync"
        roomSlug="sync-1"
        localStream={null}
        callState={{
          phase: 'in-call',
          connectionStatus: 'lost',
          reconnectAttempt: 8,
          selfPeer: null,
          peers: [],
          remoteStreams: {},
          remoteMediaStates: {},
          qualities: {},
          chatMessages: [],
          dataChannelOpenCount: 0,
          locked: false,
          waitingRoomEnabled: false,
          waitingPeers: [],
          permissions: { chat: 'EVERYONE', screenShare: 'EVERYONE' },
          muteRequest: null,
          remoteScreenSharing: {},
          raisedHands: {},
          fileShares: [],
          audioMuted: false,
          videoMuted: false,
          screenSharing: false,
          screenStream: null,
          turnConfigured: true,
          iceTransportPolicy: 'all',
          relayNotice: null,
          callError: 'Lost connection',
          kickedReason: null,
          deniedReason: null,
          backgroundBlur: false,
          layout: 'grid',
        }}
        onToggleAudio={vi.fn()}
        onToggleVideo={vi.fn()}
        onToggleScreenShare={vi.fn(() => Promise.resolve(undefined))}
        onSendChat={vi.fn(() => true)}
        onLeave={vi.fn(() => Promise.resolve(undefined))}
        onKickPeer={vi.fn(() => Promise.resolve(undefined))}
        onToggleLock={vi.fn(() => Promise.resolve(undefined))}
        onRetryReconnect={onRetryReconnect}
      />,
    );

    expect(screen.getByText('Connection lost')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry Connection' }));
    expect(onRetryReconnect).toHaveBeenCalledTimes(1);
  });

  it('defers restartIce until RTCPeerConnection signalingState returns to stable', async () => {
    const fakePc = {
      signalingState: 'have-local-offer' as RTCSignalingState,
      connectionState: 'disconnected' as RTCPeerConnectionState,
      iceConnectionState: 'disconnected' as RTCIceConnectionState,
      localDescription: { type: 'offer', sdp: 'v=0\r\no=- deferred-ice-restart\r\n' },
      addTrack: vi.fn(() => ({ replaceTrack: vi.fn() })),
      addTransceiver: vi.fn(() => ({ sender: { replaceTrack: vi.fn() } })),
      createDataChannel: vi.fn(() => ({
        readyState: 'open',
        send: vi.fn(),
        close: vi.fn(),
      })),
      createOffer: vi.fn(() =>
        Promise.resolve({ type: 'offer', sdp: 'v=0\r\no=- deferred-ice-restart\r\n' }),
      ),
      restartIce: vi.fn(),
      setRemoteDescription: vi.fn((desc: RTCSessionDescriptionInit) => {
        if (desc.type === 'answer') {
          fakePc.signalingState = 'stable';
        }
        return Promise.resolve(undefined);
      }),
      setLocalDescription: vi.fn(() => Promise.resolve(undefined)),
      addIceCandidate: vi.fn(() => Promise.resolve(undefined)),
      getStats: vi.fn(() => Promise.resolve(new Map())),
      close: vi.fn(),
    };

    const OriginalRtc = globalThis.RTCPeerConnection;
    const OriginalMediaStream = globalThis.MediaStream;
    globalThis.RTCPeerConnection = vi.fn(() => fakePc) as unknown as typeof RTCPeerConnection;
    globalThis.MediaStream = vi.fn(() => ({
      getTracks: () => [],
      getAudioTracks: () => [],
      getVideoTracks: () => [],
      addTrack: vi.fn(),
    })) as unknown as typeof MediaStream;

    try {
      const onOffer = vi.fn();
      const mesh = new WebRtcMeshManager({
        onOffer,
        onAnswer: vi.fn(),
        onIceCandidate: vi.fn(),
        onRemoteStream: vi.fn(),
        onDataChannelMessage: vi.fn(),
        onDataChannelStateChange: vi.fn(),
        onQualityUpdate: vi.fn(),
      });
      mesh.setSessionContext('peer-a', null, null);
      mesh.ensurePeer('peer-b');

      // Non-stable state -> restartIce must NOT fire immediately
      await mesh.restartIce('peer-b');
      expect(fakePc.createOffer).not.toHaveBeenCalled();
      expect(fakePc.restartIce).not.toHaveBeenCalled();
      expect(onOffer).not.toHaveBeenCalled();

      // Completing pending offer via remote answer returns signalingState to 'stable'
      // and flushes the deferred ICE restart automatically
      await mesh.handleRemoteAnswer('peer-b', 'v=0\r\no=- initial-answer\r\n');
      expect(fakePc.restartIce).toHaveBeenCalledTimes(1);
      expect(fakePc.createOffer).toHaveBeenCalledWith({ iceRestart: true });
      expect(onOffer).toHaveBeenCalledWith('peer-b', 'v=0\r\no=- deferred-ice-restart\r\n');
      mesh.destroy();
    } finally {
      globalThis.RTCPeerConnection = OriginalRtc;
      globalThis.MediaStream = OriginalMediaStream;
    }
  });

  it('sanitizes redirect targets against open redirects', () => {
    expect(sanitizeRedirectPath('/rooms/abc-123?invite=xyz')).toBe('/rooms/abc-123?invite=xyz');
    expect(sanitizeRedirectPath('//evil.com/phish')).toBe('/');
    expect(sanitizeRedirectPath('/\\evil.com')).toBe('/');
    expect(sanitizeRedirectPath('https://evil.com')).toBe('/');
    expect(sanitizeRedirectPath(null)).toBe('/');
  });
});
