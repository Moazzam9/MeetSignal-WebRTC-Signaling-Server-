import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test, type ConsoleMessage, type Page } from '@playwright/test';

const screenshotDir = process.env['MEETSIGNAL_SCREENSHOT_DIR']
  ? path.resolve(process.env['MEETSIGNAL_SCREENSHOT_DIR'])
  : path.resolve('test-results/screenshots');

interface ViewportTarget {
  name: string;
  width: number;
  height: number;
}

const VIEWPORTS: ViewportTarget[] = [
  { name: '375px', width: 375, height: 812 },
  { name: '768px', width: 768, height: 1024 },
  { name: '1024px', width: 1024, height: 768 },
  { name: '1440px', width: 1440, height: 900 },
];

function trackErrors(
  page: Page,
  bucket: string[],
  label: string,
  shouldIgnore?: () => boolean,
): void {
  page.on('console', (msg: ConsoleMessage) => {
    if (msg.type() === 'error' && !shouldIgnore?.()) {
      bucket.push(`[${label} console.error] ${msg.text()}`);
    }
  });
  page.on('pageerror', (err: Error) => {
    bucket.push(`[${label} pageerror] ${err.message}`);
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && !shouldIgnore?.()) {
      bucket.push(`[${label} HTTP ${String(res.status())}] ${res.url()}`);
    }
  });
}

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    dims.scrollWidth,
    `${label} horizontal overflow: scrollWidth=${String(dims.scrollWidth)} innerWidth=${String(dims.innerWidth)}`,
  ).toBeLessThanOrEqual(dims.innerWidth);
}

