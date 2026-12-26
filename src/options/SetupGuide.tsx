import { useEffect, useRef, useState } from 'react';
import { Box, Laptop, Library, MemoryStick, Monitor, PanelsTopLeft, Plug, Server, Smartphone, TabletSmartphone, Terminal } from 'lucide-react';
import { t } from '@/src/lib/i18n';
import { localServer } from '@/src/lib/localServer';
import { getConfig, updateServer } from '@/src/lib/storage';
import { testApiKey } from '@/src/lib/archivebox';

const platforms = [
  ['iOS', Smartphone, 'https://app.archivebox.io/'],
  ['Android', TabletSmartphone, 'https://android.archivebox.io/'],
  ['Mac', Laptop, 'https://app.archivebox.io/#your-server-your-choice'],
  ['Windows', Monitor, 'https://windows.archivebox.io/'],
  ['Linux', Terminal, 'https://linux.archivebox.io/'],
  ['Docker', Box, 'https://archivebox.io/#install-compose'],
] as const;

export function SetupGuide() {
  const [local, setLocal] = useState(location.hash === '#Local');
  const [password, setPassword] = useState('');
  const [localOnly, setLocalOnly] = useState(false);
  const [token, setToken] = useState('');
  const [relay, setRelay] = useState('wss://vm.archivebox.io/runtime/wisp/');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const worker = useRef<Worker | null>(null);
  useEffect(() => {
    void getConfig().then(registry => {
      setToken(registry.servers.find(s => s.server === localServer)?.token || '');
      // Opening the library keeps existing upload destinations unchanged.
      setLocalOnly(!registry.default_server_ids.length);
    });
    void browser.storage.local.get('localServerRelay').then(({localServerRelay}) => {
      if (typeof localServerRelay === 'string') setRelay(localServerRelay);
    });
    return () => worker.current?.terminate();
  }, []);

  async function start() {
    setError('');
    setStatus(t('Starting ArchiveBox…'));
    function fail(reason: string) {
      worker.current?.terminate();
      worker.current = null;
      setReady(false);
      setStatus('');
      setError(reason);
    }
    try {
      const url = new URL(relay);
      if (url.protocol !== 'wss:' && !(url.protocol === 'ws:' && url.hostname === '127.0.0.1')) throw Error(t('Use a secure Wisp relay URL.'));
      const granted = await browser.permissions.request({origins:['https://vm.archivebox.io/*']});
      if (!granted) throw Error(t('Allow the ArchiveBox system download to continue.'));
      if (!('Suspending' in WebAssembly)) throw Error(t('Update your browser to run ArchiveBox locally.'));
      const vm = new Worker(new URL('assets/unkernel.js', location.href), {type:'module'});
      worker.current = vm;
      vm.onerror = event => fail(event.message || t('Could not load Unkernel.'));
      vm.onmessage = async ({data}) => {
        if (data.status) setStatus(t(data.status, data.mb));
        if (data.error) fail(t(data.error, data.detail));
        if (!data.token) return;
        try {
          const {username} = await testApiKey(localServer, data.token);
          await updateServer(null, {server: localServer, name: 'This browser', username, token:data.token});
          await browser.storage.local.set({localServerRelay: relay});
          setToken(data.token);
          setReady(true);
          setStatus(t('Running in this browser'));
        } catch (err) { fail(String(err)); }
      };
      vm.postMessage({password, token, relay});
      setPassword('');
    } catch (err) { fail(String(err)); }
  }

  if (local) return <main className="setup-guide">
    <h1>{t('Run Server Locally')}</h1>
    <p>{t('Keep this tab open while archiving.')}</p>
    {status ? <p role="status">{status}</p> : <form onSubmit={event => { event.preventDefault(); void start(); }}>
      <label>{t('Administrator password')}<input type="password" autoComplete={token ? 'current-password' : 'new-password'} required={!token}
        value={password} onChange={event => setPassword(event.target.value)} /></label>
      <label>{t('Web requests via Wisp')}<input type="url" value={relay} required onChange={event => setRelay(event.target.value)} /></label>
      <p>{t('The relay handles outgoing web requests. Your archive stays in this browser.')}</p>
      {error && <p role="alert">{error}</p>}
      <button type="submit">{token ? t('Start Server') : t('Download and Start (984 MB)')}</button>
      <button type="button" onClick={() => setLocal(false)}>{t('Back')}</button>
    </form>}
    {ready && <a href="options.html#Configuration" target="_blank" rel="noreferrer">{t('Open Configuration')}</a>}
  </main>;

  return <main className="setup-guide">
    <h1>{t('Where do you want your data to live?')}</h1>
    {localOnly && <a className="setup-library" href="options.html">
      <Library aria-hidden="true" />
      <span><strong>{t('Continue without a server')}</strong>{t('Save URLs and screenshots in this browser.')}</span>
    </a>}
    <p>{t('Your server is the device that downloads web pages and stores your archive.')}</p>
    <div className="setup-spec"><Plug size={16}/>{t('On and plugged in most of the time')}</div>
    <div className="setup-spec"><MemoryStick size={16}/>{t('>4 GB RAM (ideally >8 GB) · >50 GB free storage')}</div>
    <div className="setup-cards">
      <button onClick={() => setLocal(true)}><PanelsTopLeft/><strong>{t('This browser')}</strong><span>{t('BETA')}</span>{t('Save pages here while this tab is open.')}</button>
      <a href="options.html#Configuration"><Server/><strong>{t('Remote server')}</strong><span>{t('Recommended')}</span>{t('Connect to your Mac or another server.')}</a>
    </div>
    <h2>{t('Set up another device')}</h2>
    <div className="setup-cards platforms">
      {platforms.map(([label, Icon, href]) => <a key={label} href={href} target="_blank" rel="noreferrer"><Icon/><strong>{label}</strong></a>)}
    </div>
  </main>;
}
