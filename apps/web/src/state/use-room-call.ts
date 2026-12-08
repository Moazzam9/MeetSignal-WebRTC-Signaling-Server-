import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AdmittedEventPayload,
  AssignableRoomRole,
  ChatHistoryMessage,
  ClientWebRtcErrorKind,
  PeerInfo,
  RoomPermission,
  RoomPermissions,
} from '@meetsignal/shared';
import { playNotificationChime, playRaiseHandSound } from '../lib/call-sounds';
import { fetchIceServers, reportWebRtcTelemetry } from '../lib/rtc-api';
import {
  captureScreenStream,
  captureSingleTrack,
  listInputDevices,
  stopMediaStream,
  subscribeDeviceChange,
  supportsAudioOutputSelection,
  type MediaDeviceInventory,
} from '../rtc/media-devices';
import { SignalingClient, type SignalingHandshakeAuth } from '../rtc/signaling-client';
import { VirtualBackgroundProcessor } from '../rtc/virtual-background';
import {
  MAX_FILE_SHARE_BYTES,
  type DataChannelChatPayload,
  type DataChannelFilePayload,
  type IceTransportMode,
  type PeerQualitySnapshot,
  type RemoteMediaState,
  type SharedFileMessage,
  WebRtcMeshManager,
} from '../rtc/webrtc-mesh';

export type CallPhase =
  'pre-join' | 'joining' | 'waiting' | 'in-call' | 'left' | 'kicked' | 'denied';
export type SignalingConnectionStatus = 'connected' | 'reconnecting' | 'lost';

export interface RoomCallState {
  phase: CallPhase;
  connectionStatus: SignalingConnectionStatus;
  reconnectAttempt: number;
  selfPeer: PeerInfo | null;
  peers: PeerInfo[];
  remoteStreams: Record<string, MediaStream>;
  remoteMediaStates: Record<string, RemoteMediaState>;
  qualities: Record<string, PeerQualitySnapshot>;
  chatMessages: DataChannelChatPayload[];
  dataChannelOpenCount: number;
  locked: boolean;
  waitingRoomEnabled: boolean;
  waitingPeers: PeerInfo[];
  permissions: RoomPermissions;
  muteRequest: { byPeerId: string; byName: string } | null;
  remoteScreenSharing: Record<string, boolean>;
  raisedHands: Record<string, boolean>;
  fileShares: SharedFileMessage[];
  audioMuted: boolean;
  videoMuted: boolean;
  screenSharing: boolean;
  screenStream: MediaStream | null;
  turnConfigured: boolean;
  iceTransportPolicy: IceTransportMode;
  relayNotice: string | null;
  devices?: MediaDeviceInventory;
  audioOutputSupported?: boolean;
  selectedAudioDeviceId?: string;
  selectedVideoDeviceId?: string;
  selectedAudioOutputId?: string;
  callError: string | null;
  kickedReason: string | null;
  deniedReason: string | null;
  backgroundBlur: boolean;
  layout: 'grid' | 'speaker';
}

export interface JoinCallParams {
  roomSlug: string;
  auth: SignalingHandshakeAuth;
  passcode?: string;
  localStream: MediaStream | null;
  audioMuted: boolean;
  videoMuted: boolean;
  audioDeviceId?: string;
  videoDeviceId?: string;
  backgroundBlur?: boolean;
  backgroundProcessor?: VirtualBackgroundProcessor | null;
}

export function mergeChatMessages(
  existing: DataChannelChatPayload[],
  incoming: ChatHistoryMessage[],
): DataChannelChatPayload[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((m) => m.id));
  const merged = [...existing];
  for (const msg of incoming) {
    if (!seen.has(msg.id)) {
      seen.add(msg.id);
      merged.push(msg);
    }
  }
  return merged;
}

