import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 408, height: 733 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });

async function openLibrary(page: Page) {
  const base = process.env.COMPANION_URL || 'http://127.0.0.1:4173';
  const titles = ['The Distance to Scotland', 'Dune Part Three — The Guild Arrival', 'In the Margin',
    'Mind The Step', 'The Matter of Lavender Brown', 'Hogwarts Year 6', 'In the Margin — Revisions',
    'A Certain Kind of Weather', 'Notes on a Winter Garden', 'A very long title '.repeat(10)];
  const items = Array.from({ length: 35 }, (_, i) => ({
    id: 'w' + i, title: titles[i] || 'Story ' + i, experienceMode: i === 3 ? 'standard' : 'roleplay',
    messageCount: [141, 102, 17, 8, 250, 317][i] ?? i,
    updatedAt: Date.now() - ([180000, 3600000, 86400000][i] ?? i * 86400000),
    isPinned: i === 2, cover: i === 4 || i === 30 ? { mediaId: 'cover:w' + i } : null,
    roleplayScene: !i ? { locationName: 'Hermione’s Assigned Room on Level Twenty-Three', backgroundMediaId: 'background:w0:room' } : null,
  }));
  const media: string[] = [];
  const selections: object[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('kallamo.companion.connection', JSON.stringify({
      host: location.hostname, port: Number(location.port), protocol: 'http', token: 'test-only',
    }));
    const original = window.fetch;
    window.fetch = (url, options) => String(url).endsWith('/api/v1/events')
      ? Promise.resolve(new Response(new ReadableStream({ start(controller) {
          window.addEventListener('server-session', event => {
            const frame = { type: 'session.changed', data: (event as CustomEvent).detail };
            controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n'));
          });
        } }), { headers: { 'Content-Type': 'text/event-stream' } }))
      : original(url, options);
  });
  await page.route('**/api/**', async route => {
    const req = route.request();
    const path = decodeURIComponent(new URL(req.url()).pathname);
    const json = (value: unknown) => route.fulfill({ json: value });
    if (path.endsWith('/session')) {
      if (req.method() === 'POST') {
        selections.push(req.postDataJSON());
        const session = { ...req.postDataJSON(), revision: 2 };
        await page.evaluate(detail => window.dispatchEvent(new CustomEvent('server-session', { detail })), session);
        return json(session);
      }
      return json({ workspaceId: 'w0', area: 'roleplay', thread: 'roleplay', revision: 1 });
    }
    if (path.includes('/media/url/')) {
      media.push(path);
      if (path.endsWith('cover:w30')) return json({ url: '/icons/icon-192.png' });
      return route.fulfill({ status: 404, json: {} });
    }
    if (path.endsWith('/workspaces')) return json({ items });
    if (path.endsWith('/preferences')) return json({ interface: { fontSize: 'medium' } });
    if (path.endsWith('/capabilities')) return json({ apiVersion: 'v1' });
    return json({ items: [] });
  });
  await page.goto(base + '/workspaces');
  await expect(page.getByText(titles[0], { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return { media, selections };
}

test('compact library, pins, recent and name sorting, search and opening Standard chat', async ({ page }) => {
  const { media, selections } = await openLibrary(page);
  const search = page.getByRole('textbox', { name: 'Search workspaces' });
  const cards = page.getByRole('button').filter({ hasText: /messages/ });
  await expect(cards.nth(0)).toContainText('Continue');
  await expect(cards.nth(1)).toContainText('In the Margin');
  await expect(cards.nth(2)).toContainText('Dune Part Three');
  await expect(page.getByText('The Distance to Scotland')).toHaveCount(1);
  await expect.poll(() => media.some(url => url.endsWith('cover:w4'))).toBe(true);
  expect(media.some(url => url.endsWith('cover:w30'))).toBe(false);
  await expect(page.getByText('Hogwarts Year 6')).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('A Certain Kind of Weather')).toBeInViewport({ ratio: 1 });
  if (process.env.COMPANION_SCREENSHOT) await page.screenshot({ path: 'test-results/workspaces.png' });
  await page.getByRole('button', { name: 'Name', exact: true }).click();
  await expect(cards.nth(0)).toContainText('In the Margin');
  await expect(cards.nth(1)).toContainText('A Certain Kind');
  await expect(page.getByText('Continue')).toHaveCount(0);
  await search.fill('assigned room');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('The Distance to Scotland');
  await search.fill('w30');
  await expect(cards).toHaveCount(1);
  await expect(cards.locator('img')).toBeVisible();
  await search.fill('no such workspace');
  await page.getByText('Show all workspaces').click();
  await expect(search).toHaveValue('');
  await page.getByRole('button', { name: 'Recent' }).click();
  await page.setViewportSize({ width: 320, height: 568 });
  if (process.env.COMPANION_SCREENSHOT) await page.screenshot({ path: 'test-results/workspaces-small.png' });
  await search.fill('margin');
  await page.setViewportSize({ width: 320, height: 267 });
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toBeInViewport({ ratio: 1 });
  expect(await cards.first().evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(74);
  expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Clear search' }).click();
  await search.fill('mind');
  await cards.first().click();
  await expect(page).toHaveURL(/workspaces\/w3\/chat$/);
  expect(selections[0]).toMatchObject({ workspaceId: 'w3', area: 'chat', thread: 'chat' });
});

test('Continue opens the Roleplay thread and the workspace list survives tab resume', async ({ page }) => {
  const { selections } = await openLibrary(page);
  const refresh = page.waitForResponse(response => response.url().endsWith('/api/v1/workspaces'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await refresh;
  await page.getByRole('button', { name: /Continue/ }).click();
  await expect(page).toHaveURL(/workspaces\/w0\/roleplay$/);
  expect(selections[0]).toMatchObject({ workspaceId: 'w0', area: 'roleplay', thread: 'roleplay' });
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Workspaces' })).toBeVisible();
});
