import { defaultExclusions, defaultInclusions, urlPresets, type UrlPreset } from '../src/lib/urlPresets';
import { expect, test } from '@playwright/test';
import { actionMenuItems, isClickedPageTab, menuAction, pageSaveId } from '../src/lib/actionMenuItems';
import { siteCookieSource, siteHostname, siteRulePatch, siteUrlPattern, urlRulesMatch, composeUrlRule, describeUrlRule } from '../src/lib/siteRules';

test('native-menu domain rules match exact hosts, never substring lookalikes', () => {
  const pattern = new RegExp(siteUrlPattern('www.example.com'));
  expect(pattern.test('https://www.example.com/path')).toBe(true);
  expect(pattern.test('https://www.example.com./path')).toBe(true);
  expect(pattern.test('http://www.example.com:8080/')).toBe(true);
  for (const url of ['https://www.example.com.evil.test/', 'https://evil.test/?www.example.com', 'https://wwwXexampleXcom/', 'https://sub.www.example.com/']) {
    expect(pattern.test(url)).toBe(false);
  }
  expect(siteHostname('https://WWW.EXAMPLE.COM./path')).toBe('www.example.com');
  expect(siteHostname('chrome://settings')).toBeNull();
  expect(siteHostname('https://secret@example.com/')).toBeNull();
});

test('enabling one domain never revives a disabled global allow rule', () => {
  const patch = siteRulePatch('.*', '', false, 'example.com', true);
  expect(patch.enable_auto_archive).toBe(true);
  expect(new RegExp(patch.match_urls!).test('https://example.com/')).toBe(true);
  expect(new RegExp(patch.match_urls!).test('https://unrelated.test/')).toBe(false);
});

test('allow and deny compose with existing enabled policy without weakening unrelated exclusions', () => {
  const patch = siteRulePatch('^https://existing\\.test/', 'private|^https://blocked\\.test/', true, 'example.com', true);
  expect(urlRulesMatch(patch.match_urls!, 'https://existing.test/')).toBe(true);
  expect(urlRulesMatch(patch.match_urls!, 'https://example.com/private')).toBe(true);
  expect(urlRulesMatch(patch.exclude_urls, 'https://example.com/private')).toBe(false);
  expect(urlRulesMatch(patch.exclude_urls, 'https://existing.test/private')).toBe(true);
  expect(urlRulesMatch(patch.exclude_urls, 'https://blocked.test/')).toBe(true);
  const blocked = siteRulePatch(patch.match_urls!, patch.exclude_urls, true, 'example.com', false);
  expect(urlRulesMatch(blocked.exclude_urls, 'https://example.com/')).toBe(true);
  expect(urlRulesMatch(blocked.exclude_urls, 'https://existing.test/private')).toBe(true);
  expect(() => siteRulePatch('[', '', false, 'example.com', true)).toThrow();
});

test('Persona navigation strips query and fragment and rejects embedded credentials', () => {
  expect(siteCookieSource('https://Example.com/login/page?token=dummy#secret')).toBe('https://example.com/login/page');
  expect(siteCookieSource('https://user:password@example.com/')).toBeNull();
  expect(siteCookieSource('chrome://settings')).toBeNull();
  expect(siteCookieSource('https://example.com:8443/path')).toBe('https://example.com:8443/path');
});

test('webpage menu keeps Save and shares only the site action titles and routing', () => {
  const items = actionMenuItems();
  const pages = items.filter(item => item.context === 'page');
  const action = items.filter(item => item.context === 'action');
  expect(new Set(items.map(item => item.id)).size).toBe(items.length);
  expect(pages[0]).toEqual({ id: pageSaveId, title: 'Save to ArchiveBox', context: 'page' });
  expect(pages.filter(item => item.title).map(item => menuAction(item.id)?.action))
    .toEqual(['save', 'search', 'allow', 'deny', 'cookies', 'history']);
  for (const item of pages.slice(1)) {
    expect(item.parentId).toBeUndefined();
    const toolbarItem = action.find(other => other.id === item.id.replace('archivebox-page-', 'archivebox-action-'));
    expect(toolbarItem?.title).toBe(item.title);
    if (item.title) expect(menuAction(item.id)).toEqual({ action: menuAction(toolbarItem!.id)?.action, page: true });
  }
  expect(action.filter(item => !item.parentId)).toHaveLength(6);
  expect(menuAction('archivebox-page-close-all')).toBeUndefined();
  expect(menuAction('archivebox-page-settings')).toBeUndefined();
});

