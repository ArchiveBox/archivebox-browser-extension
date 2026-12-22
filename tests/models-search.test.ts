import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchExtension, readSnapshots, seedSnapshots } from './helpers/extension';
import type { Snapshot } from '../src/lib/types';

test('searched pages retain date, title, tag, and offset semantics', async () => {
  const harness = await launchExtension();
  try {
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.id}/options.html`);
    await expect(page.locator('.saved-url-count')).toBeVisible();
    await seedSnapshots(page, [
      ['a', 'Zulu title', 'research'],
      ['b', 'alpha title', 'research'],
      ['c', 'Beta Research', 'other'],
      ['d', 'literal "quote"', 'archive'],
      ['e', 'An unrelated row', 'misc'],
    ].map(([id, title, tag], index) => ({
      id: id!, title: title!, tags: [tag!], url: `https://example.com/article/${id}`,
      timestamp: `2026-01-0${index + 1}T00:00:00.000Z`, depth: 0,
    })));
    const results = await page.evaluate(async () => {
      const models = (globalThis as unknown as { archiveboxModels: {
        listSnapshots(query: object, sort: object, page: object): Promise<{ snapshots: Snapshot[]; hasMore: boolean }>;
      } }).archiveboxModels;
      const read = async (search: string, key: string, direction: string, offset: number, limit: number) => {
        const result = await models.listSnapshots({ search }, { key, direction }, { offset, limit });
        return { ids: result.snapshots.map(row => row.id), tags: result.snapshots.map(row => row.tags), hasMore: result.hasMore };
      };
      return {
        oldest: await read('research', 'date', 'asc', 0, 2),
        newest: await read('research', 'date', 'desc', 0, 2),
        title: await read('research', 'title', 'asc', 1, 1),
        reverseTitle: await read('research', 'title', 'desc', 1, 1),
        lastPage: await read('research', 'title', 'asc', 2, 1),
        terms: await read('research title', 'date', 'asc', 0, 10),
        quoted: await read('"quote"', 'date', 'asc', 0, 10),
        url: await read('article/e', 'date', 'desc', 0, 10),
        unfiltered: await read('', 'date', 'asc', 3, 1),
      };
    });
    expect(results.oldest).toEqual({ ids: ['a', 'b'], tags: [['research'], ['research']], hasMore: true });
    expect(results.newest.ids).toEqual(['c', 'b']);
    expect(results.title).toEqual({ ids: ['c'], tags: [['other']], hasMore: true });
    expect(results.reverseTitle.ids).toEqual(['c']);
    expect(results.lastPage).toEqual({ ids: ['a'], tags: [['research']], hasMore: false });
    expect(results.terms.ids).toEqual(['a', 'b']);
    expect(results.quoted.ids).toEqual(['d']);
    expect(results.url.ids).toEqual(['e']);
    expect(results.unfiltered).toEqual({ ids: ['d'], tags: [['archive']], hasMore: true });
  } finally {
    await harness.close();
  }
});

test('two open options pages preserve concurrent tags on the same SQLite snapshot', async () => {
  const harness = await launchExtension();
  try {
    const first = await harness.context.newPage();
    await first.goto(`chrome-extension://${harness.id}/options.html`);
    await expect(first.locator('.saved-url-count')).toBeVisible();
    await seedSnapshots(first, [{ id: 'concurrent-tags', url: 'https://archivebox.io/tests/?tags',
      timestamp: '2026-01-01T00:00:00.000Z', title: 'Concurrent tags', tags: ['original'], depth: 0 }]);
    const second = await harness.context.newPage();
    await second.goto(`chrome-extension://${harness.id}/options.html`);
    for (const [page, tag] of [[first, 'first'], [second, 'second']] as const) {
      await page.locator('.saved-url-table').getByTitle('Add tag', { exact: true }).click();
      await page.getByPlaceholder('tag', { exact: true }).fill(tag);
    }
    await Promise.all([first, second].map(page => page.getByPlaceholder('tag', { exact: true }).press('Enter')));
    await expect.poll(async () => (await readSnapshots(first))[0]?.tags.slice().sort()).toEqual(['first', 'original', 'second']);
    for (const page of [first, second]) {
      await page.reload();
      for (const tag of ['first', 'original', 'second']) {
        await expect(page.locator('.saved-url-table').getByTitle(`Remove tag ${tag}`, { exact: true })).toBeVisible();
      }
    }
  } finally {
    await harness.close();
  }
});

async function exportSelectedUrls(page: Page, profile: string) {
  const cdp = await page.context().browser()!.newBrowserCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('menuitem', { name: 'TXT' }).click();
  const filename = async () => (await readdir(profile)).find(file => file.endsWith('__archivebox_export.txt'));
  await expect.poll(filename).toBeTruthy();
  const urls = await readFile(path.join(profile, (await filename())!), 'utf8');
  return urls.trim().split('\n').sort();
}