export function useRoomCall(roomSlug: string) {
  const [state, setState] = useState<RoomCallState>({
    phase: 'pre-join',
    connectionStatus: 'connected',
    reconnectAttempt: 0,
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
    devices: { audioInputs: [], videoInputs: [], audioOutputs: [] },
    audioOutputSupported: supportsAudioOutputSelection(),
    selectedAudioDeviceId: '',
    selectedVideoDeviceId: '',
    selectedAudioOutputId: '',
    callError: null,
    kickedReason: null,
    deniedReason: null,
    backgroundBlur: false,
    layout: 'grid',
  });

  const signalingRef = useRef<SignalingClient | null>(null);
  const meshRef = useRef<WebRtcMeshManager | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const lastJoinParamsRef = useRef<JoinCallParams | null>(null);
  const turnConfiguredRef = useRef<boolean>(false);
  const autoRelayAttemptedRef = useRef<boolean>(false);
  const audioMutedRef = useRef<boolean>(false);
  const videoMutedRef = useRef<boolean>(false);
  const phaseRef = useRef<CallPhase>('pre-join');
  phaseRef.current = state.phase;
  audioMutedRef.current = state.audioMuted;
  videoMutedRef.current = state.videoMuted;
  const selfPeerRef = useRef<PeerInfo | null>(null);
  selfPeerRef.current = state.selfPeer;
  const raisedHandsRef = useRef<Record<string, boolean>>({});
  raisedHandsRef.current = state.raisedHands;
  const blurProcessorRef = useRef<VirtualBackgroundProcessor | null>(null);
  const rawCameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const waitingPeersRef = useRef<PeerInfo[]>([]);
  waitingPeersRef.current = state.waitingPeers;

  const refreshDevices = useCallback(async () => {
    const inventory = await listInputDevices();
    setState((prev) => ({
      ...prev,
      devices: inventory,
      audioOutputSupported: supportsAudioOutputSelection(),
    }));
  }, []);

  useEffect(() => {
    if (state.phase !== 'in-call') return;
    void refreshDevices();
    return subscribeDeviceChange(() => {
      void refreshDevices();
    });
  }, [state.phase, refreshDevices]);

  const cleanupResources = useCallback(() => {
    meshRef.current?.destroy();
    meshRef.current = null;
    signalingRef.current?.disconnect();
    signalingRef.current = null;
    stopMediaStream(screenStreamRef.current);
    screenStreamRef.current = null;
    void blurProcessorRef.current?.stop();
    blurProcessorRef.current = null;
    rawCameraTrackRef.current?.stop();
    rawCameraTrackRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      cleanupResources();
    };
  }, [cleanupResources]);

  useEffect(() => {
    const handleOffline = () => {
      if (phaseRef.current === 'in-call') {
        signalingRef.current?.handleBrowserOffline();
      }
    };
    const handleOnline = () => {
      if (phaseRef.current === 'in-call') {
        if (signalingRef.current?.isConnected()) {
          void meshRef.current?.restartIceAll();
        } else {
          signalingRef.current?.reconnectNow();
        }
      }
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  const resumeAfterReconnect = useCallback(async (recovered: boolean) => {
    const mesh = meshRef.current;
    const signaling = signalingRef.current;
    const params = lastJoinParamsRef.current;
    if (!mesh || !signaling || !params) {
      return;
    }

    if (recovered) {
      setState((prev) => ({
        ...prev,
        connectionStatus: 'connected',
        reconnectAttempt: 0,
        callError: null,
      }));
      await mesh.restartIceAll();
      return;
    }

    try {
      const ack = await signaling.joinRoom(params.roomSlug, params.passcode);
      if (!ack.ok || !ack.self) {
        throw new Error(ack.error?.message ?? 'Unable to resume room session');
      }
      if (ack.admission === 'waiting') {
        setState((prev) => ({
          ...prev,
          phase: 'waiting',
          connectionStatus: 'connected',
          reconnectAttempt: 0,
          selfPeer: ack.self ?? prev.selfPeer,
          peers: [],
          waitingPeers: [],
          waitingRoomEnabled: true,
          permissions: ack.permissions ?? prev.permissions,
          callError: null,
        }));
        return;
      }

      const activePeers = ack.peers ?? [];
      const activeIds = new Set(activePeers.map((p) => p.peerId));
      mesh.setSessionContext(
        ack.self.peerId,
        localStreamRef.current,
        screenStreamRef.current?.getVideoTracks()[0] ??
          localStreamRef.current?.getVideoTracks()[0] ??
          null,
      );
      mesh.syncActivePeers(activePeers.map((p) => p.peerId));

      setState((prev) => ({
        ...prev,
        connectionStatus: 'connected',
        reconnectAttempt: 0,
        selfPeer: ack.self ?? prev.selfPeer,
        peers: activePeers,
        remoteStreams: Object.fromEntries(
          Object.entries(prev.remoteStreams).filter(([id]) => activeIds.has(id)),
        ),
        locked: ack.locked ?? prev.locked,
        permissions: ack.permissions ?? prev.permissions,
        chatMessages: mergeChatMessages(prev.chatMessages, ack.chatHistory ?? []),
        callError: null,
      }));

      await mesh.restartIceAll();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unable to resume call';
      setState((prev) => ({
        ...prev,
        connectionStatus: 'lost',
        callError: message,
      }));
    }
  }, []);

  const joinCall = useCallback(
    async (params: JoinCallParams) => {
      lastJoinParamsRef.current = params;
      setState((prev) => ({
        ...prev,
        phase: 'joining',
        connectionStatus: 'connected',
        reconnectAttempt: 0,
        callError: null,
        kickedReason: null,
        deniedReason: null,
        audioMuted: params.audioMuted,
        videoMuted: params.videoMuted,
        selectedAudioDeviceId: params.audioDeviceId ?? '',
        selectedVideoDeviceId: params.videoDeviceId ?? '',
        raisedHands: {},
        fileShares: [],
        backgroundBlur: params.backgroundBlur === true,
      }));

      if (params.backgroundBlur === true && params.backgroundProcessor?.isRunning) {
        blurProcessorRef.current = params.backgroundProcessor;
        rawCameraTrackRef.current = params.backgroundProcessor.rawTrack;
      } else {
        blurProcessorRef.current = null;
        rawCameraTrackRef.current = null;
      }

      localStreamRef.current = params.localStream;

      const rtcAuth =
        'token' in params.auth
          ? { accessToken: params.auth.token }
          : { inviteToken: params.auth.inviteToken };
      const emitTelemetry = (kind: ClientWebRtcErrorKind, code?: string) => {
        void reportWebRtcTelemetry(rtcAuth, {
          kind,
          roomSlug: params.roomSlug,
          ...(code ? { code } : {}),
        }).catch(() => undefined);
      };

      let iceServers: RTCIceServer[] | undefined;
      let turnConfigured = false;
      try {
        const iceConfig = await fetchIceServers(rtcAuth);
        turnConfigured = iceConfig.turnConfigured;
        if (iceConfig.iceServers.length > 0) {
          iceServers = iceConfig.iceServers;
        }
      } catch {
        // Fall back to default STUN server configured in WebRtcMeshManager
      }

      turnConfiguredRef.current = turnConfigured;
      autoRelayAttemptedRef.current = false;
      setState((prev) => ({
        ...prev,
        turnConfigured,
        iceTransportPolicy: 'all',
        relayNotice: turnConfigured
          ? null
          : 'TURN relay is not configured on this server; using direct host/STUN paths only.',
      }));

      const signaling = new SignalingClient();
      signalingRef.current = signaling;

      const mesh = new WebRtcMeshManager(
        {
          onOffer: (targetPeerId, sdp) => {
            if (!signaling.isConnected()) return;
            signaling.sendOffer(params.roomSlug, targetPeerId, sdp);
          },
          onAnswer: (targetPeerId, sdp) => {
            if (!signaling.isConnected()) return;
            signaling.sendAnswer(params.roomSlug, targetPeerId, sdp);
          },
          onIceCandidate: (targetPeerId, candidate) => {
            if (!signaling.isConnected()) return;
            signaling.sendIceCandidate(params.roomSlug, targetPeerId, candidate);
          },
          onRemoteStream: (remotePeerId, stream) => {
            setState((prev) => ({
              ...prev,
              remoteStreams: { ...prev.remoteStreams, [remotePeerId]: stream },
            }));
          },
          onRemoteMediaState: (remotePeerId, mediaState) => {
            setState((prev) => ({
              ...prev,
              remoteMediaStates: { ...prev.remoteMediaStates, [remotePeerId]: mediaState },
            }));
          },
          onConnectivityFailed: () => {
            emitTelemetry('ice_failed', turnConfiguredRef.current ? 'turn_fallback' : 'no_turn');
            if (
              turnConfiguredRef.current &&
              mesh.getIceTransportPolicy() === 'all' &&
              !autoRelayAttemptedRef.current
            ) {
              autoRelayAttemptedRef.current = true;
              setState((prev) => ({
                ...prev,
                iceTransportPolicy: 'relay',
                relayNotice:
                  'Direct peer connectivity failed — switched automatically to TURN relay mode.',
              }));
              void mesh.setIceTransportPolicy('relay');
              return;
            }
            if (!turnConfiguredRef.current) {
              setState((prev) => ({
                ...prev,
                relayNotice: 'Direct peer connectivity failed and TURN relay is not configured.',
              }));
            }
          },
          onDataChannelMessage: (message) => {
            setState((prev) => ({
              ...prev,
              chatMessages: mergeChatMessages(prev.chatMessages, [message]),
            }));
          },
          onDataChannelFile: (message) => {
            setState((prev) => ({
              ...prev,
              fileShares: [...prev.fileShares, message].slice(-50),
            }));
          },
          onDataChannelStateChange: (openCount) => {
            setState((prev) => ({ ...prev, dataChannelOpenCount: openCount }));
          },
          onQualityUpdate: (qualities) => {
            setState((prev) => ({ ...prev, qualities }));
          },
        },
        iceServers,
      );
      meshRef.current = mesh;

      const initialVideoTrack = params.localStream?.getVideoTracks()[0] ?? null;
      mesh.setLocalMedia(params.localStream, initialVideoTrack);

      const enterAdmittedSession = (
        payload: Pick<
          AdmittedEventPayload,
          'self' | 'peers' | 'locked' | 'chatHistory' | 'permissions'
        > & {
          waitingPeers?: PeerInfo[];
          waitingRoomEnabled?: boolean;
        },
      ) => {
        const initialPeers = payload.peers;
        mesh.setSessionContext(payload.self.peerId, params.localStream, initialVideoTrack);
        for (const peer of initialPeers) {
          mesh.ensurePeer(peer.peerId);
        }
        if (params.audioMuted || params.videoMuted) {
          signaling.sendMuteState(params.roomSlug, params.audioMuted, params.videoMuted);
        }
        setState((prev) => ({
          ...prev,
          phase: 'in-call',
          connectionStatus: 'connected',
          reconnectAttempt: 0,
          selfPeer: payload.self,
          peers: initialPeers,
          chatMessages: mergeChatMessages([], payload.chatHistory),
          locked: payload.locked,
          waitingPeers: payload.waitingPeers ?? [],
          waitingRoomEnabled: payload.waitingRoomEnabled ?? prev.waitingRoomEnabled,
          permissions: payload.permissions,
          callError: null,
        }));
      };

      try {
        await signaling.connect(params.auth, {
          onPeerJoined: (payload) => {
            if (phaseRef.current === 'waiting') return;
            setState((prev) => {
              if (prev.peers.some((p) => p.peerId === payload.peer.peerId)) {
                return prev;
              }
              return { ...prev, peers: [...prev.peers, payload.peer] };
            });
            mesh.ensurePeer(payload.peer.peerId);
          },
          onPeerLeft: (payload) => {
            mesh.removePeer(payload.peerId);
            setState((prev) => ({
              ...prev,
              peers: prev.peers.filter((p) => p.peerId !== payload.peerId),
              remoteStreams: Object.fromEntries(
                Object.entries(prev.remoteStreams).filter(([id]) => id !== payload.peerId),
              ),
              remoteMediaStates: Object.fromEntries(
                Object.entries(prev.remoteMediaStates).filter(([id]) => id !== payload.peerId),
              ),
              remoteScreenSharing: Object.fromEntries(
                Object.entries(prev.remoteScreenSharing).filter(([id]) => id !== payload.peerId),
              ),
              raisedHands: Object.fromEntries(
                Object.entries(prev.raisedHands).filter(([id]) => id !== payload.peerId),
              ),
            }));
          },
          onOffer: (payload) => {
            if (phaseRef.current === 'waiting') return;
            if (!payload.fromPeerId) return;
            void mesh.handleRemoteOffer(payload.fromPeerId, payload.sdp.sdp).catch(() => {
              emitTelemetry('offer_failed', 'negotiation_error');
              setState((prev) => ({
                ...prev,
                callError: 'Failed to negotiate WebRTC offer with remote peer',
              }));
            });
          },
          onAnswer: (payload) => {
            if (phaseRef.current === 'waiting') return;
            if (!payload.fromPeerId) return;
            void mesh.handleRemoteAnswer(payload.fromPeerId, payload.sdp.sdp).catch(() => {
              emitTelemetry('answer_failed', 'negotiation_error');
              setState((prev) => ({
                ...prev,
                callError: 'Failed to apply WebRTC answer from remote peer',
              }));
            });
          },
          onIceCandidate: (payload) => {
            if (phaseRef.current === 'waiting') return;
            if (!payload.fromPeerId) return;
            void mesh
              .handleRemoteIceCandidate(payload.fromPeerId, payload.candidate)
              .catch(() => undefined);
          },
          onChat: (payload) => {
            if (phaseRef.current === 'waiting') return;
            if (!payload.fromPeerId || !payload.displayName || !payload.sentAt) return;
            const id = payload.id ?? `${payload.fromPeerId}-${payload.sentAt}-${payload.message}`;
            setState((prev) => ({
              ...prev,
              chatMessages: mergeChatMessages(prev.chatMessages, [
                {
                  id,
                  senderPeerId: payload.fromPeerId ?? '',
                  senderName: payload.displayName ?? 'Peer',
                  text: payload.message,
                  sentAt: payload.sentAt ?? new Date().toISOString(),
                },
              ]),
            }));
          },
          onMuteState: (payload) => {
            if (!payload.peerId) return;
            setState((prev) => ({
              ...prev,
              peers: prev.peers.map((p) =>
                p.peerId === payload.peerId
                  ? { ...p, audioMuted: payload.audioMuted, videoMuted: payload.videoMuted }
                  : p,
              ),
              selfPeer:
                prev.selfPeer !== null && prev.selfPeer.peerId === payload.peerId
                  ? {
                      ...prev.selfPeer,
                      audioMuted: payload.audioMuted,
                      videoMuted: payload.videoMuted,
                    }
                  : prev.selfPeer,
            }));
          },
          onLock: (payload) => {
            setState((prev) => ({ ...prev, locked: payload.locked }));
          },
          onRoleChanged: (payload) => {
            setState((prev) => ({
              ...prev,
              peers: prev.peers.map((p) =>
                p.peerId === payload.peerId ? { ...p, role: payload.role } : p,
              ),
              selfPeer:
                prev.selfPeer !== null && prev.selfPeer.peerId === payload.peerId
                  ? { ...prev.selfPeer, role: payload.role }
                  : prev.selfPeer,
            }));
          },
          onPermissionsChanged: (payload) => {
            setState((prev) => ({
              ...prev,
              permissions: { chat: payload.chat, screenShare: payload.screenShare },
            }));
          },
          onScreenShare: (payload) => {
            if (!payload.peerId) return;
            setState((prev) => ({
              ...prev,
              remoteScreenSharing: {
                ...prev.remoteScreenSharing,
                [payload.peerId]: payload.sharing,
              },
            }));
          },
          onRaiseHand: (payload) => {
            if (!payload.peerId) return;
            if (payload.raised && payload.peerId !== selfPeerRef.current?.peerId) {
              playRaiseHandSound();
            }
            setState((prev) => ({
              ...prev,
              raisedHands: { ...prev.raisedHands, [payload.peerId]: payload.raised },
            }));
          },
          onMuteRequest: (payload) => {
            if (phaseRef.current !== 'in-call') return;
            setState((prev) => ({
              ...prev,
              muteRequest: { byPeerId: payload.byPeerId, byName: payload.byName },
            }));
          },
          onKick: (payload) => {
            cleanupResources();
            setState((prev) => ({
              ...prev,
              phase: 'kicked',
              kickedReason: payload.reason ?? 'Removed by room host',
            }));
          },
          onRoomClosed: () => {
            cleanupResources();
            setState((prev) => ({
              ...prev,
              phase: 'kicked',
              kickedReason: 'Meeting ended by the host',
            }));
          },
          onWaitingUpdated: (payload) => {
            const role = selfPeerRef.current?.role;
            const isStaff = role === 'HOST' || role === 'MODERATOR';
            if (isStaff && payload.waitingPeers.length > waitingPeersRef.current.length) {
              playNotificationChime();
            }
            setState((prev) => ({
              ...prev,
              waitingPeers: payload.waitingPeers,
              waitingRoomEnabled: payload.waitingRoomEnabled,
            }));
          },
          onAdmitted: (payload) => {
            enterAdmittedSession(payload);
          },
          onDenied: (payload) => {
            cleanupResources();
            setState((prev) => ({
              ...prev,
              phase: 'denied',
              deniedReason: payload.reason ?? 'The host declined your request to join',
            }));
          },
          onError: (payload) => {
            setState((prev) => ({ ...prev, callError: payload.message }));
          },
          onDisconnect: () => {
            setState((prev) => {
              if (prev.phase !== 'in-call') return prev;
              return {
                ...prev,
                connectionStatus: 'reconnecting',
                reconnectAttempt: Math.max(prev.reconnectAttempt, 1),
              };
            });
          },
          onReconnecting: (attempt) => {
            setState((prev) => {
              if (prev.phase !== 'in-call') return prev;
              return {
                ...prev,
                connectionStatus: 'reconnecting',
                reconnectAttempt: attempt,
              };
            });
          },
          onReconnected: (recovered) => {
            void resumeAfterReconnect(recovered);
          },
          onReconnectFailed: () => {
            setState((prev) => {
              if (prev.phase !== 'in-call') return prev;
              return {
                ...prev,
                connectionStatus: 'lost',
                callError: 'Lost connection to signaling server',
              };
            });
          },
        });

        const ack = await signaling.joinRoom(params.roomSlug, params.passcode);
        if (!ack.ok || !ack.self) {
          throw new Error(ack.error?.message ?? 'Failed to join room');
        }

        if (ack.admission === 'waiting') {
          setState((prev) => ({
            ...prev,
            phase: 'waiting',
            connectionStatus: 'connected',
            reconnectAttempt: 0,
            selfPeer: ack.self ?? null,
            peers: [],
            chatMessages: [],
            locked: ack.locked ?? false,
            waitingRoomEnabled: true,
            waitingPeers: [],
            permissions: ack.permissions ?? prev.permissions,
            callError: null,
          }));
          return;
        }

        enterAdmittedSession({
          self: ack.self,
          peers: ack.peers ?? [],
          locked: ack.locked ?? false,
          chatHistory: ack.chatHistory ?? [],
          waitingPeers: ack.waitingPeers ?? [],
          waitingRoomEnabled: ack.waitingRoomEnabled ?? false,
          permissions: ack.permissions ?? { chat: 'EVERYONE', screenShare: 'EVERYONE' },
        });
      } catch (error: unknown) {
        cleanupResources();
        const message = error instanceof Error ? error.message : 'Unable to join room';
        setState((prev) => ({
          ...prev,
          phase: 'pre-join',
          connectionStatus: 'connected',
          reconnectAttempt: 0,
          callError: message,
        }));
        throw error;
      }
    },
    [cleanupResources, resumeAfterReconnect],
  );

  const retryReconnect = useCallback(() => {
    setState((prev) => ({
      ...prev,
      connectionStatus: 'reconnecting',
      reconnectAttempt: 1,
      callError: null,
    }));
    signalingRef.current?.reconnectNow();
  }, []);

  const leaveCall = useCallback(async () => {
    try {
      await signalingRef.current?.leaveRoom(roomSlug);
    } catch {
      // Ignore disconnect errors while leaving
    } finally {
      cleanupResources();
      setState((prev) => ({
        ...prev,
        phase: 'left',
        connectionStatus: 'connected',
        reconnectAttempt: 0,
        peers: [],
        remoteStreams: {},
        remoteMediaStates: {},
        remoteScreenSharing: {},
        raisedHands: {},
        fileShares: [],
        screenSharing: false,
        screenStream: null,
        backgroundBlur: false,
      }));
    }
  }, [cleanupResources, roomSlug]);

  const toggleAudio = useCallback(() => {
    setState((prev) => {
      const nextMuted = !prev.audioMuted;
      for (const track of localStreamRef.current?.getAudioTracks() ?? []) {
        track.enabled = !nextMuted;
      }

      try {
        signalingRef.current?.sendMuteState(roomSlug, nextMuted, prev.videoMuted);
      } catch {
        // Ignore if temporarily disconnected
      }
      return {
        ...prev,
        audioMuted: nextMuted,
        selfPeer: prev.selfPeer ? { ...prev.selfPeer, audioMuted: nextMuted } : null,
      };
    });
  }, [roomSlug]);

  const toggleVideo = useCallback(() => {
    setState((prev) => {
      const nextMuted = !prev.videoMuted;
      for (const track of localStreamRef.current?.getVideoTracks() ?? []) {
        track.enabled = !nextMuted;
      }

      try {
        signalingRef.current?.sendMuteState(roomSlug, prev.audioMuted, nextMuted);
      } catch {
        // Ignore if temporarily disconnected
      }
      return {
        ...prev,
        videoMuted: nextMuted,
        selfPeer: prev.selfPeer ? { ...prev.selfPeer, videoMuted: nextMuted } : null,
      };
    });
  }, [roomSlug]);

  const stopScreenShare = useCallback(async () => {
    stopMediaStream(screenStreamRef.current);
    screenStreamRef.current = null;
    const camTrack = localStreamRef.current?.getVideoTracks()[0] ?? null;
    await meshRef.current?.replaceVideoTrack(camTrack);
    if (signalingRef.current?.isConnected()) {
      try {
        signalingRef.current.reportScreenShare(roomSlug, false);
      } catch {
        // Ignore transient signaling errors while stopping screen share
      }
    }
    setState((prev) => ({ ...prev, screenSharing: false, screenStream: null }));
  }, [roomSlug]);

  const toggleScreenShare = useCallback(async () => {
    if (screenStreamRef.current) {
      await stopScreenShare();
      return;
    }

    try {
      const screenStream = await captureScreenStream();
      const screenTrack = screenStream.getVideoTracks()[0] ?? null;
      if (!screenTrack) {
        stopMediaStream(screenStream);
        return;
      }

      screenStreamRef.current = screenStream;
      screenTrack.onended = () => {
        void stopScreenShare();
      };

      await meshRef.current?.replaceVideoTrack(screenTrack);
      if (signalingRef.current?.isConnected()) {
        try {
          signalingRef.current.reportScreenShare(roomSlug, true);
        } catch {
          // Ignore transient signaling errors while starting screen share
        }
      }
      setState((prev) => ({
        ...prev,
        screenSharing: true,
        screenStream,
        callError: null,
      }));
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Screen sharing permission was declined';
      setState((prev) => ({ ...prev, callError: message }));
    }
  }, [roomSlug, stopScreenShare]);

  const sendChatMessage = useCallback(
    (text: string): boolean => {
      const trimmed = text.trim();
      if (!trimmed || !state.selfPeer || !meshRef.current) {
        return false;
      }

      const payload: DataChannelChatPayload = {
        id:
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
        senderPeerId: state.selfPeer.peerId,
        senderName: state.selfPeer.displayName,
        text: trimmed,
        sentAt: new Date().toISOString(),
      };

      meshRef.current.sendChatMessage(payload);
      if (signalingRef.current?.isConnected()) {
        try {
          signalingRef.current.sendChat(roomSlug, trimmed, payload.id);
        } catch {
          // Ignore transient signaling errors while offline; P2P delivery still attempted
        }
      }
      setState((prev) => ({
        ...prev,
        chatMessages: mergeChatMessages(prev.chatMessages, [payload]),
      }));
      return true;
    },
    [roomSlug, state.selfPeer],
  );

  const kickPeer = useCallback(
    async (targetPeerId: string) => {
      await signalingRef.current?.kickPeer(roomSlug, targetPeerId, 'Removed by host');
    },
    [roomSlug],
  );

  const setRole = useCallback(
    async (targetPeerId: string, role: AssignableRoomRole) => {
      await signalingRef.current?.setRole(roomSlug, targetPeerId, role);
    },
    [roomSlug],
  );

  const requestMute = useCallback(
    async (targetPeerId: string) => {
      await signalingRef.current?.requestMute(roomSlug, targetPeerId);
    },
    [roomSlug],
  );

  const respondToMute = useCallback(
    async (accepted: boolean) => {
      setState((prev) => ({ ...prev, muteRequest: null }));
      if (accepted) {
        setState((prev) => {
          if (prev.audioMuted) return prev;
          for (const track of localStreamRef.current?.getAudioTracks() ?? []) {
            track.enabled = false;
          }
          try {
            signalingRef.current?.sendMuteState(roomSlug, true, prev.videoMuted);
          } catch {
            // Ignore if temporarily disconnected
          }
          return {
            ...prev,
            audioMuted: true,
            selfPeer: prev.selfPeer ? { ...prev.selfPeer, audioMuted: true } : prev.selfPeer,
          };
        });
      }
      try {
        await signalingRef.current?.respondToMute(roomSlug, accepted);
      } catch {
        // Ignore if temporarily disconnected
      }
    },
    [roomSlug],
  );

  const setPermissions = useCallback(
    async (chat: RoomPermission, screenShare: RoomPermission) => {
      await signalingRef.current?.setPermissions(roomSlug, chat, screenShare);
    },
    [roomSlug],
  );

  const toggleLock = useCallback(async () => {
    await signalingRef.current?.setRoomLock(roomSlug, !state.locked);
  }, [roomSlug, state.locked]);

  const admitPeer = useCallback(
    async (targetPeerId: string) => {
      await signalingRef.current?.admitPeer(roomSlug, targetPeerId);
    },
    [roomSlug],
  );

  const denyPeer = useCallback(
    async (targetPeerId: string) => {
      await signalingRef.current?.denyPeer(roomSlug, targetPeerId, 'Admission denied');
    },
    [roomSlug],
  );

  const admitAllWaiting = useCallback(async () => {
    await signalingRef.current?.admitAll(roomSlug);
  }, [roomSlug]);

  const toggleWaitingRoom = useCallback(async () => {
    await signalingRef.current?.setWaitingRoom(roomSlug, !state.waitingRoomEnabled);
  }, [roomSlug, state.waitingRoomEnabled]);

  const toggleForceRelay = useCallback(async () => {
    const nextPolicy: IceTransportMode = state.iceTransportPolicy === 'relay' ? 'all' : 'relay';
    if (nextPolicy === 'relay' && !turnConfiguredRef.current) {
      setState((prev) => ({
        ...prev,
        relayNotice: 'TURN relay is not configured on this server; cannot force relay-only mode.',
      }));
      return;
    }

    setState((prev) => ({
      ...prev,
      iceTransportPolicy: nextPolicy,
      relayNotice:
        nextPolicy === 'relay'
          ? 'Force Relay mode active (iceTransportPolicy: relay).'
          : turnConfiguredRef.current
            ? null
            : 'TURN relay is not configured on this server; using direct host/STUN paths only.',
    }));
    await meshRef.current?.setIceTransportPolicy(nextPolicy);
  }, [state.iceTransportPolicy]);

  const switchAudioInput = useCallback(async (deviceId: string) => {
    try {
      const nextTrack = await captureSingleTrack('audio', deviceId, !audioMutedRef.current);
      if (!nextTrack) return;
      await meshRef.current?.replaceAudioTrack(nextTrack);
      const stream = localStreamRef.current;
      if (stream) {
        for (const oldTrack of stream.getAudioTracks()) {
          stream.removeTrack(oldTrack);
          oldTrack.stop();
        }
        stream.addTrack(nextTrack);
      }
      setState((prev) => ({ ...prev, selectedAudioDeviceId: deviceId, callError: null }));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unable to switch microphone';
      setState((prev) => ({ ...prev, callError: message }));
    }
  }, []);

  const switchVideoInput = useCallback(async (deviceId: string): Promise<MediaStream | null> => {
    const blurProcessor = blurProcessorRef.current;
    if (blurProcessor) {
      blurProcessorRef.current = null;
      rawCameraTrackRef.current?.stop();
      rawCameraTrackRef.current = null;
      void blurProcessor.stop();
      setState((prev) => ({ ...prev, backgroundBlur: false }));
    }
    try {
      const nextTrack = await captureSingleTrack('video', deviceId, !videoMutedRef.current);
      if (!nextTrack) return localStreamRef.current;
      if (!screenStreamRef.current) {
        await meshRef.current?.replaceVideoTrack(nextTrack);
      }
      const existing = localStreamRef.current;
      const keptAudio = existing ? existing.getAudioTracks() : [];
      if (existing) {
        for (const oldTrack of existing.getVideoTracks()) {
          existing.removeTrack(oldTrack);
          oldTrack.stop();
        }
      }
      const updatedStream = new MediaStream([...keptAudio, nextTrack]);
      localStreamRef.current = updatedStream;
      setState((prev) => ({ ...prev, selectedVideoDeviceId: deviceId, callError: null }));
      return updatedStream;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unable to switch camera';
      setState((prev) => ({ ...prev, callError: message }));
      return null;
    }
  }, []);

  const selectAudioOutput = useCallback((deviceId: string) => {
    setState((prev) => ({ ...prev, selectedAudioOutputId: deviceId }));
  }, []);

  const toggleBackgroundBlur = useCallback(async () => {
    if (screenStreamRef.current) {
      setState((prev) => ({
        ...prev,
        callError: 'Stop screen sharing before toggling the virtual background.',
      }));
      return;
    }

    const stream = localStreamRef.current;
    const enabling = !state.backgroundBlur;

    if (enabling) {
      if (!VirtualBackgroundProcessor.isSupported()) {
        setState((prev) => ({
          ...prev,
          callError: 'Virtual background is not supported in this browser.',
        }));
        return;
      }
      const rawTrack = stream?.getVideoTracks()[0] ?? null;
      if (!stream || !rawTrack) {
        setState((prev) => ({ ...prev, callError: 'Turn your camera on to enable blur.' }));
        return;
      }

      const processor = new VirtualBackgroundProcessor();
      try {
        const processedTrack = await processor.start(rawTrack);
        for (const oldTrack of stream.getVideoTracks()) {
          stream.removeTrack(oldTrack);
        }
        stream.addTrack(processedTrack);
        blurProcessorRef.current = processor;
        rawCameraTrackRef.current = rawTrack;
        await meshRef.current?.replaceVideoTrack(processedTrack);
        setState((prev) => ({ ...prev, backgroundBlur: true, callError: null }));
      } catch (error: unknown) {
        await processor.stop();
        const message =
          error instanceof Error ? error.message : 'Unable to enable virtual background';
        setState((prev) => ({ ...prev, callError: message }));
      }
      return;
    }

    const processor = blurProcessorRef.current;
    const rawTrack = rawCameraTrackRef.current ?? processor?.rawTrack ?? null;
    blurProcessorRef.current = null;
    rawCameraTrackRef.current = null;
    if (processor) {
      await processor.stop();
    }
    if (stream && rawTrack) {
      for (const oldTrack of stream.getVideoTracks()) {
        stream.removeTrack(oldTrack);
        oldTrack.stop();
      }
      stream.addTrack(rawTrack);
      rawTrack.enabled = !videoMutedRef.current;
      await meshRef.current?.replaceVideoTrack(rawTrack);
    }
    setState((prev) => ({ ...prev, backgroundBlur: false }));
  }, [state.backgroundBlur]);

  const toggleLayout = useCallback(() => {
    setState((prev) => ({
      ...prev,
      layout: prev.layout === 'grid' ? 'speaker' : 'grid',
    }));
  }, []);

  const toggleRaiseHand = useCallback(() => {
    const selfPeerId = selfPeerRef.current?.peerId;
    if (!selfPeerId || !signalingRef.current?.isConnected()) return;
    const next = !(raisedHandsRef.current[selfPeerId] ?? false);
    setState((prev) => ({
      ...prev,
      raisedHands: { ...prev.raisedHands, [selfPeerId]: next },
    }));
    try {
      signalingRef.current.sendRaiseHand(roomSlug, next);
    } catch {
      // Ignore transient signaling errors; state reconciles on next broadcast
    }
  }, [roomSlug]);

  const sendFileShare = useCallback(
    async (file: File): Promise<string | null> => {
      const selfPeer = selfPeerRef.current;
      const mesh = meshRef.current;
      if (!selfPeer || !mesh || state.phase !== 'in-call') {
        return 'You must be in a call to share files.';
      }
      if (file.size > MAX_FILE_SHARE_BYTES) {
        return `File is too large (max ${String(Math.floor(MAX_FILE_SHARE_BYTES / (1024 * 1024)))} MB).`;
      }
      if (file.size === 0) {
        return 'Cannot share an empty file.';
      }

      const payload: DataChannelFilePayload = {
        kind: 'file',
        id:
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
        senderPeerId: selfPeer.peerId,
        senderName: selfPeer.displayName,
        fileName: file.name || 'file',
        fileType: file.type || 'application/octet-stream',
        fileSize: file.size,
        sentAt: new Date().toISOString(),
      };

      try {
        const data = await file.arrayBuffer();
        mesh.sendFileMessage(payload, data);
      } catch {
        return 'Unable to read the file for sharing.';
      }

      const localShare: SharedFileMessage = { ...payload, blob: file };
      setState((prev) => ({ ...prev, fileShares: [...prev.fileShares, localShare].slice(-50) }));
      return null;
    },
    [state.phase],
  );

  return {
    state,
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
  };
}
