import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { launchExtension, readSnapshots, seedExtensionStorage, waitForSavedSettings } from './helpers/extension';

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
    await options.getByRole('button', { name: 'Settings', exact: true }).click();
    await options.getByLabel('Save viewport screenshots locally', { exact: true }).uncheck();
    await options.getByLabel('Save MHTML snapshots locally', { exact: true }).uncheck();
    const showRegex = async () => {
      for (const group of ['Sites to save', 'Sites to skip']) {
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
      await options.getByRole('button', { name: 'Settings', exact: true }).click();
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
    const allow = page.getByRole('group', { name: 'Sites to save' });
    const deny = page.getByRole('group', { name: 'Sites to skip' });
    const entries = allow.getByRole('textbox');
    await expect(allow.getByRole('tab', { name: 'Normal' })).toHaveAttribute('aria-selected', 'true');
    await expect(allow.getByRole('button', { name: /Add rules|Replace rules/ })).toHaveCount(0);
    await entries.fill('news.ycombinator.com\nhttps://archive.org/details\nnews.ycombinator.com');
    await entries.blur();
    await expect(entries).toHaveValue('news.ycombinator.com\narchive.org/details');
    await entries.fill((await entries.inputValue()) + '\ngithub.com/ArchiveBox/*');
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
    await expect(entries).toHaveValue('news.ycombinator.com\narchive.org/details\ngithub.com/ArchiveBox/*');
    await entries.fill('bad domain');
    await entries.blur();
    await expect(allow.getByRole('alert')).toContainText('bad domain');
    await allow.getByRole('tab', { name: 'Regex' }).click();
    await expect(regex).toHaveValue('(?:/docs|/blog)$\n' + lines.join('\n'));
    await allow.getByRole('tab', { name: 'Normal' }).click();
    await entries.fill('archivebox.io');
    await allow.getByRole('tab', { name: 'Regex' }).click();
    await expect(regex).toHaveValue(/^\(\?:\/docs\|\/blog\)\$\n\^https\?.*archivebox\\\.io[^\n]*$/);
    await waitForSavedSettings(page);
    await page.reload();
    await expect(allow.getByRole('textbox')).toHaveValue('archivebox.io');
  } finally { await harness.close(); }
});

test('category switches keep personal rules intact and separate posts from messages', async () => {
  const harness = await launchExtension();
  try {
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.id}/options.html#Configuration`);
    const allow = page.getByRole('group', { name: 'Sites to save' });
    const deny = page.getByRole('group', { name: 'Sites to skip' });
    const social = allow.getByRole('checkbox', { name: 'Social media posts', exact: true });
    const messages = deny.getByRole('checkbox', { name: 'Direct messages', exact: true });
    const sources = allow.locator('.rule-preset a[target="_blank"]');
    await expect(sources).toHaveCount(31);
    const links = await sources.evaluateAll(items => items.map(item => item.getAttribute('href')));
    expect(new Set(links).size).toBe(31);
    const socialSource = sources.filter({ hasText: 'twitter.com' });
    await expect(socialSource).toHaveAttribute('href', /^https:\/\/github\.com\/ArchiveBox\/archivebox-browser-extension\/blob\/[^/]+\/src\/lib\/urlPresets\.ts#L\d+/);
    await socialSource.hover();
    await expect(socialSource).toHaveCSS('text-decoration-line', 'underline');
    await allow.getByRole('searchbox').click();
    await page.keyboard.press('Tab');
    await expect(socialSource).toBeFocused();
    await expect(socialSource).toHaveCSS('text-decoration-line', 'none');
    await expect(social).not.toBeChecked();
    await allow.getByRole('tab', { name: 'Regex' }).click();
    const regex = allow.getByRole('textbox');
    await regex.fill('^https://x\\.com/');
    await social.check();
    await deny.getByRole('searchbox').fill('whatsapp');
    await messages.check();
    await waitForSavedSettings(page);
    await page.reload();
    await expect(social).toBeChecked();
    await expect(messages).toBeChecked();
    await expect(page.getByLabel('Enable automatic archiving')).not.toBeChecked();
    await page.getByLabel('Test URL', { exact: true }).fill('https://x.com/messages/1234');
    await page.getByRole('button', { name: 'Submit Test' }).click();
    await expect(page.getByText('URL is excluded from auto-archiving')).toBeVisible();
    await allow.getByRole('button', { name: 'Remove Social media posts' }).click();
    await expect(social).not.toBeChecked();
    await allow.getByRole('tab', { name: 'Regex' }).click();
    await expect(regex).toHaveValue('^https://x\\.com/');
    await expect(messages).toBeChecked();
  } finally { await harness.close(); }
});

