import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 408, height: 894 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });

async function loadChat(page: Page, sceneData = false) {
  const base = process.env.COMPANION_URL || 'http://127.0.0.1:4173';
  const workspace = { id: 'w1', title: 'The Last Train Home', experienceMode: 'roleplay' };
  const session = { workspaceId: 'w1', area: 'roleplay', thread: 'roleplay', revision: 1 };
  const sent: any[] = [];
  let scene = { revision: 1, locationId: 'l1', participantIds: ['a', 'b'], nearbyIds: [], possibleObserverIds: [] };
  let preferences: Record<string, unknown> = {
    fontFamily: 'sans', fontSize: 'medium', layout: 'bubbles', accentColor: '#FBCB2D',
    coloredDialogue: true, dialogueMarkers: ['quotes'], dialogueColor: '#d38100',
  };
  await page.addInitScript(() => {
    localStorage.setItem('kallamo.companion.connection', JSON.stringify({
      host: location.hostname, port: Number(location.port), protocol: 'http', token: 'test-only',
    }));
    // Hold SSE open, so the test can exercise the connected composer.
    const original = window.fetch;
    const streams = new Set<ReadableStreamDefaultController>();
    window.addEventListener('test-stream-count', () => {
      document.documentElement.dataset.streams = String(streams.size);
    });
    window.addEventListener('test-frame', event => {
      const frame = new TextEncoder().encode('data: ' + JSON.stringify((event as CustomEvent).detail) + '\n\n');
      streams.forEach(controller => controller.enqueue(frame));
    });
    window.addEventListener('test-preferences', () => {
      const frame = new TextEncoder().encode('event: preferences.changed\ndata: {"workspaceId":"__bridge__","data":{}}\n\n');
      streams.forEach(controller => controller.enqueue(frame));
    });
    window.fetch = (url, options) => String(url).endsWith('/api/v1/events')
      ? Promise.resolve(new Response(new ReadableStream({ start(controller) {
          streams.add(controller);
          controller.enqueue(new TextEncoder().encode('event: resync\ndata: {"epoch":"test","data":{"reason":"snapshot_required"}}\n\n'));
          options?.signal?.addEventListener('abort', () => streams.delete(controller));
        } }), { headers: { 'Content-Type': 'text/event-stream' } }))
      : original(url, options);
  });
  await page.route('**/api/**', route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (value: unknown) => route.fulfill({ json: value });
    if (path.endsWith('/session')) return json(session);
    if (path.endsWith('/preferences')) return json({ interface: preferences });
    if (sceneData) {
      if (path.endsWith('/scene')) {
        if (req.method() === 'PATCH') {
          scene = { ...scene, ...req.postDataJSON().patch, revision: scene.revision + 1 };
          return json({ scene });
        }
        return json(scene);
      }
      if (path.endsWith('/characters')) return json({ items: [
        { id: 'a', canonicalName: 'Hermione Granger' }, { id: 'b', canonicalName: 'Samantha Carter' },
        { id: 'c', canonicalName: 'Daniel Jackson', aliases: ['Danny'] },
      ] });
      if (path.endsWith('/locations')) return json({ items: [
        { id: 'l1', canonicalName: "Hermione’s Assigned Room on Level Twenty-Three" }, { id: 'l2', canonicalName: 'Briefing room' },
      ] });
      if (path.includes('/media/url/')) return route.fulfill({ status: 404, json: {} });
      if (path.endsWith('/status')) return json({ generation: 'complete', storyPass: 'stalled', scenePass: 'complete', attentionRequired: true, pendingReviewCount: 1 });
      if (path.endsWith('/turns')) return json({ items: [
        { key: '70', turnNumber: 70, changes: [] },
        { key: '69', turnNumber: 69, changes: [] },
        { key: '68', turnNumber: 68, changes: [] },
        { key: '67', turnNumber: 67, changes: [{ id: 'loc', kind: 'scene', status: 'applied', detail: { locationId: 'l2', participantIds: ['b'] } }] },
        { key: 'manual', manual: true, changes: [{ id: 'x', kind: 'inventory', status: 'applied' }, { id: 'y', kind: 'resource', status: 'applied' }] },
        { key: '66', turnNumber: 66, changes: [{ id: 'n', kind: 'narrative', status: 'pending', summary: 'A new arrival' }] },
        ...['condition', 'inventory', 'skill', 'entity', 'progress'].map((kind, i) => ({ key: String(65 - i), turnNumber: 65 - i, changes: [{ id: kind, kind, status: 'applied' }] })),
      ] });
    }
    if (path.endsWith('/workspaces')) return json({ items: [workspace] });
    if (path.endsWith('/w1')) return json(workspace);
    if (path.endsWith('/targets')) return json([{ id: 'a', name: 'Narrator · Long context writing profile' }]);
    if (path.endsWith('/messages')) {
      if (req.method() === 'POST') {
        sent.push(req.postDataJSON());
        return json({ messageId: 'sent' });
      }
      return json({ items: [
        { id: '1', role: 'user', content: 'Which way is the station?' },
        { id: '2', role: 'ai', aiName: 'Narrator', content: [
          '```js\nconst train = "Express";\n\nreturn train;\n```',
          '— Only a moment. — She paused. — Just one.',
          '«Listen.»',
          'The station clock struck midnight. Across the river, a single light moved through the dark.',
          '"Which way?"',
          '“Just across the **bridge**,” she said.',
          'He tucked the ticket into his coat. From somewhere beyond the warehouses came the low whistle of a train.',
          '“We should *run*.”',
        ].join('\n\n') },
      ] });
    }
    return json({ items: [] });
  });
  await page.goto(base + '/workspaces/w1/roleplay');
  await expect(page.getByText('Narrator', { exact: true })).toBeVisible();
  return { sent, change: async (next: Record<string, unknown>) => {
    preferences = next;
    await page.evaluate(() => window.dispatchEvent(new Event('test-preferences')));
  } };
}

