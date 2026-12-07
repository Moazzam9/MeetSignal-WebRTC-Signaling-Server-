import type { DemoAccountRole } from '@meetsignal/shared';

/**
 * Local-only demo credentials. These defaults exist so `npm run seed` and the
 * in-app demo card work out of the box on a developer machine. They MUST be
 * overridden through environment variables in any shared or production
 * environment; `validateEnv` refuses to boot production with these values.
 */
export const DEMO_DEFAULT_PASSWORDS: Record<DemoAccountRole, string> = {
  host: 'Demo-Host-2026',
  moderator: 'Demo-Mod-2026',
  guest: 'Demo-Guest-2026',
};

export type DemoPasswordEnvKey =
  | 'DEMO_HOST_PASSWORD'
  | 'DEMO_MODERATOR_PASSWORD'
  | 'DEMO_GUEST_PASSWORD';

export interface DemoAccountDefinition {
  role: DemoAccountRole;
  label: string;
  email: string;
  displayName: string;
  passwordEnvKey: DemoPasswordEnvKey;
  defaultPassword: string;
}

export const DEMO_ACCOUNTS: DemoAccountDefinition[] = [
  {
    role: 'host',
    label: 'Demo host',
    email: 'demo-host@meetsignal.dev',
    displayName: 'Demo Host',
    passwordEnvKey: 'DEMO_HOST_PASSWORD',
    defaultPassword: DEMO_DEFAULT_PASSWORDS.host,
  },
  {
    role: 'moderator',
    label: 'Demo moderator',
    email: 'demo-moderator@meetsignal.dev',
    displayName: 'Demo Moderator',
    passwordEnvKey: 'DEMO_MODERATOR_PASSWORD',
    defaultPassword: DEMO_DEFAULT_PASSWORDS.moderator,
  },
  {
    role: 'guest',
    label: 'Demo guest',
    email: 'demo-guest@meetsignal.dev',
    displayName: 'Demo Guest',
    passwordEnvKey: 'DEMO_GUEST_PASSWORD',
    defaultPassword: DEMO_DEFAULT_PASSWORDS.guest,
  },
];

export interface DemoSeedRoomDefinition {
  slug: string;
  title: string;
  waitingRoomEnabled: boolean;
  passcode: string | null;
}

/** Stable sample rooms created by the seed script; they are protected in-app. */
export const DEMO_SEED_ROOMS: DemoSeedRoomDefinition[] = [
  {
    slug: 'demo-open-room',
    title: 'Demo: Open Room',
    waitingRoomEnabled: false,
    passcode: null,
  },
  {
    slug: 'demo-waiting-room',
    title: 'Demo: Waiting Room',
    waitingRoomEnabled: true,
    passcode: null,
  },
  {
    slug: 'demo-passcode-room',
    title: 'Demo: Passcode Protected',
    waitingRoomEnabled: false,
    passcode: 'demo1234',
  },
];