test('page actions require the clicked normal top-level document, not a stale tab or another site', () => {
  const url = 'https://clicked.test/article?one=1#section';
  const tab = { id: 42, url };
  expect(isClickedPageTab(tab, url)).toBe(true);
  expect(isClickedPageTab(tab, 'https://clicked.test/next')).toBe(false);
  expect(isClickedPageTab(tab, 'https://unrelated.test/article')).toBe(false);
  expect(isClickedPageTab(tab, undefined)).toBe(false);
  expect(isClickedPageTab(undefined, url)).toBe(false);
  expect(isClickedPageTab({ ...tab, incognito: true }, url)).toBe(false);
  expect(isClickedPageTab({ ...tab, pendingUrl: 'https://navigating.test/' }, url)).toBe(false);
  expect(isClickedPageTab({ id: 42, url: 'chrome://settings/' }, 'chrome://settings/')).toBe(false);
  expect(isClickedPageTab({ id: 42, url: 'https://user:dummy@clicked.test/' }, 'https://user:dummy@clicked.test/')).toBe(false);
});

test('normal rules escape paths and preserve host, port and path boundaries', () => {
  for (const [entry, mode, match, miss] of [
    ['archivebox.io', 'domain', 'https://archivebox.io/about', 'https://docs.archivebox.io/'],
    ['wikipedia.org', 'subdomains', 'https://en.m.wikipedia.org/wiki/Tree', 'https://notwikipedia.org/'],
    ['archive.org:8080/a+b.html', 'path', 'https://archive.org:8080/a+b.html?q=1', 'https://archive.org:8080/ab.html'],
    ['github.com/ArchiveBox', 'descendants', 'https://github.com/ArchiveBox/ArchiveBox', 'https://github.com/ArchiveBoxes'],
    ['[::1]:8080', 'domain', 'http://[::1]:8080/', 'http://[::1]:8081/'],
  ] as const) {
    const pattern = composeUrlRule(entry, mode)!;
    expect(describeUrlRule(pattern)).toEqual({ entry, mode });
    expect(urlRulesMatch(pattern, match)).toBe(true);
    expect(urlRulesMatch(pattern, miss)).toBe(false);
  }
  for (const entry of ['file:///tmp', 'user@archive.org', 'archive.org:99999', 'bad host', '*.archive.org']) {
    expect(composeUrlRule(entry, 'domain')).toBeNull();
  }
  expect(describeUrlRule('(archive.org)|(wikipedia.org)')).toBeNull();
});

test('each line keeps its own captures and a broken regex stops matching', () => {
  expect(urlRulesMatch('^https://(archive|wikipedia)\\.org/\n/(a)\\1$', 'https://github.com/aa')).toBe(true);
  expect(urlRulesMatch('\n \n', 'https://archivebox.io/')).toBe(false);
  expect(() => urlRulesMatch('.*\n[', 'https://archivebox.io/')).toThrow();
  expect(() => siteRulePatch('.*', 'logout\n[', true, 'archive.org', true)).toThrow();
});

