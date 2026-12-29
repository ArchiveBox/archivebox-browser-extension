import { useState } from 'react';
import { LoaderCircle, Check } from 'lucide-react';
import { t } from '@/src/lib/i18n';
import { isAnonymousPersona } from '@/src/lib/personaSelection';

export type PersonaStatus = 'missing' | 'syncing' | 'restarting' | 'synced' | 'failed';

export function PersonaMenu({ selected, anonymous, names, cookieCounts, lastSync, status: captureStatus, open, disabled, onToggle, onChange, onAnonymous }: {
  selected: string; anonymous: string; names: string[]; cookieCounts: ReadonlyMap<string, number>; lastSync?: string; status?: PersonaStatus;
  open: boolean; disabled: boolean; onToggle: () => void; onChange: (name: string) => void; onAnonymous: () => void;
}) {
  // Checking requires an explicit account choice. Unchecking is an urgent
  // privacy correction: stop the potentially public capture without a second click.
  const [pendingMode, setPendingMode] = useState<boolean | null>(null);
  const choice = pendingMode === null ? selected : null;
  const status = choice ? captureStatus : undefined;
  const elapsed = lastSync ? Math.max(0, Date.now() - Date.parse(lastSync)) : NaN;
  const age = elapsed >= 86400000 ? t('$1d old', Math.floor(elapsed / 86400000))
    : elapsed >= 3600000 ? t('$1h old', Math.floor(elapsed / 3600000))
    : t('$1m old', Math.floor(elapsed / 60000));
  const checked = pendingMode ?? !isAnonymousPersona(selected, anonymous);
  const label = !choice ? t('Choose persona') : choice === 'Default' ? t('Default') : choice;
  const progress = status === 'syncing' ? t('Syncing cookies…') : status === 'restarting' ? t('Restarting capture…') : '';
  const hint = progress || (status === 'failed' ? t('Sync failed')
    : status === 'missing' ? t('This site’s cookies aren’t synced to $1. You may see a sign-in page.', label)
    : status === 'synced' ? t('Site cookies synced to $1', label) : label);
  const options = [...new Set(['Default', ...names, selected, anonymous])].filter(name =>
    name && isAnonymousPersona(name, anonymous) !== checked);
  return <div className="archivebox-overlay__persona" data-status={status}>
    <button aria-label={t("Persona")} title={hint} aria-expanded={open} disabled={disabled && !progress}
      onClick={onToggle}>
      {progress ? <LoaderCircle size={14} className="archivebox-overlay__agent-spinner" aria-hidden="true" />
        : status === 'synced' ? <Check size={15} aria-hidden="true" /> : <span>👤</span>}
      <span role="status" className="archivebox-overlay__persona-name">{progress || label}</span><span>▾</span>
    </button>
    {open && <div className="archivebox-overlay__persona-menu" role="group" aria-label={t("Persona")}>
      <label>
        <input type="checkbox" disabled={Boolean(progress) || disabled}
          checked={checked} onChange={event => {
            if (event.currentTarget.checked) setPendingMode(true);
            else {
              setPendingMode(null);
              onAnonymous();
            }
          }} />
        {t("Sync site cookies")}
        {choice && checked && Number.isFinite(elapsed) && <time className="archivebox-overlay__cookie-count" dateTime={lastSync}>{age}</time>}
      </label>
      {options.map(name => {
        const count = cookieCounts.get(name) ?? 0;
        return (
          <button key={name} data-persona={name} disabled={Boolean(progress) || disabled}
            aria-pressed={name === choice} onClick={() => {
              if (name === choice && status !== 'failed' && status !== 'missing') return onToggle();
              setPendingMode(null);
              onChange(name);
            }}>
            <span>{name === 'Default' ? t('Default') : name}{name === anonymous && <small> ({t('Default')})</small>}</span>
            {count > 0 && <span className="archivebox-overlay__cookie-count">
              {count === 1 ? t('1 cookie') : t('$1 cookies', count)}
            </span>}
            {name === choice && <span aria-hidden="true">✓</span>}
          </button>
        );
      })}
    </div>}
  </div>;
}
