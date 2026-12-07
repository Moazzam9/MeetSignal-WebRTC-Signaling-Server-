export type RoomStatus = 'OPEN' | 'CLOSED';

export type RoomRole = 'HOST' | 'MODERATOR' | 'PARTICIPANT';

export type AssignableRoomRole = 'MODERATOR' | 'PARTICIPANT';

export type RoomPermission = 'EVERYONE' | 'STAFF';

export interface RoomPermissions {
  chat: RoomPermission;
  screenShare: RoomPermission;
}

export interface RoomSummary {
  id: string;
  slug: string;
  title: string;
  status: RoomStatus;
  requiresPasscode: boolean;
  waitingRoomEnabled: boolean;
  role: RoomRole;
  hostId: string;
  hostDisplayName: string;
  isSeeded: boolean;
  createdAt: string;
  closedAt: string | null;
  expiresAt: string | null;
}

export interface RoomJoinInfo {
  id: string;
  slug: string;
  title: string;
  status: RoomStatus;
  requiresPasscode: boolean;
  waitingRoomEnabled: boolean;
  hostDisplayName: string;
  callerRole: RoomRole;
  authMode: 'user' | 'guest_invite';
  createdAt: string;
  expiresAt: string | null;
}

export interface RoomJoinResponse {
  roomId: string;
  slug: string;
  title: string;
  role: RoomRole;
  participantName: string;
  guest: boolean;
  joinedAt: string;
}

export interface RoomInviteResponse {
  inviteToken: string;
  invitePath: string;
  expiresAt: string;
}
