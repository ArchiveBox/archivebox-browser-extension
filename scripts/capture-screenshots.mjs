/** Real-browser gallery. Run after pnpm build; never writes extension state fixtures. */
import { expect } from '@playwright/test';
import { launchExtension } from '../tests/helpers/extension.ts';
import { withArchiveBox } from '../tests/helpers/archivebox.ts';
import { chromeStoreKey } from './chrome-web-store.mjs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'docs/site/screenshots');
const profile = await mkdtemp(path.join(tmpdir(), 'archivebox-gallery-'));
const staging = path.join(profile, 'screenshots');
const articleUrl = 'https://science.nasa.gov/missions/webb/nasas-webb-takes-star-filled-portrait-of-pillars-of-creation/';
const articleTitle = 'NASA’s Webb Takes Star-Filled Portrait of Pillars of Creation';
await mkdir(staging);
const sizes = [{ name: 'desktop', width: 1600, height: 1000 }, { name: 'tablet', width: 1024, height: 1366 }, { name: 'mobile', width: 390, height: 844 }];
// Public bookmarks keep the saved URL shots independent of the temporary
// server used for browser history and cookie import.
const bookmarks = [
  ['Solar System Exploration', 'solar-system/'],
  ['James Webb Space Telescope', 'mission/webb/'],
  ['Hubble Space Telescope', 'mission/hubble/'],
  ['Sun', 'sun/'],
  ['Mercury', 'mercury/'],
  ['Venus', 'venus/'],
  ['Earth', 'earth/'],
  [articleTitle, articleUrl],
  ["Earth's Moon", 'moon/'],
  ['Mars', 'mars/'],
  ['Jupiter', 'jupiter/'],
  ['Saturn', 'saturn/'],
  ['Uranus', 'uranus/'],
  ['Neptune', 'neptune/'],
  ['Exoplanets', 'exoplanets/'],
  ['Universe', 'universe/'],
].map(([title, path]) => ({ title, url: new URL(path, 'https://science.nasa.gov/').href }));
const titles = ['Preserving the open web', 'A practical guide to personal archives', 'Research notes and reading lists', 'Digital gardens that last', 'Building a searchable knowledge library', 'Web history as a personal resource', 'Open formats for long term storage'];
const server = createServer((req, res) => {
  const index = Number(new URL(req.url, 'http://localhost').pathname.split('/').at(-1)) || 0;
  const title = titles[index % titles.length];
  res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': ['reading_theme=paper; Path=/; SameSite=Lax', 'library_language=en; Path=/; SameSite=Lax', 'archive_session=gallery-public-sample; HttpOnly; Path=/; SameSite=Lax'] });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><style>body{background:#f2efe7;color:#243c35;font:20px/1.7 Georgia;margin:0}main{max-width:850px;margin:70px auto;padding:30px}small{font:14px sans-serif;letter-spacing:3px}h1{font-size:60px;line-height:1.1}aside{background:#dce6d9;padding:30px;border-radius:14px}</style><main><small>THE PUBLIC WEB · READING ROOM</small><h1>${title}</h1><p>A sample article served locally for real browser captures. This disposable reading collection demonstrates ArchiveBox without using private browsing data.</p><aside>Keep the pages that matter. Build a library you can revisit, search, and share.</aside><h2>A record worth keeping</h2><p>Independent websites hold stories, tutorials, research, and conversations. Preserving their context makes those ideas useful long after the original page changes.</p><p>Open formats and thoughtful organization help a personal archive remain accessible.</p></main></html>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let harness;
const screenshots = [];
async function installSingleFile(context) {
  // Use the real companion at the ID ArchiveBox contacts by default. Chrome
  // otherwise assigns a different ID for every temporary unpacked directory.
  const id = 'mpiodijhokgodhhofbcjdecpffjipkle';
  const dir = path.join(profile, 'singlefile');
  const crx = path.join(profile, 'singlefile.crx');
  const version = context.browser().version();
  execFileSync('curl', ['-fsSL', `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=${version}&acceptformat=crx3&x=id%3D${id}%26uc`, '-o', crx]);
  const key = chromeStoreKey(await readFile(crx), id);
  execFileSync('uv', ['run', '--no-project', 'python', '-m', 'zipfile', '-e', crx, dir]);
  await rm(path.join(dir, '_metadata'), { recursive: true, force: true });
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  expect(manifest.name).toBe('SingleFile');
  await writeFile(file, JSON.stringify({ ...manifest, key }));
  const cdp = await context.browser().newBrowserCDPSession();
  expect((await cdp.send('Extensions.loadUnpacked', { path: dir })).id).toBe(id);
  await cdp.detach();
  console.log(`Loaded SingleFile ${manifest.version}`);
  return id;
}

async function capture(page, id, title, source, url = page.url().replace(/^chrome-extension:\/\/[^/]+\//, '')) {
  const entry = { id, title, url, source, images: [] };
  // Capturing a background tab can stall Chromium's compositor on Linux.
  await page.bringToFront();
  await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible');
  const viewportOnly = ['saved-urls', 'edit-tags', 'export-menu'].includes(id);
  const popupScreen = id.startsWith('popup') ? await page.context().newCDPSession(page) : null;
  for (const size of sizes) {
    await page.setViewportSize({ width: size.width, height: size.height });
    if (popupScreen) {
      await popupScreen.send('Emulation.setTouchEmulationEnabled', { enabled: size.name !== 'desktop', maxTouchPoints: 5 });
      await popupScreen.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, screenWidth: size.width, screenHeight: size.height, deviceScaleFactor: 1, mobile: size.name === 'mobile' });
      expect(await page.locator('.archivebox-overlay').evaluate(element => element.getBoundingClientRect().width)).toBe(Math.min(size.width, 560));
    }
    await page.evaluate(() => document.fonts.ready);
    const file = `${id}-${size.name}.png`;
    if (popupScreen) {
      // The absolutely positioned Crawl menu can extend below the popup box.
      const clip = await page.locator('.archivebox-overlay').evaluate(el => ({
        x: 0, y: 0, width: el.offsetWidth, height: el.scrollHeight > el.offsetHeight ? el.scrollHeight + 8 : el.offsetHeight,
      }));
      await page.screenshot({ path: path.join(staging, file), clip, animations: 'disabled' });
    } else {
      // Keep the library at the same scale with or without a selection or popover.
      await page.screenshot({ path: path.join(staging, file), fullPage: !viewportOnly, animations: 'disabled' });
    }
    const png = await readFile(path.join(staging, file));
    if (viewportOnly) expect(png.readUInt32BE(20)).toBe(size.height);
    // Pages can serve an older PNG during a deploy even when the dimensions match.
    const sha256 = createHash('sha256').update(png).digest('hex');
    entry.images.push({ ...size, file, sha256, imageWidth: png.readUInt32BE(16), imageHeight: png.readUInt32BE(20) });
  }
  if (popupScreen) { await popupScreen.send('Emulation.clearDeviceMetricsOverride'); await popupScreen.send('Emulation.setTouchEmulationEnabled', { enabled: false }); await popupScreen.detach(); }
  const existing = screenshots.findIndex(item => item.id === id);
  if (existing >= 0) screenshots[existing] = entry; else screenshots.push(entry);
  console.log(`Captured ${id} (${sizes.length} viewports)`);
}
try {
  harness = await launchExtension(['cookies', 'tabs', 'scripting', 'history', 'bookmarks'], ['<all_urls>']);
  const { context, id } = harness;
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.setViewportSize(sizes[0]);
  await page.goto(`chrome-extension://${id}/options.html`);
  await page.evaluate(async bookmarks => {
    const folder = await chrome.bookmarks.create({ title: 'Public web reading list' });
    for (const bookmark of bookmarks) await chrome.bookmarks.create({ parentId: folder.id, ...bookmark });
  }, bookmarks);
  const article = await context.newPage();
  await article.setViewportSize(sizes[0]);
  for (let index = 0; index < titles.length; index++) await article.goto(`${base}/reading/${index}`);
  // Phone tabs use shorter labels, with the full section name in the title.
  const nav = name => page.getByRole('navigation').getByTitle(name, { exact: true }).click();
  await nav('Bulk Import URLs');
  await page.getByRole('button', { name: 'Load Browser Bookmarks', exact: true }).click();
  await expect(page.locator('.data-table tbody tr')).toHaveCount(bookmarks.length);
  await page.getByPlaceholder('tags,comma,separated', { exact: true }).fill('reading,research,public-web');
  await page.getByRole('checkbox', { name: 'Select all visible import URLs' }).check();
  await capture(page, 'import-bookmarks', 'Import browser bookmarks', 'src/options/OptionsApp.tsx');
  await page.getByRole('button', { name: `Import Selected (${bookmarks.length})`, exact: true }).click();
  await nav('Saved URLs');
  await expect(page.locator('.saved-url-table tbody tr')).toHaveCount(bookmarks.length);
  await capture(page, 'saved-urls', 'Saved URLs', 'src/options/OptionsApp.tsx');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Select all visible URLs' }).check();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await capture(page, 'export-menu', 'Export saved URLs and captures', 'src/options/OptionsApp.tsx');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('button', { name: 'Tags', exact: true }).click();
  const tagEditor = page.getByRole('dialog', { name: 'Edit Tags' });
  await expect(tagEditor.getByPlaceholder('Add tag')).toBeVisible();
  await expect(tagEditor.locator('.archivebox-tag-chip--current')).toHaveCount(3);
  await capture(page, 'edit-tags', 'Edit tags', 'src/options/OptionsApp.tsx');
  await page.getByRole('button', { name: 'cancel', exact: true }).click();
  await nav('Configuration');
  await capture(page, 'configuration', 'Configuration', 'src/options/OptionsApp.tsx');
  await nav('Cookies');
  await page.setViewportSize(sizes[0]);
  page.once('dialog', dialog => dialog.accept('Research'));
  await page.getByRole('button', { name: 'New Profile', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Research', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Refresh cookies', exact: true }).click();
  await expect(page.locator('.cookie-site[data-site="127.0.0.1"]')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Select all visible cookie domains' }).check();
  await page.getByRole('button', { name: 'Add to Research', exact: true }).click();
  await expect(page.locator('.cookie-site[data-site="127.0.0.1"] .cookie-saved')).toBeVisible();
  await page.reload();
  await nav('Cookies');
  await expect(page.getByRole('tab', { name: 'Research', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.cookie-site[data-site="127.0.0.1"] .cookie-saved')).toBeVisible();
  await capture(page, 'cookies', 'Archiving profile and imported browser cookies', 'src/options/OptionsApp.tsx');
  await nav('Bulk Import URLs');
  await page.getByRole('checkbox', { name: 'Show new only', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Load Browser History', exact: true }).click();
  await expect(page.locator('.data-table tbody tr').first()).toBeVisible();
  await capture(page, 'import-history', 'Import browser history', 'src/options/OptionsApp.tsx');
  const singleFileId = await installSingleFile(context);
  await article.bringToFront();
  await article.goto(articleUrl, { waitUntil: 'domcontentloaded' });
  await expect(article.locator('h1')).toHaveText(articleTitle);
  await article.evaluate(() => document.fonts.ready);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await expect(popup.locator('.archivebox-overlay__page-title')).toContainText(articleTitle);
  await expect(popup.locator('.archivebox-overlay__page-url code')).toHaveText(articleUrl);
  await popup.getByRole('button', { name: 'Screenshot', exact: true }).click();
  // The first viewport already enables the viewer. Wait for the scrolling
  // capture to finish before another action changes the active tab.
  await expect(popup.getByRole('status')).toHaveText('Saved local screenshot', { timeout: 30000 });
  await expect(popup.getByTitle('Open saved screenshot')).toBeVisible({ timeout: 30000 });
  await popup.getByRole('button', { name: 'MHTML', exact: true }).click();
  await expect(popup.getByTitle('Open saved MHTML snapshot')).toBeVisible();
  // The first capture opens SingleFile's permission page. Only approve this
  // disposable ArchiveBox install, and verify the resulting HTML in its viewer.
  const approvalOpened = context.waitForEvent('page');
  await popup.getByRole('button', { name: 'SingleFile', exact: true }).click();
  const approval = await approvalOpened;
  await approval.waitForURL(`chrome-extension://${singleFileId}/src/ui/pages/options.html?externalCaptureRequestId=*`);
  await expect(approval.locator('#externalCapturePendingRequest')).toHaveAttribute('data-extension-id', id);
  await approval.locator('#externalCaptureApproveButton').click();
  const html = popup.getByTitle('Open saved SingleFile HTML snapshot');
  await expect(html).toBeVisible({ timeout: 60000 });
  const htmlOpened = context.waitForEvent('page');
  await html.click();
  const htmlViewer = await htmlOpened;
  await expect(htmlViewer.frameLocator('.mhtml-viewer-frame').locator('h1')).toHaveText(articleTitle);
  await htmlViewer.close();
  const viewerOpened = context.waitForEvent('page');
  await popup.getByTitle('Open saved MHTML snapshot').click();
  const viewer = await viewerOpened;
  await expect(viewer.locator('.mhtml-viewer-frame')).toBeVisible();
  await capture(viewer, 'snapshot-viewer', 'Read a saved MHTML snapshot', 'src/options/OptionsApp.tsx');
  await viewer.close();
  const screenshotOpened = context.waitForEvent('page');
  await popup.getByTitle('Open saved screenshot').click();
  const screenshotViewer = await screenshotOpened;
  await expect(screenshotViewer.locator('.screenshot-viewer-frame')).toBeVisible();
  await capture(screenshotViewer, 'screenshot-viewer', 'View a saved screenshot', 'src/options/OptionsApp.tsx');
  await screenshotViewer.close();
  await nav('Saved URLs');
  // Reloading to verify cookies cleared the library selection.
  await expect(page.locator('.saved-url-table tbody tr').first()).toBeVisible();
  await expect(page.locator('.saved-url-table tbody :checked')).toHaveCount(0);
  await capture(page, 'saved-urls', 'Saved URLs', 'src/options/OptionsApp.tsx');
  await popup.close();
  await withArchiveBox(async archivebox => {
    await nav('Configuration');
    const address = page.getByPlaceholder('http://localhost:5797 or https://archivebox.example.com');
    await address.fill(archivebox.server); await address.blur();
    const token = page.getByPlaceholder('... abcexamplekey1234 ...');
    await token.fill(archivebox.key); await token.blur();
    await expect.poll(() => page.evaluate(async () => Boolean((await chrome.storage.local.get('server_registry')).server_registry?.servers[0]?.token))).toBe(true);
    const agentPopup = await context.newPage();
    await article.bringToFront();
    await agentPopup.goto(`chrome-extension://${id}/popup.html`);
    await expect(agentPopup.locator('.archivebox-overlay__page-url code')).toHaveText(articleUrl);
    await expect(agentPopup.getByTitle('Open saved SingleFile HTML snapshot')).toBeVisible();
    await expect(agentPopup.locator('.archivebox-overlay__pill--archived')).toBeVisible({ timeout: 30000 });
    const aiButton = agentPopup.getByRole('button', { name: 'Ask AI about this capture', exact: true });
    await aiButton.click();
    await expect(aiButton).toHaveAttribute('aria-expanded', 'true');
    const prompt = agentPopup.getByPlaceholder('Archive this whole site...', { exact: true });
    await expect(prompt).toBeVisible();
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue('');
    await expect(agentPopup.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    await capture(agentPopup, 'popup-ai-task', 'Ask AI to archive this whole site', 'entrypoints/popup/main.tsx');
    await aiButton.click();
    await capture(agentPopup, 'popup', 'Save the current page', 'entrypoints/popup/main.tsx');
    await agentPopup.locator('.archivebox-overlay__crawl-button').click();
    await expect(agentPopup.getByRole('menuitem', { name: 'Crawl entire domain' })).toBeVisible();
    await capture(agentPopup, 'popup-crawl-menu', 'Choose crawl depth', 'entrypoints/popup/main.tsx');
    await agentPopup.locator('.archivebox-overlay__crawl-button').click();
    await agentPopup.getByRole('button', { name: 'Delete everywhere', exact: true }).click();
    await expect(agentPopup.getByRole('heading', { name: 'Deleted everywhere', exact: true })).toBeVisible();
    await capture(agentPopup, 'popup-deleted', 'Deleted capture with restore and options', 'entrypoints/popup/main.tsx');
    await agentPopup.close();
  });
  const stores = [
    ['chrome-web-store', 'Chrome Web Store', 'https://chromewebstore.google.com/detail/archivebox-exporter/habonpimjphpdnmcfkaockjnffodikoj?hl=en', /Add to Chrome/],
    ['firefox-add-ons', 'Firefox Add-ons', 'https://addons.mozilla.org/en-US/firefox/addon/archivebox-exporter/', /Download Firefox|Add to Firefox/],
  ];
  let previousStores;
  for (const [key, title, url, action] of stores) {
    const store = await context.newPage();
    try {
      await store.setViewportSize(sizes[0]);
      const response = await store.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
      const challenge = /client challenge/i.test(await store.title()) ||
        /captcha|access denied|verify you are human/i.test(await store.locator('body').innerText());
      if (response?.ok() && !challenge) {
        await expect(store).toHaveTitle(/ArchiveBox/i);
        await expect(store.locator('body')).toContainText(action);
        await capture(store, key, title, null, url);
        screenshots.at(-1).capturedAt = new Date().toISOString();
        continue;
      }

      // A store rejecting automation must not hold back the extension UI.
      // Keep the last validated listing, not a screenshot of its error page.
      const reason = challenge ? 'presented a bot challenge' : `returned HTTP ${response?.status()}`;
      if (!previousStores) {
        const previous = path.join(profile, 'previous-screenshots');
        execFileSync('python3', [path.join(root, 'docs/site/restore-screenshots.py'), previous], { stdio: 'inherit' });
        previousStores = { previous, manifest: JSON.parse(await readFile(path.join(previous, 'manifest.json'), 'utf8')) };
      }
      const { previous, manifest } = previousStores;
      const listing = manifest.screenshots.find(item => item.id === key && item.url === url && item.source === null);
      if (!listing || listing.images.length !== sizes.length || !sizes.every(size =>
        listing.images.some(image => image.name === size.name && image.width === size.width &&
          image.height === size.height && image.file === `${key}-${size.name}.png`))) {
        throw new Error(`${title} ${reason} and has no complete previous capture`);
      }
      for (const {file} of listing.images) await cp(path.join(previous, file), path.join(staging, file));
      screenshots.push({ ...listing, capturedAt: listing.capturedAt || manifest.generatedAt });
      console.warn(`::warning::${title} ${reason}; retained its capture from ${screenshots.at(-1).capturedAt}`);
    } finally {
      await store.close();
    }
  }
  const version = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
  const revision = process.env.GITHUB_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  await writeFile(path.join(staging, 'manifest.json'), JSON.stringify({ version, revision, generatedAt: new Date().toISOString(), screenshots }, null, 2) + '\n');
  await mkdir(output, { recursive: true });
  await cp(staging, output, { recursive: true });
  console.log(`Published ${screenshots.length * sizes.length} real browser screenshots to ${output}`);
} catch (error) {
  // Keep failure evidence without publishing an incomplete gallery manifest.
  await mkdir(path.join(root, 'tmp/screenshot-capture-failure'), { recursive: true });
  await cp(staging, path.join(root, 'tmp/screenshot-capture-failure'), { recursive: true });
  throw error;
} finally {
  await harness?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
