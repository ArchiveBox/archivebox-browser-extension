import { Check, ChevronDown, Copy, Network, QrCode, Search } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef, useState } from 'react';
import { findArchiveBoxServers } from '@/src/lib/archivebox';
import { isLocal, serverLabel } from '@/src/lib/server_registry';
import { t } from '@/src/lib/i18n';
import type { ServerConfiguration } from '@/src/lib/types';

export function ServerDiscovery({ saved, active, connected, disabled, select }: {
  saved: ServerConfiguration[];
  active: string;
  connected: boolean;
  disabled: boolean;
  select: (address: string) => void;
}) {
  const search = useRef<AbortController | null>(null);
  const [manual, setManual] = useState(false);
  const [hosts, setHosts] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [qr, setQR] = useState('');
  const [copied, setCopied] = useState('');
  useEffect(() => () => search.current?.abort(), []);

  async function find(addresses = '') {
    const controller = new AbortController();
    search.current = controller;
    setSearching(true);
    setMessage('');
    setResults([]);
    setQR('');
    setCopied('');
    try {
      const names = addresses.split(/[,\s]+/).filter(Boolean);
      const found = await findArchiveBoxServers(names.length ? names : [
        ...saved.map(item => item.server), 'localhost', '127.0.0.1', 'archivebox.local', 'archivebox',
      ], controller.signal);
      if (controller.signal.aborted) return;
      setResults(found);
      if (!found.length) setMessage(t('No servers found'));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSearching(false);
    }
  }

  const locals = saved.filter(item => isLocal(new URL(item.server).hostname));
  // A reachable shared-address endpoint makes install prompts redundant.
  // Only label MagicDNS names as Tailscale since other networks use CGNAT.
  const tailnet = (connected ? [...results, active] : results).some(address => {
    const host = new URL(address).hostname;
    return host.endsWith('.ts.net') || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);
  });
  return <div className="server-discovery">
    {saved.length > 1 && <div className="saved-servers" role="group" aria-label={t('Server')}>
      {saved.map(item => {
        const { hostname, host } = new URL(item.server);
        return <button key={item.id} dir="ltr" type="button" title={item.server} aria-pressed={active === item.server}
          disabled={disabled} onClick={() => select(item.server)}>
          {active === item.server && <Check size={15} />}
          {serverLabel(item)}
          {isLocal(hostname) && locals.length > 1 && <small>{host}</small>}
        </button>;
      })}
    </div>}
    <div className="server-search">
      <button onClick={() => void find()} disabled={searching}><Network size={16} />{t('Find ArchiveBox servers')}</button>
      <button className="enter-hosts" aria-expanded={manual} onClick={() => setManual(!manual)}>
        {t('Enter addresses')}<ChevronDown size={14} />
      </button>
      <div className="doc-links">
        <a href="options.html?setup">{t('Set up ArchiveBox')}</a>
        {!tailnet && <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">{t('Install Tailscale')}</a>}
        <a href="https://tailscale.com/docs/how-to/quickstart" target="_blank" rel="noreferrer">{t('Tailscale setup guide')}</a>
      </div>
    </div>
    {!tailnet && <p className="help-text">{t('To reach your archive away from home, install Tailscale on both devices and sign in with the same account.')}</p>}
    {manual && <form onSubmit={event => { event.preventDefault(); void find(hosts); }}>
      <input dir="ltr" value={hosts} onChange={event => setHosts(event.target.value)} disabled={searching}
        aria-label={t('Server hostnames or IP addresses')} placeholder={t('Server hostnames or IP addresses')} />
      <button type="submit" disabled={searching || !hosts.trim()}><Search size={15} />{t('Search')}</button>
      <p className="help-text">{t('Enter a server address or a device name from Tailscale.')}</p>
    </form>}
    {(searching || message) && <span role="status">{searching ? t('Looking for servers…') : message}</span>}
    {results.map(address => {
      const host = new URL(address).hostname.replace(/\.$/, '');
      return <div key={address} className="server-result">
        <div>
          <span><Check size={16} /><bdi dir="ltr">{address}</bdi>{host.endsWith('.ts.net') && ' · Tailscale'}</span>
          {address !== active && <button disabled={disabled} onClick={() => select(address)}>{t('Use server')}</button>}
          <button onClick={async () => {
            try { await navigator.clipboard.writeText(address); setCopied(address); }
            catch { setMessage(t('Copy the server address manually.')); }
          }}><Copy size={14} />{t(copied === address ? 'Copied' : 'Copy address')}</button>
          {!isLocal(host) && <button aria-expanded={qr === address} onClick={() => setQR(qr === address ? '' : address)}>
            <QrCode size={15} />{t(qr === address ? 'Hide QR code' : 'Show QR code')}
          </button>}
        </div>
        {qr === address && <figure>
          <QRCodeSVG value={`archivebox://connect?server=${encodeURIComponent(address)}`} size={188} marginSize={4} />
          <figcaption>{t('Scan with your phone to open this server in ArchiveBox.')}</figcaption>
        </figure>}
      </div>;
    })}
  </div>;
}
