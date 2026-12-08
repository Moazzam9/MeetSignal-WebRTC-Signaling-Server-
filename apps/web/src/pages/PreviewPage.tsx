import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { PeerInfo } from '@meetsignal/shared';
import { CallRoomView } from '../components/CallRoomView';
import {
  captureLocalMedia,
  captureScreenStream,
  captureSingleTrack,
  listInputDevices,
  stopMediaStream,
  subscribeDeviceChange,
  supportsAudioOutputSelection,
  type MediaDeviceInventory,
} from '../rtc/media-devices';
import type { DataChannelChatPayload, SharedFileMessage } from '../rtc/webrtc-mesh';
import type { RoomCallState } from '../state/use-room-call';

const PREVIEW_SLUG = 'preview';
const PREVIEW_NOTICE = 'Preview: no one else is in this room';

const EMPTY_DEVICES: MediaDeviceInventory = {
  audioInputs: [],
  videoInputs: [],
  audioOutputs: [],
};

function createMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Solo preview of the in-call experience. It captures the visitor's own camera and microphone
 * and renders the real in-call UI, but never creates a room, connects a signaling socket, or
 * negotiates peer connections.
 */
export function PreviewPage() {
  const navigate = useNavigate();

  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoMuted, setVideoMuted] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInventory>(EMPTY_DEVICES);
  const [audioOutputSupported, setAudioOutputSupported] = useState(() =>
    supportsAudioOutputSelection(),
  );
  const [selectedAudioDeviceId, setSelectedAudioDeviceId] = useState('');
  const [selectedVideoDeviceId, setSelectedVideoDeviceId] = useState('');
  const [selectedAudioOutputId, setSelectedAudioOutputId] = useState('');
  const [chatMessages, setChatMessages] = useState<DataChannelChatPayload[]>([]);
  const [fileShares, setFileShares] = useState<SharedFileMessage[]>([]);
  const [handRaised, setHandRaised] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const audioMutedRef = useRef(false);
  const videoMutedRef = useRef(false);
  audioMutedRef.current = audioMuted;
  videoMutedRef.current = videoMuted;

  useEffect(() => {
    const cancelled = { current: false };

    const refreshDevices = async () => {
      const inventory = await listInputDevices();
      if (!cancelled.current) {
        setDevices(inventory);
        setAudioOutputSupported(supportsAudioOutputSelection());
      }
    };

    void (async () => {
      try {
        const stream = await captureLocalMedia({ audioEnabled: true, videoEnabled: true });
        if (cancelled.current) {
          stopMediaStream(stream);
          return;
        }
        streamRef.current = stream;
        setLocalStream(stream);
        await refreshDevices();
      } catch {
        if (cancelled.current) return;
        setVideoMuted(true);
        setMediaError(
          "We couldn't access your camera or microphone, so this preview is running without live media. Check your browser's camera/microphone permission and reload to try again.",
        );
      }
    })();

    const unsubscribe = subscribeDeviceChange(() => {
      void refreshDevices();
    });

    return () => {
      cancelled.current = true;
      unsubscribe();
      stopMediaStream(screenStreamRef.current);
      screenStreamRef.current = null;
      stopMediaStream(streamRef.current);
      streamRef.current = null;
    };
  }, []);

  const toggleAudio = useCallback(() => {
    setAudioMuted((prev) => {
      const next = !prev;
      for (const track of streamRef.current?.getAudioTracks() ?? []) {
        track.enabled = !next;
      }
      return next;
    });
  }, []);

  const toggleVideo = useCallback(() => {
    setVideoMuted((prev) => {
      const next = !prev;
      for (const track of streamRef.current?.getVideoTracks() ?? []) {
        track.enabled = !next;
      }
      return next;
    });
  }, []);

  const stopScreenShare = useCallback(() => {
    stopMediaStream(screenStreamRef.current);
    screenStreamRef.current = null;
    setScreenStream(null);
    setScreenSharing(false);
  }, []);

  const toggleScreenShare = useCallback(async () => {
    if (screenStreamRef.current) {
      stopScreenShare();
      return;
    }
    try {
      const stream = await captureScreenStream();
      const track = stream.getVideoTracks()[0];
      if (!track) {
        stopMediaStream(stream);
        return;
      }
      screenStreamRef.current = stream;
      track.onended = () => {
        stopScreenShare();
      };
      setScreenStream(stream);
      setScreenSharing(true);
    } catch {
      // The visitor dismissed the screen-share picker; nothing to report.
    }
  }, [stopScreenShare]);

  const switchAudioInput = useCallback(async (deviceId: string) => {
    try {
      const track = await captureSingleTrack('audio', deviceId, !audioMutedRef.current);
      if (!track) return;
      const stream = streamRef.current;
      if (stream) {
        for (const old of stream.getAudioTracks()) {
          stream.removeTrack(old);
          old.stop();
        }
        stream.addTrack(track);
      } else {
        const next = new MediaStream([track]);
        streamRef.current = next;
        setLocalStream(next);
      }
      setSelectedAudioDeviceId(deviceId);
    } catch {
      setMediaError('Unable to switch microphone for this preview.');
    }
  }, []);

  const switchVideoInput = useCallback(async (deviceId: string) => {
    try {
      const track = await captureSingleTrack('video', deviceId, !videoMutedRef.current);
      if (!track) return;
      const existing = streamRef.current;
      const keptAudio = existing ? existing.getAudioTracks() : [];
      if (existing) {
        for (const old of existing.getVideoTracks()) {
          existing.removeTrack(old);
          old.stop();
        }
      }
      const updated = new MediaStream([...keptAudio, track]);
      streamRef.current = updated;
      setLocalStream(updated);
      setSelectedVideoDeviceId(deviceId);
    } catch {
      setMediaError('Unable to switch camera for this preview.');
    }
  }, []);

  const selectAudioOutput = useCallback((deviceId: string) => {
    setSelectedAudioOutputId(deviceId);
  }, []);

  const sendChat = useCallback((text: string): boolean => {
    const trimmed = text.trim();
    if (!trimmed) return false;
    setChatMessages((prev) => [
      ...prev,
      {
        id: createMessageId(),
        senderPeerId: 'preview-self',
        senderName: 'You',
        text: trimmed,
        sentAt: new Date().toISOString(),
      },
    ]);
    return true;
  }, []);

  const toggleRaiseHand = useCallback(() => {
    setHandRaised((prev) => !prev);
  }, []);

  const sendFileShare = useCallback((file: File): Promise<string | null> => {
    if (file.size > 5 * 1024 * 1024) {
      return Promise.resolve('File is too large (max 5 MB).');
    }
    if (file.size === 0) {
      return Promise.resolve('Cannot share an empty file.');
    }
    setFileShares((prev) => [
      ...prev,
      {
        kind: 'file',
        id: createMessageId(),
        senderPeerId: 'preview-self',
        senderName: 'You',
        fileName: file.name || 'file',
        fileType: file.type || 'application/octet-stream',
        fileSize: file.size,
        sentAt: new Date().toISOString(),
        blob: file,
      },
    ]);
    return Promise.resolve(null);
  }, []);

  const handleExit = useCallback(async () => {
    stopMediaStream(screenStreamRef.current);
    screenStreamRef.current = null;
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    await navigate('/');
  }, [navigate]);

  const noopAsync = useCallback(() => Promise.resolve(), []);

  const selfPeer: PeerInfo = {
    peerId: 'preview-self',
    displayName: 'You',
    role: 'PARTICIPANT',
    guest: false,
    audioMuted,
    videoMuted,
    state: 'connected',
  };

  const callState: RoomCallState = {
    phase: 'in-call',
    connectionStatus: 'connected',
    reconnectAttempt: 0,
    selfPeer,
    peers: [],
    remoteStreams: {},
    remoteMediaStates: {},
    qualities: {},
    chatMessages,
    dataChannelOpenCount: 0,
    locked: false,
    waitingRoomEnabled: false,
    waitingPeers: [],
    permissions: { chat: 'EVERYONE', screenShare: 'EVERYONE' },
    muteRequest: null,
    remoteScreenSharing: {},
    raisedHands: handRaised ? { 'preview-self': true } : {},
    fileShares,
    audioMuted,
    videoMuted,
    screenSharing,
    screenStream,
    turnConfigured: false,
    iceTransportPolicy: 'all',
    relayNotice: null,
    devices,
    audioOutputSupported,
    selectedAudioDeviceId,
    selectedVideoDeviceId,
    selectedAudioOutputId,
    callError: mediaError,
    kickedReason: null,
    deniedReason: null,
    backgroundBlur: false,
    layout: 'grid',
  };

  return (
    <CallRoomView
      roomTitle="Solo preview"
      roomSlug={PREVIEW_SLUG}
      previewNotice={PREVIEW_NOTICE}
      localStream={localStream}
      callState={callState}
      onToggleAudio={toggleAudio}
      onToggleVideo={toggleVideo}
      onToggleScreenShare={toggleScreenShare}
      onSwitchAudioInput={switchAudioInput}
      onSwitchVideoInput={switchVideoInput}
      onSelectAudioOutput={selectAudioOutput}
      onSendChat={sendChat}
      onSendFile={sendFileShare}
      onToggleRaiseHand={toggleRaiseHand}
      onLeave={handleExit}
      onKickPeer={noopAsync}
      onToggleLock={noopAsync}
    />
  );
}
