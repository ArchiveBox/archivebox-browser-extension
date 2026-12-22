import { t } from './i18n';
import type { ConfigState } from './types';
import { matchingUrlPresets, presetTitle } from './urlPresets';

// Manual saves honor the skip list even when automatic archiving is off.
// Keep private paths, queries and the contents of custom rules out of dialogs.
export function manualArchiveReview(config: ConfigState, urls: readonly string[] = []) {
  const hosts = new Set<string>();
  const lists = new Set<string>();
  let total = 0;
  let count = 0;
  let invalid = false;
  // Preserve editor line numbers, including blank lines. A malformed rule
  // should prompt for consent while still naming the lists we can check.
  const rules = config.exclude_urls.split(/\r?\n/).flatMap((line, i) => {
    if (!line.trim()) return [];
    try {
      return [{ pattern: new RegExp(line), number: i + 1 }];
    } catch {
      invalid = true;
      return [];
    }
  });

  function check(url: string) {
    total++;
    let skipped = false;
    try {
      for (const key of matchingUrlPresets(url, config.exclude_url_presets)) {
        lists.add(presetTitle(key));
        skipped = true;
      }
      for (const { pattern, number } of rules) {
        if (!pattern.test(url)) continue;
        lists.add(t('Custom rule (line $1)', number));
        skipped = true;
      }
      if (!skipped) return;
      count++;
      if (hosts.size < 5) hosts.add(new URL(url).hostname);
    } catch {
      invalid = true;
    }
  }

  function prompt() {
    if (!total || (!invalid && !count)) return '';
    const question = invalid ? t('ArchiveBox couldn’t check “Sites to skip”. Archive anyway?')
      : total === 1 ? t('$1 is on your “Sites to skip” list. Archive this page anyway?', [...hosts][0]!)
      : t('$1 of $2 URLs match “Sites to skip”. Archive the entire selection anyway?', count, total) + '\n' + [...hosts].join(', ');
    const path = [t('Settings'), t('Automatic Archiving'), t('Sites to skip')].join(' → ');
    return [question, [...lists].join(', '), t('To change this list, open ArchiveBox extension options and go to $1.', path)]
      .filter(Boolean).join('\n\n');
  }

  urls.forEach(check);
  return { check, prompt };
}

export function confirmManualArchive(config: ConfigState, urls: readonly string[]): boolean {
  const prompt = manualArchiveReview(config, urls).prompt();
  return !prompt || window.confirm(prompt);
}

// A menu or shortcut runs in the service worker, which has no window.confirm.
// Use an extension page instead of injecting into a private or discarded tab.
// Bind the reply to the one tab we opened and treat closing it as cancellation.
export async function confirmFromBackground(config: ConfigState, urls: readonly string[]): Promise<boolean> {
  const prompt = manualArchiveReview(config, urls).prompt();
  if (!prompt) return true;
  const { id } = await browser.tabs.create({ url: 'about:blank', active: true });
  if (id === undefined) return false;
  const url = browser.runtime.getURL('/confirm.html');
  return new Promise<boolean>(resolve => {
    function finish(approved: boolean) {
      browser.runtime.onConnect.removeListener(connect);
      browser.tabs.onRemoved.removeListener(removed);
      resolve(approved);
    }
    function removed(tabId: number) {
      if (tabId === id) finish(false);
    }
    function connect(port: Browser.runtime.Port) {
      if (port.name !== 'confirm-archive' || port.sender?.tab?.id !== id || port.sender?.url !== url) return;
      port.onDisconnect.addListener(() => finish(false));
      port.onMessage.addListener(answer => finish(answer === true));
      port.postMessage(prompt);
    }
    browser.runtime.onConnect.addListener(connect);
    browser.tabs.onRemoved.addListener(removed);
    void browser.tabs.update(id, { url }).catch(() => finish(false));
  }).finally(async () => { await browser.tabs.remove(id).catch(() => undefined); });
}