async function cleanupTestUser(email: string): Promise<void> {
  const apiEnvPath = path.resolve('../api/.env');
  if (!fs.existsSync(apiEnvPath)) {
    return;
  }

  const lines = fs.readFileSync(apiEnvPath, 'utf8').split(/\r?\n/);
  let dbUrl = '';
  for (const line of lines) {
    if (line.startsWith('DATABASE_URL=')) {
      dbUrl = line.slice('DATABASE_URL='.length).replace(/^["']|["']$/g, '');
      break;
    }
  }
  if (!dbUrl) return;

  const require = createRequire(import.meta.url);
  const { PrismaClient } = require('@prisma/client') as {
    PrismaClient: new (opts: { datasources: { db: { url: string } } }) => {
      user: { deleteMany: (args: { where: { email: string } }) => Promise<unknown> };
      $disconnect: () => Promise<void>;
    };
  };
  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  try {
    await prisma.user.deleteMany({ where: { email } });
  } finally {
    await prisma.$disconnect();
  }
}

test.describe('MeetSignal Stage 4 Two-Browser WebRTC Call E2E', () => {
  const hostEmail = `e2e-host-${String(Date.now())}@meetsignal.local`;

  test.afterAll(async () => {
    await cleanupTestUser(hostEmail);
  });

  test('completes real two-profile audio/video WebRTC call, DataChannel chat, screen share, kick, leave, and responsive audit with zero console errors', async ({
    browser,
  }) => {
    fs.mkdirSync(screenshotDir, { recursive: true });
    const errors: string[] = [];

    const hostContext = await browser.newContext({
      permissions: ['camera', 'microphone', 'clipboard-read', 'clipboard-write'],
      viewport: { width: 1440, height: 900 },
    });
    const guestContext = await browser.newContext({
      permissions: ['camera', 'microphone'],
      viewport: { width: 1440, height: 900 },
    });

    const hostPage = await hostContext.newPage();
    const guestPage = await guestContext.newPage();
    trackErrors(hostPage, errors, 'Host');
    trackErrors(guestPage, errors, 'Guest');

    try {
      // 1. Host opens app, tests light/dark toggle, registers account
      await hostPage.goto('/');
      await expect(
        hostPage.getByRole('heading', { name: /Low-latency video rooms/i }),
      ).toBeVisible();

      // Capture lobby in light mode at 1440px, then switch back to dark mode
      await hostPage.getByRole('button', { name: /Switch to light mode/i }).click();
      await assertNoHorizontalOverflow(hostPage, 'Lobby light 1440px');
      await hostPage.screenshot({
        path: path.join(screenshotDir, 'lobby-light-1440px.png'),
        fullPage: false,
      });
      await hostPage.getByRole('button', { name: /Switch to dark mode/i }).click();

      await hostPage.getByRole('link', { name: 'Create Account' }).first().click();
      await hostPage.getByLabel('Display Name').fill('Host Alice');
      await hostPage.getByLabel('Email Address').fill(hostEmail);
      await hostPage.getByLabel('Password', { exact: true }).fill('StrongPass123!');
      await hostPage.getByRole('button', { name: 'Create Account' }).click();

      await expect(hostPage.getByRole('heading', { name: 'Create a New Room' })).toBeVisible();

      // 2. Host creates room and verifies Device Check preview media
      await hostPage.getByLabel('Room Title').fill('Stage 4 WebRTC Call');
      await hostPage.getByRole('button', { name: /Create & Enter Room/i }).click();

      await expect(
        hostPage.getByRole('heading', { name: 'Camera & Microphone Check' }),
      ).toBeVisible();
      await expect
        .poll(async () =>
          hostPage.evaluate(() => {
            const v = document.querySelector('video');
            return v ? v.readyState >= 2 && v.videoWidth > 0 : false;
          }),
        )
        .toBe(true);

      await hostPage.getByRole('button', { name: 'Join Meeting' }).click();
      await expect(hostPage.getByText('1 / 4 Peers')).toBeVisible();

      // 3. Host mints guest invite URL via API button & copies it
      const invitePromise = hostPage.waitForResponse(
        (res) => res.url().includes('/invites') && res.status() === 201,
      );
      await hostPage.getByRole('button', { name: /Copy Guest Invite/i }).click();
      const inviteRes = await invitePromise;
      const inviteData = (await inviteRes.json()) as { invitePath: string };
      expect(inviteData.invitePath).toContain('?invite=');

      // 4. Guest profile opens invite link, verifies device check, and joins room
      await guestPage.goto(inviteData.invitePath);
      await expect(guestPage.getByRole('heading', { name: 'Stage 4 WebRTC Call' })).toBeVisible();
      await guestPage.getByLabel('Your Display Name').fill('Guest Bob');
      await expect
        .poll(async () =>
          guestPage.evaluate(() => {
            const v = document.querySelector('video');
            return v ? v.readyState >= 2 && v.videoWidth > 0 : false;
          }),
        )
        .toBe(true);
      await guestPage.getByRole('button', { name: 'Join Meeting' }).click();

      // 5. Verify bidirectional WebRTC audio/video flow between both profiles
      await expect(hostPage.getByText('2 / 4 Peers')).toBeVisible();
      await expect(guestPage.getByText('2 / 4 Peers')).toBeVisible();

      await expect
        .poll(async () =>
          hostPage.evaluate(() => {
            const tile = document.querySelector<HTMLVideoElement>(
              '[data-testid^="video-tile-"]:not([data-testid="video-tile-local"]) video',
            );
            return tile ? tile.readyState >= 2 && tile.videoWidth > 0 : false;
          }),
        )
        .toBe(true);

      await expect
        .poll(async () =>
          guestPage.evaluate(() => {
            const tile = document.querySelector<HTMLVideoElement>(
              '[data-testid^="video-tile-"]:not([data-testid="video-tile-local"]) video',
            );
            return tile ? tile.readyState >= 2 && tile.videoWidth > 0 : false;
          }),
        )
        .toBe(true);

      // 6. Verify mute state propagates to remote UI
      await hostPage.getByRole('button', { name: 'Mute microphone' }).click();
      await expect(guestPage.getByLabel('Host Alice microphone muted')).toBeVisible();
      await hostPage.getByRole('button', { name: 'Unmute microphone' }).click();
      await expect(guestPage.getByLabel('Host Alice microphone muted')).toHaveCount(0);

      // 7. Verify P2P DataChannel chat works in both directions
      await hostPage.getByRole('button', { name: 'Toggle chat panel' }).click();
      await guestPage.getByRole('button', { name: 'Toggle chat panel' }).click();

      await expect(hostPage.getByText('1 P2P open')).toBeVisible();
      await expect(guestPage.getByText('1 P2P open')).toBeVisible();

      await hostPage.getByPlaceholder('Send a P2P message...').fill('Hello over P2P DataChannel!');
      await hostPage.getByRole('button', { name: 'Send chat message' }).click();
      await expect(guestPage.getByText('Hello over P2P DataChannel!')).toBeVisible();

      await guestPage.getByPlaceholder('Send a P2P message...').fill('Loud and clear, Alice!');
      await guestPage.getByRole('button', { name: 'Send chat message' }).click();
      await expect(hostPage.getByText('Loud and clear, Alice!')).toBeVisible();

      // Close side panels before responsive layout verification & screenshots
      await hostPage.getByRole('button', { name: 'Close side panel' }).click();
      await guestPage.getByRole('button', { name: 'Close side panel' }).click();

      // 8. Verify screen share toggles on and off
      await hostPage.getByRole('button', { name: 'Share screen' }).click();
      await expect(hostPage.getByText('Sharing')).toBeVisible();
      await hostPage.getByRole('button', { name: 'Stop screen share' }).click();
      await expect(hostPage.getByText('Sharing')).toHaveCount(0);

      // 8b. Verify Call Diagnostics & Media Devices side panels render live data
      await hostPage.getByRole('button', { name: 'Toggle diagnostics panel' }).click();
      await expect(hostPage.getByText('Call Diagnostics')).toBeVisible();
      await expect(hostPage.locator('[data-testid^="diagnostics-peer-"]').first()).toBeVisible();
      await expect(hostPage.getByRole('button', { name: 'Download JSON Snapshot' })).toBeVisible();

      await hostPage.getByRole('button', { name: 'Toggle device settings panel' }).click();
      await expect(hostPage.getByText('Media Devices')).toBeVisible();
      await expect(hostPage.getByLabel('Microphone', { exact: true })).toBeVisible();
      await expect(hostPage.getByLabel('Camera', { exact: true })).toBeVisible();
      await hostPage.getByRole('button', { name: 'Close side panel' }).click();

      // 9. Verify responsive layout and capture screenshots at 375px, 768px, 1024px, 1440px
      await expect(hostPage.getByText('Camera off / connection issue')).toHaveCount(0);
      for (const vp of VIEWPORTS) {
        await hostPage.setViewportSize({ width: vp.width, height: vp.height });
        await hostPage.waitForTimeout(200);
        await assertNoHorizontalOverflow(hostPage, `In-call ${vp.name}`);
        await hostPage.screenshot({
          path: path.join(screenshotDir, `incall-${vp.name}.png`),
          fullPage: false,
        });
      }

      // Restore desktop size for kick & leave checks
      await hostPage.setViewportSize({ width: 1440, height: 900 });

      // 10. Host kicks Guest Bob and both UIs update cleanly
      await hostPage.getByRole('button', { name: 'Toggle participants panel' }).click();
      await hostPage.getByRole('button', { name: 'Kick Guest Bob' }).click();

      await expect(guestPage.getByRole('heading', { name: 'Removed from Meeting' })).toBeVisible();
      await expect(hostPage.getByText('1 / 4 Peers')).toBeVisible();

      // 11. Host leaves cleanly
      await hostPage.getByRole('button', { name: 'Leave' }).click();
      await expect(
        hostPage.getByRole('heading', { name: /You left Stage 4 WebRTC Call/i }),
      ).toBeVisible();

      expect(errors, `Browser console/page errors detected:\n${errors.join('\n')}`).toEqual([]);
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });

  test('recovers signaling, room membership, candidate-type badge, remote track teardown, and audio/video flow after going offline mid-call', async ({
    browser,
  }) => {
    fs.mkdirSync(screenshotDir, { recursive: true });
    const errors: string[] = [];
    let offlineWindow = false;
    const reconnectHostEmail = `e2e-reconnect-${String(Date.now())}@meetsignal.local`;

    const hostContext = await browser.newContext({
      permissions: ['camera', 'microphone', 'clipboard-read', 'clipboard-write'],
      viewport: { width: 1440, height: 900 },
    });
    const guestContext = await browser.newContext({
      permissions: ['camera', 'microphone'],
      viewport: { width: 1440, height: 900 },
    });

    const hostPage = await hostContext.newPage();
    const guestPage = await guestContext.newPage();
    trackErrors(hostPage, errors, 'ReconnectHost', () => offlineWindow);
    trackErrors(guestPage, errors, 'ReconnectGuest', () => offlineWindow);

    try {
      await hostPage.goto('/register');
      await hostPage.getByLabel('Display Name').fill('Host Alice');
      await hostPage.getByLabel('Email Address').fill(reconnectHostEmail);
      await hostPage.getByLabel('Password', { exact: true }).fill('StrongPass123!');
      await hostPage.getByRole('button', { name: 'Create Account' }).click();
      await expect(hostPage.getByRole('heading', { name: 'Create a New Room' })).toBeVisible();

      await hostPage.getByLabel('Room Title').fill('Stage 5D Reconnect Room');
      await hostPage.getByRole('button', { name: /Create & Enter Room/i }).click();
      await expect
        .poll(async () =>
          hostPage.evaluate(() => {
            const v = document.querySelector('video');
            return v ? v.readyState >= 2 && v.videoWidth > 0 : false;
          }),
        )
        .toBe(true);
      await hostPage.getByRole('button', { name: 'Join Meeting' }).click();
      await expect(hostPage.getByText('1 / 4 Peers')).toBeVisible();

      const invitePromise = hostPage.waitForResponse(
        (res) => res.url().includes('/invites') && res.status() === 201,
      );
      await hostPage.getByRole('button', { name: /Copy Guest Invite/i }).click();
      const inviteRes = await invitePromise;
      const inviteData = (await inviteRes.json()) as { invitePath: string };

      await guestPage.goto(inviteData.invitePath);
      await guestPage.getByLabel('Your Display Name').fill('Guest Reconnect Bob');
      await expect
        .poll(async () =>
          guestPage.evaluate(() => {
            const v = document.querySelector('video');
            return v ? v.readyState >= 2 && v.videoWidth > 0 : false;
          }),
        )
        .toBe(true);
      await guestPage.getByRole('button', { name: 'Join Meeting' }).click();

      await expect(hostPage.getByText('2 / 4 Peers')).toBeVisible();
      await expect(guestPage.getByText('2 / 4 Peers')).toBeVisible();

      // Verify candidate-type badge renders next to quality badge and remote video unmuted cleanly
      const hostCandidateBadge = hostPage.locator('[data-testid^="candidate-type-"]').first();
      await expect(hostCandidateBadge).toBeVisible();
      await expect(hostCandidateBadge).toHaveText(/^(host|srflx|prflx|relay)$/i);
      await expect(hostPage.getByText('Camera off / connection issue')).toHaveCount(0);
      await hostPage.screenshot({
        path: path.join(screenshotDir, 'candidate-type-badge.png'),
        fullPage: false,
      });

      // Take guest browser context offline for several seconds mid-call
      offlineWindow = true;
      await guestContext.setOffline(true);
      await expect(guestPage.getByText(/Reconnecting to signaling server/i)).toBeVisible();
      await guestPage.waitForTimeout(3500);

      // Restore guest network and wait for signaling + ICE restart recovery
      await guestContext.setOffline(false);
      await expect(guestPage.getByText(/Reconnecting to signaling server/i)).toHaveCount(0);
      await guestPage.waitForTimeout(500);
      offlineWindow = false;

      await expect(hostPage.getByText('2 / 4 Peers')).toBeVisible();
      await expect(guestPage.getByText('2 / 4 Peers')).toBeVisible();

      // Assert remote audio/video flow actively resumes after ICE restart on both peers
      const verifyRemoteMediaFlowing = async (page: Page) => {
        const beforeFrames = await page.evaluate(() => {
          const tile = document.querySelector<HTMLVideoElement>(
            '[data-testid^="video-tile-"]:not([data-testid="video-tile-local"]) video',
          );
          if (!tile) return null;
          const stream = tile.srcObject as MediaStream | null;
          const liveAudio = stream?.getAudioTracks().some((t) => t.readyState === 'live') ?? false;
          const liveVideo = stream?.getVideoTracks().some((t) => t.readyState === 'live') ?? false;
          const frames =
            typeof tile.getVideoPlaybackQuality === 'function'
              ? tile.getVideoPlaybackQuality().totalVideoFrames
              : Math.round(tile.currentTime * 30);
          return {
            ready: tile.readyState >= 2 && tile.videoWidth > 0 && liveAudio && liveVideo,
            frames,
          };
        });
        expect(beforeFrames?.ready).toBe(true);

        await expect
          .poll(async () =>
            page.evaluate((initial) => {
              const tile = document.querySelector<HTMLVideoElement>(
                '[data-testid^="video-tile-"]:not([data-testid="video-tile-local"]) video',
              );
              if (!tile || tile.readyState < 2 || tile.videoWidth === 0) return false;
              const frames =
                typeof tile.getVideoPlaybackQuality === 'function'
                  ? tile.getVideoPlaybackQuality().totalVideoFrames
                  : Math.round(tile.currentTime * 30);
              return frames > initial;
            }, beforeFrames?.frames ?? 0),
          )
          .toBe(true);
      };

      await verifyRemoteMediaFlowing(hostPage);
      await verifyRemoteMediaFlowing(guestPage);

      // Verify signaling mute & DataChannel chat continue working after recovery
      await guestPage.getByRole('button', { name: 'Mute microphone' }).click();
      await expect(hostPage.getByLabel('Guest Reconnect Bob microphone muted')).toBeVisible();

      await hostPage.getByRole('button', { name: 'Toggle chat panel' }).click();
      await guestPage.getByRole('button', { name: 'Toggle chat panel' }).click();
      await expect(guestPage.getByText('1 P2P open')).toBeVisible();
      await guestPage.getByPlaceholder('Send a P2P message...').fill('Recovered after offline!');
      await guestPage.getByRole('button', { name: 'Send chat message' }).click();
      await expect(hostPage.getByText('Recovered after offline!')).toBeVisible();
      await guestPage.getByRole('button', { name: 'Close side panel' }).click();
      await hostPage.getByRole('button', { name: 'Close side panel' }).click();

      // Verify remote track teardown UI fallback without WS mute-state
      await guestPage.evaluate(() => {
        const tile = document.querySelector<HTMLVideoElement>(
          '[data-testid^="video-tile-"]:not([data-testid="video-tile-local"]) video',
        );
        const stream = tile?.srcObject as MediaStream | null;
        const vt = stream?.getVideoTracks()[0];
        if (stream && vt) {
          stream.removeTrack(vt);
        }
      });
      await expect(guestPage.getByText('Camera off / connection issue')).toBeVisible();
      await guestPage.screenshot({
        path: path.join(screenshotDir, 'track-teardown-fallback.png'),
        fullPage: false,
      });

      expect(errors, `Browser console/page errors detected:\n${errors.join('\n')}`).toEqual([]);
    } finally {
      await hostContext.close();
      await guestContext.close();
      await cleanupTestUser(reconnectHostEmail);
    }
  });
});
