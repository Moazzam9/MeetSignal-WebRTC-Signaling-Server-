import type { IceCandidateInitPayload } from '@meetsignal/shared';
import { AdaptiveBitrateController } from './bitrate-controller';

export type QualityTier = 'connecting' | 'excellent' | 'good' | 'fair' | 'poor';
export type CandidateType = 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';
export type IceTransportMode = 'all' | 'relay';

export interface PeerQualitySnapshot {
  tier: QualityTier;
  rttMs: number | null;
  packetLossPct: number | null;
  jitterMs: number | null;
  bitrateKbps: number | null;
  audioLevel: number | null;
  resolution: string | null;
  targetBitrateKbps: number | null;
  connectionState: RTCPeerConnectionState;
  iceConnectionState: RTCIceConnectionState;
  candidateType: CandidateType | null;
}

export interface RemoteMediaState {
  hasVideo: boolean;
  videoMuted: boolean;
  videoEnded: boolean;
  hasAudio: boolean;
  audioMuted: boolean;
  audioEnded: boolean;
}

export interface DataChannelChatPayload {
  id: string;
  senderPeerId: string;
  senderName: string;
  text: string;
  sentAt: string;
}

export const MAX_FILE_SHARE_BYTES = 5 * 1024 * 1024;
const FILE_CHUNK_BYTES = 32 * 1024;

export interface DataChannelFilePayload {
  kind: 'file';
  id: string;
  senderPeerId: string;
  senderName: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  sentAt: string;
}

export interface SharedFileMessage extends DataChannelFilePayload {
  blob: Blob;
}

interface PendingFileTransfer extends Omit<DataChannelFilePayload, 'kind'> {
  received: number;
  chunks: Uint8Array[];
}

interface PeerMeshEntry {
  remotePeerId: string;
  pc: RTCPeerConnection;
  polite: boolean;
  awaitingInitialOffer: boolean;
  negotiationEpoch: number;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  remoteTracks: MediaStreamTrack[];
  hadVideoTrack: boolean;
  hadAudioTrack: boolean;
  lastEmittedVideoMuted: boolean | null;
  lastEmittedAudioMuted: boolean | null;
  observedStreams: Set<MediaStream>;
  mediaCleanupFns: Array<() => void>;
  pendingIceCandidates: IceCandidateInitPayload[];
  signalingChain: Promise<void>;
  iceRestartTimer: number | null;
  pendingIceRestart: boolean;
  dataChannel: RTCDataChannel | null;
  pendingFile: PendingFileTransfer | null;
  videoSender: RTCRtpSender | null;
  audioSender: RTCRtpSender | null;
  lastStatsSample: { timestampMs: number; totalBytes: number } | null;
}

type BufferedSignalEvent =
  | { kind: 'offer'; fromPeerId: string; sdp: string }
  | { kind: 'answer'; fromPeerId: string; sdp: string }
  | { kind: 'ice'; fromPeerId: string; candidate: IceCandidateInitPayload };

export interface WebRtcMeshCallbacks {
  onOffer: (targetPeerId: string, sdp: string) => void;
  onAnswer: (targetPeerId: string, sdp: string) => void;
  onIceCandidate: (targetPeerId: string, candidate: IceCandidateInitPayload) => void;
  onRemoteStream: (remotePeerId: string, stream: MediaStream) => void;
  onRemoteMediaState?: (remotePeerId: string, state: RemoteMediaState) => void;
  onConnectivityFailed?: (remotePeerId: string) => void;
  onDataChannelMessage: (message: DataChannelChatPayload) => void;
  onDataChannelFile?: (message: SharedFileMessage) => void;
  onDataChannelStateChange: (openCount: number) => void;
  onQualityUpdate: (qualities: Record<string, PeerQualitySnapshot>) => void;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

/**
 * Full-mesh WebRTC peer connection manager implementing serialized Perfect Negotiation,
 * automatic ICE restart on network loss, pre-description ICE candidate buffering,
 * DataChannel text chat, track replacement for screen sharing, and periodic getStats() scoring.
 */
export class WebRtcMeshManager {
  private readonly peers = new Map<string, PeerMeshEntry>();
  private readonly preSessionQueue: BufferedSignalEvent[] = [];
  private readonly bitrateController = new AdaptiveBitrateController();
  private readonly statsTimer: number;
  private localStream: MediaStream | null = null;
  private activeVideoTrack: MediaStreamTrack | null = null;
  private selfPeerId = '';
  private iceTransportPolicy: IceTransportMode = 'all';

