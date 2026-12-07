import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { assertSeedableInThisEnvironment, seedDatabase } from '../src/config/seed';

/**
 * Loads the API `.env` (the seed runs with cwd = apps/api) so DATABASE_URL and the
 * demo password overrides resolve exactly like the API does at boot. Values already
 * present in process.env always win over the file.
 */
function loadSeedEnvironment(): void {
  if (typeof process.loadEnvFile !== 'function') {
    return;
  }
  for (const file of ['.env', path.resolve('apps/api/.env')]) {
    try {
      process.loadEnvFile(file);
    } catch {
      // Missing file is fine; environment may be provided by the shell/CI instead.
    }
  }
}

async function main(): Promise<void> {
  loadSeedEnvironment();
  assertSeedableInThisEnvironment(process.env);

  const prisma = new PrismaClient();
  try {
    const result = await seedDatabase(prisma);
    console.info(
      `Seed complete: ${String(result.metadataCount)} system_metadata entries, ` +
        `${String(result.demoUserCount)} demo users, ${String(result.seededRoomCount)} seeded rooms.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error('Failed to seed database:', error);
  process.exitCode = 1;
});