test('chat stays usable above browser controls and a software keyboard', async ({ page }) => {
  const { sent } = await loadChat(page);
  const input = page.getByRole('textbox', { name: 'Message' });
  const send = page.getByRole('button', { name: 'Send message' });
  await expect(input).toBeVisible();
  async function resizeVisibleArea(height: number, top = 0) {
    await page.evaluate(({ height, top }) => {
      const viewport = window.visualViewport!;
      Object.defineProperties(viewport, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: top },
      });
      viewport.dispatchEvent(new Event('resize'));
      viewport.dispatchEvent(new Event('scroll'));
    }, { height, top });
    for (const control of [input, send]) {
      await expect.poll(() => control.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const viewport = window.visualViewport!;
        return rect.y >= viewport.offsetTop && rect.bottom <= viewport.offsetTop + viewport.height
          && rect.left >= 0 && rect.right <= viewport.width && rect.height >= 40;
      }), { timeout: 2000 }).toBe(true);
    }
  }
  await resizeVisibleArea(730);
  await expect(page.locator('pre .hljs-keyword').first()).toHaveText('const');
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => page.evaluate(() => document.fonts.check('16px "Inter Variable"'))).toBe(true);
  if (process.env.COMPANION_SCREENSHOT) await page.screenshot({ path: 'test-results/phone.png', clip: { x: 0, y: 0, width: 408, height: 730 } });
  await input.tap();
  await resizeVisibleArea(325, 24);
  await input.fill('We can still make the train.');
  await expect(input).toBeFocused();
  await expect(send).toBeEnabled();
  await send.tap();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ content: 'We can still make the train.', targetId: 'a', thread: 'roleplay' });
  await input.fill('A long draft. '.repeat(80));
  await resizeVisibleArea(275);
  await resizeVisibleArea(730);
  await expect(input).toHaveValue('A long draft. '.repeat(80));
  await page.setViewportSize({ width: 320, height: 568 });
  await resizeVisibleArea(242);
  await page.setViewportSize({ width: 740, height: 360 });
  await resizeVisibleArea(190);
  await page.setViewportSize({ width: 408, height: 894 });
  await resizeVisibleArea(730);
  await page.getByRole('button', { name: /workspace options/i }).tap();
  await expect(page.getByRole('group', { name: 'Experience mode' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Chat' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(input).toBeVisible();
});

test.describe('Android browser toolbar', () => {
  // At first paint Brave can report 797px even though its toolbar covers
  // the last 64px. No viewport event occurs before the first interaction.
  test.use({
    screen: { width: 408, height: 898 }, viewport: { width: 408, height: 797 },
    userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/155.0.0.0 Mobile Safari/537.36',
  });

  test('keeps the unfocused composer above Brave controls and recovers after keyboard dismissal', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'brave', { value: { isBrave: async () => true } });
      // Playwright's setViewportSize also shrinks screen.height. The phone's
      // physical display stays the same when the keyboard or toolbar moves.
      Object.defineProperty(window.screen, 'height', { configurable: true, value: 898 });
    });
    await loadChat(page);
    const input = page.getByRole('textbox', { name: 'Message' });
    const composer = page.locator('.ws-composer');
    const send = page.getByRole('button', { name: 'Send message' });
    const expectDocked = async (bottom: number) => {
      await expect.poll(() => composer.evaluate(el => el.getBoundingClientRect().bottom), { timeout: 2000 })
        .toBeLessThanOrEqual(bottom);
      await expect.poll(() => send.evaluate(el => el.getBoundingClientRect().bottom))
        .toBeGreaterThanOrEqual(bottom - 28);
    };
    await expect(input).not.toBeFocused();
    await expectDocked(733);
    if (process.env.COMPANION_SCREENSHOT) {
      await expect(page.locator('pre .hljs-keyword').first()).toHaveText('const');
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: 'test-results/brave-before-tap.png', clip: { x: 0, y: 0, width: 408, height: 733 } });
    }
    await input.tap();
    await page.setViewportSize({ width: 408, height: 330 });
    await input.fill('Still visible');
    await expectDocked(330);
    await page.setViewportSize({ width: 408, height: 797 });
    await expect(input).toBeFocused();
    await expectDocked(733);
    await input.blur();
    await expectDocked(733);
    // Once Brave subtracts its own toolbar, avoid a second gap.
    await page.setViewportSize({ width: 408, height: 733 });
    await expectDocked(733);
    await expect(input).toHaveValue('Still visible');
  });

  test('does not subtract a Brave toolbar in Chrome', async ({ page }) => {
    await loadChat(page);
    await expect.poll(() => page.locator('.ws-composer').evaluate(el => el.getBoundingClientRect().bottom))
      .toBeGreaterThan(775);
  });

  test('scene sidebar fits five meaningful entries, edits the cast and exposes every turn', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'brave', { value: { isBrave: async () => true } });
    });
    await loadChat(page, true);
    await page.getByRole('button', { name: 'Scene / Changes' }).tap();
    const panel = page.getByRole('dialog', { name: 'Scene and changes' });
    await expect(panel.getByText('Hermione Granger', { exact: true })).toBeVisible();
    await expect(panel.getByText('Portrait unavailable')).toHaveCount(0);
    await expect(panel.getByText('Turn —')).toHaveCount(0);
    await expect(panel.getByText('Turn 69')).toHaveCount(0);
    await expect(panel.getByText('Your edits')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await panel.getByText('Turn 64').evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThan(733);
    if (process.env.COMPANION_SCREENSHOT) await page.screenshot({ path: 'test-results/scene.png', clip: { x: 0, y: 0, width: 408, height: 733 } });
    await panel.getByRole('button', { name: /Turn 67/ }).tap();
    await expect(panel.getByText(/Briefing room.*In scene.*Samantha Carter/)).toBeVisible();
    if (process.env.COMPANION_SCREENSHOT) await page.screenshot({ path: 'test-results/scene-detail.png', clip: { x: 0, y: 0, width: 408, height: 733 } });
    await panel.getByRole('button', { name: 'All turns' }).tap();
    await expect(panel.getByText('Turn 69')).toBeVisible();
    await panel.getByRole('button', { name: /Show 6 more/ }).tap();
    await expect(panel.getByText('Turn 61')).toBeVisible();
    await panel.getByRole('button', { name: /Narrative State needs attention/ }).tap();
    await expect(panel.getByText('stalled', { exact: true })).toBeVisible();
    await panel.getByLabel('Current location').selectOption('l2');
    await expect(panel.getByLabel('Current location')).toHaveValue('l2');
    await panel.getByRole('button', { name: 'Actions for Samantha Carter' }).tap();
    await panel.getByRole('button', { name: 'Nearby' }).tap();
    await expect(panel.getByText('Nearby', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Add character' }).tap();
    await panel.getByLabel('Search characters').fill('Danny');
    await panel.getByRole('button', { name: 'Add Daniel Jackson' }).tap();
    await panel.getByRole('button', { name: 'Actions for Daniel Jackson' }).tap();
    page.once('dialog', dialog => dialog.accept());
    await panel.getByRole('button', { name: 'Remove Daniel Jackson' }).tap();
    await expect(panel.getByText('Daniel Jackson')).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '150%'; });
    if (process.env.COMPANION_SCREENSHOT) await page.screenshot({ path: 'test-results/scene-narrow.png' });
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await panel.locator('section[aria-label="Scene and changes content"] > div').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await panel.getByRole('button', { name: 'Close scene' }).tap();
    await expect(panel).toHaveCount(0);
  });
});

