/** Check the actual WXT archive and the publisher copy together before upload. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

const read = path => readFileSync(path, 'utf8').trim();
const locales = readdirSync('locales').filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).sort();
assert.deepEqual(locales, ['ar', 'de', 'en', 'es', 'fr', 'ru', 'zh_CN']);
const messageKeys = Object.keys(JSON.parse(read('locales/en.json'))).sort();
const { version } = JSON.parse(read('package.json'));
for (const browser of process.argv.slice(2)) {
  const zip = `.output/archivebox-browser-extension-${version}-${browser}.zip`;
  const extract = file => JSON.parse(execFileSync('unzip', ['-p', zip, file], { encoding: 'utf8' }));
  const manifest = extract('manifest.json');
  assert.equal(manifest.version, version);
  assert.equal(manifest.default_locale, 'en');
  assert.equal(manifest.name, '__MSG_extensionName__');
  assert.equal(manifest.description, '__MSG_extensionDescription__');
  for (const locale of locales) {
    const messages = extract(`_locales/${locale}/messages.json`);
    const source = JSON.parse(read(`locales/${locale}.json`));
    assert.deepEqual(Object.keys(source).sort(), messageKeys);
    for (const [key, value] of Object.entries(source)) {
      assert.ok(value.trim());
      assert.equal(messages[key].message, value, `${browser} ${locale} ${key}`);
    }
  }
}
for (const store of ['shared', 'chrome', 'edge', 'firefox', 'safari']) {
  const dir = `docs/${store}`;
  const listing = JSON.parse(read(`${dir}/listing.json`));
  assert.deepEqual(Object.keys(listing.locales).sort(), locales, store);
  if (store !== 'shared') {
    assert.deepEqual(Object.keys(listing.storeLocales).sort(), locales);
    assert.equal(new Set(Object.values(listing.storeLocales)).size, locales.length);
  }
  if (store === 'edge') assert.ok(listing.reviewerNotes.trim() && listing.reviewerNotes.length < 2000);
  if (['chrome', 'edge', 'firefox'].includes(store)) {
    assert.equal(listing.screenshots.length, 5);
    assert.equal(new Set(listing.screenshots.map(row => row.feature ?? row)).size, 5);
    if (store === 'firefox') {
      for (const { caption } of listing.screenshots) {
        assert.deepEqual(Object.keys(caption).sort(), Object.values(listing.storeLocales).sort());
        assert.ok(Object.values(caption).every(text => text.trim()));
      }
    }
  }
  for (const locale of locales) {
    const suffix = locale === 'en' ? '' : '.' + locale;
    const copy = listing.locales[locale];
    assert.ok(copy.name && copy.summary.trim() && copy.keywords.trim() && copy.description.trim());
    assert.equal(copy.description, read(`${dir}/description${suffix}.md`));
    if (store === 'safari') {
      const ios = JSON.parse(read(`${dir}/ios-listing.json`)).locales[listing.storeLocales[locale]];
      assert.ok(ios.keywords.trim());
      assert.equal(ios.description, read(`${dir}/ios-description${suffix}.md`));
    }
  }
}
console.log('Verified store listings and packaged locales:', locales.join(', '));
