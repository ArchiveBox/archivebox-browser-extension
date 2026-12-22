import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { launchExtension, readSnapshots, waitForSavedSettings } from './helpers/extension';

test('automatic archiving obeys changed URL patterns and the off switch', async () => {
  const document = await readFile(new URL('./fixtures/auto-archive.html', import.meta.url));
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(document);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  const origin = `http://127.0.0.1:${address.port}`;
  const harness = await launchExtension(['tabs'], ['<all_urls>']);
  try {
    const options = await harness.context.newPage();
    await options.goto(`chrome-extension://${harness.id}/options.html`);
    await options.getByRole('button', { name: 'Configuration', exact: true }).click();
    await options.getByLabel('Save viewport screenshots locally', { exact: true }).uncheck();
    await options.getByLabel('Save MHTML snapshots locally', { exact: true }).uncheck();
    const showRegex = async () => {
      for (const group of ['Allowlist', 'Denylist']) {
        await options.getByRole('group', { name: group }).getByRole('tab', { name: 'Regex' }).click();
      }
    };
    await showRegex();
    const match = options.getByLabel('Match URL regex', { exact: true });
    const exclude = options.getByLabel('Exclude URL regex', { exact: true });
    const enabled = options.getByLabel('Enable automatic archiving', { exact: true });
    const entries = () => readSnapshots(options);
    const visit = async (name: string) => {
      // Every visit checks the settings changed just before it.
      await waitForSavedSettings(options);
      const page = await harness.context.newPage();
      await page.goto(`${origin}/${name}`);
      await page.waitForTimeout(1000);
      await page.close();
    };
    await match.fill('.*');
    await enabled.click();
    await expect(enabled).toBeChecked();
    await visit('allowed');
    await expect.poll(entries).toEqual([expect.objectContaining({ url: `${origin}/allowed`, tags: ['auto-archived'] })]);
    for (const pattern of ['.*', '(.*)', '127\\.0\\.0\\.1', 'excluded|private']) {
      await exclude.fill('');
      await exclude.pressSequentially(pattern);
      await options.reload();
      await options.getByRole('button', { name: 'Configuration', exact: true }).click();
      await showRegex();
      await expect(exclude).toHaveValue(pattern);
      await visit('excluded');
      await visit('excluded-again');
      expect(await entries()).toHaveLength(1);
    }
    await exclude.fill('');
    await enabled.uncheck();
    await visit('disabled');
    expect(await entries()).toHaveLength(1);
    await enabled.click();
    await expect(enabled).toBeChecked();
    await match.fill('allowed$');
    await visit('unmatched');
    expect(await entries()).toHaveLength(1);
    await match.fill('.*');
    await exclude.fill('[');
    await visit('invalid-exclusion');
    expect(await entries()).toHaveLength(1);
    await exclude.fill('');
    await match.fill('[');
    await visit('invalid-match');
    expect(await entries()).toHaveLength(1);
    await match.fill('');
    await visit('empty-match');
    expect(await entries()).toHaveLength(1);
    await match.fill('.*');
    await visit('re-enabled');
    await expect.poll(entries).toHaveLength(2);
    await match.fill('never-match\n/multi-');
    await exclude.fill('never-match\nblocked$');
    await visit('multi-blocked');
    await visit('multi-allowed');
    await expect.poll(entries).toHaveLength(3);
    expect((await entries()).at(-1)?.url).toBe(origin + '/multi-allowed');
  } finally {
    await harness.close();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('automatic archiving combines domain and path rules, regex and presets across reloads', async () => {
  const harness = await launchExtension();
  try {
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.id}/options.html#Configuration`);
    const allow = page.getByRole('group', { name: 'Allowlist' });
    const deny = page.getByRole('group', { name: 'Denylist' });
    const entries = allow.getByRole('textbox');
    await expect(allow.getByRole('tab', { name: 'Normal' })).toHaveAttribute('aria-selected', 'true');
    await entries.fill('news.ycombinator.com\nhttps://archive.org/details\nnews.ycombinator.com');
    await allow.getByRole('button', { name: 'Add rules' }).click();
    await expect(entries).toHaveValue('');
    await allow.getByRole('combobox').selectOption('descendants');
    await entries.fill('https://github.com/ArchiveBox');
    await allow.getByRole('button', { name: 'Add rules' }).click();
    await allow.getByRole('tab', { name: 'Normal' }).press('ArrowRight');
    const regex = page.getByLabel('Match URL regex', { exact: true });
    const lines = (await regex.inputValue()).split('\n');
    expect(lines).toHaveLength(3);
    expect(new RegExp(lines[2]!).test('https://github.com/ArchiveBox/ArchiveBox')).toBe(true);
    expect(new RegExp(lines[2]!).test('https://github.com/ArchiveBoxExtra')).toBe(false);
    await regex.fill('(?:/docs|/blog)$\n' + lines.join('\n'));
    await allow.getByLabel('Wikipedia', { exact: true }).check();
    await deny.getByLabel('Login & logout', { exact: true }).check();
    await waitForSavedSettings(page);
    await page.reload();
    await expect(allow.getByLabel('Wikipedia', { exact: true })).toBeChecked();
    await expect(deny.getByLabel('Login & logout', { exact: true })).toBeChecked();
    await allow.getByLabel('Wikipedia', { exact: true }).uncheck();
    await allow.getByRole('tab', { name: 'Regex' }).click();
    await expect(regex).toHaveValue('(?:/docs|/blog)$\n' + lines.join('\n'));
    await expect(page.getByLabel('Enable automatic archiving')).not.toBeChecked();
    await page.getByLabel('Test URL', { exact: true }).fill('https://news.ycombinator.com/login');
    await page.getByRole('button', { name: 'Submit Test' }).click();
    await expect(page.getByText('URL is excluded from auto-archiving')).toBeVisible();
    await allow.getByRole('tab', { name: 'Normal' }).click();
    await entries.fill('bad domain');
    await allow.getByRole('button', { name: 'Replace rules' }).click();
    await expect(allow.getByRole('alert')).toContainText('bad domain');
    await expect(allow.getByRole('button', { name: 'Remove news.ycombinator.com' })).toBeVisible();
    await allow.getByRole('button', { name: 'Remove news.ycombinator.com' }).click();
    await expect(allow.getByRole('button', { name: 'Remove news.ycombinator.com' })).toHaveCount(0);
    await entries.fill('archivebox.io');
    await allow.getByRole('button', { name: 'Replace rules' }).click();
    await allow.getByRole('tab', { name: 'Regex' }).click();
    await expect(regex).toHaveValue(/^\^https\?.*archivebox\\\.io[^\n]*$/);
  } finally { await harness.close(); }
});
