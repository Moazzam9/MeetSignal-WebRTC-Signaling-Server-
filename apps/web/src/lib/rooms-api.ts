import type {
  AuditLogEntry,
  MeetingHistoryEntry,
  RoomInviteResponse,
  RoomJoinInfo,
  RoomJoinResponse,
  RoomSummary,
} from '@meetsignal/shared';
import { apiRequest } from './api-client';

export function createRoom(
  accessToken: string,
  input: { title: string; passcode?: string; waitingRoomEnabled?: boolean },
): Promise<RoomSummary> {
  return apiRequest<RoomSummary>('/rooms', {
    method: 'POST',
    accessToken,
    body: input,
  });
}

export function listMyRooms(accessToken: string): Promise<RoomSummary[]> {
  return apiRequest<RoomSummary[]>('/rooms', {
    method: 'GET',
    accessToken,
  });
}

export function getRoomJoinInfo(
  slug: string,
  auth: { accessToken?: string | null; inviteToken?: string | null },
): Promise<RoomJoinInfo> {
  const query = auth.inviteToken ? `?invite=${encodeURIComponent(auth.inviteToken)}` : '';
  return apiRequest<RoomJoinInfo>(`/rooms/${encodeURIComponent(slug)}${query}`, {
    method: 'GET',
    accessToken: auth.accessToken ?? null,
  });
}

export function joinRoomRest(
  slug: string,
  auth: { accessToken?: string | null },
  input: { passcode?: string; inviteToken?: string; guestName?: string },
): Promise<RoomJoinResponse> {
  return apiRequest<RoomJoinResponse>(`/rooms/${encodeURIComponent(slug)}/join`, {
    method: 'POST',
    accessToken: auth.accessToken ?? null,
    body: input,
  });
}

export function createRoomInvite(
  accessToken: string,
  slug: string,
  expiresInSeconds = 3600,
): Promise<RoomInviteResponse> {
  return apiRequest<RoomInviteResponse>(`/rooms/${encodeURIComponent(slug)}/invites`, {
    method: 'POST',
    accessToken,
    body: { expiresInSeconds },
  });
}

export function closeRoom(accessToken: string, slug: string): Promise<RoomSummary> {
  return apiRequest<RoomSummary>(`/rooms/${encodeURIComponent(slug)}/close`, {
    method: 'POST',
    accessToken,
  });
}

export function listMeetingHistory(accessToken: string): Promise<MeetingHistoryEntry[]> {
  return apiRequest<MeetingHistoryEntry[]>('/rooms/history', {
    method: 'GET',
    accessToken,
  });
}

export function getAuditLogs(accessToken: string, slug: string): Promise<AuditLogEntry[]> {
  return apiRequest<AuditLogEntry[]>(`/rooms/${encodeURIComponent(slug)}/audit-logs`, {
    method: 'GET',
    accessToken,
  });
}
