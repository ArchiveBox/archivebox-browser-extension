import { useState } from 'react';
import { Eye, EyeOff, List, Plus, Regex, ShieldCheck, CircleCheck, X } from 'lucide-react';
import { hashHostname, isHostHash, urlPresets, defaultExclusions, defaultInclusions, type UrlPreset } from '@/src/lib/urlPresets';
import type { ConfigPatch } from '@/src/lib/types';
import { t } from '@/src/lib/i18n';
import { compileUrlRules, composeUrlRule, describeUrlRule, siteUrlPattern, urlRuleLines, type RuleMode } from '@/src/lib/siteRules';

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

function presetTitle(key: UrlPreset) {
  const title = urlPresets[key].title;
  return title === 'Wikipedia' || title === 'GitHub' || title === 'Hacker News' || title === 'Internet Archive'
    || title === 'Gmail' || title === 'NSFW' ? title : t(title);
}

// Keep the reveal button separate from the switch so inspecting a digest
// can never change which sites get saved. A new search remounts the list.
function HashPreview({ title, count, hash }: { title: string; count: number; hash: string }) {
  const [open, setOpen] = useState(false);
  const Icon = open ? EyeOff : Eye;
  return <button type="button" className="rule-preset-reveal" aria-expanded={open}
    aria-label={(open ? t('Hide domains for $1', title) : t('Show domains for $1', title)) + ' (SHA-256)'}
    onClick={() => setOpen(!open)} onBlur={() => setOpen(false)}
    onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }}>
    {title}
    <small dir="ltr"><bdi>{t('$1 sites', count)}</bdi>
      <span className="rule-preset-preview" inert={!open}>{hash}</span>
      <Icon size={13} aria-hidden="true" />
    </small>
  </button>;
}

export function UrlRules({ name, value, selected, onChange }: {
  name: 'match_urls' | 'exclude_urls';
  value: string;
  selected: UrlPreset[];
  onChange: (patch: ConfigPatch) => void;
}) {
  const allow = name === 'match_urls';
  const title = allow ? t('Sites to save') : t('Sites to skip');
  const Icon = allow ? CircleCheck : ShieldCheck;
  const modes = {
    domain: t('Exact domain'), subdomains: t('Domain + subdomains'),
    path: t('Exact path'), descendants: t('Path + descendants'),
  };
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  // Match a complete domain locally. A partial word like "face" should
  // search readable site names, never the random hex inside a digest.
  const queryHash = query && hashHostname(query.replace(/\.$/, ''));
  const matches = (host: string) => isHostHash(host) ? host === queryHash || host === query : host.includes(query);
  const visible = (allow ? inclusionOrder : exclusionOrder).filter(key =>
    presetTitle(key).toLowerCase().includes(query) || hosts.get(key)!.some(matches));
  const [tab, setTab] = useState<'normal' | 'regex'>('normal');
  const [entries, setEntries] = useState('');
  const [mode, setMode] = useState<RuleMode>('domain');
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

  function apply(replace: boolean) {
    // Validate the whole paste before replacing any saved rules.
    const rules = new Set(replace ? [] : lines);
    for (const line of urlRuleLines(entries)) {
      const pattern = composeUrlRule(line.trim(), mode);
      if (!pattern) return setInvalidEntry(line);
      rules.add(pattern);
    }
    edit([...rules].join('\n'));
    setEntries('');
  }

  return <div className="config-url-rules" role="group" aria-labelledby={name + '-title'}>
    <div className="rule-editor">
      <div className="rule-heading">
        <div>
          <h3 id={name + '-title'}><Icon size={17} aria-hidden="true" />{title}<span aria-hidden="true">{custom.length + active.length}</span></h3>
          <p>{allow ? t('ArchiveBox will automatically save URLs you visit on these sites as you browse.') : t('ArchiveBox will skip these URLs, even on sites you’ve chosen to save.')}</p>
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
      {(active.length > 0 || (tab === 'normal' && custom.length > 0)) && <div className="rule-chips">
        {active.map(key => <button type="button" key={key} aria-label={t('Remove $1', presetTitle(key))}
          onClick={() => toggle(key, false)}>{presetTitle(key)}<X size={13} /></button>)}
        {tab === 'normal' && custom.map((line, index) => {
          const rule = describeUrlRule(line);
          const label = line === '.*' ? t('All sites') : rule?.entry ?? line;
          return <button key={index} type="button" title={line} aria-label={t('Remove $1', label)}
            onClick={() => edit(lines.filter(item => item !== line).join('\n'))}>
            <bdi dir="ltr">{label}</bdi>{rule && rule.mode !== 'domain' && <small>{modes[rule.mode]}</small>}<X size={13} />
          </button>;
        })}
      </div>}
      <div role="tabpanel" hidden={tab !== 'normal'} id={name + '-normal'} aria-labelledby={name + '-normal-tab'}>
        <textarea rows={2} dir="ltr" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={entries}
          aria-label={t('Domains or URLs for $1', title)} placeholder={allow ? 'archivebox.io\nbbc.co.uk' : 'drive.google.com\nmyworkday.com'}
          onChange={event => { setEntries(event.currentTarget.value); setInvalidEntry(''); }} />
        <div className="config-rule-toolbar">
          <span>{t('One site per line')}</span>
          <select value={mode} aria-label={t('Match type for $1', title)} onChange={event => {
            setMode(event.currentTarget.value as RuleMode);
            setInvalidEntry('');
          }}>
            {Object.entries(modes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <button type="button" disabled={!entries.trim()} onClick={() => apply(false)}><Plus size={14} />{t('Add rules')}</button>
          <button type="button" disabled={!entries.trim() || !lines.length} onClick={() => apply(true)}>{t('Replace rules')}</button>
        </div>
        {invalidEntry && <p role="alert">{t('Enter a domain or web address for $1', invalidEntry)}</p>}
      </div>
      <div role="tabpanel" hidden={tab !== 'regex'} id={name + '-regex'} aria-labelledby={name + '-regex-tab'}>
        <textarea rows={4} dir="ltr" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={value} aria-invalid={!!error}
          aria-label={allow ? t('Match URL regex') : t('Exclude URL regex')}
          placeholder={allow ? '^https://arxiv\\.org/abs/' : '/private/'} onChange={event => edit(event.currentTarget.value)} />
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
          const hash = preview.find(isHostHash);
          const Row = hash ? 'div' : 'label';
          return <Row className="rule-preset" key={key}>
            {hash ? <HashPreview title={presetTitle(key)} count={list.length} hash={hash} /> : <span>{presetTitle(key)}
              {list.length > 0 && <small dir="ltr">{list.length > 1 && <bdi>{t('$1 sites', list.length)} · </bdi>}{preview.join(', ')}</small>}
            </span>}
            <input className="config-switch" type="checkbox" aria-label={presetTitle(key)}
              checked={active.includes(key)} onChange={event => toggle(key, event.currentTarget.checked)} />
          </Row>;
        })}
      </div>
    </div>
  </div>;
}
