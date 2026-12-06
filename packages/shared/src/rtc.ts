export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface IceServersResponse {
  iceServers: IceServerConfig[];
  ttlSeconds: number;
  expiresAt: string;
  turnConfigured: boolean;
}

export type ClientWebRtcErrorKind =
  'ice_failed' | 'offer_failed' | 'answer_failed' | 'ice_candidate_failed' | 'media_device_error';

export interface ClientWebRtcTelemetryPayload {
  kind: ClientWebRtcErrorKind;
  roomSlug?: string;
  code?: string;
  peerConnectionState?: string;
  iceConnectionState?: string;
}
