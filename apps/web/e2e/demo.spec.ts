import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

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

async function setViewport(page: Page, vp: ViewportTarget): Promise<void> {
  await page.setViewportSize({ width: vp.width, height: vp.height });
}

test.describe('MeetSignal Stage 6 Demo Mode & Solo Preview', () => {
  test('shows demo banner and credentials card, signs in demo host and demo guest with one click', async ({
    browser,
  }) => {
    const hostContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const guestContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const hostPage = await hostContext.newPage();
    const guestPage = await guestContext.newPage();

    try {
      await hostPage.goto('/login');
      await expect(hostPage.getByTestId('demo-banner')).toBeVisible();
      await expect(hostPage.getByTestId('demo-credentials-card')).toBeVisible();
      await expect(hostPage.getByTestId('demo-two-tabs-note')).toBeVisible();
      await expect(hostPage.getByTestId('demo-preview-link')).toBeVisible();

      await hostPage.getByTestId('demo-signin-host').click();
      await expect(
        hostPage.getByRole('heading', { name: 'Create a New Room' }),
      ).toBeVisible();

      await guestPage.goto('/login');
      await guestPage.getByTestId('demo-signin-guest').click();
      await expect(
        guestPage.getByRole('heading', { name: 'Create a New Room' }),
      ).toBeVisible();
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });

  test('solo preview renders the in-call UI with working controls and no room or signaling', async ({
    page,
  }) => {
    await page.goto('/preview');
    await expect(page.getByText('Preview: no one else is in this room')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Solo preview' })).toBeVisible();

    const muteButton = page.getByRole('button', { name: 'Mute microphone' });
    await expect(muteButton).toBeVisible();
    await muteButton.click();
    await expect(page.getByRole('button', { name: 'Unmute microphone' })).toBeVisible();
    await page.getByRole('button', { name: 'Unmute microphone' }).click();

    await expect(page.getByRole('button', { name: 'Turn camera off' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Share screen' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Toggle device settings panel' })).toBeVisible();

    await page.getByRole('button', { name: 'Leave' }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test('captures login/demo card, lobby, and solo preview screenshots at all four viewports', async ({
    browser,
  }) => {
    fs.mkdirSync(screenshotDir, { recursive: true });

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    try {
      await page.goto('/login');
      await expect(page.getByTestId('demo-credentials-card')).toBeVisible();
      for (const vp of VIEWPORTS) {
        await setViewport(page, vp);
        await page.screenshot({
          path: path.join(screenshotDir, `login-demo-${vp.name}.png`),
          fullPage: true,
        });
      }

      await page.goto('/');
      await expect(
        page.getByRole('heading', { name: /Low-latency video rooms/i }),
      ).toBeVisible();
      for (const vp of VIEWPORTS) {
        await setViewport(page, vp);
        await page.screenshot({
          path: path.join(screenshotDir, `lobby-anon-${vp.name}.png`),
          fullPage: true,
        });
      }

      await page.goto('/preview');
      await expect(page.getByText('Preview: no one else is in this room')).toBeVisible();
      for (const vp of VIEWPORTS) {
        await setViewport(page, vp);
        await page.screenshot({
          path: path.join(screenshotDir, `preview-${vp.name}.png`),
          fullPage: false,
        });
      }
    } finally {
      await context.close();
    }
  });
});