  constructor(
    private readonly callbacks: WebRtcMeshCallbacks,
    private readonly iceServers: RTCIceServer[] = DEFAULT_ICE_SERVERS,
  ) {
    this.statsTimer = window.setInterval(() => {
      void this.pollStats();
    }, 2500);
  }

  setLocalMedia(localStream: MediaStream | null, activeVideoTrack: MediaStreamTrack | null): void {
    this.localStream = localStream;
    this.activeVideoTrack = activeVideoTrack;
  }

  setSessionContext(
    selfPeerId: string,
    localStream: MediaStream | null,
    activeVideoTrack: MediaStreamTrack | null,
  ): void {
    this.selfPeerId = selfPeerId;
    this.localStream = localStream;
    this.activeVideoTrack = activeVideoTrack;

    if (this.preSessionQueue.length > 0) {
      const queued = this.preSessionQueue.splice(0, this.preSessionQueue.length);
      for (const evt of queued) {
        if (evt.kind === 'offer') {
          void this.handleRemoteOffer(evt.fromPeerId, evt.sdp);
        } else if (evt.kind === 'answer') {
          void this.handleRemoteAnswer(evt.fromPeerId, evt.sdp);
        } else {
          void this.handleRemoteIceCandidate(evt.fromPeerId, evt.candidate);
        }
      }
    }
  }

  ensurePeer(remotePeerId: string): void {
    if (this.peers.has(remotePeerId) || !this.selfPeerId || remotePeerId === this.selfPeerId) {
      return;
    }

    const polite = this.selfPeerId.localeCompare(remotePeerId) < 0;
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceTransportPolicy: this.iceTransportPolicy,
    });

    const entry: PeerMeshEntry = {
      remotePeerId,
      pc,
      polite,
      awaitingInitialOffer: polite,
      negotiationEpoch: 0,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      remoteTracks: [],
      hadVideoTrack: false,
      hadAudioTrack: false,
      lastEmittedVideoMuted: null,
      lastEmittedAudioMuted: null,
      observedStreams: new Set<MediaStream>(),
      mediaCleanupFns: [],
      pendingIceCandidates: [],
      signalingChain: Promise.resolve(),
      iceRestartTimer: null,
      pendingIceRestart: false,
      dataChannel: null,
      pendingFile: null,
      videoSender: null,
      audioSender: null,
      lastStatsSample: null,
    };

    const audioTrack = this.localStream?.getAudioTracks()[0] ?? null;
    if (audioTrack && this.localStream) {
      entry.audioSender = pc.addTrack(audioTrack, this.localStream);
    } else {
      const transceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
      entry.audioSender = transceiver.sender;
    }

    const videoTrack = this.activeVideoTrack ?? this.localStream?.getVideoTracks()[0] ?? null;
    if (videoTrack) {
      const videoOwner = new MediaStream([videoTrack]);
      entry.videoSender = pc.addTrack(videoTrack, videoOwner);
    } else {
      const transceiver = pc.addTransceiver('video', { direction: 'sendrecv' });
      entry.videoSender = transceiver.sender;
    }

    if (!polite) {
      const dc = pc.createDataChannel('meetsignal-chat', { ordered: true });
      this.bindDataChannel(entry, dc);
    } else {
      pc.ondatachannel = (event) => {
        if (event.channel.label === 'meetsignal-chat') {
          this.bindDataChannel(entry, event.channel);
        }
      };
    }

