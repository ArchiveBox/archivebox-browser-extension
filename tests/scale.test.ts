import { expect, test, type Locator } from '@playwright/test';
import { launchExtension } from './helpers/extension';

// The store must stay fast and memory-bounded at the sizes users reach:
// N snapshots (100k by default, ARCHIVEBOX_SCALE_SNAPSHOTS=1000000 for the
// full check), each with 3 capture results, tags and a server receipt. Every
// user-facing read is timed against a budget, and the options page's heap
// must not grow with N.
const total = Number(process.env.ARCHIVEBOX_SCALE_SNAPSHOTS || 100_000);

type Models = {
  putSnapshots(snapshots: unknown[]): Promise<void>;
  countSnapshots(query?: object): Promise<number>;
  listSnapshots(query: object, sort: object, page: object): Promise<{ snapshots: Array<{ id: string; url: string }> }>;
  getSnapshot(id: string): Promise<unknown>;
};

test(`saved URLs stay fast with ${total} snapshots`, async ({}, testInfo) => {
  test.setTimeout(6 * 60 * 60_000);
  const harness = await launchExtension();
  try {
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.id}/options.html`);
    await expect(page.locator('.saved-url-count')).toBeVisible();

    // Chrome reuses the options page's JS heap across reloads. Generate the
    // fixtures in the extension worker so the first-paint sample doesn't
    // include uncollected batches and SQLite buffers from the bulk writer.
    // Keep the page open to receive the real snapshot change notifications.
    const workerUrl = `chrome-extension://${harness.id}/background.js`;
    const worker = harness.context.serviceWorkers().find(worker => worker.url() === workerUrl)
      ?? await harness.context.waitForEvent('serviceworker', worker => worker.url() === workerUrl);
    const seeded = performance.now();
    for (let start = 0; start < total; start += 5_000) {
      await worker.evaluate(async ({ start, end }) => {
        const models = (globalThis as typeof globalThis & { archiveboxModels: Models }).archiveboxModels;
        const snapshots = [];
        for (let index = start; index < end; index++) {
          const id = index.toString(16).padStart(32, '0');
          const timestamp = new Date(Date.UTC(2020, 0, 1) + index * 60_000).toISOString();
          const dir = `users/system/snapshots/${timestamp.slice(0, 10).replaceAll('-', '')}/site${index % 5000}.example.com/${id}`;
          snapshots.push({
            id, timestamp, url: `https://site${index % 5000}.example.com/article/${index}`,
            title: `Article ${index} about topic ${index % 997}`, tags: [`tag${index % 50}`, index % 7 ? 'read' : 'unread', ...(index === 0 ? ['earliest'] : [])],
            depth: 0, favIconUrl: null, created_by_username: 'system',
            viewport_screenshot: { storage: 'opfs', path: `${dir}/chrome_extension_viewport/screenshot.png`, mimeType: 'image/png', capturedAt: timestamp, width: 1280, height: 800 },
            mhtml: { storage: 'opfs', path: `${dir}/chrome_extension_mhtml/snapshot.mhtml`, mimeType: 'multipart/related', capturedAt: timestamp, size: 120_000 },
            singlefile: { storage: 'opfs', path: `${dir}/chrome_extension_singlefile/singlefile.html`, mimeType: 'text/html', capturedAt: timestamp, size: 90_000 },
            remote_copies: { '00000000-0000-4000-8000-000000000001': { status: 'complete', submitted_to: 'https://archive.example.com', submitted_at: timestamp } },
          });
        }
        await models.putSnapshots(snapshots);
      }, { start, end: Math.min(total, start + 5_000) });
    }
    const seedSeconds = (performance.now() - seeded) / 1000;

    const timings = await page.evaluate(async (total) => {
      const models = (globalThis as typeof globalThis & { archiveboxModels: Models }).archiveboxModels;
      const time = async <T>(fn: () => Promise<T>) => {
        const started = performance.now();
        const value = await fn();
        return { ms: performance.now() - started, value };
      };
      const newest = await time(() => models.listSnapshots({}, { key: 'date', direction: 'desc' }, { offset: 0, limit: 100 }));
      const byTitle = await time(() => models.listSnapshots({}, { key: 'title', direction: 'asc' }, { offset: 0, limit: 100 }));
      const deepPage = await time(() => models.listSnapshots({}, { key: 'date', direction: 'desc' }, { offset: 5_000, limit: 100 }));
      const count = await time(() => models.countSnapshots());
      const rare = await time(() => models.listSnapshots({ search: `article/${total - 7}` }, { key: 'date', direction: 'desc' }, { offset: 0, limit: 100 }));
      const rareCount = await time(() => models.countSnapshots({ search: `article/${total - 7}` }));
      const common = await time(() => models.listSnapshots({ search: 'topic' }, { key: 'date', direction: 'desc' }, { offset: 0, limit: 100 }));
      const byId = await time(() => models.getSnapshot((total - 1).toString(16).padStart(32, '0')));
      return {
        newest: newest.ms, byTitle: byTitle.ms, deepPage: deepPage.ms, count: count.ms, countValue: count.value,
        rare: rare.ms, rareHits: rare.value.snapshots.length, rareCount: rareCount.ms, common: common.ms, byId: byId.ms,
        newestUrl: newest.value.snapshots[0]?.url,
      };
    }, total);

    // Pair the original first-paint memory sample with renderer diagnostics.
    // Do not force GC, use these metrics for acceptance, or change the timed intervals.
    const cdp = await harness.context.newCDPSession(page).catch(() => null);
    const sampleRenderer = async () => {
      if (!cdp) return null;
      try {
        const [heap, dom, { id: isolate }] = await Promise.all([
          cdp.send('Runtime.getHeapUsage'),
          cdp.send('Memory.getDOMCounters'),
          cdp.send('Runtime.getIsolateId'),
        ]);
        return { heap, dom, isolate };
      } catch {
        return null;
      }
    };
    const beforeReload = await sampleRenderer();

    // A fresh page load renders the first rows; its heap must not hold the collection.
    await page.reload();
    const opened = Date.now();
    await expect(page.locator('.saved-url-table tbody tr')).toHaveCount(100, { timeout: 60_000 });
    const firstRender = Date.now() - opened;
    const heapMb = await page.evaluate(() => (performance as Performance & { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize / 1e6);
    const firstPaint = await sampleRenderer();
    await page.getByPlaceholder('Search by URL, title, or tags').fill(`article/${total - 7}`);
    const searched = Date.now();
    await expect(page.locator('.saved-url-table tbody tr')).toHaveCount(1, { timeout: 60_000 });
    const searchRender = Date.now() - searched;

    const report = { total, seedSeconds, firstRender, searchRender, heapMb, ...timings };
    await testInfo.attach('scale.json', { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
    console.log(JSON.stringify(report));

    expect(timings.countValue).toBe(total);
    expect(timings.rareHits).toBe(1);
    expect(timings.newestUrl).toBe(`https://site${(total - 1) % 5000}.example.com/article/${total - 1}`);
    // Budgets: indexed reads stay flat as N grows; only counting walks an index.
    expect(timings.newest).toBeLessThan(500);
    expect(timings.byTitle).toBeLessThan(500);
    expect(timings.deepPage).toBeLessThan(1_500);
    expect(timings.byId).toBeLessThan(200);
    expect(timings.rare).toBeLessThan(1_000);
    expect(timings.rareCount).toBeLessThan(1_000);
    expect(timings.common).toBeLessThan(2_000);
    expect(timings.count).toBeLessThan(3_000);
    expect(firstRender).toBeLessThan(5_000);
    expect(searchRender).toBeLessThan(5_000);
    const afterSearch = await sampleRenderer();
    await new Promise(resolve => setTimeout(resolve, 750));
    const settledAfterSearch = await sampleRenderer();
    const heapDiagnostic = Object.fromEntries(Object.entries({ beforeReload, firstPaint, afterSearch, settledAfterSearch })
      .map(([phase, sample]) => [phase, sample && {
        heap: sample.heap,
        dom: sample.dom,
        sameIsolateAsBeforeReload: beforeReload ? sample.isolate === beforeReload.isolate : null,
      }]));
    console.log(JSON.stringify({ heapDiagnostic, heapMb }));
    await testInfo.attach('heap-diagnostic.json', { body: JSON.stringify(heapDiagnostic, null, 2), contentType: 'application/json' });
    await cdp?.detach().catch(() => {});
    expect(heapMb).toBeLessThan(80);

    // Rank over the full library even while a search narrows the table to
    // one row. The newest snapshot has both a tag and a reading status.
    await page.setViewportSize({ width: 1280, height: 800 });
    const sidebar = page.locator('.tags-panel');
    const labels = sidebar.locator(':scope > button:has(b) > span');
    await expect(labels.first()).toHaveText('read');
    await sidebar.getByRole('button', { name: 'Sort tags' }).click();
    const start = performance.now();
    await sidebar.getByRole('menuitemradio', { name: 'Newest snapshot first' }).click();
    const latest = total - 1;
    const firstTags = [`tag${latest % 50}`, latest % 7 ? 'read' : 'unread'].sort();
    await expect(labels.first()).toHaveText(firstTags[0]!);
    await expect(labels.nth(1)).toHaveText(firstTags[1]!);
    const newestTagRender = performance.now() - start;
    console.log('Newest snapshot first (ms)', newestTagRender);
    expect(newestTagRender).toBeLessThan(1500);

    await sidebar.getByRole('button', { name: 'Choose sidebar view' }).click();
    const domainsStart = performance.now();
    await sidebar.getByRole('menuitemradio', { name: 'Domains' }).click();
    await expect(sidebar.locator('.domain-row b')).toHaveText(String(total));
    const domainRender = performance.now() - domainsStart;
    const hostsStart = performance.now();
    await sidebar.getByRole('button', { name: 'Show domains for example.com' }).click();
    await expect(sidebar.locator('.domain-host span').first()).toHaveText(`site${latest % 5000}.example.com`);
    const hostsRender = performance.now() - hostsStart;
    console.log('Domains and exact hosts (ms)', domainRender, hostsRender);
    await expect(page.locator('.saved-url-table tbody tr')).toHaveCount(1);
    await page.getByPlaceholder('Search by URL, title, or tags').clear();
    await expect(page.locator('.saved-url-table tbody tr')).toHaveCount(100);

    // Measure the real click through the frame showing both the new
    // count and the right first row, excluding Playwright's polling time.
    const select = async (button: Locator, hits: number, first: number) => {
      await page.evaluate(({ hits, first }) => {
        performance.clearMarks();
        document.addEventListener('click', () => {
          performance.mark('select');
          const check = () => {
            const count = document.querySelector('.saved-url-count')?.textContent;
            const title = document.querySelector('.saved-url-table tbody tr strong')?.textContent;
            if (count?.startsWith(hits + ' visible') && title?.startsWith('Article ' + first + ' ')) performance.mark('rows');
            else requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        }, { once: true, capture: true });
      }, { hits, first });
      await button.click();
      await page.waitForFunction(() => performance.getEntriesByName('rows').length > 0);
      return page.evaluate(() => performance.measure('selection', 'select', 'rows').duration);
    };
    const exact = await select(sidebar.locator('.domain-host').nth(1), Math.floor((latest - 1) / 5000) + 1, latest - 1);
    const group = await select(sidebar.locator('.domain-row [aria-pressed]'), total, latest);
    await sidebar.locator('.domain-row [aria-pressed]').click();
    await sidebar.getByRole('button', { name: 'Choose sidebar view' }).click();
    await sidebar.getByRole('menuitemradio', { name: 'Tags' }).click();
    const tag = await select(sidebar.getByText('tag' + (latest - 1) % 50, { exact: true }), Math.floor((latest - 1) / 50) + 1, latest - 1);
    const common = await select(sidebar.getByText('read', { exact: true }), total - Math.ceil(total / 7), latest % 7 ? latest : latest - 1);
    const rare = await select(sidebar.getByText('earliest', { exact: true }), 1, 0);
    console.log('Sidebar selection (ms)', { exact, group, tag, common, rare });
    expect(domainRender).toBeLessThan(1500);
    expect(hostsRender).toBeLessThan(1500);
    expect(Math.max(exact, group, tag, common, rare)).toBeLessThan(150);
  } finally {
    await harness.close();
  }
});
