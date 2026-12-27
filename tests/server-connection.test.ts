import { fileURLToPath } from 'node:url';
import { test as coreTest, withArchiveBox } from './helpers/archivebox';
import { expect, test } from '@playwright/test';
import { launchExtension, waitForSavedSettings } from './helpers/extension';
import type { ServerRegistry } from '../src/lib/types';

type ConnectionBarrier = typeof globalThis & {
  chrome: typeof browser;
  serverRefreshBlocked: Promise<void>;
  releaseServerRefresh: () => void;
};

test('an API key cannot save before its new server identity has loaded', async () => {
  const harness = await launchExtension();
  const server = 'http://127.0.0.1:1';
  const keyValue = 'synthetic-fixture-key';
  try {
    const options = await harness.context.newPage();
    await options.goto(`chrome-extension://${harness.id}/options.html#Configuration`);
    const url = options.getByRole('textbox', { name: 'ArchiveBox Server URL' });
    const key = options.getByLabel('API Key', { exact: true });
    await options.evaluate(server => {
      const fixture = globalThis as ConnectionBarrier;
      fixture.serverRefreshBlocked = new Promise<void>(acquired => {
        const onChange: Parameters<typeof fixture.chrome.storage.onChanged.addListener>[0] = (changes, area) => {
          const registry = changes.server_registry?.newValue as ServerRegistry | undefined;
          if (area !== 'local' || !registry?.servers.some(item => item.server === server)) return;
          fixture.chrome.storage.onChanged.removeListener(onChange);
          // The settings save has persisted, but its subsequent settings read
          // uses this real shared lock. Hold that refresh until the test checks
          // that the dependent API-key input is still unavailable.
          void navigator.locks.request('archivebox-storage-migration', () => new Promise<void>(release => {
            fixture.releaseServerRefresh = release;
            acquired();
          }));
        };
        fixture.chrome.storage.onChanged.addListener(onChange);
      });
    }, server);
    await url.fill(server);
    await url.blur();
    await options.evaluate(() => (globalThis as ConnectionBarrier).serverRefreshBlocked);
    try {
      await expect(key).toBeDisabled();
    } finally {
      await options.evaluate(() => (globalThis as ConnectionBarrier).releaseServerRefresh());
    }
    await key.fill(keyValue);
    await key.blur();
    await waitForSavedSettings(options);
    await options.reload();
    await expect(url).toHaveValue(server);
    await expect(key).toHaveValue(keyValue);
  } finally { await harness.close(); }
});

coreTest('discover a server before selecting it and keep loopback addresses off guest QR codes', async ({ archivebox }) => {
  const harness = await launchExtension([], ['http://localhost/*']);
  try {
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.id}/options.html#Configuration`);
    const server = page.getByLabel('ArchiveBox Server URL', { exact: true });
    const previous = await server.inputValue();
    await page.getByRole('button', { name: 'Enter addresses' }).click();
    await page.getByLabel('Server hostnames or IP addresses').fill(archivebox.server);
    const request = page.waitForRequest(archivebox.server + '/api/v1/openapi.json');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const headers = await (await request).allHeaders();
    for (const name of ['authorization', 'cookie', 'x-archivebox-api-key']) expect(headers[name]).toBeUndefined();
    const use = page.getByRole('button', { name: 'Use server' });
    await expect(use).toBeVisible();
    await expect(server).toHaveValue(previous);
    await expect(page.getByRole('button', { name: 'Show QR code' })).toHaveCount(0);
    await use.click();
    await waitForSavedSettings(page);
    await page.reload();
    await expect(server).toHaveValue(archivebox.server);
    await expect(page.getByLabel('API Key', { exact: true })).toHaveValue('');
  } finally {
    await harness.close();
  }
});

coreTest('switch saved servers without moving API keys to another server', async ({ archivebox }) => {
  const harness = await launchExtension([], ['http://localhost/*']);
  try {
    await withArchiveBox(async other => {
      const page = await harness.context.newPage();
      await page.goto('chrome-extension://' + harness.id + '/options.html#Configuration');
      const url = page.getByLabel('ArchiveBox Server URL', { exact: true });
      const key = page.getByLabel('API Key', { exact: true });
      for (const account of [archivebox, other]) {
        await url.fill(account.server);
        await url.blur();
        await waitForSavedSettings(page);
        expect(await key.inputValue() === '').toBe(true);
        await key.fill(account.key);
        await key.blur();
        await waitForSavedSettings(page);
      }
      const choices = page.getByRole('group', { name: 'Server', exact: true });
      await expect(choices.getByRole('button', { name: /Localhost/ })).toHaveCount(2);
      for (const account of [archivebox, other]) {
        await choices.getByTitle(account.server).click();
        await waitForSavedSettings(page);
        await page.reload();
        await expect(choices.getByTitle(account.server)).toHaveAttribute('aria-pressed', 'true');
        await expect(url).toHaveValue(account.server);
        expect(await key.inputValue() === account.key).toBe(true);
        await page.getByRole('button', { name: 'Test', exact: true }).nth(1).click();
        await expect(page.getByText(/API key is valid:/)).toBeVisible();
      }
    }, fileURLToPath(new URL('./archivebox-server', import.meta.url)));
  } finally { await harness.close(); }
});