test('desktop preferences recolor existing messages, including emphasis, without a reload', async ({ page }) => {
  const { change } = await loadChat(page);
  const quote = page.locator('[data-mark="quotes"]');
  const dash = page.locator('[data-mark="dash"]');
  const french = page.locator('[data-mark="guillemets"]');
  await expect(quote).toHaveCount(3);
  await expect(dash).toHaveCount(2);
  await expect(page.locator('pre .dialogue')).toHaveCount(0);
  await expect(page.locator('pre .hljs-keyword').first()).toHaveText('const');
  await expect(page.locator('.code-line-numbers')).toBeHidden();
  await expect(quote.first()).toHaveCSS('color', 'rgb(211, 129, 0)');
  await expect(quote.locator('strong')).toHaveCSS('color', 'rgb(211, 129, 0)');
  await expect(quote.locator('em')).toHaveCSS('color', 'rgb(211, 129, 0)');
  await expect(dash.first()).toHaveCSS('color', 'rgb(209, 213, 219)');
  await expect(quote.first()).toHaveCSS('font-size', '15.75px');
  await change({ coloredDialogue: true, dialogueMarkers: ['dash', 'guillemets'], dialogueColor: '#123ABC',
    fontFamily: 'monospace', fontSize: 'large', layout: 'document', codeTheme: 'tokyo-night-dark', lineNumbers: true });
  await expect(quote.first()).toHaveCSS('color', 'rgb(209, 213, 219)');
  await expect(dash.first()).toHaveCSS('color', 'rgb(18, 58, 188)');
  await expect(french).toHaveCSS('color', 'rgb(18, 58, 188)');
  await expect(french).toHaveCSS('font-size', '17.5px');
  await expect(french).toHaveCSS('font-family', /JetBrains Mono/);
  await expect(page.locator('html')).toHaveAttribute('data-layout', 'document');
  await expect(page.locator('.code-line-numbers')).toBeVisible();
  await expect(page.locator('.hljs')).toHaveCSS('background-color', 'rgb(26, 27, 38)');
  await change({ coloredDialogue: true });
  await expect(quote.first()).toHaveCSS('color', 'rgb(249, 226, 154)');
  await change({ coloredDialogue: false });
  await expect(quote.first()).toHaveCSS('color', 'rgb(209, 213, 219)');
  await expect(dash.first()).toHaveCSS('color', 'rgb(209, 213, 219)');
});

