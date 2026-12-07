export type DemoAccountRole = 'host' | 'moderator' | 'guest';

export interface DemoAccountSummary {
  role: DemoAccountRole;
  label: string;
  email: string;
  displayName: string;
  password: string;
}

export interface DemoConfigResponse {
  demoMode: boolean;
  accounts: DemoAccountSummary[];
}
