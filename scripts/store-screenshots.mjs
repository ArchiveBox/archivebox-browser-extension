/** Prepare publisher uploads from the same validated desktop captures as Pages. */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const gallery = path.resolve(process.argv[2] || 'docs/site/screenshots');
const output = path.resolve(process.argv[3] || '.output/store-screenshots');
const manifest = JSON.parse(await readFile(path.join(gallery, 'manifest.json')));
const desktop = new Map(manifest.screenshots.filter(item => item.source).map(item =>
  [item.id, item.images.find(image => image.name === 'desktop')]));
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, args: JSON.parse(process.env.CHROME_ARGS_EXTRA || '[]') });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  for (const store of ['chrome', 'edge', 'firefox']) {
    const { screenshots, locales, storeLocales } = JSON.parse(await readFile(`docs/${store}/listing.json`));
    assert.equal(screenshots.length, 5);
    const dir = path.join(output, store);
    await mkdir(dir, { recursive: true });
    // The Chromium dashboards keep one set of images across languages.
    // Bundle the exact text with those images for future dashboard edits.
    if (store !== 'firefox') {
      for (const [locale, code] of Object.entries(storeLocales)) {
        await writeFile(path.join(dir, `description.${code}.txt`), locales[locale].description);
      }
    }
    for (const [position, entry] of screenshots.entries()) {
      const id = entry.feature ?? entry;
      const image = desktop.get(id);
      assert.equal(image?.file, `${id}-desktop.png`);
      const bytes = await readFile(path.join(gallery, image.file));
      const file = path.join(dir, `${position + 1}-${id}.png`);
      // Firefox accepts the original full-page images. The Chromium stores
      // require a fixed viewport, so keep the navigation and first rows visible.
      if (store === 'firefox') {
        await writeFile(file, bytes);
        continue;
      }
      await page.setContent(`<style>
        body {margin:0;display:grid;place-items:center;background:linear-gradient(135deg,#fbf4ea,#eadbc9 50%,#cfdfe4)}
        img {width:100%;height:100vh;object-fit:cover;object-position:top}
        .popup {width:75%;height:auto;border-radius:16px;box-shadow:0 24px 60px #30231638}
      </style><img class="${id}" src="data:image/png;base64,${bytes.toString('base64')}">`);
      await page.locator('img').evaluate(img => img.decode());
      const png = await page.screenshot({ path: file });
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1280, 800]);
      assert.equal(png[25], 2, 'Store screenshots must be RGB without an alpha channel');
    }
  }
  // Render both sizes from the same artwork so the browser preview stays
  // current without putting rendered tiles or screenshot bytes in Git.
  const artwork = await readFile('docs/chrome/promo.html', 'utf8');
  const saved = await readFile(path.join(gallery, desktop.get('saved-urls').file));
  const preview = `data:image/png;base64,${saved.toString('base64')}`;
  await page.setContent(artwork.replace('../site/screenshots/saved-urls-desktop.png', preview));
  assert.equal(await page.locator('image').getAttribute('href'), preview);
  for (const [name, width, height] of [['small', 440, 280], ['marquee', 1400, 560]]) {
    await page.setViewportSize({ width, height });
    const file = `${name}-promotional-tile-graphic-${width}x${height}.png`;
    const png = await page.screenshot({ path: path.join(output, 'chrome', file) });
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [width, height, 2]);
  }
  console.log(`Prepared store screenshots for ${manifest.version} (${manifest.revision}) in ${output}`);
} finally {
  await browser.close();
}
