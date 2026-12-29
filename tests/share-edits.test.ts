import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { launchExtension, readSnapshots, waitForSavedSettings } from './helpers/extension';

// Only run against two deliberately selected archives. Reusing the first
// archive for both connections would make isolation assertions meaningless.
const target = process.env.ARCHIVEBOX_SHARE_URL;
if (target) test('mixed share edits preserve one crawl per destination', async ({}, info) => {
  const destinations = await Promise.all(['ARCHIVEBOX_TEST_', 'ARCHIVEBOX_TEST_SECOND_'].map(async prefix => ({
    server: new URL(process.env[prefix + 'SERVER']!).origin,
    key: (await readFile(process.env[prefix + 'KEY_FILE']!, 'utf8')).trim(),
  })));
  expect(destinations[0]!.server).not.toBe(destinations[1]!.server);
  const harness = await launchExtension(['tabs'], destinations.map(item => item.server + '/*'));
  try {
    const options = await harness.context.newPage();
    await options.goto('chrome-extension://' + harness.id + '/options.html#Configuration');
    for (const account of destinations) {
      const url = options.getByLabel('ArchiveBox Server URL', { exact: true });
      const key = options.getByLabel('API Key', { exact: true });
      await url.fill(account.server);
      await url.blur();
      await waitForSavedSettings(options);
      expect(await key.inputValue() === '').toBe(true);
      await key.fill(account.key);
      await key.blur();
      await waitForSavedSettings(options);
    }
    const source = await harness.context.newPage();
    const popup = await harness.context.newPage();
    await source.goto(target, { waitUntil: 'domcontentloaded' });
    await source.bringToFront();
    await popup.goto('chrome-extension://' + harness.id + '/popup.html');
    const picker = popup.getByRole('combobox', { name: 'Server' });
    const crawl = popup.locator('.archivebox-overlay__crawl-button');
    const persona = popup.getByRole('button', { name: 'Persona', exact: true });
    const ids = new Map<string, string>();
    async function check(action?: string) {
      await expect(picker).toBeEnabled();
      const id = await picker.inputValue();
      const copy = async () => (await readSnapshots(options)).find(item => item.url === source.url())?.remote_copies?.[id];
      await expect.poll(async () => (await copy())?.crawl_id).toBeTruthy();
      const receipt = (await copy())!;
      const previous = ids.get(id);
      ids.set(id, receipt.crawl_id!);
      const destination = destinations.find(item => item.server === new URL(receipt.submitted_to).origin)!;
      if (previous && !receipt.supports_crawl_edits && (action === 'persona' || action === 'depth')) {
        expect(receipt.crawl_id).not.toBe(previous);
        const removed = await fetch(destination.server + '/api/v1/crawls/crawl/' + previous, {
          redirect: 'error', headers: { Authorization: 'Bearer ' + destination.key },
        });
        expect(removed.status).toBe(404);
      } else if (previous) expect(receipt.crawl_id).toBe(previous);
      const response = await fetch(destination.server + '/api/v1/crawls/crawl/' + receipt.crawl_id, {
        redirect: 'error', headers: { Authorization: 'Bearer ' + destination.key },
      });
      expect(response.status).toBe(200);
      const remote = await response.json();
      expect(remote.id).toBe(receipt.crawl_id);
      expect(remote.max_depth).toBe(receipt.depth);
      // 0.9.77 omits persona_name from the crawl readback.
      if (receipt.supports_crawl_edits || 'persona_name' in remote) expect(remote.persona_name).toBe(receipt.persona);
      expect(remote.tags_str.split(',').filter(Boolean).sort()).toEqual([...(receipt.tags || [])].sort());
      await expect(popup.getByRole('alert')).toHaveCount(0);
    }
    await check();
    for (let round = 0; round < 3; round++) {
      const remaining = ['server', 'depth', 'tags', 'persona'];
      while (remaining.length) {
        const action = remaining.splice(Math.floor(Math.random() * remaining.length), 1)[0]!;
        await test.step(action, async () => {
          if (action === 'server') {
            const other = await picker.locator('option:not(:checked)').first().getAttribute('value');
            await picker.selectOption(other!);
            await expect(picker).toHaveValue(other!);
          } else if (action === 'depth') {
            await crawl.click();
            await popup.getByRole('menuitem', { name: /Depth [01]:/ }).and(popup.locator('button:not(.selected)')).click();
          } else if (action === 'tags') {
            const input = popup.getByPlaceholder('+ tag');
            await input.fill('research-' + round);
            await input.press('Enter');
          } else {
            await persona.click();
            const mode = popup.getByRole('checkbox', { name: 'Sync site cookies' });
            const name = await mode.isChecked() ? 'Anonymous' : 'Default';
            await mode.click();
            if (name === 'Default') {
              await expect(popup.locator('[data-persona][aria-pressed=true]')).toHaveCount(0);
              await popup.screenshot({ path: info.outputPath('persona-' + round + '.png') });
              await popup.locator('[data-persona="Default"]').click();
            }
            await expect(persona).toContainText(name);
            if (name === 'Anonymous') await persona.click();
          }
          await check(action);
        });
      }
    }
    expect(ids.size).toBe(2);
  } finally { await harness.close(); }
});
