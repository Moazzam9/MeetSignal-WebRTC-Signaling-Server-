export interface UserSummary {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface AuthTokenResponse {
  accessToken: string;
  expiresInSeconds: number;
  user: UserSummary;
}
