import { ensurePersonas } from './storage';
import { cookieSiteDomain } from './cookieSites';
import type { ServerDestination, Snapshot } from './types';

export function isAnonymousPersona(name: string, anonymous: string) {
  // The API only returns names and IDs. Also recognize browser-specific
  // Anonymous profiles created before the default became configurable.
  return name === anonymous || /^Anonymous(?:\s|$)/i.test(name);
}

export async function resolvePersona(server: ServerDestination, snapshot: Snapshot, tabId?: number) {
  const { personas, anonymous_persona } = await ensurePersonas();
  const anonymous = personas.find(item => item.id === (server.policy.anonymous_persona === undefined
    ? anonymous_persona : server.policy.anonymous_local_persona_id))?.name || server.policy.anonymous_persona || 'Anonymous';
  const saved = snapshot.persona_overrides?.[server.id] ?? snapshot.remote_copies?.[server.id]?.persona;
  const preferred = personas.find(item => item.id === server.policy.local_persona_id)?.name || server.persona || 'Default';
  const url = new URL(snapshot.url);
  const domain = cookieSiteDomain(url.hostname);
  const profile = personas.find(item => item.name === preferred);
  // Browser storage and a site selection alone cannot establish that the
  // configured private persona has any cookies to use for this site.
  const hasSite = Object.entries(profile?.cookies ?? {}).some(([host, cookies]) =>
    cookieSiteDomain(host) === domain && cookies.some(c => !c.expirationDate || c.expirationDate > Date.now() / 1000));
  let hasTabCookies: boolean | undefined;
  if (tabId !== undefined || (saved === undefined && hasSite)) {
    try {
      const tabs = tabId === undefined ? (await browser.tabs.query({})).filter(tab => tab.url === snapshot.url) : [await browser.tabs.get(tabId)];
      const tab = tabs.length === 1 ? tabs[0] : undefined;
      if (tab?.id && !tab.discarded && tab.url === snapshot.url
        && await browser.permissions.contains({ permissions: ['cookies', 'scripting'], origins: [`${url.protocol}//*.${domain}/*`] })) {
        const store = (await browser.cookies.getAllCookieStores()).find(store => store.tabIds.includes(tab.id!));
        if (store) {
          const cookies = await browser.cookies.getAll({ domain, storeId: store.id, partitionKey: {} });
          hasTabCookies = cookies.length > 0;
        }
      }
    } catch { /* Missing tab access cannot confirm a private default. */ }
  }
  const name = saved === undefined ? (hasSite && hasTabCookies ? preferred : anonymous) : saved || 'Default';
  const local = personas.find(item => item.name === name);
  return { ...server, persona: name, anonymous, hasTabCookies, policy: { ...server.policy, local_persona_id: local?.id,
    ...(isAnonymousPersona(name, anonymous) ? { upload_screenshots_to_server: false, upload_viewport_screenshots_to_server: false,
      upload_mhtml_to_server: false, upload_singlefile_to_server: false } : {}),
  } };
}
