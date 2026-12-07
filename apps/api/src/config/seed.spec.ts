import { DEMO_ACCOUNTS, DEMO_SEED_ROOMS } from './demo';
import { assertSeedableInThisEnvironment, seedDatabase } from './seed';
import { createInMemoryPrisma } from '../test/in-memory-prisma';

describe('seedDatabase (idempotent demo seed)', () => {
  const envBackup = { ...process.env };

  beforeEach(() => {
    process.env['DEMO_HOST_PASSWORD'] = 'Demo-Host-2026';
    process.env['DEMO_MODERATOR_PASSWORD'] = 'Demo-Mod-2026';
    process.env['DEMO_GUEST_PASSWORD'] = 'Demo-Guest-2026';
  });

  afterEach(() => {
    process.env = { ...envBackup };
  });

  it('creates demo users, seeded rooms, and metadata on first run', async () => {
    const prisma = createInMemoryPrisma();
    const result = await seedDatabase(prisma);

    expect(result.metadataCount).toBe(2);
    expect(result.demoUserCount).toBe(DEMO_ACCOUNTS.length);
    expect(result.seededRoomCount).toBe(DEMO_SEED_ROOMS.length);

    const users = await prisma.user.findMany();
    expect(users).toHaveLength(DEMO_ACCOUNTS.length);
    for (const account of DEMO_ACCOUNTS) {
      const user = users.find((u) => u.email === account.email);
      expect(user).toBeDefined();
      expect(user?.isDemo).toBe(true);
      expect(user?.displayName).toBe(account.displayName);
    }

    const rooms = await prisma.room.findMany();
    expect(rooms).toHaveLength(DEMO_SEED_ROOMS.length);
    for (const room of DEMO_SEED_ROOMS) {
      const seeded = rooms.find((r) => r.slug === room.slug);
      expect(seeded).toBeDefined();
      expect(seeded?.isSeeded).toBe(true);
      expect(seeded?.status).toBe('OPEN');
    }
  });

  it('is idempotent: running twice produces identical counts with no duplicates', async () => {
    const prisma = createInMemoryPrisma();

    const first = await seedDatabase(prisma);
    const usersAfterFirst = await prisma.user.findMany();
    const roomsAfterFirst = await prisma.room.findMany();

    const second = await seedDatabase(prisma);
    const usersAfterSecond = await prisma.user.findMany();
    const roomsAfterSecond = await prisma.room.findMany();

    expect(second.metadataCount).toBe(first.metadataCount);
    expect(second.demoUserCount).toBe(first.demoUserCount);
    expect(second.seededRoomCount).toBe(first.seededRoomCount);

    expect(usersAfterSecond).toHaveLength(usersAfterFirst.length);
    expect(roomsAfterSecond).toHaveLength(roomsAfterFirst.length);

    // No duplicate emails or slugs
    const emails = usersAfterSecond.map((u) => u.email);
    expect(new Set(emails).size).toBe(emails.length);
    const slugs = roomsAfterSecond.map((r) => r.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('seeds a HOST room member for each seeded room owned by the demo host', async () => {
    const prisma = createInMemoryPrisma();
    await seedDatabase(prisma);

    const host = await prisma.user.findUnique({ where: { email: 'demo-host@meetsignal.dev' } });
    expect(host).toBeDefined();
    if (!host) throw new Error('Demo host not found');

    for (const room of DEMO_SEED_ROOMS) {
      const seeded = await prisma.room.findUnique({ where: { slug: room.slug } });
      expect(seeded).toBeDefined();
      if (!seeded) throw new Error(`Seeded room ${room.slug} not found`);
      const membership = await prisma.roomMember.findUnique({
        where: { roomId_userId: { roomId: seeded.id, userId: host.id } },
      });
      expect(membership?.role).toBe('HOST');
    }
  });
});

describe('assertSeedableInThisEnvironment', () => {
  it('allows seeding outside production even with default passwords', () => {
    expect(() => {
      assertSeedableInThisEnvironment({
        NODE_ENV: 'development',
        DEMO_HOST_PASSWORD: 'Demo-Host-2026',
      });
    }).not.toThrow();
  });

  it('refuses to seed production with default demo passwords', () => {
    expect(() => {
      assertSeedableInThisEnvironment({
        NODE_ENV: 'production',
        DEMO_HOST_PASSWORD: 'Demo-Host-2026',
        DEMO_MODERATOR_PASSWORD: 'Demo-Mod-2026',
        DEMO_GUEST_PASSWORD: 'Demo-Guest-2026',
      });
    }).toThrow(/Refusing to seed demo credentials in production/);
  });

  it('allows seeding production when all demo passwords are non-default', () => {
    expect(() => {
      assertSeedableInThisEnvironment({
        NODE_ENV: 'production',
        DEMO_HOST_PASSWORD: 'Strong-Host-Secret-2026!',
        DEMO_MODERATOR_PASSWORD: 'Strong-Mod-Secret-2026!',
        DEMO_GUEST_PASSWORD: 'Strong-Guest-Secret-2026!',
      });
    }).not.toThrow();
  });
});
