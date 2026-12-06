import type { ClientWebRtcTelemetryPayload, IceServersResponse } from '@meetsignal/shared';
import { apiRequest } from './api-client';

export function fetchIceServers(auth: {
  accessToken?: string;
  inviteToken?: string;
}): Promise<IceServersResponse> {
  const query = auth.inviteToken ? `?invite=${encodeURIComponent(auth.inviteToken)}` : '';
  return apiRequest<IceServersResponse>(`/rtc/ice-servers${query}`, {
    method: 'GET',
    ...(auth.accessToken ? { accessToken: auth.accessToken } : {}),
  });
}

export function reportWebRtcTelemetry(
  auth: { accessToken?: string; inviteToken?: string },
  payload: ClientWebRtcTelemetryPayload,
): Promise<{ ok: boolean }> {
  const query = auth.inviteToken ? `?invite=${encodeURIComponent(auth.inviteToken)}` : '';
  return apiRequest<{ ok: boolean }>(`/rtc/telemetry${query}`, {
    method: 'POST',
    body: JSON.stringify(payload),
    ...(auth.accessToken ? { accessToken: auth.accessToken } : {}),
  });
}
