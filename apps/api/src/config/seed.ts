import { hashSecret } from '../common/password.util';
import type { PrismaClient } from '@prisma/client';
import { DEMO_ACCOUNTS, DEMO_SEED_ROOMS } from './demo';

export interface SeedResult {
  metadataCount: number;
  demoUserCount: number;
  seededRoomCount: number;
}

const SEED_METADATA = [
  { key: 'platform_name', value: 'MeetSignal' },
  { key: 'foundation_stage', value: 'stage-6' },
];

/**
 * Refuses to seed production with the local-only demo defaults so that a real
 * deployment never ships login-able demo accounts with published passwords.
 */
export function assertSeedableInThisEnvironment(env: NodeJS.ProcessEnv): void {
  if (env['NODE_ENV'] !== 'production') {
    return;
  }
  const unsafe = DEMO_ACCOUNTS.filter((account) => {
    const value = env[account.passwordEnvKey];
    return !value || value === account.defaultPassword;
  });
  if (unsafe.length > 0) {
    throw new Error(
      `Refusing to seed demo credentials in production: set ${unsafe
        .map((account) => account.passwordEnvKey)
        .join(', ')} to non-default secrets first.`,
    );
  }
}

function resolveDemoPassword(
  env: NodeJS.ProcessEnv,
  envKey: string,
  defaultPassword: string,
): string {
  const fromEnv = env[envKey];
  return fromEnv && fromEnv.length > 0 ? fromEnv : defaultPassword;
}

/**
 * Idempotent seed: creates the system metadata rows, the demo accounts, and the
 * protected sample rooms. Runs with upserts only, so it is safe to execute
 * repeatedly without creating duplicates or throwing on existing rows.
 */
export async function seedDatabase(prisma: PrismaClient): Promise<SeedResult> {
  for (const entry of SEED_METADATA) {
    await prisma.systemMetadata.upsert({
      where: { key: entry.key },
      update: { value: entry.value },
      create: { key: entry.key, value: entry.value },
    });
  }

  const demoUsers = new Map<string, string>();
  for (const account of DEMO_ACCOUNTS) {
    const password = resolveDemoPassword(
      process.env,
      account.passwordEnvKey,
      account.defaultPassword,
    );
    const passwordHash = await hashSecret(password);
    const user = await prisma.user.upsert({
      where: { email: account.email },
      update: { displayName: account.displayName, passwordHash, isDemo: true },
      create: {
        email: account.email,
        displayName: account.displayName,
        passwordHash,
        isDemo: true,
      },
    });
    demoUsers.set(account.role, user.id);
  }

  const hostId = demoUsers.get('host');
  if (!hostId) {
    throw new Error('Demo host account was not provisioned');
  }

  for (const room of DEMO_SEED_ROOMS) {
    const passcodeHash = room.passcode ? await hashSecret(room.passcode) : null;
    const seeded = await prisma.room.upsert({
      where: { slug: room.slug },
      update: {
        title: room.title,
        hostId,
        waitingRoomEnabled: room.waitingRoomEnabled,
        passcodeHash,
        isSeeded: true,
        status: 'OPEN',
        closedAt: null,
        expiresAt: null,
      },
      create: {
        slug: room.slug,
        title: room.title,
        hostId,
        waitingRoomEnabled: room.waitingRoomEnabled,
        passcodeHash,
        isSeeded: true,
      },
    });

    await prisma.roomMember.upsert({
      where: { roomId_userId: { roomId: seeded.id, userId: hostId } },
      update: { role: 'HOST' },
      create: { roomId: seeded.id, userId: hostId, role: 'HOST' },
    });
  }

  const [demoUserCount, seededRoomCount] = await Promise.all([
    prisma.user.count({ where: { isDemo: true } }),
    prisma.room.count({ where: { isSeeded: true } }),
  ]);

  return { metadataCount: SEED_METADATA.length, demoUserCount, seededRoomCount };
}
