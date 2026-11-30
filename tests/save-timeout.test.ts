import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { launchExtension, readSnapshots, seedExtensionStorage } from './helpers/extension';

test('a stalled server submission reports its timeout without losing the local save or retrying', async () => {
  let posts = 0;
  const fixture = createServer((request, response) => {
    if (request.url === '/api/v1/cli/add' && request.method === 'POST') {
      posts++;
      request.resume();
      return;
    }
    if (request.url?.startsWith('/api/')) {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"items":[],"total_items":0}');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Local archive fixture</title>');
  });
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const port = (fixture.address() as { port: number }).port;
  const targetURL = `http://127.0.0.1:${port}/article`;
  const harness = await launchExtension(['tabs'], ['<all_urls>']);
  try {
    const options = await harness.context.newPage();
    await options.goto(`chrome-extension://${harness.id}/options.html`);
    const id = '00000000-0000-4000-8000-000000000001';
    await seedExtensionStorage(options, {
      server_registry: { schema_version: 1, servers: [{ id, name: 'Fixture', server: `http://localhost:${port}`, token: 'fixture-key', persona: 'Default' }],
        active_server_id: id, default_server_ids: [id] },
      server_policies: { [id]: { upload_metadata_to_server: true } },
    });
    const page = await harness.context.newPage();
    await page.goto(targetURL);
    const popup = await harness.context.newPage();
    await page.bringToFront();
    await popup.goto(`chrome-extension://${harness.id}/popup.html`);
    await expect.poll(() => posts).toBe(1);
    await expect(popup.getByText(/Saved locally. Failed to archive on server:.*timed out/i)).toBeVisible({ timeout: 13000 });
    expect((await readSnapshots(options)).some(item => item.url === targetURL)).toBe(true);
    expect(posts).toBe(1);
  } finally {
    await harness.close();
    fixture.closeAllConnections();
    await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
});
