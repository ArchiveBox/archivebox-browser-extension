import type { ConfigPatch } from './types';
import { matchesUrlPreset, type UrlPreset } from './urlPresets';

export function siteHostname(url: string): string | null {
  try {
    const parsed = new URL(url);
    return ['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password
      ? parsed.hostname.toLowerCase().replace(/\.$/, '') : null;
  } catch { return null; }
}

export type RuleMode = 'domain' | 'subdomains' | 'path' | 'descendants';

function escapePattern(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const subdomains = String.raw`(?:[a-z0-9-]+\.)*`;
const anyPort = String.raw`(?::[0-9]+)?`;
const domainEnd = '(?:/|$)';
const pathEnd = '(?:[?#]|$)';
const descendantsEnd = '(?:[/?#]|$)';

export function siteUrlPattern(host: string, mode: RuleMode = 'domain', path = '/', port = ''): string {
  const authority = `^https?://${mode === 'subdomains' ? subdomains : ''}${escapePattern(host)}\\.?${port ? ':' + port : anyPort}`;
  if (mode === 'path') return authority + escapePattern(path) + pathEnd;
  if (mode === 'descendants') return authority + escapePattern(path.replace(/\/+$/, '')) + descendantsEnd;
  return authority + domainEnd;
}

export function composeUrlRule(entry: string, mode: RuleMode): string | null {
  if (/^[/?#]|[\s\\]/.test(entry)) return null;
  try {
    const url = new URL(/^[a-z][\w+.-]*:\/\//i.test(entry) ? entry : 'https://' + entry);
    const host = siteHostname(url.href);
    if (!host || host.includes('*') || host.split('.').some(label => !label)) return null;
    if (mode === 'subdomains' && (host.includes(':') || /^[\d.]+$/.test(host))) return null;
    return siteUrlPattern(host, mode, url.pathname, url.port);
  } catch { return null; }
}

// Only summarize expressions that round-trip exactly. A custom regex can
// contain any of the same fragments and must remain editable verbatim.
export function describeUrlRule(pattern: string) {
  if (!pattern.startsWith('^https?://')) return null;
  const [authority, rest] = pattern.slice('^https?://'.length).split('\\.?');
  if (!authority || !rest) return null;
  const mode: RuleMode = authority.startsWith(subdomains) ? 'subdomains' : pattern.endsWith(pathEnd) ? 'path'
    : pattern.endsWith(descendantsEnd) ? 'descendants' : 'domain';
  const suffix = mode === 'path' ? pathEnd : mode === 'descendants' ? descendantsEnd : domainEnd;
  const host = mode === 'subdomains' ? authority.slice(subdomains.length) : authority;
  const entry = (host + rest.replace(anyPort, '').slice(0, -suffix.length)).replace(/\\(.)/g, '$1');
  return composeUrlRule(entry, mode) === pattern ? { entry, mode } : null;
}

export function urlRuleLines(value: string) {
  // Preserve spaces and alternation in existing single-expression settings.
  return value.split(/\r?\n/).filter(line => line.trim());
}

export function compileUrlRules(value: string) {
  // Compile every line before testing so a malformed later rule stops capture
  // even if the first line matches. Each regex keeps its own backreferences.
  return urlRuleLines(value).map(line => new RegExp(line));
}

export function urlRulesMatch(value: string, url: string, presets: readonly UrlPreset[] = []) {
  return compileUrlRules(value).some(regex => regex.test(url)) || matchesUrlPreset(url, presets);
}

export function siteRulePatch(match: string, exclude: string, enabled: boolean, host: string, allow: boolean): ConfigPatch & { exclude_urls: string } {
  // Validate existing user expressions before composing them, never turn an
  // invalid or inactive broad rule into an accidentally global subscription.
  const allowed = urlRuleLines(match);
  const denied = urlRuleLines(exclude);
  for (const line of [...allowed, ...denied]) new RegExp(line);
  const site = siteUrlPattern(host);
  if (!allow) return { exclude_urls: [...new Set([...denied, site])].join('\n') };
  return {
    enable_auto_archive: true,
    // A site-only opt-in must not reactivate previously disabled categories.
    ...(!enabled && { match_url_presets: [] }),
    match_urls: [...new Set([...(enabled ? allowed : []), site])].join('\n'),
    exclude_urls: denied.map(line => '^(?!' + site.slice(1) + ')[\\s\\S]*(?:' + line + ')').join('\n'),
  };
}

// Extension navigation carries only a validated site/path, never page tokens.
export function siteCookieSource(url: string): string | null {
  if (!siteHostname(url)) return null;
  const parsed = new URL(url);
  return parsed.origin + parsed.pathname;
}
