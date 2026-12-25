import { expect, test } from '@playwright/test';

test('pairs, chats, edits the scene, and recovers offline', async ({ page }) => {
  let deleted = false;
  await page.route('**/api/v1/**', async route => {
    const url = route.request().url();
    const pathname = new URL(url).pathname;
    if (url.endsWith('/capabilities')) return route.fulfill({ json: { areas: { roleplay: 'full', chat: 'full' } } });
    if (url.endsWith('/pair')) return route.fulfill({ json: { deviceId: 'd1', token: 'token-1' } });
    if (url.endsWith('/session') && route.request().method() === 'GET') return route.fulfill({ json: { workspaceId: 'w1', area: 'roleplay', thread: 'roleplay', revision: 1 } });
    if (url.endsWith('/workspaces')) return route.fulfill({ json: { items: [{ id: 'w1', title: 'The Lighthouse', experienceMode: 'roleplay' }], hasMore: false } });
    if (pathname.endsWith('/messages/m1/delete')) {
      deleted = true;
      return route.fulfill({ json: { success: true, revision: 2 } });
    }
    if (pathname.endsWith('/messages')) return route.fulfill({ json: { items: deleted ? [] : [{ id: 'm1', role: 'ai', content: 'Hello', aiName: 'Mara', alternatives: { activeIndex: 0, list: [] } }], hasMore: false, messageRevision: deleted ? 2 : 1 } });
    if (url.endsWith('/scene')) return route.fulfill({ json: { revision: 1, participantIds: [], nearbyIds: [], possibleObserverIds: [] } });
    if (url.endsWith('/status')) return route.fulfill({ json: { allModelCallsComplete: true, pendingReviewCount: 0 } });
    if (url.endsWith('/targets')) return route.fulfill({ json: [{ id: 'p1', name: 'Mara' }] });
    return route.fulfill({ json: { items: [], hasMore: false } });
  });
  await page.goto('/workspaces');
  await page.getByLabel(/pairing code/i).fill('ABCDE1234567');
  await page.getByRole('button', { name: /pair and connect/i }).click();
  await expect(page.getByRole('button', { name: /The Lighthouse/i })).toBeVisible();
  await page.getByRole('button', { name: /The Lighthouse/i }).click();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await page.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Drop from context' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Only this message' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Delete message' }).click();
  await expect(page.getByRole('dialog', { name: 'Delete message' })).toBeVisible();
  await page.getByLabel(/also delete attached files/i).check();
  await page.getByRole('button', { name: 'Delete message', exact: true }).click();
  await expect(page.locator('[data-message-id="m1"]')).toHaveCount(0);
  await page.getByRole('button', { name: /scene \/ changes/i }).click();
  await expect(page.getByRole('dialog', { name: /scene and changes/i })).toBeVisible();
  await page.getByRole('button', { name: /close scene/i }).focus();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.querySelector('[role="dialog"]')?.contains(document.activeElement))).toBe(true);
  await page.getByRole('button', { name: /close scene/i }).click();
  await expect(page.getByRole('button', { name: /scene \/ changes/i })).toBeFocused();
  await page.setViewportSize({ width: 640, height: 900 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await page.getByRole('button', { name: /scene \/ changes/i }).click();
  await expect(page.getByRole('button', { name: /close scene/i })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('button', { name: /close scene/i }).click();
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await page.context().setOffline(true);
  await page.getByRole('textbox', { name: 'Message' }).fill('Offline draft');
  await expect(page.getByRole('button', { name: /send message/i })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('Offline draft');
  await expect(page.locator('[role="status"]').filter({ hasText: /reconnecting|offline/i })).toBeVisible();
});