test('Tags sidebar sorts the full collection and filters by exact membership independently of search', async () => {
  const harness = await launchExtension();
  try {
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.id}/options.html`);
    await page.setViewportSize({ width: 1280, height: 720 });
    const panel = page.locator('.tags-panel');
    await expect(panel).toBeVisible();
    const records: Snapshot[] = ['mars', 'jupiter', 'earth', 'moon'].map((planet, i) => ({
      id: planet, title: planet, url: `https://science.nasa.gov/${planet}/`,
      timestamp: `2026-01-0${[3, 2, 4, 1][i]}T00:00:00Z`, tags: [['space'], ['AI', 'space'], ['Air'], ['AI', 'space']][i]!,
    }));
    await seedSnapshots(page, records);
    const labels = panel.locator(':scope > button:has(b) > span');
    await expect(labels).toHaveText(['space', 'AI', 'Air']);
    const sort = panel.getByRole('button', { name: 'Sort tags' });
    const choose = async (name: string) => {
      await sort.click();
      const menu = panel.getByRole('menu', { name: 'Sort tags' });
      await expect(menu).toBeInViewport({ ratio: 1 });
      await expect(menu.getByRole('menuitemradio', { checked: true })).toHaveCount(1);
      await menu.getByRole('menuitemradio', { name, exact: true }).click();
      await expect(menu).toBeHidden();
    };
    await choose('Alphabetical');
    await expect(labels).toHaveText(['AI', 'Air', 'space']);
    await choose('Newest snapshot first');
    await expect(labels).toHaveText(['Air', 'space', 'AI']);
    await panel.getByText('AI', { exact: true }).click();
    const rows = page.locator('.saved-url-table tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.locator('.saved-url-title-row strong')).toHaveText(['jupiter', 'moon']);
    // Select-all must follow exact tag membership even if the sidebar is re-sorted.
    await page.getByRole('checkbox', { name: 'Select all visible URLs' }).check();
    await choose('Alphabetical');
    expect(await exportSelectedUrls(page, harness.profile)).toEqual([records[1]!.url, records[3]!.url]);
    await choose('Newest snapshot first');
    const search = page.getByRole('searchbox', { name: 'Search by URL, title, or tags' });
    await search.fill('moon');
    await expect(rows).toHaveCount(1);
    await page.reload();
    await expect(rows.locator('.saved-url-title-row strong')).toHaveText(['moon']);
    await page.setViewportSize({ width: 320, height: 600 });
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await sort.click();
    await expect(panel.getByRole('menuitemradio', { name: 'Newest snapshot first' })).toBeChecked();
    await page.keyboard.press('Escape');
    await choose('Most snapshots');
    await panel.getByRole('button', { name: 'Find a tag' }).click();
    const find = panel.getByRole('searchbox', { name: 'Find a tag' });
    await find.fill('AIR');
    await expect(labels).toHaveText(['Air']);
    await expect(search).toHaveValue('moon');
    await find.fill('missing');
    await expect(panel.getByText('No matching tags.')).toBeVisible();
    await find.fill('ai');
    await expect(labels).toHaveText(['AI', 'Air']);
    await panel.getByText('AI', { exact: true }).click();
    await expect(panel).toBeHidden();
    await search.clear();
    await expect(rows).toHaveCount(4);

    // More than a batch of recent saves can share just one tag. The older
    // tags still belong on the first page, ordered by their own newest save.
    await page.setViewportSize({ width: 1280, height: 720 });
    await panel.getByRole('button', { name: 'Close' }).click();
    await seedSnapshots(page, Array.from({ length: 510 }, (_, index) => ({
      ...records[0]!, id: `recent-${index}`, url: `https://science.nasa.gov/mars/?page=${index}`,
      tags: ['recent'], timestamp: new Date(Date.UTC(2026, 1, 1, 0, index)).toISOString(),
    })));
    await expect(labels).toHaveText(['recent', 'space', 'AI', 'Air']);
    await choose('Newest snapshot first');
    await expect(labels).toHaveText(['recent', 'Air', 'space', 'AI']);
  } finally {
    await harness.close();
  }
});

