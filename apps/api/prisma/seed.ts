import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  const entries = [
    { key: 'platform_name', value: 'MeetSignal' },
    { key: 'foundation_stage', value: 'stage-1' },
  ];

  for (const entry of entries) {
    await prisma.systemMetadata.upsert({
      where: { key: entry.key },
      update: { value: entry.value },
      create: { key: entry.key, value: entry.value },
    });
  }

  console.info(`Seeded ${String(entries.length)} system_metadata entries.`);
}

main()
  .catch((error: unknown) => {
    console.error('Failed to seed database:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