    pc.onnegotiationneeded = () => {
      const capturedEpoch = entry.negotiationEpoch;
      void this.enqueueSignalingTask(entry, async () => {
        if (entry.negotiationEpoch !== capturedEpoch) {
          return;
        }
        await this.handleNegotiationNeeded(entry);
      });
    };

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.callbacks.onIceCandidate(remotePeerId, {
        candidate: event.candidate.candidate,
        sdpMid: event.candidate.sdpMid,
        sdpMLineIndex: event.candidate.sdpMLineIndex,
        usernameFragment: event.candidate.usernameFragment,
      });
    };

    pc.ontrack = (event) => {
      const track = event.track;
      if (track.kind === 'video') entry.hadVideoTrack = true;
      if (track.kind === 'audio') entry.hadAudioTrack = true;

      if (!entry.remoteTracks.some((t) => t.id === track.id)) {
        entry.remoteTracks.push(track);

        const onEnded = () => {
          entry.remoteTracks = entry.remoteTracks.filter((t) => t.id !== track.id);
          this.emitRemoteMedia(entry);
        };
        const onMuteOrUnmute = () => {
          this.emitRemoteMedia(entry);
        };

        track.addEventListener('ended', onEnded);
        track.addEventListener('mute', onMuteOrUnmute);
        track.addEventListener('unmute', onMuteOrUnmute);
        entry.mediaCleanupFns.push(() => {
          track.removeEventListener('ended', onEnded);
          track.removeEventListener('mute', onMuteOrUnmute);
          track.removeEventListener('unmute', onMuteOrUnmute);
        });
      }

      const incomingStream = event.streams[0];
      if (incomingStream && !entry.observedStreams.has(incomingStream)) {
        entry.observedStreams.add(incomingStream);
        const onRemoveTrack = (removeEv: Event) => {
          const removed = (removeEv as MediaStreamTrackEvent).track;
          if (removed.id) {
            entry.remoteTracks = entry.remoteTracks.filter((t) => t.id !== removed.id);
          }
          this.emitRemoteMedia(entry);
        };
        incomingStream.addEventListener('removetrack', onRemoveTrack);
        entry.mediaCleanupFns.push(() => {
          incomingStream.removeEventListener('removetrack', onRemoveTrack);
        });
      }

      this.emitRemoteMedia(entry);
    };

    pc.onconnectionstatechange = () => {
      this.handleIceOrConnectionState(entry);
      if (pc.connectionState === 'connected') {
        this.syncRemoteMediaIfChanged(entry);
      }
      void this.pollStats();
    };

    pc.oniceconnectionstatechange = () => {
      this.handleIceOrConnectionState(entry);
    };

    this.peers.set(remotePeerId, entry);
  }

  syncActivePeers(activePeerIds: string[]): void {
    const activeSet = new Set(activePeerIds);
    for (const existingPeerId of [...this.peers.keys()]) {
      if (!activeSet.has(existingPeerId)) {
        this.removePeer(existingPeerId);
      }
    }
    for (const peerId of activePeerIds) {
      this.ensurePeer(peerId);
    }
  }

  async restartIce(remotePeerId: string): Promise<void> {
    const entry = this.peers.get(remotePeerId);
    if (!entry) return;

    await this.enqueueSignalingTask(entry, async () => {
      this.clearIceRestartTimer(entry);
      await this.executeIceRestart(entry);
    });
  }

  private async executeIceRestart(entry: PeerMeshEntry): Promise<void> {
    if (entry.pc.signalingState === 'closed') {
      return;
    }
    if (entry.pc.signalingState !== 'stable') {
      entry.pendingIceRestart = true;
      return;
    }

    entry.awaitingInitialOffer = false;
    entry.pendingIceRestart = false;
    try {
      entry.makingOffer = true;
      if (typeof entry.pc.restartIce === 'function') {
        entry.pc.restartIce();
      }
      const offer = await entry.pc.createOffer({ iceRestart: true });
      await entry.pc.setLocalDescription(offer);
      if (entry.pc.localDescription?.type === 'offer' && entry.pc.localDescription.sdp) {
        this.callbacks.onOffer(entry.remotePeerId, entry.pc.localDescription.sdp);
      }
    } finally {
      entry.makingOffer = false;
    }
  }

  private async flushDeferredIceRestart(entry: PeerMeshEntry): Promise<void> {
    if (entry.pendingIceRestart && entry.pc.signalingState === 'stable') {
      await this.executeIceRestart(entry);
    }
  }

  async restartIceAll(): Promise<void> {
    await Promise.all([...this.peers.keys()].map((peerId) => this.restartIce(peerId)));
  }

  getIceTransportPolicy(): IceTransportMode {
    return this.iceTransportPolicy;
  }

  async setIceTransportPolicy(policy: IceTransportMode): Promise<void> {
    this.iceTransportPolicy = policy;
    for (const entry of this.peers.values()) {
      if (typeof entry.pc.setConfiguration === 'function') {
        entry.pc.setConfiguration({
          iceServers: this.iceServers,
          iceTransportPolicy: policy,
        });
      }
    }
    await this.restartIceAll();
  }

  handleRemoteOffer(fromPeerId: string, sdp: string): Promise<void> {
    if (!this.selfPeerId) {
      this.preSessionQueue.push({ kind: 'offer', fromPeerId, sdp });
      return Promise.resolve();
    }

    this.ensurePeer(fromPeerId);
    const entry = this.peers.get(fromPeerId);
    if (!entry) return Promise.resolve();

    return this.enqueueSignalingTask(entry, async () => {
      const { pc } = entry;
      const readyForOffer =
        !entry.makingOffer &&
        (pc.signalingState === 'stable' || entry.isSettingRemoteAnswerPending);
      const offerCollision = !readyForOffer;

      entry.ignoreOffer = !entry.polite && offerCollision;
      if (entry.ignoreOffer) {
        return;
      }

      if (offerCollision && pc.signalingState === 'have-local-offer') {
        await pc.setLocalDescription({ type: 'rollback' });
      }

      await pc.setRemoteDescription({ type: 'offer', sdp });
      await this.flushPendingIceCandidates(entry);
      await pc.setLocalDescription();
      entry.awaitingInitialOffer = false;
      entry.negotiationEpoch += 1;
      if (pc.localDescription?.type === 'answer' && pc.localDescription.sdp) {
        this.callbacks.onAnswer(fromPeerId, pc.localDescription.sdp);
      }
      await this.flushDeferredIceRestart(entry);
    });
  }

  handleRemoteAnswer(fromPeerId: string, sdp: string): Promise<void> {
    if (!this.selfPeerId) {
      this.preSessionQueue.push({ kind: 'answer', fromPeerId, sdp });
      return Promise.resolve();
    }

    const entry = this.peers.get(fromPeerId);
    if (!entry) return Promise.resolve();

    return this.enqueueSignalingTask(entry, async () => {
      if (entry.pc.signalingState !== 'have-local-offer') {
        return;
      }
      entry.isSettingRemoteAnswerPending = true;
      try {
        await entry.pc.setRemoteDescription({ type: 'answer', sdp });
        await this.flushPendingIceCandidates(entry);
      } finally {
        entry.isSettingRemoteAnswerPending = false;
      }
      await this.flushDeferredIceRestart(entry);
    });
  }

  handleRemoteIceCandidate(fromPeerId: string, candidate: IceCandidateInitPayload): Promise<void> {
    if (!this.selfPeerId) {
      this.preSessionQueue.push({ kind: 'ice', fromPeerId, candidate });
      return Promise.resolve();
    }

    this.ensurePeer(fromPeerId);
    const entry = this.peers.get(fromPeerId);
    if (!entry) return Promise.resolve();

    return this.enqueueSignalingTask(entry, async () => {
      if (!entry.pc.remoteDescription) {
        entry.pendingIceCandidates.push(candidate);
        return;
      }
      try {
        await entry.pc.addIceCandidate({
          candidate: candidate.candidate,
          sdpMid: candidate.sdpMid ?? null,
          sdpMLineIndex: candidate.sdpMLineIndex ?? null,
        });
      } catch (error: unknown) {
        if (!entry.ignoreOffer) {
          throw error;
        }
      }
    });
  }

  async replaceVideoTrack(track: MediaStreamTrack | null): Promise<void> {
    this.activeVideoTrack = track;
    await Promise.all(
      [...this.peers.values()].map(async (entry) => {
        if (entry.videoSender) {
          await entry.videoSender.replaceTrack(track);
        }
      }),
    );
  }

  async replaceAudioTrack(track: MediaStreamTrack | null): Promise<void> {
    await Promise.all(
      [...this.peers.values()].map(async (entry) => {
        if (entry.audioSender) {
          await entry.audioSender.replaceTrack(track);
        }
      }),
    );
  }

  sendChatMessage(payload: DataChannelChatPayload): number {
    const serialized = JSON.stringify(payload);
    let sentCount = 0;
    for (const entry of this.peers.values()) {
      if (entry.dataChannel?.readyState === 'open') {
        entry.dataChannel.send(serialized);
        sentCount += 1;
      }
    }
    return sentCount;
  }

  sendFileMessage(payload: DataChannelFilePayload, data: ArrayBuffer): number {
    const serialized = JSON.stringify(payload);
    let sentCount = 0;
    for (const entry of this.peers.values()) {
      const dc = entry.dataChannel;
      if (dc?.readyState !== 'open') continue;
      dc.send(serialized);
      for (let offset = 0; offset < data.byteLength; offset += FILE_CHUNK_BYTES) {
        dc.send(data.slice(offset, Math.min(offset + FILE_CHUNK_BYTES, data.byteLength)));
      }
      sentCount += 1;
    }
    return sentCount;
  }

  removePeer(remotePeerId: string): void {
    const entry = this.peers.get(remotePeerId);
    if (!entry) return;
    this.clearIceRestartTimer(entry);
    for (const cleanup of entry.mediaCleanupFns.splice(0, entry.mediaCleanupFns.length)) {
      cleanup();
    }
    entry.observedStreams.clear();
    entry.dataChannel?.close();
    entry.pc.close();
    this.peers.delete(remotePeerId);
    this.notifyDataChannelCount();
    void this.pollStats();
  }

  destroy(): void {
    window.clearInterval(this.statsTimer);
    this.preSessionQueue.length = 0;
    this.bitrateController.reset();
    for (const remotePeerId of [...this.peers.keys()]) {
      this.removePeer(remotePeerId);
    }
  }

  private computeRemoteMediaState(tracks: MediaStreamTrack[]): {
    liveTracks: MediaStreamTrack[];
    videoMuted: boolean;
    audioMuted: boolean;
    hasVideo: boolean;
    hasAudio: boolean;
  } {
    const liveTracks = tracks.filter((t) => t.readyState !== 'ended');
    const liveVideos = liveTracks.filter((t) => t.kind === 'video');
    const liveAudios = liveTracks.filter((t) => t.kind === 'audio');
    return {
      liveTracks,
      hasVideo: liveVideos.length > 0,
      videoMuted: liveVideos.length > 0 && liveVideos.every((t) => t.muted),
      hasAudio: liveAudios.length > 0,
      audioMuted: liveAudios.length > 0 && liveAudios.every((t) => t.muted),
    };
  }

  private emitRemoteMedia(entry: PeerMeshEntry): void {
    const computed = this.computeRemoteMediaState(entry.remoteTracks);
    entry.remoteTracks = computed.liveTracks;
    entry.lastEmittedVideoMuted = computed.videoMuted;
    entry.lastEmittedAudioMuted = computed.audioMuted;

    const stream = new MediaStream(entry.remoteTracks);
    this.callbacks.onRemoteStream(entry.remotePeerId, stream);
    this.callbacks.onRemoteMediaState?.(entry.remotePeerId, {
      hasVideo: computed.hasVideo,
      videoMuted: computed.videoMuted,
      videoEnded: entry.hadVideoTrack && !computed.hasVideo,
      hasAudio: computed.hasAudio,
      audioMuted: computed.audioMuted,
      audioEnded: entry.hadAudioTrack && !computed.hasAudio,
    });
  }

  private syncRemoteMediaIfChanged(entry: PeerMeshEntry): void {
    if (entry.remoteTracks.length === 0) return;
    const computed = this.computeRemoteMediaState(entry.remoteTracks);
    if (
      computed.liveTracks.length !== entry.remoteTracks.length ||
      computed.videoMuted !== entry.lastEmittedVideoMuted ||
      computed.audioMuted !== entry.lastEmittedAudioMuted
    ) {
      this.emitRemoteMedia(entry);
    }
  }

  private handleIceOrConnectionState(entry: PeerMeshEntry): void {
    const iceState = entry.pc.iceConnectionState;
    const connState = entry.pc.connectionState;

    if (iceState === 'connected' || iceState === 'completed' || connState === 'connected') {
      this.clearIceRestartTimer(entry);
      return;
    }

    if (iceState === 'failed' || connState === 'failed') {
      this.clearIceRestartTimer(entry);
      const policyBefore = this.iceTransportPolicy;
      this.callbacks.onConnectivityFailed?.(entry.remotePeerId);
      if (this.iceTransportPolicy === policyBefore) {
        void this.restartIce(entry.remotePeerId);
      }
      return;
    }

    if (
      (iceState === 'disconnected' || connState === 'disconnected') &&
      entry.iceRestartTimer === null
    ) {
      entry.iceRestartTimer = window.setTimeout(() => {
        entry.iceRestartTimer = null;
        if (this.peers.has(entry.remotePeerId)) {
          void this.restartIce(entry.remotePeerId);
        }
      }, 1800);
    }
  }

  private clearIceRestartTimer(entry: PeerMeshEntry): void {
    if (entry.iceRestartTimer !== null) {
      window.clearTimeout(entry.iceRestartTimer);
      entry.iceRestartTimer = null;
    }
  }

  private enqueueSignalingTask(entry: PeerMeshEntry, task: () => Promise<void>): Promise<void> {
    const next = entry.signalingChain.then(task);
    entry.signalingChain = next.catch(() => undefined);
    return next;
  }

  private async flushPendingIceCandidates(entry: PeerMeshEntry): Promise<void> {
    if (entry.pendingIceCandidates.length === 0 || !entry.pc.remoteDescription) {
      return;
    }
    const queued = entry.pendingIceCandidates.splice(0, entry.pendingIceCandidates.length);
    for (const candidate of queued) {
      try {
        await entry.pc.addIceCandidate({
          candidate: candidate.candidate,
          sdpMid: candidate.sdpMid ?? null,
          sdpMLineIndex: candidate.sdpMLineIndex ?? null,
        });
      } catch {
        // Ignore stale candidates from rolled-back offers
      }
    }
  }

  private async handleNegotiationNeeded(entry: PeerMeshEntry): Promise<void> {
    if (entry.awaitingInitialOffer || entry.pc.signalingState !== 'stable') {
      return;
    }
    try {
      entry.makingOffer = true;
      await entry.pc.setLocalDescription();
      if (entry.pc.localDescription?.type === 'offer' && entry.pc.localDescription.sdp) {
        this.callbacks.onOffer(entry.remotePeerId, entry.pc.localDescription.sdp);
      }
    } finally {
      entry.makingOffer = false;
    }
  }

  private bindDataChannel(entry: PeerMeshEntry, dc: RTCDataChannel): void {
    entry.dataChannel = dc;
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => {
      this.notifyDataChannelCount();
    };
    dc.onclose = () => {
      entry.pendingFile = null;
      this.notifyDataChannelCount();
    };
    dc.onmessage = (event: MessageEvent<unknown>) => {
      if (typeof event.data === 'string') {
        this.handleDataChannelText(entry, event.data);
        return;
      }
      if (event.data instanceof ArrayBuffer) {
        this.handleDataChannelBinary(entry, event.data);
      }
    };
  }

  private handleDataChannelText(entry: PeerMeshEntry, raw: string): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      // Ignore malformed non-JSON DataChannel frames
      return;
    }

    if (parsed['kind'] === 'file') {
      this.handleFileMeta(entry, parsed);
      return;
    }

    const chat = parsed as Partial<DataChannelChatPayload>;
    if (
      typeof chat.id === 'string' &&
      typeof chat.senderPeerId === 'string' &&
      typeof chat.senderName === 'string' &&
      typeof chat.text === 'string' &&
      typeof chat.sentAt === 'string'
    ) {
      this.callbacks.onDataChannelMessage({
        id: chat.id,
        senderPeerId: chat.senderPeerId,
        senderName: chat.senderName,
        text: chat.text,
        sentAt: chat.sentAt,
      });
    }
  }

  private handleFileMeta(entry: PeerMeshEntry, parsed: Record<string, unknown>): void {
    const fileSize = parsed['fileSize'];
    if (
      typeof parsed['id'] !== 'string' ||
      typeof parsed['senderPeerId'] !== 'string' ||
      typeof parsed['senderName'] !== 'string' ||
      typeof parsed['fileName'] !== 'string' ||
      typeof parsed['fileType'] !== 'string' ||
      typeof fileSize !== 'number' ||
      !Number.isInteger(fileSize) ||
      fileSize < 0 ||
      fileSize > MAX_FILE_SHARE_BYTES ||
      typeof parsed['sentAt'] !== 'string'
    ) {
      entry.pendingFile = null;
      return;
    }
    entry.pendingFile = {
      id: parsed['id'],
      senderPeerId: parsed['senderPeerId'],
      senderName: parsed['senderName'],
      fileName: parsed['fileName'],
      fileType: parsed['fileType'],
      fileSize,
      sentAt: parsed['sentAt'],
      received: 0,
      chunks: [],
    };
    if (fileSize === 0) {
      this.flushPendingFile(entry);
    }
  }

  private handleDataChannelBinary(entry: PeerMeshEntry, data: ArrayBuffer): void {
    const pending = entry.pendingFile;
    if (!pending) return;
    pending.chunks.push(new Uint8Array(data));
    pending.received += data.byteLength;
    if (pending.received > pending.fileSize + FILE_CHUNK_BYTES) {
      // Corrupt oversized transfer; drop it.
      entry.pendingFile = null;
      return;
    }
    if (pending.received >= pending.fileSize) {
      this.flushPendingFile(entry);
    }
  }

  private flushPendingFile(entry: PeerMeshEntry): void {
    const pending = entry.pendingFile;
    if (!pending || !this.callbacks.onDataChannelFile) {
      entry.pendingFile = null;
      return;
    }
    const meta: Omit<DataChannelFilePayload, 'kind'> = {
      id: pending.id,
      senderPeerId: pending.senderPeerId,
      senderName: pending.senderName,
      fileName: pending.fileName,
      fileType: pending.fileType,
      fileSize: pending.fileSize,
      sentAt: pending.sentAt,
    };
    const bytes = new Uint8Array(pending.fileSize);
    let offset = 0;
    for (const chunk of pending.chunks) {
      bytes.set(chunk.subarray(0, bytes.length - offset), offset);
      offset += chunk.length;
      if (offset >= bytes.length) break;
    }
    entry.pendingFile = null;
    this.callbacks.onDataChannelFile({
      kind: 'file',
      ...meta,
      blob: new Blob([bytes], { type: meta.fileType || 'application/octet-stream' }),
    });
  }

  private notifyDataChannelCount(): void {
    let openCount = 0;
    for (const entry of this.peers.values()) {
      if (entry.dataChannel?.readyState === 'open') {
        openCount += 1;
      }
    }
    this.callbacks.onDataChannelStateChange(openCount);
  }

  private async pollStats(): Promise<void> {
    const snapshots: Record<string, PeerQualitySnapshot> = {};
    const connectedLossValues: number[] = [];
    const connectedRttValues: number[] = [];
    const videoSenders: RTCRtpSender[] = [];

    await Promise.all(
      [...this.peers.entries()].map(async ([peerId, entry]) => {
        const connectionState = entry.pc.connectionState;
        const iceConnectionState = entry.pc.iceConnectionState;
        if (entry.videoSender) {
          videoSenders.push(entry.videoSender);
        }
        if (connectionState !== 'connected') {
          snapshots[peerId] = {
            tier:
              connectionState === 'failed' || connectionState === 'disconnected'
                ? 'poor'
                : 'connecting',
            rttMs: null,
            packetLossPct: null,
            jitterMs: null,
            bitrateKbps: null,
            audioLevel: null,
            resolution: null,
            targetBitrateKbps: null,
            connectionState,
            iceConnectionState,
            candidateType: null,
          };
          return;
        }

        this.syncRemoteMediaIfChanged(entry);

        try {
          const stats = await entry.pc.getStats();
          const statsAccum: {
            rttMs: number | null;
            nominatedLocalCandidateId: string | null;
            jitterMs: number | null;
            audioLevel: number | null;
            resolution: string | null;
          } = {
            rttMs: null,
            nominatedLocalCandidateId: null,
            jitterMs: null,
            audioLevel: null,
            resolution: null,
          };
          const localCandidates = new Map<string, CandidateType>();
          let packetsLost = 0;
          let packetsReceived = 0;
          let totalBytes = 0;

          stats.forEach((report: Record<string, unknown>) => {
            if (report['type'] === 'local-candidate' && typeof report['id'] === 'string') {
              const rawCandidateType = report['candidateType'];
              const candidateType: CandidateType =
                rawCandidateType === 'host' ||
                rawCandidateType === 'srflx' ||
                rawCandidateType === 'prflx' ||
                rawCandidateType === 'relay'
                  ? rawCandidateType
                  : 'unknown';
              localCandidates.set(report['id'], candidateType);
            }
            if (
              report['type'] === 'candidate-pair' &&
              (report['nominated'] === true ||
                (report['state'] === 'succeeded' && statsAccum.nominatedLocalCandidateId === null))
            ) {
              if (typeof report['currentRoundTripTime'] === 'number') {
                statsAccum.rttMs = Math.round(report['currentRoundTripTime'] * 1000);
              }
              if (typeof report['localCandidateId'] === 'string') {
                statsAccum.nominatedLocalCandidateId = report['localCandidateId'];
              }
            }
            if (report['type'] === 'inbound-rtp') {
              if (typeof report['audioLevel'] === 'number') {
                statsAccum.audioLevel =
                  statsAccum.audioLevel === null
                    ? report['audioLevel']
                    : Math.max(statsAccum.audioLevel, report['audioLevel']);
              }
              if (typeof report['packetsLost'] === 'number') {
                packetsLost += report['packetsLost'];
              }
              if (typeof report['packetsReceived'] === 'number') {
                packetsReceived += report['packetsReceived'];
              }
              if (typeof report['bytesReceived'] === 'number') {
                totalBytes += report['bytesReceived'];
              }
              if (typeof report['jitter'] === 'number') {
                const candidateJitter = Math.round(report['jitter'] * 10000) / 10;
                statsAccum.jitterMs =
                  statsAccum.jitterMs === null
                    ? candidateJitter
                    : Math.max(statsAccum.jitterMs, candidateJitter);
              }
              if (
                typeof report['frameWidth'] === 'number' &&
                typeof report['frameHeight'] === 'number' &&
                report['frameWidth'] > 0 &&
                report['frameHeight'] > 0
              ) {
                statsAccum.resolution = `${String(report['frameWidth'])}x${String(report['frameHeight'])}`;
              }
            }
            if (report['type'] === 'outbound-rtp' && typeof report['bytesSent'] === 'number') {
              totalBytes += report['bytesSent'];
            }
          });

          const nowMs = Date.now();
          let bitrateKbps: number | null = null;
          if (entry.lastStatsSample && totalBytes >= entry.lastStatsSample.totalBytes) {
            const elapsedMs = nowMs - entry.lastStatsSample.timestampMs;
            if (elapsedMs > 200) {
              bitrateKbps = Math.round(
                ((totalBytes - entry.lastStatsSample.totalBytes) * 8) / elapsedMs,
              );
            }
          }
          entry.lastStatsSample = { timestampMs: nowMs, totalBytes };

          const totalPackets = packetsLost + packetsReceived;
          const packetLossPct =
            totalPackets > 0 ? Math.round((packetsLost / totalPackets) * 1000) / 10 : 0;
          const candidateType =
            statsAccum.nominatedLocalCandidateId !== null
              ? (localCandidates.get(statsAccum.nominatedLocalCandidateId) ?? 'unknown')
              : null;

          connectedLossValues.push(packetLossPct);
          if (statsAccum.rttMs !== null) {
            connectedRttValues.push(statsAccum.rttMs);
          }

          snapshots[peerId] = {
            tier: scoreConnectionQuality(statsAccum.rttMs, packetLossPct),
            rttMs: statsAccum.rttMs,
            packetLossPct,
            jitterMs: statsAccum.jitterMs,
            bitrateKbps,
            audioLevel: statsAccum.audioLevel,
            resolution: statsAccum.resolution,
            targetBitrateKbps: null,
            connectionState,
            iceConnectionState,
            candidateType,
          };
        } catch {
          snapshots[peerId] = {
            tier: 'good',
            rttMs: null,
            packetLossPct: null,
            jitterMs: null,
            bitrateKbps: null,
            audioLevel: null,
            resolution: null,
            targetBitrateKbps: null,
            connectionState,
            iceConnectionState,
            candidateType: null,
          };
        }
      }),
    );

    if (videoSenders.length > 0 && connectedLossValues.length > 0) {
      const decision = this.bitrateController.evaluate({
        totalPeers: 1 + this.peers.size,
        maxPacketLossPct: Math.max(...connectedLossValues),
        maxRttMs: connectedRttValues.length > 0 ? Math.max(...connectedRttValues) : null,
      });
      await this.bitrateController.applyToSenders(videoSenders, decision.targetBitrateBps);
      const targetKbps = Math.round(decision.targetBitrateBps / 1000);
      for (const snap of Object.values(snapshots)) {
        if (snap.connectionState === 'connected') {
          snap.targetBitrateKbps = targetKbps;
        }
      }
    }

    this.callbacks.onQualityUpdate(snapshots);
  }
}

export function scoreConnectionQuality(rttMs: number | null, packetLossPct: number): QualityTier {
  if (packetLossPct >= 5 || (rttMs !== null && rttMs >= 300)) {
    return 'poor';
  }
  if (packetLossPct >= 2 || (rttMs !== null && rttMs >= 160)) {
    return 'fair';
  }
  if (rttMs !== null && rttMs <= 80 && packetLossPct < 0.5) {
    return 'excellent';
  }
  return 'good';
}
