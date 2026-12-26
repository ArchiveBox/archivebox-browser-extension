import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { unzipSync } from 'fflate';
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
    await page.getByRole('button', { name: 'Personas', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Private', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Library', exact: true }).click();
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
      await nav.getByRole('button', { name: 'Library', exact: true }).click();
      await expectPageFits(page);
      const footer = page.locator('.footer-links');
      if (width <= 1100) {
        await expect(footer).toBeHidden();
        const list = (await page.locator('.saved-url-table-wrap').boundingBox())!;
        expect(list.y + list.height).toBe(844);
      } else {
        await expect(footer).toBeVisible();
      }
      const toolbar = page.locator('.saved-url-toolbar');
      const actions = toolbar.locator('.icon-button');
      const search = (await toolbar.locator('.search-field').boundingBox())!;
      const firstRow = page.locator('.saved-url-table tbody tr').first();
      await expect(nav.getByRole('button')).toHaveText([
        'Library', width > 1100 ? 'Personas (Cookies)' : 'Personas', 'Bulk Import', 'Settings',
      ], { useInnerText: true });
      expect(await nav.locator('button span').evaluateAll(labels => labels.every(label => label.scrollWidth <= label.clientWidth))).toBe(true);
      await expect(actions).toHaveCount(0);
      await expect(firstRow.locator('.files-icon-pile-mark, a[href^="https://web.archive.org/"]')).toHaveCount(0);
      const date = firstRow.locator('time span');
      await expect(date).toHaveCount(2);
      expect((await date.last().boundingBox())!.y).toBeGreaterThan((await date.first().boundingBox())!.y);
      const preview = (await firstRow.locator('.snapshot-screenshot-thumb').boundingBox())!;
      const title = (await firstRow.locator('.saved-url-title-row strong').boundingBox())!;
      const url = firstRow.locator('a.snapshot-url');
      await expect(url).toHaveAttribute('href', entry.url);
      expect(Math.abs((await url.boundingBox())!.x - title.x)).toBeLessThan(1);
      expect(mobile ? preview.x >= title.x + title.width : preview.x + preview.width <= title.x).toBe(true);
      expect((await page.locator('.topbar').boundingBox())!.height).toBeLessThanOrEqual(48);
      if (mobile) {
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
        const count = (await page.locator('.saved-url-count').boundingBox())!;
        expect(search.x + search.width).toBeLessThanOrEqual(count.x);
        expect(Math.abs(search.y + search.height / 2 - count.y - count.height / 2)).toBeLessThan(1);
        const selectAll = (await page.locator('.saved-url-table thead input').boundingBox())!;
        const selectRow = (await firstRow.getByRole('checkbox').boundingBox())!;
        expect(Math.abs(selectAll.x - selectRow.x)).toBeLessThanOrEqual(2);
        if (width <= 900) {
          const filters = toolbar.getByRole('button', { name: 'Filters' });
          await filters.click();
          await expect(page.locator('.tags-panel')).toBeInViewport({ ratio: 1 });
          await filters.click();
        } else {
          await expect(page.locator('.tags-panel')).toBeVisible();
        }
        await page.locator('.saved-url-table thead input').check();
        await expect(actions.locator('span:visible')).toHaveText(['Tags', 'Export', 'Sync', 'Delete']);
        for (const button of await actions.all()) expect((await button.boundingBox())!.height).toBeLessThanOrEqual(40);
      }
      expect(await actions.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))))
        .toEqual(['Tags', 'Export', 'Sync', 'Delete']);
      await expect(actions.filter({ has: page.locator('svg.lucide-refresh-cw') })).toHaveAttribute('aria-label', 'Sync');
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      const menu = page.getByRole('menu', { name: 'Export' });
      await expect(menu).toBeInViewport({ ratio: 1 });
      await expect(menu.getByRole('menuitem')).toHaveText(['RSS', 'CSV', 'JSONL', 'JSON', 'TXT', 'PNG (Screenshot)', 'MHTML', 'SingleFile HTML', 'ZIP']);
      await expectPageFits(page);
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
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
      await expect(actions).toHaveCount(0);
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

      for (const name of ['Settings', 'Personas', 'Bulk Import']) {
        await nav.getByRole('button', { name, exact: true }).click();
        if (name === 'Personas' && width === 320) {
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
        if (name === 'Bulk Import' && width === 320) {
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
    await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
    const rows = page.locator('.saved-url-table tbody tr');
    await expect(rows).toHaveCount(100);
    const panel = page.locator('.tags-panel');
    await expect(panel.locator('button b')).toHaveCount(100);
    await expect(panel).not.toContainText('Été_100%');
    await panel.getByRole('button', { name: 'Find a tag' }).click();
    const tagSearch = panel.getByRole('searchbox', { name: 'Find a tag' });
    await tagSearch.fill('té_100%');
    await expect(panel.locator('button b')).toHaveCount(1);
    await expect(panel.getByText('Été_100%', { exact: true })).toBeVisible();
    await tagSearch.press('Escape');
    await expect(panel.locator('button b')).toHaveCount(100);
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

    await page.setViewportSize({ width: 375, height: 667 });
    await expect(page.locator('.footer-links')).toBeHidden();
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows.last()).toBeInViewport({ ratio: 1 });
    await expect(rows.last().getByTitle('Add tag', { exact: true })).toBeInViewport({ ratio: 1 });

    // One download must carry the whole selection, including offscreen rows.
    const cdp = await context.browser()!.newBrowserCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: harness.profile });
    await page.getByRole('button', { name: 'Filters' }).click();
    await page.getByRole('checkbox', { name: 'Select all visible URLs' }).check();
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByRole('menuitem', { name: 'PNG (Screenshot)' }).click();
    const files = async () => (await readdir(harness.profile)).filter(name => /\.(zip|png)$/.test(name));
    await expect.poll(files).toEqual([expect.stringMatching(/__archivebox_export\.zip$/)]);
    const images = unzipSync(await readFile(path.join(harness.profile, (await files())[0]!)));
    expect(Object.keys(images)).toHaveLength(100);
    for (const [name, bytes] of Object.entries(images)) {
      expect(name).toMatch(/-screenshot\.png$/);
      expect(Buffer.from(bytes).equals(screenshot)).toBe(true);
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
      await page.getByRole('link', { name: /Continue without a server/ }).click();
      await expect(page.getByRole('button', { name: 'Library', exact: true })).toBeVisible();
      await expect(page.getByText('No saved URLs match this view', { exact: true })).toBeVisible();
      await expectPageFits(page);
      await page.goBack();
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

test('Library metadata downloads and ZIP contain just the selected snapshots', async () => {
  const harness = await launchExtension();
  try {
    const page = await harness.context.newPage();
    await page.setViewportSize({ width: 375, height: 600 });
    await page.goto(`chrome-extension://${harness.id}/options.html`);
    await expect(page.getByRole('button', { name: 'Library', exact: true })).toBeVisible();
    const entries: Snapshot[] = ['mars', 'jupiter', 'saturn'].map(id => ({
      id, title: id + ' & "moons" <NASA>', url: `https://science.nasa.gov/${id}/?a=1&b=2`,
      timestamp: '2026-01-01T00:00:00.000Z', tags: ['space & science', '天文'], favIconUrl: null, depth: 0,
    }));
    await seedSnapshots(page, entries);
    await page.reload();
    const rows = page.locator('.saved-url-table tbody tr');
    await expect(rows).toHaveCount(3);
    for (const id of ['mars', 'jupiter']) await rows.filter({ hasText: id }).getByRole('checkbox').check();

    // Direct Chromium's actual downloads into the disposable profile.
    const cdp = await harness.context.browser()!.newBrowserCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: harness.profile });
    async function download(format: string) {
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      const item = page.getByRole('menuitem', { name: format, exact: true });
      await expect(item).toBeInViewport({ ratio: 1 });
      await item.click();
      const filename = async () => (await readdir(harness.profile)).find(file => file.endsWith('__archivebox_export.' + format.toLowerCase()));
      await expect.poll(filename).toBeTruthy();
      return readFile(path.join(harness.profile, (await filename())!));
    }
    const jsonl = await download('JSONL');
    const records = jsonl.toString().trimEnd().split('\n').map(line => JSON.parse(line));
    expect(records).toHaveLength(2);
    const selected = (await readSnapshots(page)).filter(entry => ['mars', 'jupiter'].includes(entry.id));
    expect(records).toEqual(expect.arrayContaining(selected));
    const json = await download('JSON');
    expect(JSON.parse(json.toString())).toEqual(records);
    const rss = await download('RSS');
    const items = await page.evaluate(xml => {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      return [...doc.querySelectorAll('rss[version="2.0"] > channel > item')].map(item => ({
        id: item.querySelector('guid')?.textContent, title: item.querySelector('title')?.textContent,
        url: item.querySelector('link')?.textContent, tags: [...item.querySelectorAll('category')].map(tag => tag.textContent),
        timestamp: new Date(item.querySelector('pubDate')!.textContent!).toISOString(),
      }));
    }, rss.toString());
    expect(items).toEqual(records.map(({ id, title, url, tags, timestamp }) => ({ id, title, url, tags, timestamp })));
    const csv = await download('CSV');
    expect(csv.toString()).toContain('mars & ""moons"" <NASA>');
    expect(csv.toString()).not.toContain('saturn');
    const txt = await download('TXT');
    expect(txt.toString().trimEnd().split('\n')).toEqual(records.map(record => record.url));
    const zip = unzipSync(await download('ZIP'));
    for (const [ext, data] of Object.entries({ csv, json, jsonl, rss, txt })) {
      const file = Object.keys(zip).find(name => name.endsWith('.' + ext))!;
      expect(Buffer.from(zip[file]!)).toEqual(data);
    }
  } finally {
    await harness.close();
  }
});
