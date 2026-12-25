import { expect, test } from '@playwright/test';

test.use({
  viewport: { width: 408, height: 733 }, isMobile: true, hasTouch: true, serviceWorkers: 'block',
  userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36',
});

test('pair once on the serving address and manage just this browser', async ({ page }) => {
  const base = process.env.COMPANION_URL || 'http://127.0.0.1:4173';
  const origins = new Set<string>();
  const pairings: object[] = [];
  const sessionAuth: string[] = [];
  let revoked = false;
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = (url, options) => String(url).endsWith('/api/v1/events')
      ? Promise.resolve(new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } }))
      : original(url, options);
  });
  await page.route('**/api/**', route => {
    const req = route.request();
    const url = new URL(req.url());
    origins.add(url.origin);
    const json = (value: unknown) => route.fulfill({ json: value });
    switch (url.pathname) {
      case '/api/v1/pair':
        pairings.push(req.postDataJSON());
        return json({ deviceId: 'mine', token: 'test-only' });
      case '/api/v1/session':
        sessionAuth.push(req.headers().authorization);
        return json({ workspaceId: null, revision: 1 });
      case '/api/v1/workspaces': return json({ items: [{ id: 'w1', title: 'The Lighthouse' }] });
      case '/api/v1/preferences': return json({ interface: {
        fontFamily: 'sans', fontSize: 'medium', layout: 'bubbles',
        coloredDialogue: true, dialogueMarkers: ['quotes'], dialogueColor: '#d38100',
      } });
      case '/api/v1/devices': return json([
        { deviceId: 'mine', name: 'Android phone', createdAt: '2026-12-25T18:00:00Z' },
        { deviceId: 'other', name: 'Living room tablet', lastUsedAt: '2026-12-24T10:00:00Z' },
        { deviceId: 'old', name: 'Old browser', revokedAt: '2026-12-23T10:00:00Z' },
      ]);
      case '/api/v1/devices/mine/rotate': return json({ deviceId: 'mine', token: 'replaced' });
      case '/api/v1/devices/mine':
        revoked = req.method() === 'DELETE' && req.headers().authorization === 'Bearer replaced';
        return json({ success: revoked });
      default: return json({});
    }
  });

  await page.goto(base + '/settings');
  const code = page.getByLabel('Pairing code');
  await expect(code).toBeVisible();
  await expect(page.locator('input,select')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Pair and connect' })).toBeInViewport({ ratio: 1 });
  if (process.env.COMPANION_SCREENSHOT) await page.screenshot({ path: 'test-results/pairing.png' });
  await page.getByRole('button', { name: 'Edit device name' }).click();
  await expect(page.getByLabel('Device name', { exact: true })).toHaveValue('Android phone');
  await page.getByRole('button', { name: 'Done editing device name' }).click();
  await code.fill('abcd ef12-3456');
  await code.press('Enter');
  await expect(page.getByText('The Lighthouse')).toBeVisible();
  expect(pairings).toEqual([{ code: 'ABCDEF123456', deviceName: 'Android phone' }]);
  await expect(page).toHaveURL(base + '/workspaces');
  await page.reload();
  await expect(page.getByText('The Lighthouse')).toBeVisible();
  await page.getByRole('button', { name: 'Connection' }).click();
  const panel = page.getByRole('dialog');
  await expect(panel.locator('input, select')).toHaveCount(0);
  await expect(panel).not.toContainText(new URL(base).hostname);
  await expect(panel.getByText('connected', { exact: true })).toBeVisible();
  await expect(panel.getByText('Android phone')).toBeVisible();
  await expect(panel.getByText('“Quotes”')).toHaveCSS('color', 'rgb(211, 129, 0)');
  await expect(panel.getByText('Other paired devices')).toBeInViewport({ ratio: 1 });
  if (process.env.COMPANION_SCREENSHOT) await page.screenshot({ path: 'test-results/settings.png' });
  await panel.getByText('Other paired devices').click();
  await expect(panel.getByText('Living room tablet')).toBeVisible();
  await expect(panel).not.toContainText('Old browser');
  await panel.getByText('Rotate key').click();
  await panel.getByText('Replace key').click();
  await expect(panel.getByText('Access key replaced.')).toBeVisible();
  await panel.getByRole('button', { name: 'Close connection settings' }).click();
  await page.reload();
  await expect(page.getByText('The Lighthouse')).toBeVisible();
  await expect.poll(() => sessionAuth.at(-1)).toBe('Bearer replaced');
  await page.setViewportSize({ width: 320, height: 540 });
  await page.getByRole('button', { name: 'Connection' }).click();
  await panel.getByText('Disconnect', { exact: true }).click();
  await panel.getByText('Cancel').click();
  expect(revoked).toBe(false);
  await panel.getByText('Disconnect', { exact: true }).click();
  expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await panel.getByText('Disconnect browser').click();
  await expect(code).toBeVisible();
  expect(revoked).toBe(true);
  await page.reload();
  await expect(code).toBeVisible();
  expect([...origins]).toEqual([base]);
});
