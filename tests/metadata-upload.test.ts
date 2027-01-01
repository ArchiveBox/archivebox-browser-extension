import { expect } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import type { ServerRegistry, ServerPolicy } from '../src/lib/types';
import { test } from './helpers/archivebox';
import { launchExtension, readSnapshots, waitForSavedSettings } from './helpers/extension';

test('snapshot metadata upload follows artifact settings and keeps the root at depth zero for every crawl depth', async ({ archivebox }, testInfo) => {
  const source = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<title>Local only</title><p>local only</p>');
  });
  await new Promise<void>(resolve => source.listen(0, '127.0.0.1', resolve));
  const address = source.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  const origin = `http://127.0.0.1:${address.port}`;
  const harness = await launchExtension(['tabs'], ['<all_urls>']);
  try {
    const options = await harness.context.newPage();
    await options.goto(`chrome-extension://${harness.id}/options.html`);
    await options.getByRole('button', { name: 'Settings', exact: true }).click();
    await options.getByLabel('ArchiveBox Server URL', { exact: true }).fill(archivebox.server);
    await options.getByLabel('ArchiveBox Server URL', { exact: true }).blur();
    await options.getByLabel('API Key', { exact: true }).fill(archivebox.key);
    await options.getByLabel('API Key', { exact: true }).blur();
    await options.getByLabel('Save viewport screenshots locally', { exact: true }).uncheck();
    await options.getByLabel('Save MHTML snapshots locally', { exact: true }).uncheck();
    await waitForSavedSettings(options);

    const metadata = options.getByLabel('Upload snapshot metadata to server', { exact: true });
    const artifacts = ['Upload viewport screenshots to server', 'Upload full-page screenshots to server', 'Upload MHTML snapshots to server']
      .map(label => options.getByLabel(label, { exact: true }));
    await expect(options.getByText('Included', { exact: true })).toHaveCount(0);
    await expect(metadata).toBeChecked();
    await expect(artifacts[0]!).toBeChecked();
    await options.locator('.capture-grid').screenshot({ path: testInfo.outputPath('metadata-upload.png') });

    // Artifacts upload into the server's snapshot, so they stop with metadata...
    await metadata.uncheck();
    for (const artifact of artifacts) await expect(artifact).not.toBeChecked();
    // ...and turning any of them on turns metadata back on.
    await artifacts[2]!.check();
    await expect(metadata).toBeChecked();
    await metadata.uncheck();
    await waitForSavedSettings(options);
    await options.reload();
    await options.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(metadata).not.toBeChecked();
    for (const artifact of artifacts) await expect(artifact).not.toBeChecked();

    // With metadata upload off, each popup must save locally until Sync is clicked.
    const target = await harness.context.newPage();
    // The snapshots API omits depth. Inspect the actual root while no runner
    // can create it before the metadata upload and mask the bug (#68).
    if (!archivebox.collection) throw new Error('Set ARCHIVEBOX_TEST_COLLECTION for the test server');
    const db = new DatabaseSync(archivebox.collection + '/index.sqlite3', { readOnly: true });
    try {
      const roots = db.prepare(`SELECT c.max_depth, s.depth FROM core_snapshot s
        JOIN crawls_crawl c ON c.id = s.crawl_id WHERE s.url = ?`);
      for (const depth of [0, 1, 2, 3, 4]) {
        // A fresh URL exercises initial submission. Editing a saved crawl uses PATCH.
        const url = `${origin}/local-only/${depth}`;
        await target.goto(url);
        const popup = await harness.context.newPage();
        await target.bringToFront();
        await popup.goto(`chrome-extension://${harness.id}/popup.html`);
        await expect(popup.getByText('Saved locally. Server upload is turned off.', { exact: true })).toBeVisible();
        await expect.poll(async () => (await readSnapshots(options)).some(item => item.url === url)).toBe(true);
        expect((await readSnapshots(options)).find(item => item.url === url)?.remote_copies || {}).toEqual({});
        expect((await archivebox.api(`/api/v1/core/snapshots?url=${encodeURIComponent(url)}`)).items).toEqual([]);

        await popup.getByRole('button', { name: 'Crawl', exact: true }).click();
        await popup.getByRole('menuitem', { name: new RegExp(`^Depth ${depth}:`) }).click();
        await expect(popup.getByRole('button', { name: depth ? `Crawl Depth: ${depth}` : 'Crawl', exact: true })).toBeEnabled();
        await expect(popup.getByText('Saved locally. Server upload is turned off.', { exact: true })).toBeVisible();
        await popup.getByTitle('Sync to ArchiveBox server', { exact: true }).click();
        await expect.poll(async () => (await archivebox.api(`/api/v1/core/snapshots?url=${encodeURIComponent(url)}`)).items.length, { timeout: 30_000 }).toBe(1);
        expect(roots.all(url)).toEqual([{ max_depth: depth, depth: 0 }]);
        await popup.close();
      }
    } finally { db.close(); }
  } finally {
    await harness.close();
    await new Promise<void>((resolve, reject) => source.close(error => error ? reject(error) : resolve()));
  }
});

test('server policy saves preserve local capture edits waiting for storage', async ({ archivebox }) => {
  const harness = await launchExtension(['tabs'], ['<all_urls>']);
  try {
    const options = await harness.context.newPage();
    await options.goto(`chrome-extension://${harness.id}/options.html`);
    await options.getByRole('button', { name: 'Settings', exact: true }).click();
    await options.getByLabel('ArchiveBox Server URL', { exact: true }).fill(archivebox.server);
    await options.getByLabel('ArchiveBox Server URL', { exact: true }).blur();
    await waitForSavedSettings(options);

    // Contend for the real settings lock while a separate server-registry write
    // completes. No API/storage implementation is replaced or intercepted.
    await options.evaluate(() => new Promise<void>(acquired => {
      void navigator.locks.request('archivebox-config', () => new Promise<void>(release => {
        (globalThis as typeof globalThis & { releaseConfigLock: () => void }).releaseConfigLock = release;
        acquired();
      }));
    }));
    const viewport = options.getByLabel('Save viewport screenshots locally', { exact: true });
    const metadata = options.getByLabel('Upload snapshot metadata to server', { exact: true });
    await viewport.uncheck();
    await expect(options.locator('main.app')).toHaveAttribute('aria-busy', 'true');
    await metadata.uncheck();
    await expect.poll(() => options.evaluate(async () => {
      const api = (globalThis as typeof globalThis & { chrome: typeof browser }).chrome;
      const { server_registry, server_policies } = await api.storage.local.get(['server_registry', 'server_policies']);
      const registry = server_registry as ServerRegistry;
      return (server_policies as Record<string, ServerPolicy>)[registry.active_server_id!]!.upload_metadata_to_server;
    })).toBe(false);
    await expect(viewport).not.toBeChecked();
    await options.evaluate(() => (globalThis as typeof globalThis & { releaseConfigLock: () => void }).releaseConfigLock());
    await waitForSavedSettings(options);
    await options.reload();
    await options.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(viewport).not.toBeChecked();
    await expect(metadata).not.toBeChecked();
  } finally { await harness.close(); }
});
