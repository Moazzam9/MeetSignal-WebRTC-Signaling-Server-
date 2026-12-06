import { useCallback, useEffect, useRef, useState } from 'react';
import type { PeerInfo } from '@meetsignal/shared';
import { captureScreenStream, stopMediaStream } from '../rtc/media-devices';
import { SignalingClient, type SignalingHandshakeAuth } from '../rtc/signaling-client';
import {
  type DataChannelChatPayload,
  type PeerQualitySnapshot,
  WebRtcMeshManager,
} from '../rtc/webrtc-mesh';

export type CallPhase = 'pre-join' | 'joining' | 'in-call' | 'left' | 'kicked';

export interface RoomCallState {
  phase: CallPhase;
  selfPeer: PeerInfo | null;
  peers: PeerInfo[];
  remoteStreams: Record<string, MediaStream>;
  qualities: Record<string, PeerQualitySnapshot>;
  chatMessages: DataChannelChatPayload[];
  dataChannelOpenCount: number;
  locked: boolean;
  audioMuted: boolean;
  videoMuted: boolean;
  screenSharing: boolean;
  screenStream: MediaStream | null;
  callError: string | null;
  kickedReason: string | null;
}

export interface JoinCallParams {
  roomSlug: string;
  auth: SignalingHandshakeAuth;
  passcode?: string;
  localStream: MediaStream | null;
  audioMuted: boolean;
  videoMuted: boolean;
}

export function useRoomCall(roomSlug: string) {
  const [state, setState] = useState<RoomCallState>({
    phase: 'pre-join',
    selfPeer: null,
    peers: [],
    remoteStreams: {},
    qualities: {},
    chatMessages: [],
    dataChannelOpenCount: 0,
    locked: false,
    audioMuted: false,
    videoMuted: false,
    screenSharing: false,
    screenStream: null,
    callError: null,
    kickedReason: null,
  });

  const signalingRef = useRef<SignalingClient | null>(null);
  const meshRef = useRef<WebRtcMeshManager | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);

  const cleanupResources = useCallback(() => {
    meshRef.current?.destroy();
    meshRef.current = null;
    signalingRef.current?.disconnect();
    signalingRef.current = null;
    stopMediaStream(screenStreamRef.current);
    screenStreamRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      cleanupResources();
    };
  }, [cleanupResources]);

  const joinCall = useCallback(
    async (params: JoinCallParams) => {
      setState((prev) => ({
        ...prev,
        phase: 'joining',
        callError: null,
        kickedReason: null,
        audioMuted: params.audioMuted,
        videoMuted: params.videoMuted,
      }));

      localStreamRef.current = params.localStream;

      const signaling = new SignalingClient();
      signalingRef.current = signaling;

      const mesh = new WebRtcMeshManager({
        onOffer: (targetPeerId, sdp) => {
          signaling.sendOffer(params.roomSlug, targetPeerId, sdp);
        },
        onAnswer: (targetPeerId, sdp) => {
          signaling.sendAnswer(params.roomSlug, targetPeerId, sdp);
        },
        onIceCandidate: (targetPeerId, candidate) => {
          signaling.sendIceCandidate(params.roomSlug, targetPeerId, candidate);
        },
        onRemoteStream: (remotePeerId, stream) => {
          setState((prev) => ({
            ...prev,
            remoteStreams: { ...prev.remoteStreams, [remotePeerId]: stream },
          }));
        },
        onDataChannelMessage: (message) => {
          setState((prev) => ({
            ...prev,
            chatMessages: [...prev.chatMessages, message],
          }));
        },
        onDataChannelStateChange: (openCount) => {
          setState((prev) => ({ ...prev, dataChannelOpenCount: openCount }));
        },
        onQualityUpdate: (qualities) => {
          setState((prev) => ({ ...prev, qualities }));
        },
      });
      meshRef.current = mesh;

      const initialVideoTrack = params.localStream?.getVideoTracks()[0] ?? null;
      mesh.setLocalMedia(params.localStream, initialVideoTrack);

      try {
        await signaling.connect(params.auth, {
          onPeerJoined: (payload) => {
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
            }));
          },
          onOffer: (payload) => {
            if (!payload.fromPeerId) return;
            void mesh.handleRemoteOffer(payload.fromPeerId, payload.sdp.sdp).catch(() => {
              setState((prev) => ({
                ...prev,
                callError: 'Failed to negotiate WebRTC offer with remote peer',
              }));
            });
          },
          onAnswer: (payload) => {
            if (!payload.fromPeerId) return;
            void mesh.handleRemoteAnswer(payload.fromPeerId, payload.sdp.sdp).catch(() => {
              setState((prev) => ({
                ...prev,
                callError: 'Failed to apply WebRTC answer from remote peer',
              }));
            });
          },
          onIceCandidate: (payload) => {
            if (!payload.fromPeerId) return;
            void mesh
              .handleRemoteIceCandidate(payload.fromPeerId, payload.candidate)
              .catch(() => undefined);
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
          onKick: (payload) => {
            cleanupResources();
            setState((prev) => ({
              ...prev,
              phase: 'kicked',
              kickedReason: payload.reason ?? 'Removed by room host',
            }));
          },
          onError: (payload) => {
            setState((prev) => ({ ...prev, callError: payload.message }));
          },
          onDisconnect: (reason) => {
            setState((prev) => {
              if (prev.phase !== 'in-call') return prev;
              return {
                ...prev,
                callError: `Signaling disconnected (${reason})`,
              };
            });
          },
        });

        const ack = await signaling.joinRoom(params.roomSlug, params.passcode);
        if (!ack.ok || !ack.self) {
          throw new Error(ack.error?.message ?? 'Failed to join room');
        }

        mesh.setSessionContext(ack.self.peerId, params.localStream, initialVideoTrack);

        const initialPeers = ack.peers ?? [];
        for (const peer of initialPeers) {
          mesh.ensurePeer(peer.peerId);
        }

        if (params.audioMuted || params.videoMuted) {
          signaling.sendMuteState(params.roomSlug, params.audioMuted, params.videoMuted);
        }

        setState((prev) => ({
          ...prev,
          phase: 'in-call',
          selfPeer: ack.self ?? null,
          peers: initialPeers,
          locked: ack.locked ?? false,
          callError: null,
        }));
      } catch (error: unknown) {
        cleanupResources();
        const message = error instanceof Error ? error.message : 'Unable to join room';
        setState((prev) => ({
          ...prev,
          phase: 'pre-join',
          callError: message,
        }));
        throw error;
      }
    },
    [cleanupResources],
  );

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
        peers: [],
        remoteStreams: {},
        screenSharing: false,
        screenStream: null,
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
        // Ignore if not connected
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
        // Ignore if not connected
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
    setState((prev) => ({ ...prev, screenSharing: false, screenStream: null }));
  }, []);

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
  }, [stopScreenShare]);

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
      setState((prev) => ({
        ...prev,
        chatMessages: [...prev.chatMessages, payload],
      }));
      return true;
    },
    [state.selfPeer],
  );

  const kickPeer = useCallback(
    async (targetPeerId: string) => {
      await signalingRef.current?.kickPeer(roomSlug, targetPeerId, 'Removed by host');
    },
    [roomSlug],
  );

  const toggleLock = useCallback(async () => {
    await signalingRef.current?.setRoomLock(roomSlug, !state.locked);
  }, [roomSlug, state.locked]);

  return {
    state,
    joinCall,
    leaveCall,
    toggleAudio,
    toggleVideo,
    toggleScreenShare,
    sendChatMessage,
    kickPeer,
    toggleLock,
  };
}
