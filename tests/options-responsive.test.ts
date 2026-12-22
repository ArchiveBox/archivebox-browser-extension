import { launchExtension, readSnapshots, seedSnapshots } from './helpers/extension';
import { expect, test, type Page } from '@playwright/test';
import type { Snapshot } from '../src/lib/types';

async function expectPageFits(page: Page) {
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth,
    overflowing: [...document.querySelectorAll<HTMLElement>('main button, main input, main select, main nav, main table, main footer')]
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && (rect.left < -1 || rect.right > window.innerWidth + 1);
      }).map((element) => `${element.tagName}.${element.className}: ${element.textContent?.trim()}`),
  }));
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
  expect(dimensions.overflowing).toEqual([]);
}

test('options sections and saved URL actions fit mobile and desktop viewports', async ({}, testInfo) => {
  const harness = await launchExtension(['cookies', 'bookmarks', 'tabs', 'scripting'], ['<all_urls>']);
  const { context, id } = harness;
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 844 });
    await context.addCookies([{ name: 'layout', value: 'cookie-table', domain: 'responsive-layout.example.com', path: '/' }]);
    await page.goto(`chrome-extension://${id}/options.html`);
    // Wait for the real storage migration before adding layout records.
    await page.getByRole('button', { name: 'Cookies', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Private', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Saved URLs', exact: true }).click();
    // Browser permission prompts belong to the active tab. CDP can report
    // document.hasFocus() even after another extension tab became active.
    expect(await page.evaluate(async () => {
      const api = (globalThis as typeof globalThis & { chrome: typeof browser }).chrome;
      return (await api.tabs.getCurrent())?.active;
    })).toBe(true);
    // Real extension storage records exercise long URLs, titles, and tags.
    await page.evaluate(async () => {
      const api = (globalThis as typeof globalThis & { chrome: typeof browser }).chrome;
      await api.bookmarks.create({ title: 'A long bookmark title for testing mobile import rows', url: 'https://example.com/' + 'long-path-segment/'.repeat(12) });
    });
    const entry: Snapshot = {
      id: 'responsive-layout-entry',
      url: `https://example.com/${'long-url-segment/'.repeat(12)}`,
      title: 'A long saved page title that should remain readable on a small phone screen',
      timestamp: new Date().toISOString(), tags: ['mobile', 'a-long-tag-name-with-no-spaces-to-test-wrapping'],
      favIconUrl: null, depth: 0,
    };
    await seedSnapshots(page, [entry]);
    const screenshot = await page.screenshot();
    const viewport = await page.evaluate(async (bytes) => {
      const root = await navigator.storage.getDirectory();
      const file = await root.getFileHandle('responsive-layout.png', { create: true });
      const writer = await file.createWritable();
      await writer.write(new Uint8Array(bytes));
      await writer.close();
      return { width: window.innerWidth, height: window.innerHeight };
    }, [...screenshot]);
    await seedSnapshots(page, [{ ...entry, screenshot: {
      storage: 'opfs', path: 'responsive-layout.png', mimeType: 'image/png', capturedAt: new Date().toISOString(), ...viewport,
    } }]);
    await page.reload();
    await expect(page.locator('.snapshot-screenshot-thumb')).toBeVisible();
    await expect(page.locator('.saved-url-table tbody tr')).toHaveCount(1);

    for (const width of [320, 375, 390, 430, 600, 601, 720, 721, 768, 900, 901, 1024, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const mobile = width <= 720;
      const nav = page.getByRole('navigation');
      await nav.getByRole('button', { name: mobile ? 'Library' : 'Saved URLs', exact: true }).click();
      await expectPageFits(page);
      const toolbar = page.locator('.saved-url-toolbar');
      const actions = toolbar.locator('.icon-button');
      const search = (await toolbar.locator('.search-field').boundingBox())!;
      const firstRow = page.locator('.saved-url-table tbody tr').first();
      if (mobile) {
        await expect(nav.getByRole('button')).toHaveText(['Library', 'Settings', 'Cookies', 'Bulk Import']);
        await expect(actions).toHaveCount(0);
        expect(search.y).toBeLessThan(58);
        expect((await firstRow.boundingBox())!.y).toBeLessThan(104);
        const filters = toolbar.getByRole('button', { name: 'Filters' });
        await filters.click();
        const panel = page.locator('.tags-panel');
        await expect(panel).toBeInViewport({ ratio: 1 });
        await expect(panel.locator('.saved-url-count')).toBeVisible();
        await panel.getByRole('button', { name: /Date Added/ }).click();
        await expect(panel.getByRole('button', { name: /Date Added/ })).toContainText('↑');
        await panel.getByRole('button', { name: /Date Added/ }).click();
        await panel.getByRole('checkbox', { name: 'Select all visible URLs' }).check();
        await expect(panel).toBeHidden();
        await expect(actions).toHaveCount(4);
        const boxes = await actions.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect()));
        expect(new Set(boxes.map(box => box.y)).size).toBe(1);
        for (const box of boxes) expect(box.height).toBe(44);
        await expect(actions.locator('span:visible')).toHaveCount(0);
        expect((await firstRow.boundingBox())!.y).toBeLessThan(150);
      } else {
        for (const button of await actions.all()) expect((await button.boundingBox())!.height).toBeLessThanOrEqual(40);
        const count = (await page.locator('.saved-url-count').boundingBox())!;
        expect(count.y + count.height <= search.y + 1 || count.x + count.width <= search.x + 1).toBeTruthy();
        const selectAll = (await page.locator('.saved-url-table thead input').boundingBox())!;
        const selectRow = (await firstRow.getByRole('checkbox').boundingBox())!;
        expect(Math.abs(selectAll.x - selectRow.x)).toBeLessThanOrEqual(2);
        await page.locator('.saved-url-table thead input').check();
      }
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      await expect(page.getByRole('menu')).toBeVisible();
      await expectPageFits(page);
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      const tags = page.getByRole('button', { name: 'Tags', exact: true });
      await tags.click();
      const editor = page.getByRole('dialog', { name: 'Edit Tags' });
      await expect(editor).toBeVisible();
      expect(await editor.evaluate(node => node.matches(':popover-open') && !node.matches(':modal'))).toBe(true);
      await expect(editor.getByPlaceholder('Add tag')).toBeFocused();
      const trigger = (await tags.boundingBox())!;
      const panel = (await editor.boundingBox())!;
      expect(panel.y - (trigger.y + trigger.height)).toBeGreaterThanOrEqual(0);
      expect(panel.y - (trigger.y + trigger.height)).toBeLessThanOrEqual(10);
      await expect(editor).toBeInViewport({ ratio: 1 });
      await expect(editor.locator('.archivebox-tag-chip--current')).toHaveCount(2);
      expect(await editor.locator('.archivebox-tag-chip--current').first().evaluate(el => getComputedStyle(el).backgroundColor))
        .toEqual(await page.locator('.saved-url-tags .archivebox-tag-chip--current').first().evaluate(el => getComputedStyle(el).backgroundColor));
      await expectPageFits(page);
      await page.getByRole('button', { name: 'cancel', exact: true }).click();
      await expect(editor).toBeHidden();
      await firstRow.getByRole('checkbox').uncheck();
      if (mobile) await expect(actions).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`saved-urls-${width}.png`), fullPage: true });
      if (width === 320 || width === 1280) {
        const viewerPromise = context.waitForEvent('page');
        await page.locator('.snapshot-screenshot-link').click();
        const viewer = await viewerPromise;
        await viewer.setViewportSize({ width, height: 844 });
        await expect(viewer.locator('.screenshot-viewer-frame')).toBeVisible();
        await expectPageFits(viewer);
        await viewer.screenshot({ path: testInfo.outputPath(`screenshot-viewer-${width}.png`), fullPage: true });
        await viewer.close();
      }

      for (const name of ['Configuration', 'Cookies', 'Bulk Import URLs']) {
        const label = mobile ? ({ Configuration: 'Settings', Cookies: 'Cookies', 'Bulk Import URLs': 'Bulk Import' }[name]) : name;
        await nav.getByRole('button', { name: label, exact: true }).click();
        if (name === 'Cookies' && width === 320) {
          const originalProfileCount = await page.getByRole('tab').count();
          page.once('dialog', (dialog) => dialog.accept('Mobile archiving profile'));
          await page.getByRole('button', { name: 'New Profile', exact: true }).click();
          await expect(page.getByRole('tab')).toHaveCount(originalProfileCount + 1);
          await page.locator('.persona-settings summary').click();
          await page.locator('.persona').last().getByRole('button', { name: 'Detect Settings', exact: true }).click();
          await expect(page.locator('.persona').last().locator('.settings-grid input').first()).not.toHaveValue('');
          await page.getByRole('button', { name: /^(Load Browser Cookies|Refresh cookies)$/ }).click();
          await expect(page.locator('.cookie-site')).toHaveCount(1);
        }
        if (name === 'Bulk Import URLs' && width === 320) {
          await expect(page.getByRole('button', { name: 'Load Browser History', exact: true })).toBeVisible();
          await expect(page.getByRole('button', { name: 'Import from Tab Manager Plus', exact: true })).toHaveCount(0);
          await page.getByRole('button', { name: 'Load Browser Bookmarks', exact: true }).click();
          await expect(page.locator('.data-table tbody tr')).toHaveCount(1);
        }
        await expectPageFits(page);
        await page.screenshot({ path: testInfo.outputPath(`${name.toLowerCase().replaceAll(' ', '-')}-${width}.png`), fullPage: true });
      }
    }

    // Reuse the real screenshot file to check that offscreen rows release
    // their blob URLs and that scrolling back can load the thumbnail again.
    await seedSnapshots(page, Array.from({ length: 99 }, (_, index) => ({
      ...entry, id: `thumbnail-${index}`, url: `${entry.url}?${index}`,
      tags: [`mobile-${index}`, index === 0 ? 'Été_100%' : 'mobile'],
      screenshot: { storage: 'opfs', path: 'responsive-layout.png', mimeType: 'image/png', capturedAt: entry.timestamp, ...viewport },
    })));
    await page.getByRole('navigation').getByRole('button', { name: 'Saved URLs', exact: true }).click();
    const rows = page.locator('.saved-url-table tbody tr');
    await expect(rows).toHaveCount(100);
    const panel = page.locator('.tags-panel');
    await expect(panel.locator('button b')).toHaveCount(100);
    await expect(panel).not.toContainText('Été_100%');
    // Autocomplete must reach beyond the loaded sidebar, preserve Unicode
    // casing and treat SQL wildcard characters as literal tag text.
    const row = rows.filter({ hasText: 'a-long-tag-name-with-no-spaces-to-test-wrapping' });
    await row.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await row.getByTitle('Add tag', { exact: true }).click();
    const input = row.getByPlaceholder('tag', { exact: true });
    await input.fill('MOBILE-');
    await expect(row.getByRole('option')).toHaveCount(6);
    for (const match of await row.getByRole('option').all()) await expect(match).toBeInViewport({ ratio: 1 });
    await input.fill('été_100%');
    await expect(row.getByRole('option')).toHaveText('Été_100%');
    await input.press('Escape');
    await panel.getByText('Load more').click();
    await expect(panel.locator('button b')).toHaveCount(102);
    await expect(panel).toContainText('Été_100%');
    for (const [near, far] of [[rows.first(), rows.last()], [rows.last(), rows.first()], [rows.first(), rows.last()]] as const) {
      await near.scrollIntoViewIfNeeded();
      await expect(near.locator('.snapshot-screenshot-thumb')).toBeVisible();
      await expect(far.locator('.snapshot-screenshot-thumb')).toHaveCount(0);
    }
  } finally {
    await harness.close();
  }
});