test('Domains groups hosts and filters exact subdomains across Library views', async () => {
  const harness = await launchExtension();
  try {
    const page = await harness.context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`chrome-extension://${harness.id}/options.html`);
    const panel = page.locator('.tags-panel');
    await expect(panel).toBeVisible();
    const urls = [
      'https://science.nasa.gov/earth/', 'https://www.nasa.gov/', 'https://NASA.gov:443/',
      'https://archive.org/search?query=nasa.gov', 'https://science.nasa.gov:8080/',
      'https://archivebox.github.io/', 'https://pages.github.io/', 'https://www.bbc.co.uk/',
      'https://science.nasa.gov/mars/', 'https://archive.org/about/',
    ];
    const icon = 'https://science.nasa.gov/wp-content/plugins/nasa-hds-core-setup/assets/favicons/favicon-32x32.png';
    await seedSnapshots(page, urls.map((url, i) => ({
      favIconUrl: i === 8 ? icon : null,
      id: String(i), title: url, url, tags: i === 0 ? ['earth'] : [],
      timestamp: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
    })));
    const switchView = async (name: string) => {
      await panel.getByRole('button', { name: 'Choose sidebar view' }).click();
      await panel.getByRole('menuitemradio', { name, exact: true }).click();
    };
    await switchView('Domains');
    const roots = panel.locator('.domain-row > button[aria-pressed]');
    const names = roots.locator('span');
    await expect(names).toHaveText(['nasa.gov', 'archive.org', 'archivebox.github.io', 'bbc.co.uk', 'nasa.gov:8080', 'pages.github.io']);
    await expect(roots.first().locator('b')).toHaveText('4');
    await expect(roots.first().locator('img')).toHaveAttribute('src', icon);
    const choose = async (name: string) => {
      await panel.getByRole('button', { name: 'Sort domains' }).click();
      await panel.getByRole('menuitemradio', { name, exact: true }).click();
    };
    await choose('Alphabetical');
    await expect(names).toHaveText(['archive.org', 'archivebox.github.io', 'bbc.co.uk', 'nasa.gov', 'nasa.gov:8080', 'pages.github.io']);
    await choose('Newest snapshot first');
    await expect(names).toHaveText(['archive.org', 'nasa.gov', 'bbc.co.uk', 'pages.github.io', 'archivebox.github.io', 'nasa.gov:8080']);
    await panel.getByRole('button', { name: 'Find a domain' }).click();
    const find = panel.getByRole('searchbox', { name: 'Find a domain' });
    await find.fill('missing');
    await expect(panel.getByText('No matching domains.')).toBeVisible();
    await find.fill('*.NASA.gov');
    await expect(names).toHaveText(['nasa.gov', 'nasa.gov:8080']);
    await names.first().click();
    const rows = page.locator('.saved-url-table tbody tr');
    await expect(rows).toHaveCount(4);
    await page.getByRole('checkbox', { name: 'Select all visible URLs' }).check();
    expect(await exportSelectedUrls(page, harness.profile)).toEqual([urls[0], urls[1], urls[2], urls[8]].sort());
    await panel.getByRole('button', { name: 'Show domains for nasa.gov', exact: true }).click();
    await expect(panel.locator('.domain-host').filter({ hasText: 'science.nasa.gov' }).locator('img')).toHaveAttribute('src', icon);
    await panel.getByText('science.nasa.gov', { exact: true }).click();
    await expect(rows).toHaveCount(2);
    await page.reload();
    await expect(rows).toHaveCount(2);
    await expect(panel.getByText('science.nasa.gov', { exact: true })).toBeVisible();
    await page.getByRole('searchbox', { name: 'Search by URL, title, or tags' }).fill('mars');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('mars');
    await page.setViewportSize({ width: 320, height: 600 });
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await choose('Most snapshots');
    await switchView('Tags');
    await panel.getByText('earth', { exact: true }).click();
    await expect(rows).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'Search by URL, title, or tags' }).clear();
    await expect(rows).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear tag filter' }).click();
    await expect(rows).toHaveCount(2);
    await page.getByRole('button', { name: 'Clear domain filter' }).click();
    await expect(rows).toHaveCount(urls.length);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    // A save in another tab must invalidate the counts and the cached
    // selection, even if the new URL belongs to an already open group.
    await page.setViewportSize({ width: 1280, height: 720 });
    await switchView('Domains');
    await names.first().click();
    await expect(rows).toHaveCount(4);
    const other = await harness.context.newPage();
    await other.goto(`chrome-extension://${harness.id}/options.html`);
    await expect(other.locator('.saved-url-count')).toBeVisible();
    await seedSnapshots(other, [{ id: 'moon', title: 'Moon', timestamp: '2026-02-01T00:00:00Z', url: 'https://science.nasa.gov/moon/', tags: [] }]);
    await expect(roots.first().locator('b')).toHaveText('5');
    await expect(rows).toHaveCount(5);
    await expect(rows.first()).toContainText('Moon');
    // Bookmark imports can share one timestamp across page boundaries.
    // The next page must continue after the last displayed row, even on ties.
    const planets = ['mercury', 'venus', 'jupiter', 'saturn', 'uranus', 'neptune'];
    await seedSnapshots(other, planets.map(name => ({
      id: name, title: name, timestamp: '2026-03-01T00:00:00Z',
      url: `https://science.nasa.gov/${name}/`, tags: [],
    })));
    await expect(roots.first().locator('b')).toHaveText('11');
    await names.first().click();
    await expect(rows).toHaveCount(urls.length + 7);
    await names.first().click();
    await expect(rows).toHaveCount(11);
    await expect(rows.locator('.saved-url-title-row strong')).toHaveText([...planets.reverse(), 'Moon', urls[8]!, urls[2]!, urls[1]!, urls[0]!]);
  } finally {
    await harness.close();
  }
});
