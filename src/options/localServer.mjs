import {BaseDisk, bundledBoot, createKernel, fetchOver, loadKernelModule, openDataDisk, wispBackend} from 'unkernel/web';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {channelName, localServer} from '../lib/localServer';
import setup from './setup.sh';

const image = '0.9.80rc5-7ce384f4769b';
const status = text => postMessage({status: text});
// Format worker messages in the setup page so they use the selected language.
const fail = error => postMessage({
  error: error instanceof Error ? error.message : String(error),
  detail: typeof error?.cause === 'number' ? error.cause : undefined,
});

// Stream to OPFS and verify the pinned image before any guest code runs.
// The system image is replaceable. Only the data disk contains the archive.
async function systemDisk() {
  const root = await navigator.storage.getDirectory();
  const file = await root.getFileHandle(image + '.erofs', {create: true});
  if (!(await file.getFile()).size) {
    const response = await fetch('https://vm.archivebox.io/runtime/artifacts/' + image + '/archivebox.erofs');
    if (!response.ok) throw Error('Download failed (HTTP $1)', {cause: response.status});
    const hash = sha256.create();
    const out = await file.createWritable();
    try {
      let total = 0, shown = -1;
      for await (const chunk of response.body) {
        await out.write(chunk);
        hash.update(chunk);
        total += chunk.length;
        const mb = Math.floor(total / 1048576);
        if (shown !== mb) {
          shown = mb;
          postMessage({status: 'Downloading ArchiveBox… $1 / 984 MB', mb});
        }
      }
      if (bytesToHex(hash.digest()) !== 'c43b6cc2e79bf0c42de968040672c389170bb4f60a3f28e68e8550134eb991e8') {
        throw Error('Could not verify the ArchiveBox download.');
      }
      await out.close();
    } catch (error) { await out.abort(); throw error; }
  }
  const disk = await file.createSyncAccessHandle();
  return new BaseDisk({
    size: disk.getSize(),
    async read(offset, count) {
      const bytes = new Uint8Array(count);
      if (disk.read(bytes, {at: offset}) !== count) throw Error('Incomplete ArchiveBox image.');
      return bytes;
    },
  });
}

async function start({password, token, relay}) {
  status('Opening the data disk…');
  const kernel = await loadKernelModule(await fetch('unkernel.wasm'), {smp: false});
  const disk = await openDataDisk({name:'archivebox', template:bundledBoot(kernel).datadisk,
    size:64 * 1024 ** 3, backend:'opfs', onError:fail});
  const distro = await systemDisk();
  status('Starting Linux…');
  const vm = await createKernel({kernel, cpus:1, memoryMiB:2048, distro, disks:[disk], net:wispBackend(relay),
    mounts:{'/mnt/archivebox': {fs:{'setup.sh':new TextEncoder().encode(setup)}, readOnly:true}}});
  vm.exited.then(() => fail('Linux stopped.'));
  const server = await vm.spawn('/bin/bash', ['/mnt/archivebox/setup.sh', localServer], {user:'user', pty:false});
  server.ended.then(() => fail('ArchiveBox stopped.'));
  const input = server.stdin.getWriter();
  await input.write(password + '\n');
  const starting = Promise.withResolvers();
  for (const pipe of [server.stdout, server.stderr]) {
    let partial = '';
    pipe.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream({write(chunk) {
      const lines = (partial + chunk).split('\n');
      partial = lines.pop().slice(-4096);
      for (const line of lines) {
        if (line.startsWith('ARCHIVEBOX_STARTUP ')) status(line.slice(19));
        if (line === 'ARCHIVEBOX_SERVER_START') starting.resolve();
      }
    }})).catch(fail);
  }
  await starting.promise;
  const guest = (path, options) => fetchOver((_, opts) => vm.connect(5797, opts), localServer + path, options);
  const deadline = AbortSignal.timeout(240000);
  while (true) {
    deadline.throwIfAborted();
    const health = await guest('/health/', {signal:deadline}).catch(() => null);
    if (health?.ok && await health.text() === 'OK') break;
    await new Promise(resolve => setTimeout(resolve, 750));
  }
  status('Connecting to ArchiveBox…');
  const auth = await guest('/api/v1/auth/' + (password ? 'get_api_token' : 'check_api_token'), {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify(password ? {username:'admin',password} : {token}),
  });
  password = '';
  const login = await auth.json();
  if (!login.success) throw Error('Sign in with your administrator password.');
  await vm.sync();
  setInterval(() => vm.sync().catch(fail), 5000);
  await input.write('ready\n');
  await input.close();

  // Serve only the extension API over vsock. Guest HTML and scripts must
  // never be evaluated with the privileges of an extension page.
  const channel = new BroadcastChannel(channelName);
  const requests = new Map();
  channel.onmessage = async ({data}) => {
    const {id, path, headers, method, body} = data;
    if (data.cancel) { requests.get(id)?.abort(); return; }
    if (!path?.startsWith('/api/')) return;
    channel.postMessage({id, accepted:true});
    const controller = new AbortController();
    requests.set(id, controller);
    try {
      const response = await guest(path, {method, headers, body, signal:controller.signal});
      channel.postMessage({id, status:response.status, headers:[...response.headers],
        body:response.body ? await response.arrayBuffer() : null});
    } catch (error) { channel.postMessage({id, error:String(error)}); }
    finally { requests.delete(id); }
  };
  postMessage({token:login.token || token});
}

self.onmessage = ({data}) => start(data).catch(fail);