test('preset hosts are distinct and anchored, with real per-site post and topic routes', () => {
  const hosts = (key: UrlPreset) => new Set(urlPresets[key].rules.flatMap(rule => [...rule.hosts]));
  expect(hosts('social').size).toBeGreaterThanOrEqual(500);
  expect(hosts('forums').size).toBeGreaterThanOrEqual(500);
  expect(hosts('research').size).toBeGreaterThanOrEqual(100);
  const all = new Set(Object.values(urlPresets).flatMap(preset => preset.rules.flatMap(rule => [...rule.hosts])));
  expect(all.size).toBeGreaterThan(3000);
  expect([...all].filter(host => new URL('https://' + host).hostname !== host)).toEqual([]);
  for (const [preset, good, bad] of [
    ['social', 'x.com/ArchiveBoxApp/status/123', 'x.com/messages/123'],
    ['social', 'www.facebook.com/groups/123/posts/456', 'www.facebook.com/messages/t/123'],
    ['social', 'www.instagram.com/p/ABC123/', 'www.instagram.com/direct/inbox/'],
    ['social', 'www.tiktok.com/@user/video/123', 'www.tiktok.com/inbox'],
    ['social', 'bsky.app/profile/bsky.app/post/abcdef', 'bsky.app/profile/bsky.app'],
    ['social', 'mastodon.social/@Mastodon/123', 'mastodon.social/conversations'],
    ['forums', 'meta.discourse.org/t/welcome/123', 'meta.discourse.org/u/user/messages'],
    ['forums', 'stackoverflow.com/questions/123/a', 'stackoverflow.com/users/123'],
    ['forums', 'www.reddit.com/r/DataHoarder/comments/abc123/', 'www.reddit.com/message/inbox'],
    ['research', 'arxiv.org/abs/1706.03762', 'arxiv.org.other.site/abs/1706.03762'],
    ['government', 'www.gov.uk/check-uk-visa', 'gov.uk.other.site'],
    ['government', 'dmv.ca.gov/', 'github.com/search?q=dmv.ca.gov'],
    ['gmail', 'mail.google.co.uk/mail/u/0/', 'mail.google.co.uk.other.site/mail/u/0/'],
    ['gmail', 'mail.google.com.br/mail/', 'docs.google.com.br/'],
    ['documents', 'docs.google.co.jp/spreadsheets/d/123', 'www.google.co.jp/'],
    ['messages', 'web.whatsapp.com/', 'whatsapp.com/'],
    ['nsfw', 'www.onlyfans.com/', 'www.reddit.com/r/all/'],
  ] as const) {
    expect(urlRulesMatch('', 'https://' + good, [preset]), good).toBe(true);
    expect(urlRulesMatch('', 'https://' + bad, [preset]), bad).toBe(false);
  }
});

test('private routes override broad matches, with four initial allowed sites only', () => {
  const included = (url: string) => urlRulesMatch('', url, defaultInclusions) && !urlRulesMatch('', url, defaultExclusions);
  for (const page of ['en.wikipedia.org/wiki/History', 'github.com/ArchiveBox/ArchiveBox', 'news.ycombinator.com/news', 'archive.org/details/texts']) {
    expect(included('https://' + page), page).toBe(true);
  }
  for (const page of [
    'github.com/login', 'github.com/settings/tokens', 'news.ycombinator.com/logout?auth=abc',
    'archive.org/account/login', 'en.wikipedia.org/wiki/Special:Preferences',
    'mail.google.com/mail/u/0/#inbox', 'web.telegram.org/k/', 'www.messenger.com/t/123', 'voice.google.de/u/0/messages',
    'www.instagram.com/direct/t/123', 'x.com/i/chat/123', 'twitter.com/messages', 'www.linkedin.com/messaging/',
    'docs.google.com/presentation/d/123', 'www.office.com/', 'outlook.office365.com/mail/',
    'secure.chase.com/', 'www.irs.gov/', 'mychart.clevelandclinic.org/', 'login.microsoftonline.com/',
    'company.myworkday.com/', 'www.uscis.gov/', 'www.paypal.com/checkoutnow/', 'github.com/file?access_token=abc',
  ]) {
    expect(urlRulesMatch('', 'https://' + page, defaultExclusions), page).toBe(true);
  }
  expect(included('https://arxiv.org/abs/1706.03762')).toBe(false);
  expect(siteRulePatch('', '', false, 'archivebox.io', true).match_url_presets).toEqual([]);
  expect(() => urlRulesMatch('[', 'https://github.com/', defaultInclusions)).toThrow();
});

test('the NSFW preset contains only SHA-256 entries and matches normalized host suffixes', () => {
  const entries = [...urlPresets.nsfw.rules[0].hosts];
  expect(entries).toHaveLength(98);
  expect(entries.every(entry => /^[a-f0-9]{64}$/.test(entry))).toBe(true);
  for (const url of ['https://ONLYFANS.COM.:8080/', 'http://a.b.onlyfans.com/path', 'https://a.b.xxx/']) {
    expect(urlRulesMatch('', url, ['nsfw'])).toBe(true);
    expect(urlRulesMatch('', url, defaultExclusions)).toBe(true);
  }
  for (const url of ['https://notonlyfans.com/', 'https://onlyfans.com.archive.org/', 'https://archive.org/?url=onlyfans.com', 'https://' + entries[0] + '/']) {
    expect(urlRulesMatch('', url, ['nsfw'])).toBe(false);
  }
});
