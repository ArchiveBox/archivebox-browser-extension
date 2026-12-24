import { useState } from 'react';
import { List, Regex, ShieldCheck, CircleCheck, X } from 'lucide-react';
import { presetTitle, hashHostname, isHostHash, urlPresets, defaultExclusions, defaultInclusions, type UrlPreset } from '@/src/lib/urlPresets';
import type { ConfigPatch } from '@/src/lib/types';
import { t } from '@/src/lib/i18n';
import { compileUrlRules, composeUrlRule, describeUrlRule, siteUrlPattern, urlRuleLines } from '@/src/lib/siteRules';

declare const __PRESET_SOURCES__: Record<UrlPreset, string>;

const keys = Object.keys(urlPresets) as UrlPreset[];
// Lead with categories people can add. Enabled sites are also visible as chips.
const inclusionOrder = [...keys.filter(key => !defaultExclusions.includes(key) && !defaultInclusions.includes(key)), ...defaultInclusions, ...defaultExclusions];
const exclusionOrder = [...defaultExclusions, ...keys.filter(key => !defaultExclusions.includes(key))];
const hosts = new Map(keys.map(key => [key, [...new Set(urlPresets[key].rules.flatMap(rule => [...rule.hosts]))]]));

// Older versions saved these switches as literal regex lines. Recognize them
// without rewriting anyone's expressions on load or duplicating their chips.
const legacy: Partial<Record<UrlPreset, string>> = {
  wikipedia: siteUrlPattern('wikipedia.org', 'subdomains'),
  archive: siteUrlPattern('archive.org'),
  github: siteUrlPattern('github.com'),
  gmail: siteUrlPattern('mail.google.com'),
  login: String.raw`[/?#&=](?:log[-_]?in|log[-_]?out|sign[-_]?in|sign[-_]?out)(?:[/?#&=.]|$)`,
  passwords: 'password|sign[-_]?up|register',
};

// These rules apply on every site. Show familiar paths in place of hostnames
// and read the full expressions directly from the matcher when expanded.
const routeExamples: Partial<Record<UrlPreset, string>> = {
  login: '/login, /logout, /signin',
  passwords: '/password, /signup, /register',
  checkout: '/checkout, /cart, /orders',
};

