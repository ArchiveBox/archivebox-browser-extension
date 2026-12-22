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
