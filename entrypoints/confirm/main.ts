// The service worker owns the selection. This temporary extension tab only
// displays its question, so no visited URL goes into the tab's address.
const port = browser.runtime.connect({ name: 'confirm-archive' });
port.onMessage.addListener(message => {
  port.postMessage(typeof message === 'string' && window.confirm(message));
});
port.onDisconnect.addListener(() => window.close());