test('four starting sites and private exclusions persist independently of custom rules', async () => {
  const harness = await launchExtension(['tabs'], ['<all_urls>']);
  try {
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.id}/options.html#Configuration`);
    const allow = page.getByRole('group', { name: 'Sites to save' });
    const deny = page.getByRole('group', { name: 'Sites to skip' });
    const enabled = page.getByLabel('Enable automatic archiving', { exact: true });
    await expect(enabled).not.toBeChecked();
    await expect(allow.getByText('ArchiveBox will automatically save URLs you visit on these sites as you browse.', { exact: true })).toBeVisible();
    await expect(deny.getByText("ArchiveBox will not archive these URLs automatically, even on sites you've added to the \"Sites to Save\" list above. (You can still archive them manually however.)", { exact: true })).toBeVisible();
    await expect(allow.getByRole('checkbox', { checked: true })).toHaveCount(4);
    for (const name of ['Wikipedia', 'GitHub', 'Hacker News', 'Internet Archive']) {
      await expect(allow.getByRole('checkbox', { name, exact: true })).toBeChecked();
    }
    await expect(allow.getByRole('checkbox')).toHaveCount(31);
    await expect(deny.getByRole('checkbox')).toHaveCount(31);
    for (const name of ['Login & logout', 'Gmail', 'Banking & payments', 'Health portals', 'Direct messages', 'Office documents']) {
      await expect(deny.getByRole('checkbox', { name, exact: true })).toBeChecked();
    }
    await enabled.click();
    await expect(enabled).toBeChecked();
    await waitForSavedSettings(page);
    await page.reload();
    await expect(allow.getByRole('checkbox', { checked: true })).toHaveCount(4);
    await allow.getByRole('checkbox', { name: 'GitHub', exact: true }).uncheck();
    await deny.getByRole('checkbox', { name: 'Gmail', exact: true }).uncheck();
    await waitForSavedSettings(page);
    await page.reload();
    await expect(allow.getByRole('checkbox', { checked: true })).toHaveCount(3);
    await expect(allow.getByRole('checkbox', { name: 'GitHub', exact: true })).not.toBeChecked();
    await expect(deny.getByRole('checkbox', { name: 'Gmail', exact: true })).not.toBeChecked();
    await expect(deny.getByRole('checkbox', { name: 'Email & inboxes', exact: true })).toBeChecked();
    await expect(enabled).toBeChecked();
  } finally { await harness.close(); }
});

test('an older explicit match expression never gains extra allowed sites', async () => {
  const harness = await launchExtension();
  try {
    const page = await harness.context.newPage();
    const url = `chrome-extension://${harness.id}/options.html#Configuration`;
    await page.goto(url);
    await expect(page.getByLabel('Enable automatic archiving')).toBeVisible();
    await seedExtensionStorage(page, { match_urls: '^https://arxiv\\.org/', exclude_urls: '/account/', enable_auto_archive: true });
    await page.reload();
    const allow = page.getByRole('group', { name: 'Sites to save' });
    await expect(allow.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await allow.getByRole('tab', { name: 'Regex' }).click();
    await expect(allow.getByRole('textbox')).toHaveValue('^https://arxiv\\.org/');
    await expect(page.getByRole('group', { name: 'Sites to skip' }).getByRole('checkbox', { name: 'Gmail' })).toBeChecked();
    await expect(page.getByRole('button', { name: 'Remove /account/' })).toBeVisible();
  } finally { await harness.close(); }
});

test('NSFW previews stay blurred on click, search and switch changes', async () => {
  const harness = await launchExtension();
  try {
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.id}/options.html#Configuration`);
    for (const name of ['Sites to skip', 'Sites to save']) {
      const group = page.getByRole('group', { name });
      const toggle = group.getByRole('checkbox', { name: 'NSFW' });
      const row = group.locator('.rule-preset').filter({ has: page.getByRole('checkbox', { name: 'NSFW' }) });
      await expect(row).toBeVisible();
      const preview = row.locator('.rule-preset-preview');
      await expect(preview).toHaveCSS('filter', 'blur(4px)');
      const switches = await group.getByRole('checkbox').evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
      expect(switches.indexOf('NSFW')).toBeGreaterThan(0);
      expect(switches.indexOf('NSFW')).toBeLessThan(switches.length - 1);
      const active = name === 'Sites to skip';
      await expect(toggle).toBeChecked({ checked: active });
      await group.getByRole('searchbox').fill('onlyfans');
      await expect(toggle).toHaveCount(0);
      await group.getByRole('searchbox').fill('onlyfans.com');
      await expect(preview).toHaveCSS('filter', 'blur(4px)');
      await expect(preview).toHaveAttribute('inert', '');
      await expect(row.getByRole('link')).toHaveAttribute('href', /urlPresetDomains\.ts#L\d+/);
      const [source] = await Promise.all([harness.context.waitForEvent('page'), row.locator('small').click()]);
      await source.close();
      await expect(preview).toHaveCSS('filter', 'blur(4px)');
      await expect(row.locator('button, svg')).toHaveCount(0);
      await expect(row).not.toContainText(/[a-f0-9]{64}|onlyfans\.com/i);
      await expect(toggle).toBeChecked({ checked: active });
      await group.getByRole('searchbox').fill('NSFW');
      await expect(preview).toHaveCSS('filter', 'blur(4px)');
      await toggle.click();
      await expect(toggle).toBeChecked({ checked: !active });
      await expect(preview).toHaveCSS('filter', 'blur(4px)');
    }
  } finally { await harness.close(); }
});

test('presets without domains show examples and their full URL patterns', async () => {
  const harness = await launchExtension();
  try {
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.id}/options.html#Configuration`);
    const skip = page.getByRole('group', { name: 'Sites to skip' });
    for (const [name, example, pattern] of [
      ['Login & logout', '/login', 'access_token'],
      ['Passwords & signups', '/signup', 'registration'],
      ['Checkout & orders', '/checkout', 'billing'],
    ] as const) {
      const row = skip.locator('.rule-preset').filter({ has: page.getByRole('checkbox', { name }) });
      await expect(row).toContainText(example);
      await expect(row.getByRole('link')).toContainText(example);
      await row.locator('summary').click();
      await expect(row.locator('code')).toBeVisible();
      await expect(row.locator('code')).toContainText(pattern);
      await expect(row.getByRole('checkbox')).toBeChecked();
      await row.locator('summary').click();
    }
  } finally { await harness.close(); }
});

