import type { AssignableRoomRole, RoomPermission, RoomPermissions, RoomRole } from './rooms.js';

export const SIGNALING_PROTOCOL_VERSION = 1 as const;
export const MAX_ROOM_PARTICIPANTS = 4 as const;
export const ROOM_CHAT_HISTORY_LIMIT = 50 as const;

export type PeerSessionState = 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'waiting';

export type AdmissionStatus = 'admitted' | 'waiting';

export type SignalingEventName =
  | 'join'
  | 'offer'
  | 'answer'
  | 'ice-candidate'
  | 'leave'
  | 'peer-joined'
  | 'peer-left'
  | 'chat'
  | 'chat-history'
  | 'mute-state'
  | 'kick'
  | 'lock'
  | 'room-closed'
  | 'admit'
  | 'deny'
  | 'admit-all'
  | 'waiting-updated'
  | 'admitted'
  | 'denied'
  | 'set-waiting-room'
  | 'set-role'
  | 'role-changed'
  | 'mute-request'
  | 'mute-response'
  | 'set-permissions'
  | 'permissions-changed'
  | 'screen-share'
  | 'raise-hand'
  | 'error';

export type SignalingErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'INVALID_PAYLOAD'
  | 'UNSUPPORTED_VERSION'
  | 'NOT_IN_ROOM'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_CLOSED'
  | 'ROOM_LOCKED'
  | 'ROOM_FULL'
  | 'INVALID_PASSCODE'
  | 'INVALID_TARGET'
  | 'RATE_LIMITED'
  | 'DUPLICATE_SESSION'
  | 'KICKED'
  | 'WAITING_DENIED'
  | 'INVITE_EXHAUSTED';

export interface PeerInfo {
  peerId: string;
  displayName: string;
  role: RoomRole;
  guest: boolean;
  audioMuted: boolean;
  videoMuted: boolean;
  state: PeerSessionState;
}

export interface JoinEventPayload {
  v: 1;
  roomSlug: string;
  passcode?: string;
}

export interface ChatHistoryMessage {
  id: string;
  senderPeerId: string;
  senderName: string;
  text: string;
  sentAt: string;
}

export interface JoinAckPayload {
  ok: boolean;
  v: 1;
  roomSlug?: string;
  self?: PeerInfo;
  peers?: PeerInfo[];
  locked?: boolean;
  resumed?: boolean;
  admission?: AdmissionStatus;
  waitingRoomEnabled?: boolean;
  waitingPeers?: PeerInfo[];
  chatHistory?: ChatHistoryMessage[];
  permissions?: RoomPermissions;
  error?: {
    code: SignalingErrorCode;
    message: string;
  };
}

export interface SdpDescription {
  type: 'offer' | 'answer';
  sdp: string;
}

export interface OfferEventPayload {
  v: 1;
  roomSlug: string;
  targetPeerId: string;
  fromPeerId?: string;
  sdp: {
    type: 'offer';
    sdp: string;
  };
}

export interface AnswerEventPayload {
  v: 1;
  roomSlug: string;
  targetPeerId: string;
  fromPeerId?: string;
  sdp: {
    type: 'answer';
    sdp: string;
  };
}

export interface IceCandidateInitPayload {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export interface IceCandidateEventPayload {
  v: 1;
  roomSlug: string;
  targetPeerId: string;
  fromPeerId?: string;
  candidate: IceCandidateInitPayload;
}

export interface LeaveEventPayload {
  v: 1;
  roomSlug: string;
}

export interface PeerJoinedEventPayload {
  v: 1;
  roomSlug: string;
  peer: PeerInfo;
}

export type PeerLeaveReason = 'left' | 'kicked' | 'timeout' | 'room-closed' | 'superseded';

export interface PeerLeftEventPayload {
  v: 1;
  roomSlug: string;
  peerId: string;
  reason: PeerLeaveReason;
}

export interface ChatEventPayload {
  v: 1;
  id?: string;
  roomSlug: string;
  message: string;
  fromPeerId?: string;
  displayName?: string;
  sentAt?: string;
}

export interface ChatHistoryEventPayload {
  v: 1;
  roomSlug: string;
}

export interface ChatHistoryAckPayload {
  ok: boolean;
  v: 1;
  messages?: ChatHistoryMessage[];
  error?: {
    code: SignalingErrorCode;
    message: string;
  };
}

export interface MuteStateEventPayload {
  v: 1;
  roomSlug: string;
  audioMuted: boolean;
  videoMuted: boolean;
  peerId?: string;
}

export interface KickEventPayload {
  v: 1;
  roomSlug: string;
  targetPeerId: string;
  reason?: string;
  byPeerId?: string;
}

export interface LockEventPayload {
  v: 1;
  roomSlug: string;
  locked: boolean;
  byPeerId?: string;
}

export interface RoomClosedEventPayload {
  v: 1;
  roomSlug: string;
  reason: 'room-closed';
  closedAt: string;
}

export interface AdmitEventPayload {
  v: 1;
  roomSlug: string;
  targetPeerId: string;
}

export interface DenyEventPayload {
  v: 1;
  roomSlug: string;
  targetPeerId: string;
  reason?: string;
}

export interface AdmitAllEventPayload {
  v: 1;
  roomSlug: string;
}

export interface SetWaitingRoomEventPayload {
  v: 1;
  roomSlug: string;
  enabled: boolean;
}

export interface WaitingUpdatedEventPayload {
  v: 1;
  roomSlug: string;
  waitingPeers: PeerInfo[];
  waitingRoomEnabled: boolean;
}

export interface AdmittedEventPayload {
  v: 1;
  roomSlug: string;
  self: PeerInfo;
  peers: PeerInfo[];
  locked: boolean;
  chatHistory: ChatHistoryMessage[];
  permissions: RoomPermissions;
}

export interface DeniedEventPayload {
  v: 1;
  roomSlug: string;
  reason?: string;
}

export interface SetRoleEventPayload {
  v: 1;
  roomSlug: string;
  targetPeerId: string;
  role: AssignableRoomRole;
}

export interface RoleChangedEventPayload {
  v: 1;
  roomSlug: string;
  peerId: string;
  role: RoomRole;
  byPeerId: string;
}

export interface SignalingErrorEventPayload {
  v: 1;
  code: SignalingErrorCode;
  message: string;
  event?: SignalingEventName;
}

export interface MuteRequestEventPayload {
  v: 1;
  roomSlug: string;
  targetPeerId: string;
  byPeerId: string;
  byName: string;
}

export interface MuteResponseEventPayload {
  v: 1;
  roomSlug: string;
  targetPeerId: string;
  accepted: boolean;
}

export interface SetPermissionsEventPayload {
  v: 1;
  roomSlug: string;
  chat: RoomPermission;
  screenShare: RoomPermission;
}

export interface PermissionsChangedEventPayload {
  v: 1;
  roomSlug: string;
  chat: RoomPermission;
  screenShare: RoomPermission;
  byPeerId: string;
}

export interface ScreenShareEventPayload {
  v: 1;
  roomSlug: string;
  peerId: string;
  sharing: boolean;
}

export interface RaiseHandEventPayload {
  v: 1;
  roomSlug: string;
  raised: boolean;
}

export interface RaiseHandUpdatePayload {
  v: 1;
  roomSlug: string;
  peerId: string;
  raised: boolean;
}