test('first install offers local and remote setup at phone and desktop widths', async () => {
  const harness = await launchExtension();
  try {
    const setup = () => harness.context.pages().find(p => p.url().endsWith('/options.html?setup'));
    await expect.poll(() => setup()?.url()).toBe(`chrome-extension://${harness.id}/options.html?setup`);
    const page = setup()!;
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(page.getByRole('heading', { name: 'Where do you want your data to live?' })).toBeVisible();
      await expect(page.locator('.setup-cards strong')).toHaveText([
        'This browser', 'Remote server', 'iOS', 'Android', 'Mac', 'Windows', 'Linux', 'Docker',
      ]);
      await expectPageFits(page);
      await page.getByRole('button', { name: /This browser/ }).click();
      await expect(page.getByLabel('Administrator password')).toBeVisible();
      await expectPageFits(page);
      await page.getByRole('button', { name: 'Back' }).click();
    }
    await page.getByRole('link', { name: /Remote server/ }).click();
    await expect(page.getByLabel('ArchiveBox Server URL', { exact: true })).toBeVisible();
  } finally {
    await harness.close();
  }
});

test('bulk tag edits preserve individual tags and discard dismissed changes', async () => {
  const harness = await launchExtension();
  try {
    const page = await harness.context.newPage();
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto(`chrome-extension://${harness.id}/options.html`);
    await expect(page.getByRole('button', { name: 'Library', exact: true })).toBeVisible();
    await seedSnapshots(page, ['mars', 'jupiter', 'saturn'].map(id => ({
      id, title: id, url: `https://science.nasa.gov/${id}/`, timestamp: new Date().toISOString(),
      tags: id === 'saturn' ? ['astronomy'] : ['reading', id], favIconUrl: null, depth: 0,
    })));
    await page.reload();
    const rows = page.locator('.saved-url-table tbody tr');
    for (const planet of ['mars', 'jupiter']) await rows.filter({ hasText: planet }).getByRole('checkbox').check();
    const tags = page.getByRole('button', { name: 'Tags', exact: true });
    const editor = page.getByRole('dialog', { name: 'Edit Tags' });
    const input = editor.getByRole('combobox');
    await tags.click();
    await expect(editor.locator('.archivebox-tag-chip--current')).toHaveCount(1);
    await editor.getByTitle('Remove tag reading').click();
    await input.press('Escape');
    await expect(editor).toBeHidden();

    await tags.click();
    await editor.getByTitle('Remove tag reading').click();
    await input.fill('astr');
    await expect(editor.getByRole('option')).toHaveText('astronomy');
    await input.press('ArrowDown');
    await input.press('Enter');
    await expect(editor.getByTitle('Remove tag astronomy')).toBeVisible();
    await input.fill('nasa');
    await editor.getByRole('button', { name: 'Save Changes' }).click();
    await expect(editor).toBeHidden();
    await expect(page.getByRole('status')).toContainText('Updated tags on 2 snapshots');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('status')).toHaveCount(0);
    await page.reload();
    await expect(rows).toHaveCount(3);
    expect(Object.fromEntries((await readSnapshots(page)).map(({ id, tags }) => [id, tags]))).toEqual({
      mars: ['mars', 'astronomy', 'nasa'], jupiter: ['jupiter', 'astronomy', 'nasa'], saturn: ['astronomy'],
    });
  } finally {
    await harness.close();
  }
});