test('manual popup saves ask before writing skipped pages with automatic archiving off', async () => {
  const document = await readFile(new URL('./fixtures/auto-archive.html', import.meta.url));
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(document);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  const origin = 'http://127.0.0.1:' + address.port;
  const harness = await launchExtension(['tabs'], ['<all_urls>']);
  try {
    const options = await harness.context.newPage();
    const extension = 'chrome-extension://' + harness.id;
    await options.goto(extension + '/options.html#Configuration');
    await expect(options.getByLabel('Enable automatic archiving')).not.toBeChecked();
    const skip = options.getByRole('group', { name: 'Sites to skip' });
    await skip.getByRole('tab', { name: 'Regex' }).click();
    await skip.getByRole('textbox').fill('/family/\n\nnext=private');
    await waitForSavedSettings(options);
    const target = await harness.context.newPage();
    const messages: string[] = [];
    for (const path of ['/login/password?next=private', '/family/album']) {
      await target.goto(origin + path);
      for (const accept of [false, true]) {
        await target.bringToFront();
        const popup = await harness.context.newPage();
        popup.on('dialog', async dialog => {
          messages.push(dialog.message());
          if (accept) await dialog.accept();
          else await dialog.dismiss();
        });
        const before = messages.length;
        await popup.goto(extension + '/popup.html');
        await expect.poll(() => messages.length).toBe(before + 1);
        expect(messages.at(-1)).toContain('Sites to skip');
        expect(messages.at(-1)).toContain('127.0.0.1');
        expect(messages.at(-1)).not.toContain('next=private');
        expect(messages.at(-1)).toContain('ArchiveBox extension options');
        expect(messages.at(-1)).toContain('Automatic Archiving → Sites to skip');
        if (path.startsWith('/login')) {
          expect(messages.at(-1)).toContain('Login & logout');
          expect(messages.at(-1)).toContain('Passwords & signups');
          expect(messages.at(-1)).toContain('Custom rule (line 3)');
        } else expect(messages.at(-1)).toContain('Custom rule (line 1)');
        if (accept) {
          await expect.poll(async () => (await readSnapshots(options)).some(row => row.url === origin + path)).toBe(true);
          await popup.close();
        } else {
          await expect.poll(() => popup.isClosed()).toBe(true);
          expect((await readSnapshots(options)).some(row => row.url === origin + path)).toBe(false);
        }
        expect(messages).toHaveLength(before + 1);
      }
    }
    await target.goto(origin + '/news');
    const popup = await harness.context.newPage();
    popup.on('dialog', async dialog => { messages.push(dialog.message()); await dialog.dismiss(); });
    await popup.goto(extension + '/popup.html');
    await expect.poll(async () => (await readSnapshots(options)).map(row => row.url)).toContain(origin + '/news');
    expect(messages).toHaveLength(4);
  } finally {
    await harness.close();
    server.close();
  }
});
