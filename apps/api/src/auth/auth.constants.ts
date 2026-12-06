export const REFRESH_COOKIE_NAME = 'ms_refresh_token';
export const IS_PUBLIC_KEY = 'isPublic';
export const ALLOW_GUEST_INVITE_KEY = 'allowGuestInvite';

export interface AuthenticatedUser {
  id: string;
  email: string;
  displayName: string;
}

export interface AccessTokenPayload {
  sub: string;
  email: string;
  displayName: string;
}