test('shares one stream and only refreshes the visible scene, once per event burst', async ({ page }) => {
  const requests: URL[] = [];
  page.on('request', req => { if (req.url().includes('/api/')) requests.push(new URL(req.url())); });
  await loadChat(page, true);
  const count = async () => page.evaluate(() => {
    window.dispatchEvent(new Event('test-stream-count'));
    return document.documentElement.dataset.streams;
  });
  const scenes = () => requests.filter(url => url.pathname.endsWith('/turns'));
  expect(await count()).toBe('1');
  for (const path of ['/session', '/preferences', '/workspaces', '/messages', '/status', '/targets']) {
    expect(requests.filter(url => url.pathname.endsWith(path)), path).toHaveLength(1);
  }
  expect(scenes()).toHaveLength(0);
  await page.evaluate(() => {
    const emit = (type: string, data: object) => window.dispatchEvent(new CustomEvent('test-frame', {
      detail: { type, workspaceId: 'w1', runId: 'test-run', data: { thread: 'roleplay', ...data } },
    }));
    emit('generation.started', { source: 'desktop' });
    emit('generation.token', { contentDelta: 'A live ' });
    emit('generation.token', { contentDelta: 'reply' });
    emit('scene.changed', {});
  });
  await expect(page.getByText('A live reply')).toBeVisible();
  expect(scenes()).toHaveLength(0);
  await page.getByRole('button', { name: /scene \/ changes/i }).click();
  await expect(page.getByText('Hermione Granger', { exact: true }).first()).toBeVisible();
  expect(scenes()).toHaveLength(1);
  expect(scenes()[0].searchParams.get('limit')).toBe('50');
  await page.evaluate(() => {
    for (const type of ['changes.changed', 'scene.changed', 'narrative.status']) {
      window.dispatchEvent(new CustomEvent('test-frame', { detail: { type, workspaceId: 'w1', data: {} } }));
    }
  });
  await expect.poll(() => scenes().length).toBe(2);
  await page.getByRole('button', { name: 'Close scene' }).click();
  expect(await count()).toBe('1');
});
