import { useState } from 'react';
import { List, Plus, Regex, ShieldCheck, CircleCheck, X } from 'lucide-react';
import { t } from '@/src/lib/i18n';
import { compileUrlRules, composeUrlRule, describeUrlRule, siteUrlPattern, urlRuleLines, type RuleMode } from '@/src/lib/siteRules';

export function UrlRules({ name, value, onChange }: {
  name: 'match_urls' | 'exclude_urls';
  value: string;
  onChange: (value: string) => void;
}) {
  const allow = name === 'match_urls';
  const title = allow ? t('Allowlist') : t('Denylist');
  const Icon = allow ? CircleCheck : ShieldCheck;
  const modes = {
    domain: t('Exact domain'), subdomains: t('Domain + subdomains'),
    path: t('Exact path'), descendants: t('Path + descendants'),
  };
  const presets = allow ? [
    { label: 'Wikipedia', pattern: siteUrlPattern('wikipedia.org', 'subdomains') },
    { label: 'Internet Archive', pattern: siteUrlPattern('archive.org') },
    { label: 'GitHub', pattern: siteUrlPattern('github.com') },
  ] : [
    { label: t('Login & logout'), pattern: String.raw`[/?#&=](?:log[-_]?in|log[-_]?out|sign[-_]?in|sign[-_]?out)(?:[/?#&=.]|$)` },
    { label: t('Passwords & signups'), pattern: 'password|sign[-_]?up|register' },
    { label: 'Gmail', pattern: siteUrlPattern('mail.google.com') },
  ];
  const [tab, setTab] = useState<'normal' | 'regex'>('normal');
  const [entries, setEntries] = useState('');
  const [mode, setMode] = useState<RuleMode>('domain');
  const [invalidEntry, setInvalidEntry] = useState('');
  const lines = urlRuleLines(value);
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
    onChange([...rules].join('\n'));
    setEntries('');
  }

  return <div className="config-url-rules" role="group" aria-labelledby={name + '-title'}>
    <div className="rule-editor">
      <div className="rule-heading">
        <div>
          <h3 id={name + '-title'}><Icon size={17} aria-hidden="true" />{title}<span aria-hidden="true">{lines.length}</span></h3>
          <p>{allow ? t('Save pages from these sites.') : t('Always skip these pages, even on allowed sites.')}</p>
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
      <div role="tabpanel" hidden={tab !== 'normal'} id={name + '-normal'} aria-labelledby={name + '-normal-tab'}>
        {lines.length > 0 && <div className="rule-chips">
          {lines.map((line, index) => {
            const rule = describeUrlRule(line);
            const label = line === '.*' ? t('All sites') : presets.find(preset => preset.pattern === line)?.label ?? rule?.entry ?? line;
            return <button key={index} type="button" title={line} aria-label={t('Remove $1', label)}
              onClick={() => onChange(lines.filter((_, i) => i !== index).join('\n'))}>
              <bdi dir="ltr">{label}</bdi>{rule && rule.mode !== 'domain' && <small>{modes[rule.mode]}</small>}<X size={13} />
            </button>;
          })}
        </div>}
        <textarea rows={2} dir="ltr" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={entries}
          aria-label={t('Domains or URLs for $1', title)} placeholder={lines.length ? t('Domains or URLs for $1', title) : allow ? 'news.ycombinator.com\narchivebox.io' : 'mail.google.com\naccounts.google.com'}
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
          placeholder={presets[0]!.pattern} onChange={event => onChange(event.currentTarget.value)} />
        <p>{t('One regex per line')}</p>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="rule-presets">
      <h4>{t('Presets')}</h4>
      {presets.map(({ label, pattern }) => <label key={pattern} title={pattern}>
        {label}
        <input className="config-switch" type="checkbox" checked={lines.includes(pattern)}
          onChange={event => onChange((event.currentTarget.checked ? [...lines, pattern] : lines.filter(line => line !== pattern)).join('\n'))} />
      </label>)}
    </div>
  </div>;
}
