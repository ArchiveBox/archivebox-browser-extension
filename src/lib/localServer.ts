import { t } from './i18n';

// This origin identifies the private VM in the existing server registry.
// Never fall through to the network with a local collection's credentials.
export const localServer = 'http://unkernel.localhost';
export const channelName = 'archivebox-local-server';

export async function serverFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== localServer) return fetch(input, init);
  // The popup, service worker and settings page have independent lifetimes.
  // Structured cloning preserves file bodies without base64 or Chrome message limits.
  const request = new Request(input, init);
  const body = request.body ? await request.arrayBuffer() : undefined;
  request.signal.throwIfAborted();
  const channel = new BroadcastChannel(channelName);
  const id = crypto.randomUUID();
  return new Promise<Response>((resolve, reject) => {
    const missing = setTimeout(() => fail(new Error(t('Open the local server in Configuration.'))), 5000);
    function close() {
      clearTimeout(missing);
      request.signal.removeEventListener('abort', abort);
      channel.close();
    }
    function fail(error: Error) { close(); reject(error); }
    function abort() {
      channel.postMessage({ id, cancel: true });
      fail(request.signal.reason);
    }
    request.signal.addEventListener('abort', abort, { once: true });
    channel.onmessage = ({ data }) => {
      if (data.id !== id) return;
      if (data.accepted) { clearTimeout(missing); return; }
      if (data.error) { fail(new Error(data.error)); return; }
      close();
      resolve(new Response(data.body, { status: data.status, headers: data.headers }));
    };
    channel.postMessage({ id, path: url.pathname + url.search, method: request.method, headers: [...request.headers], body });
  });
}