export function UrlRules({ name, value, selected, onChange }: {
  name: 'match_urls' | 'exclude_urls';
  value: string;
  selected: UrlPreset[];
  onChange: (patch: ConfigPatch) => void;
}) {
  const allow = name === 'match_urls';
  const title = allow ? t('Sites to save') : t('Sites to skip');
  const Icon = allow ? CircleCheck : ShieldCheck;
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  // Match a complete domain locally. A partial word like "face" should
  // search readable site names, never the random hex inside a digest.
  const queryHash = query && hashHostname(query.replace(/\.$/, ''));
  const matches = (host: string) => isHostHash(host) ? host === queryHash || host === query : host.includes(query);
  const visible = (allow ? inclusionOrder : exclusionOrder).filter(key =>
    presetTitle(key).toLowerCase().includes(query) || routeExamples[key]?.includes(query) || hosts.get(key)!.some(matches));
  const [tab, setTab] = useState<'normal' | 'regex'>('normal');
  const [draft, setDraft] = useState<string | null>(null);
  const [invalidEntry, setInvalidEntry] = useState('');
  const lines = urlRuleLines(value);
  const active = (allow ? keys : exclusionOrder).filter(key => selected.includes(key) || (legacy[key] && lines.includes(legacy[key])));
  const custom = lines.filter(line => !active.some(key => legacy[key] === line));
  function edit(raw: string) {
    onChange({ [name]: raw });
  }
  function toggle(key: UrlPreset, checked: boolean) {
    const list = checked ? [...selected, key] : selected.filter(item => item !== key);
    onChange({
      [allow ? 'match_url_presets' : 'exclude_url_presets']: list,
      ...(!checked && legacy[key] && lines.includes(legacy[key]) && {
        [name]: lines.filter(line => line !== legacy[key]).join('\n'),
      }),
    });
  }

  let error = '';
  try {
    compileUrlRules(value);
  } catch (e) {
    error = t(allow ? 'Error with match pattern: $1' : 'Error with exclude pattern: $1', (e as Error).message);
  }

  // Only show reversible site patterns as plain text. Editing those lines
  // must never erase a hand-written regex or an older preset selection.
  const entries: string[] = [];
  const expressions: string[] = [];
  for (const line of custom) {
    const rule = describeUrlRule(line);
    if (!rule) expressions.push(line);
    else entries.push((rule.mode === 'subdomains' ? '*.' : '') + rule.entry + (rule.mode === 'descendants' ? '/*' : ''));
  }

  function saveSites() {
    if (draft === null) return;
    // Commit the entire edit together on blur so a partially typed hostname
    // never changes what the background worker is allowed to archive.
    const rules = new Set(lines.filter(line => !custom.includes(line) || expressions.includes(line)));
    for (const text of urlRuleLines(draft)) {
      const line = text.trim().replace(/^https?:\/\//i, '');
      const mode = line.startsWith('*.') ? 'subdomains' : line.endsWith('/*') ? 'descendants' : line.includes('/') ? 'path' : 'domain';
      const pattern = mode === 'subdomains' && line.includes('/') ? null
        : composeUrlRule(line.replace(/^\*\./, '').replace(/\/\*$/, ''), mode);
      if (!pattern) return setInvalidEntry(text);
      rules.add(pattern);
    }
    edit([...rules].join('\n'));
    setDraft(null);
  }

  return <div className="config-url-rules" role="group" aria-labelledby={name + '-title'}>
    <div className="rule-editor">
      <div className="rule-heading">
        <div>
          <h3 id={name + '-title'}><Icon size={17} aria-hidden="true" />{title}<span aria-hidden="true">{custom.length + active.length}</span></h3>
          <p>{allow ? t('ArchiveBox will automatically save URLs you visit on these sites as you browse.') : t("ArchiveBox will not archive these URLs automatically, even on sites you've added to the \"Sites to Save\" list above. (You can still archive them manually however.)")}</p>
        </div>
        <div role="tablist" aria-label={title}>
          {(['normal', 'regex'] as const).map(key => <button type="button" key={key} role="tab"
            id={name + '-' + key + '-tab'} aria-controls={name + '-' + key} aria-selected={tab === key}
            tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)}
            onKeyDown={event => {
              if (!['Home', 'End', 'ArrowRight', 'ArrowLeft'].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === 'Home' ? 'normal' : event.key === 'End' ? 'regex' : tab === 'normal' ? 'regex' : 'normal';
              setTab(next);
              document.getElementById(name + '-' + next + '-tab')?.focus();
            }}>
            {key === 'normal' ? <><List size={15} />{t('Normal')}</> : <><Regex size={15} />{t('Regex')}</>}
          </button>)}
        </div>
      </div>
      {(active.length > 0 || (tab === 'normal' && expressions.length > 0)) && <div className="rule-chips">
        {active.map(key => <button type="button" key={key} aria-label={t('Remove $1', presetTitle(key))}
          onClick={() => toggle(key, false)}>{presetTitle(key)}<X size={13} /></button>)}
        {tab === 'normal' && expressions.map((line, index) => <button key={index} type="button" title={line}
          aria-label={t('Remove $1', line)} onClick={() => edit(lines.filter(item => item !== line).join('\n'))}>
          <bdi dir="ltr">{line === '.*' ? t('All sites') : t('Regex') + ' ' + (index + 1)}</bdi><X size={13} />
        </button>)}
      </div>}
      <div role="tabpanel" hidden={tab !== 'normal'} id={name + '-normal'} aria-labelledby={name + '-normal-tab'}>
        <textarea rows={4} dir="ltr" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={draft ?? entries.join('\n')}
          aria-label={t('Domains or URLs for $1', title)} placeholder={allow ? 'archivebox.io\n*.bbc.co.uk\ngithub.com/ArchiveBox/*' : 'drive.google.com\nmyworkday.com'}
          onChange={event => { setDraft(event.currentTarget.value); setInvalidEntry(''); }} onBlur={saveSites} />
        <p>{t('One site per line')}</p>
        {invalidEntry && <p role="alert">{t('Enter a domain or web address for $1', invalidEntry)}</p>}
      </div>
      <div role="tabpanel" hidden={tab !== 'regex'} id={name + '-regex'} aria-labelledby={name + '-regex-tab'}>
        <textarea rows={4} dir="ltr" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={value} aria-invalid={!!error}
          aria-label={allow ? t('Match URL regex') : t('Exclude URL regex')}
          placeholder={allow ? '^https://arxiv\\.org/abs/' : '/private/'} onChange={event => { setDraft(null); setInvalidEntry(''); edit(event.currentTarget.value); }} />
        <p>{t('One regex per line')}</p>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="rule-presets">
      <h4>{t('Presets')} <span>{active.length} / {keys.length}</span></h4>
      <input type="search" aria-label={t('Search sites or domains')} placeholder={t('Search sites or domains…')}
        value={search} onChange={event => setSearch(event.currentTarget.value)} />
      <div className="rule-preset-list" key={query}>
        {!visible.length && <p>{t('No matching sites')}</p>}
        {visible.map(key => {
          const list = hosts.get(key)!;
          const examples = query ? list.filter(matches) : list;
          const preview = (examples.length ? examples : list).slice(0, 3);
          const hidden = preview.some(isHostHash);
          const paths = routeExamples[key];
          const title = presetTitle(key);
          const id = name + '-' + key;
          return <div className="rule-preset" key={key}>
            <div>
              {paths ? <details>
                <summary>{title}</summary>
                <code dir="ltr">{urlPresets[key].rules.map(rule => rule.route).join('\n')}</code>
              </details> : hidden ? title : <label htmlFor={id}>{title}</label>}
              <small dir="ltr">
                <a href={__PRESET_SOURCES__[key]} target="_blank" rel="noopener noreferrer" title={title + ' · GitHub'}>
                  {list.length > 1 && <bdi>{t('$1 sites', list.length)} · </bdi>}
                  {hidden ? <span className="rule-preset-preview" inert /> : paths || preview.join(', ')}
                </a>
              </small>
            </div>
            <input id={id} className="config-switch" type="checkbox" aria-label={title}
              checked={active.includes(key)} onChange={event => toggle(key, event.currentTarget.checked)} />
          </div>;
        })}
      </div>
    </div>
  </div>;
}
