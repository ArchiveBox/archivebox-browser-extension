import { localServer, serverFetch } from './localServer';
import { getConfig, getPersonas } from './storage';
import { resolvePersona } from './personaSelection';
import { syncPersonaCookies } from './cookieSync';
import { getSnapshot, updateSnapshot, updateSnapshots } from './models';
import { t } from './i18n';
import { archiveBoxServerUrlMatches, isArchiveablePageUrl } from './archiveboxUrlExclusions';
import type { CaptureEdit, RemoteCopy, AgentTaskReceipt, ArchiveSubmissionReceipt, SubmissionReceipt, ArchiveDepth, ServerConfiguration, ServerDestination, Snapshot } from './types';

export { archiveBoxServerUrlMatches, isArchiveablePageUrl } from './archiveboxUrlExclusions';

export type ArchiveResultUploadFile = {
  blob: Blob;
  output_path: string;
  mimeType?: string;
};

export type ArchiveResultOutputFile = {
  size?: number;
  mimetype?: string;
  upload?: {
    complete?: boolean;
    chunked?: boolean;
  };
};

export type ArchiveResultUploadResponse = {
  id?: string;
  status?: string;
  output_files?: Record<string, ArchiveResultOutputFile>;
};

export type ArchiveBoxSnapshotMetadataResponse = {
  id?: string;
  crawl_id?: string;
  created_at?: string;
  persona?: string | null;
};

export const archiveResultUploadChunkSize = 32 * 1024 * 1024;
const archiveResultCreateRetryDelayMs = 500;
const archiveResultCreateMaxAttempts = 24;
const serverTestTimeoutMs = 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

function requireHttpServerUrl(serverUrl: string): void {
  try {
    const { protocol } = new URL(serverUrl);
    if (protocol !== 'http:' && protocol !== 'https:') {
      throw new Error(t("ArchiveBox server URL must use http:// or https://."));
    }
  } catch {
    throw new Error(t("ArchiveBox server URL must be http:// or https://."));
  }
}

function apiHeaders(apiKey: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...apiAuthHeaders(apiKey),
  };
}

function apiAuthHeaders(apiKey: string): Record<string, string> {
  return {
    ...(apiKey ? {
      Authorization: `Bearer ${apiKey}`,
      'X-ArchiveBox-API-Key': apiKey,
    } : {}),
  };
}

function serverBaseUrl(serverUrl: string): string {
  requireHttpServerUrl(serverUrl);
  return new URL(serverUrl).toString().replace(/\/$/, '');
}

function serverUrlError(message: string, serverUrl: string): Error {
  if (serverUrl === localServer) return new Error(message);
  const alternate = new URL(serverUrl);
  alternate.hostname = ['localhost', 'api.localhost'].includes(alternate.hostname) ? 'api.archivebox.localhost' : alternate.hostname.startsWith('api.') ? alternate.hostname.slice(4) : `api.${alternate.hostname}`;
  return new Error(`${message}. ${t("If your ArchiveBox uses the other security mode, try $1", alternate.origin)}`);
}

export async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit = {}, timeoutMs = serverTestTimeoutMs): Promise<Response> {
  const serverUrl = new URL(String(input)).origin;
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await serverFetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw serverUrlError(t("Server request timed out after $1 seconds", Math.round(timeoutMs / 1000)), serverUrl);
    }
    throw serverUrlError(error instanceof Error ? error.message : String(error), serverUrl);
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

export async function isConfiguredArchiveBoxUrl(targetUrl: string): Promise<boolean> {
  return (await getConfig()).servers.some((server) => server.server && archiveBoxServerUrlMatches(server.server, targetUrl));
}

function serverHostPermissionPattern(serverUrl: string): string {
  const url = new URL(serverUrl);
  // Host permission patterns are origin-level grants. Keep the configured
  // hostname/IP, but omit the port and path so local and non-local ArchiveBox
  // servers work across browser match-pattern implementations.
  return `${url.protocol}//${url.hostname}/*`;
}

export async function requestServerHostPermission(serverUrl: string | string[]): Promise<void> {
  // Browser permission prompts must start in the click handler. Ask for just
  // the selected hosts in one prompt before checking their ArchiveBox APIs.
  const urls = Array.isArray(serverUrl) ? serverUrl : [serverUrl];
  urls.forEach(requireHttpServerUrl);
  const origins = [...new Set(urls.filter(url => new URL(url).origin !== localServer).map(serverHostPermissionPattern))];
  if (!origins.length) return;
  const granted = await browser.permissions.request({ origins }).catch(() => false);
  if (!granted && await browser.permissions.contains({ origins }).catch(() => false)) return;
  if (!granted) {
    throw new Error(t("Permission denied for ArchiveBox server URL."));
  }
}

export async function hasServerHostPermission(serverUrl: string): Promise<boolean> {
  requireHttpServerUrl(serverUrl);
  if (new URL(serverUrl).origin === localServer) return true;
  return browser.permissions.contains({ origins: [serverHostPermissionPattern(serverUrl)] }).catch(() => false);
}

async function ensureServerHostPermission(serverUrl: string): Promise<void> {
  requireHttpServerUrl(serverUrl);
  if (await hasServerHostPermission(serverUrl)) return;

  await requestServerHostPermission(serverUrl);
}

export function archiveBoxSnapshotUrl(serverUrl: string, url: string, legacy = false, snapshotId?: string): string {
  // The server routes this stable entry point to its configured web/replay origin.
  // A filesystem archive_path on an API origin is incorrectly treated as an API route.
  if (!legacy && snapshotId) return `${serverBaseUrl(serverUrl)}/snapshot/${encodeURIComponent(snapshotId)}/`;
  const path = legacy ? url.replace(/^https?:\/\//, '') : url;
  return `${serverBaseUrl(serverUrl)}/archive/${path}`;
}

export function archiveBoxDomainCrawlUrl(serverUrl: string, pageUrl: string, persona: string): string {
  // Mirror the server's "Crawl entire domain" action using the older Add
  // form. Only the site root and sitemap belong in the URL, never the
  // current article's path, query, fragment or credentials.
  const page = new URL(pageUrl);
  const host = page.hostname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const params = new URLSearchParams({
    url: `${page.origin}/\nhttps://${page.host}/sitemap.xml`,
    persona,
    permissions: 'private',
    depth: '4',
    max_urls: '1000',
    crawl_timeout: '3600',
    crawl_max_concurrent_snapshots: '2',
    url_filters_same_domain_only: '1',
    url_filters_subpaths_only: '0',
    url_filters_only_new: '1',
    url_filters_allowlist: `^https?://(${host})([:/]|$)`,
  });
  return `${serverBaseUrl(serverUrl)}/add/?${params}`;
}

export async function supportsArchiveBoxApi(serverUrl: string): Promise<boolean> {
  const response = await fetchWithTimeout(`${serverBaseUrl(serverUrl)}/api/`, {
    credentials: 'include',
    mode: 'cors',
  });
  return response.status !== 404 && response.status !== 405;
}

export async function addToArchiveBox(
  server: ServerDestination,
  urls: string[],
  tags: string[] = [],
  depth: ArchiveDepth = 0,
  update = false,
  update_all = false,
  snapshot_ids: string[] = [],
  only_new?: boolean,
  options: { requireBatchApi?: boolean } = {},
): Promise<ArchiveSubmissionReceipt> {
  return navigator.locks.request<Promise<ArchiveSubmissionReceipt>>(`archivebox-submissions:${server.id}`, async () => {
    const { server: configuredServerUrl, token } = server;
    if (!configuredServerUrl) {
      throw new Error(t("Server not configured"));
    }
    if (options.requireBatchApi && !token) throw new Error(t('An API key is required to queue one history crawl.'));
    const archiveboxServerUrl = serverBaseUrl(configuredServerUrl);
    const archiveableItems = urls
      .map((url, index) => ({ url, index }))
      .filter(({ url }) => !archiveBoxServerUrlMatches(configuredServerUrl, url));

    if (!archiveableItems.length) {
      throw new Error(t("ArchiveBox server URLs are ignored."));
    }

    const archiveableUrls = archiveableItems.map(({ url }) => url);
    const archiveableSnapshotIds = snapshot_ids.length
      ? archiveableItems.map(({ index }) => snapshot_ids[index] || '')
      : [];
    async function recordSubmission(result: ArchiveSubmissionReceipt): Promise<void> {
      if (!archiveableSnapshotIds.some(Boolean)) return;
      const submitted_at = new Date().toISOString();
      await updateSnapshots(archiveableSnapshotIds.filter(Boolean), (snapshot) => {
        const index = archiveableSnapshotIds.indexOf(snapshot.id);
        if (index < 0 || snapshot.url !== archiveableUrls[index]) return snapshot;
        const previous = snapshot.remote_copies?.[server.id];
        return { ...snapshot, remote_copies: { ...snapshot.remote_copies, [server.id]: {
          ...previous,
          supports_crawl_edits: !result.legacy && result.supports_crawl_edits === true,
          status: 'accepted', submitted_at, submitted_to: archiveboxServerUrl, depth, tags,
          artifacts: previous ? previous.artifacts : {},
          owned_crawl_id: previous?.owned_crawl_id || (previous?.snapshot_crawl_id === previous?.crawl_id ? previous?.crawl_id : undefined),
          ...(result.crawl_id ? { crawl_id: result.crawl_id } : {}), persona: server.persona,
        } } };
      });
    }
    const formattedTags = tags.join(',');
    // A one-crawl history import sends selected URLs, not local Persona cookies.
    const persona = options.requireBatchApi ? undefined
      : (await getPersonas()).personas.find((item) => item.id === server.policy.local_persona_id);

    await ensureServerHostPermission(archiveboxServerUrl);

    // The authenticated sync/add endpoints already validate API support.
    // Do not fetch API documentation and its redirect before submitting a URL.
    const supportsApi = token ? true : await supportsArchiveBoxApi(archiveboxServerUrl);

    if (!supportsApi && persona && Object.keys(persona.cookies).length) {
      throw new Error(t("This ArchiveBox server does not support persona cookie sync. Select a profile without cookies to submit URLs using the server's own settings, or upgrade the server to use this persona."));
    }

    if (supportsApi && token) {
      const response = await fetchWithTimeout(`${archiveboxServerUrl}/api/v1/cli/add`, {
        headers: apiHeaders(token),
        method: 'POST',
        redirect: 'error',
        credentials: 'include',
        mode: 'cors',
        body: JSON.stringify({
          urls: archiveableUrls,
          tag: formattedTags,
          depth,
          persona: server.persona ?? "Default",
          update,
          update_all,
          ...(only_new === undefined ? {} : { only_new }),
        }),
      });

      if (response.ok) {
        const data = await response.json().catch(() => null) as {
          success?: boolean;
          errors?: unknown[];
          result?: { crawl_id?: string; queued_urls?: string[]; supports_crawl_edits?: boolean };
        } | null;
        if (data?.success !== true || !Array.isArray(data.errors) || data.errors.length
          || typeof data.result?.crawl_id !== 'string' || !data.result.crawl_id.trim()
          || !Array.isArray(data.result.queued_urls)
          || (!options.requireBatchApi && !archiveableUrls.every((url) => data.result!.queued_urls!.includes(url)))) {
          throw new Error(t("ArchiveBox did not confirm that the URLs were added. Open the server's Add URLs page to check the form errors."));
        }
        const receipt: SubmissionReceipt = { server_id: server.id, crawl_id: data.result.crawl_id, queued_urls: data.result.queued_urls,
          supports_crawl_edits: data.result.supports_crawl_edits === true };
        await recordSubmission(receipt);
        return receipt;
      }
      if (options.requireBatchApi || (response.status !== 404 && response.status !== 405)) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
    }

    if (only_new === false) throw new Error(t('Re-submit requires an ArchiveBox server with the add API and an API key.'));
    const body = new FormData();
    body.append('url', archiveableUrls.join('\n'));
    body.append('tag', formattedTags);
    body.append('parser', 'auto');
    body.append('depth', String(depth));
    if (supportsApi && server.persona) body.append('persona', server.persona);

    const response = await fetchWithTimeout(`${archiveboxServerUrl}/add/`, {
      method: 'POST',
      credentials: 'include',
      mode: 'cors',
      body,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);

    const html = await response.text();
    if (/\/(?:admin|accounts)\/login\/?/.test(new URL(response.url).pathname) || /name=["']password["']/.test(html)) {
      throw new Error(t("Log in to your ArchiveBox server in this browser, or enable PUBLIC_ADD_VIEW on the server, then try again."));
    }
    const resultUrl = new URL(response.url);
    const crawl_id = resultUrl.pathname.match(/\/admin\/core\/crawl\/([0-9a-f-]+)\/change\/?$/i)?.[1] || null;
    if (/class=["'][^"']*errorlist/.test(html)
      || (!crawl_id && !/id=["']stdout["']/.test(html))
      || (crawl_id && resultUrl.origin !== new URL(archiveboxServerUrl).origin)) {
      throw new Error(t("ArchiveBox did not confirm that the URLs were added. Open the server's Add URLs page to check the form errors."));
    }

    const receipt: ArchiveSubmissionReceipt = {
      server_id: server.id,
      crawl_id,
      queued_urls: archiveableUrls,
      legacy: true,
    };
    await recordSubmission(receipt);
    return receipt;
  });
}

export type ServerPersona = { id: string; name: string; site_cookie_count?: number | null; config?: { BROWSER_EXTENSION_SYNCED_AT?: string } };

export async function getServerPersonas(server: ServerConfiguration, site?: string): Promise<ServerPersona[]> {
  await ensureServerHostPermission(server.server);
  const items: ServerPersona[] = [];
  const query = site ? '&site=' + encodeURIComponent(site) : '';
  while (true) {
    const response = await serverFetch(`${serverBaseUrl(server.server)}/api/v1/personas/personas?offset=${items.length}${query}`, {
      headers: apiHeaders(server.token), redirect: 'error', credentials: 'include',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    const page = await response.json() as { items: ServerPersona[]; total_items: number };
    items.push(...page.items);
    if (items.length >= page.total_items) return items;
    if (!page.items.length) throw new Error(t('Server returned an incomplete persona list.'));
  }
}

export async function syncArchiveBoxSnapshotMetadata(server: ServerConfiguration, snapshot: Snapshot): Promise<ArchiveBoxSnapshotMetadataResponse> {
  const copy = snapshot.remote_copies?.[server.id];
  if (!copy?.crawl_id) throw new Error(t('No submission receipt for this server.'));
  const archiveboxServerUrl = serverBaseUrl(server.server);
  const token = server.token;
  if (!token) {
    throw new Error(t("API key required"));
  }

  await ensureServerHostPermission(archiveboxServerUrl);

  const response = await serverFetch(`${archiveboxServerUrl}/api/v1/core/snapshots`, {
    headers: apiHeaders(token),
    method: 'POST',
    credentials: 'include',
    mode: 'cors',
    body: JSON.stringify({
      url: snapshot.url,
      crawl_id: copy.crawl_id,
      title: snapshot.title || '',
      tags: snapshot.tags || [],
      // The popup depth is the crawl limit sent to cli/add. Starting the root
      // at that depth would exhaust the budget before any links are followed (#68).
      depth: 0,
    }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => null) as { detail?: string } | null;
    throw new Error(`HTTP ${response.status}: ${error?.detail || response.statusText}`);
  }

  return await response.json().catch(() => ({})) as ArchiveBoxSnapshotMetadataResponse;
}

export async function deleteSubmittedCrawl(server: ServerConfiguration, crawlId: string) {
  const base = serverBaseUrl(server.server);
  const response = await serverFetch(`${base}/api/v1/crawls/crawl/${encodeURIComponent(crawlId)}`, {
    headers: apiHeaders(server.token), method: 'DELETE', redirect: 'error', credentials: 'include', mode: 'cors',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  const data = await response.json() as { success: boolean; crawl_id: string };
  if (data.success !== true || data.crawl_id !== crawlId) throw new Error(t('Server did not confirm removal.'));
}

async function deleteRemoteCapture(server: ServerConfiguration, snapshot: Snapshot): Promise<void> {
  const copy = snapshot.remote_copies?.[server.id];
  const archiveboxServerUrl = serverBaseUrl(server.server);
  await ensureServerHostPermission(archiveboxServerUrl);
  if (!copy) throw new Error(t('No submission receipt for this server.'));

  let response: Response;
  if (copy.crawl_id) {
    await deleteSubmittedCrawl(server, copy.crawl_id);
  } else if (copy.snapshot_id) {
    const snapshotResponse = await serverFetch(`${archiveboxServerUrl}/api/v1/core/snapshot/${encodeURIComponent(copy.snapshot_id)}?with_archiveresults=false`, {
      headers: apiHeaders(server.token), credentials: 'include', redirect: 'error', mode: 'cors', cache: 'no-store',
    });
    if (!snapshotResponse.ok) throw new Error(`HTTP ${snapshotResponse.status}: ${snapshotResponse.statusText}`);
    const remote = await snapshotResponse.json() as { id?: string; url?: string };
    if (remote.id?.replaceAll('-', '') !== copy.snapshot_id.replaceAll('-', '') || remote.url !== snapshot.url) {
      throw new Error(t('Server snapshot ownership could not be confirmed.'));
    }
    response = await serverFetch(`${archiveboxServerUrl}/api/v1/core/snapshot/${encodeURIComponent(copy.snapshot_id)}`, {
      headers: apiHeaders(server.token), method: 'DELETE', redirect: 'error', credentials: 'include', mode: 'cors',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    const data = await response.json() as { success: boolean; snapshot_id: string };
    if (data.success !== true || data.snapshot_id.replaceAll('-', '') !== copy.snapshot_id.replaceAll('-', '')) throw new Error(t('Server did not confirm removal.'));
  } else {
    throw new Error(t('No server-owned crawl or snapshot ID for this submission.'));
  }
}

export async function removeFromArchiveBox(server: ServerConfiguration, snapshot: Snapshot): Promise<void> {
  await deleteRemoteCapture(server, snapshot);
  const copy = snapshot.remote_copies![server.id]!;
  await updateSnapshot(snapshot.id, (item) => {
    const current = item.remote_copies?.[server.id];
    if (!current || current.crawl_id !== copy.crawl_id || current.snapshot_id !== copy.snapshot_id) return item;
    const remote_copies = { ...item.remote_copies };
    delete remote_copies[server.id];
    return { ...item, remote_copies };
  });
}

export async function uploadSnapshotArchiveResult(server: ServerConfiguration,
  snapshot_id: string,
  plugin: string,
  blob: Blob,
  options: {
    output_path: string;
    mimeType?: string;
    output_json?: Record<string, unknown>;
  },
): Promise<void> {
  await uploadSnapshotArchiveResultFiles(server, snapshot_id, plugin, [{
    blob,
    output_path: options.output_path,
    mimeType: options.mimeType,
  }], {
    output_str: options.output_path,
    output_json: options.output_json,
  });
}

export async function uploadSnapshotArchiveResultFiles(server: ServerConfiguration,
  snapshot_id: string,
  plugin: string,
  files: ArchiveResultUploadFile[],
  options: {
    output_str?: string;
    output_json?: Record<string, unknown>;
    status?: string;
  } = {},
): Promise<ArchiveResultUploadResponse> {
  const archiveboxServerUrl = serverBaseUrl(server.server);
  const token = server.token;
  if (!token) {
    throw new Error(t("API key required"));
  }

  await ensureServerHostPermission(archiveboxServerUrl);

  function buildBody(): FormData {
    const body = new FormData();
    body.append('snapshot_id', snapshot_id);
    body.append('plugin', plugin);
    if (options.output_str) {
      body.append('output_str', options.output_str);
    }
    if (options.output_json) {
      body.append('output_json', JSON.stringify(options.output_json));
    }
    if (options.status) {
      body.append('status', options.status);
    }
    for (const file of files) {
      const mimeType = file.mimeType || file.blob.type || 'application/octet-stream';
      // Safari 26 can silently send an empty multipart body for disk-backed
      // Files returned by OPFS. Slicing produces a Blob the network process
      // can read without copying the capture into JavaScript memory.
      body.append('files', file.blob.slice(0, file.blob.size, mimeType), file.output_path);
      body.append('output_paths', file.output_path);
      body.append('mime_types', mimeType);
    }
    return body;
  }

  let lastError = '';
  for (let attempt = 1; attempt <= archiveResultCreateMaxAttempts; attempt += 1) {
    const response = await serverFetch(`${archiveboxServerUrl}/api/v1/core/archiveresults`, {
      headers: apiAuthHeaders(token),
      method: 'POST',
      credentials: 'include',
      mode: 'cors',
      body: buildBody(),
    });

    if (response.ok) {
      return await response.json().catch(() => ({})) as ArchiveResultUploadResponse;
    }

    const error = await response.json().catch(() => null) as { detail?: string } | null;
    lastError = `HTTP ${response.status}: ${error?.detail || response.statusText}`;
    if (response.status !== 404 || attempt === archiveResultCreateMaxAttempts) {
      throw new Error(lastError);
    }
    await sleep(archiveResultCreateRetryDelayMs);
  }

  throw new Error(lastError || t('ArchiveResult upload failed'));
}

export async function addFilesToSnapshotArchiveResult(server: ServerConfiguration,
  archiveResultId: string,
  files: ArchiveResultUploadFile[],
  options: {
    output_str?: string;
    output_json?: Record<string, unknown>;
    status?: string;
  } = {},
): Promise<ArchiveResultUploadResponse> {
  if (files.length === 0) return {};
  const archiveboxServerUrl = serverBaseUrl(server.server);
  const token = server.token;
  if (!token) {
    throw new Error(t("API key required"));
  }

  await ensureServerHostPermission(archiveboxServerUrl);

  const body = new FormData();
  if (options.output_str) {
    body.append('output_str', options.output_str);
  }
  if (options.output_json) {
    body.append('output_json', JSON.stringify(options.output_json));
  }
  if (options.status) {
    body.append('status', options.status);
  }
  for (const file of files) {
    const mimeType = file.mimeType || file.blob.type || 'application/octet-stream';
    // See the create path above: OPFS getFile() returns a disk-backed File
    // that affected Safari releases serialize as a zero-length request.
    body.append('files', file.blob.slice(0, file.blob.size, mimeType), file.output_path);
    body.append('output_paths', file.output_path);
    body.append('mime_types', mimeType);
  }

  const response = await serverFetch(`${archiveboxServerUrl}/api/v1/core/archiveresult/${archiveResultId}`, {
    headers: apiAuthHeaders(token),
    method: 'PATCH',
    credentials: 'include',
    mode: 'cors',
    body,
  });

  if (!response.ok) {
    const error = await response.json().catch(() => null) as { detail?: string } | null;
    throw new Error(`HTTP ${response.status}: ${error?.detail || response.statusText}`);
  }
  return await response.json() as ArchiveResultUploadResponse;
}

export async function addFileToSnapshotArchiveResultChunked(server: ServerConfiguration,
  archiveResultId: string,
  file: ArchiveResultUploadFile,
  options: {
    output_str?: string;
    output_json?: Record<string, unknown>;
    chunkSize?: number;
    interimStatus?: string;
    finalStatus?: string;
  } = {},
): Promise<ArchiveResultUploadResponse> {
  const archiveboxServerUrl = serverBaseUrl(server.server);
  const token = server.token;
  if (!token) {
    throw new Error(t("API key required"));
  }

  await ensureServerHostPermission(archiveboxServerUrl);

  const chunkSize = Math.max(1024 * 1024, Math.floor(options.chunkSize || archiveResultUploadChunkSize));
  const totalSize = file.blob.size;
  const chunkCount = Math.max(1, Math.ceil(totalSize / chunkSize));
  const mimeType = file.mimeType || file.blob.type || 'application/octet-stream';
  let confirmation: ArchiveResultUploadResponse = {};

  for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
    const chunkOffset = chunkIndex * chunkSize;
    const chunkEnd = Math.min(totalSize, chunkOffset + chunkSize);
    const chunk = file.blob.slice(chunkOffset, chunkEnd, mimeType);
    const body = new FormData();
    const finalChunk = chunkIndex + 1 === chunkCount;

    body.append('files', chunk, `${file.output_path}.part-${String(chunkIndex).padStart(6, '0')}`);
    body.append('chunk_output_path', file.output_path);
    body.append('chunk_index', String(chunkIndex));
    body.append('chunk_count', String(chunkCount));
    body.append('chunk_offset', String(chunkOffset));
    body.append('chunk_total_size', String(totalSize));
    body.append('mime_type', mimeType);
    body.append('status', finalChunk ? (options.finalStatus || 'succeeded') : (options.interimStatus || 'started'));
    if (options.output_str) {
      body.append('output_str', options.output_str);
    }
    if (options.output_json) {
      body.append('output_json', JSON.stringify({
        ...options.output_json,
        upload_strategy: 'chunked',
        chunk_size: chunkSize,
        chunk_count: chunkCount,
      }));
    }

    const response = await serverFetch(`${archiveboxServerUrl}/api/v1/core/archiveresult/${archiveResultId}`, {
      headers: apiAuthHeaders(token),
      method: 'PATCH',
      credentials: 'include',
      mode: 'cors',
      body,
    });

    if (!response.ok) {
      const error = await response.json().catch(() => null) as { detail?: string } | null;
      throw new Error(`HTTP ${response.status}: ${error?.detail || response.statusText}`);
    }
    if (finalChunk) confirmation = await response.json() as ArchiveResultUploadResponse;
  }
  return confirmation;
}

async function postArchiveBoxApi(server: ServerConfiguration, path: string, body: Record<string, unknown>): Promise<void> {
  const archiveboxServerUrl = serverBaseUrl(server.server);
  const token = server.token;

  if (!token) {
    throw new Error(t("API key required"));
  }
  await ensureServerHostPermission(archiveboxServerUrl);

  const response = await serverFetch(`${archiveboxServerUrl}${path}`, {
    headers: apiHeaders(token),
    method: 'POST',
    credentials: 'include',
    mode: 'cors',
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }
}

function sameTags(actual: string[], expected: string[]) {
  const names = (tags: string[]) => [...new Set(tags.map(tag => tag.trim().toLowerCase()).filter(Boolean))].sort();
  return JSON.stringify(names(actual)) === JSON.stringify(names(expected));
}

// 0.9.77 and rc113–rc115 accept unknown fields with HTTP 200 but apply
// tags only to future snapshots. Patch those already created by this crawl too.
// Remove after ArchiveBox >=1.0.0 has been released for more than one year.
async function updateLegacyTags(request: (path: string, body?: object) => Promise<any>, crawl: string, tags: string[]) {
  const id = encodeURIComponent(crawl);
  const result = await request('crawls/crawl/' + id, { tags });
  if (result.id !== crawl || !sameTags(result.tags_str.split(','), tags)) throw new Error(t("Sync failed"));
  let offset = 0;
  while (true) {
    const page = await request('core/snapshots?crawl_id=' + id + '&limit=100&offset=' + offset);
    for (const item of page.items) {
      if (!item.id || item.crawl_id !== crawl) throw new Error(t("Sync failed"));
      if (sameTags(item.tags, tags)) continue;
      const saved = await request('core/snapshot/' + encodeURIComponent(item.id), { tags });
      if (saved.id !== item.id || saved.crawl_id !== crawl || !sameTags(saved.tags, tags)) throw new Error(t("Sync failed"));
    }
    offset += page.items.length;
    if (offset >= page.total_items) return;
    if (!page.items.length) throw new Error(t("Sync failed"));
  }
}

export async function updateSubmittedCrawl(server: ServerConfiguration, url: string, copy: RemoteCopy,
  edit: { tags: string[] } | { max_depth: ArchiveDepth; persona?: string },
) {
  const base = serverBaseUrl(server.server);
  // ONLY_NEW may point at a different crawl. Never delete the owner
  // inferred from a URL lookup, or an entire batch to edit one URL.
  if (!copy.crawl_id || copy.submitted_to !== base || !server.token) throw new Error(t("Saved snapshot not found."));
  const request = async (path: string, body?: object) => {
    const response = await serverFetch(base + '/api/v1/' + path, {
      method: body ? 'PATCH' : 'GET', headers: apiHeaders(server.token), redirect: 'error',
      body: body && JSON.stringify(body), cache: 'no-store',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    return response.json();
  };
  const path = 'crawls/crawl/' + encodeURIComponent(copy.crawl_id);
  const crawl = await request(path);
  if (crawl.id !== copy.crawl_id || crawl.urls.trim() !== url) throw new Error(t("Saved snapshot not found."));
  if (copy.supports_crawl_edits) {
    const result = await request(path, {
      ...edit,
      delete_existing_snapshots: null, update_existing_snapshots: true, status: 'started',
    });
    if (result.id !== copy.crawl_id || typeof result.delete_existing_snapshots !== "boolean" ||
        !result.update_existing_snapshots || !['queued', 'started'].includes(result.status) ||
        ('tags' in edit ? !sameTags(result.tags_str.split(','), edit.tags)
          : result.max_depth !== edit.max_depth || (edit.persona && result.persona_name !== edit.persona))) throw new Error(t("Sync failed"));
    return result.delete_existing_snapshots ? 'replaced' : 'updated';
  }

  // 0.9.77 and rc113–rc115 ignore depth/persona PATCH. Delete first:
  // a failed POST must not leave a wrong-persona capture publicly accessible.
  // Remove after ArchiveBox >=1.0.0 has been released for more than one year.
  if ('tags' in edit) {
    await updateLegacyTags(request, copy.crawl_id, edit.tags);
    return 'updated';
  }
  await deleteSubmittedCrawl(server, copy.crawl_id);
  return 'recreate';
}

export async function editSubmittedCapture(server: ServerDestination | undefined, snapshotId: string, edit: CaptureEdit) {
  // Serialize with delivery and re-read the receipt inside the lock so rapid
  // edits cannot target an old crawl or overwrite another server's settings.
  return navigator.locks.request(`archivebox-delivery:${snapshotId}`, async () => {
    const snapshot = await getSnapshot(snapshotId);
    if (!snapshot) throw new Error(t("Saved snapshot not found."));
    const serverId = server?.id ?? "";
    const copy = snapshot.remote_copies?.[serverId];
    const current = copy?.tags ?? snapshot.tags;
    if ('tag' in edit && current.includes(edit.tag) === edit.add) return false;
    const tags = 'tag' in edit ? (edit.add ? [...current, edit.tag] : current.filter(tag => tag !== edit.tag)) : current;
    const depth = 'depth' in edit ? edit.depth : copy?.depth ?? snapshot.depth ?? 0;
    const persona = 'persona' in edit ? edit.persona : undefined;
    let replaced = false;
    let recreate = false;
    if (server?.policy.upload_metadata_to_server && (copy || !('tag' in edit))) {
      if (!copy) throw new Error(t("Saved snapshot not found."));
      await ensureServerHostPermission(server.server);
      if (persona) {
        const selected = await resolvePersona(server, { ...snapshot, persona_overrides: { [serverId]: persona } });
        await syncPersonaCookies(selected, snapshot.url);
      }
      const result = await updateSubmittedCrawl(server, snapshot.url, copy,
        'tag' in edit ? { tags } : { max_depth: depth, persona });
      replaced = result !== 'updated';
      recreate = result === 'recreate';
    }
    const selected = persona ?? (recreate ? copy?.persona ?? 'Default' : undefined);
    const updated = await updateSnapshot(snapshotId, item => {
      const stored = item.remote_copies?.[serverId];
      if (stored?.crawl_id !== copy?.crawl_id) throw new Error(t("Sync failed"));
      // Drop the old receipt and persist the new choice in one write. Closing
      // and reopening the popup must never auto-submit the previous persona.
      const copies = { ...item.remote_copies };
      if (recreate) delete copies[serverId];
      return {
        ...item, tags, depth,
        ...(selected ? { persona_overrides: { ...item.persona_overrides, [serverId]: selected } } : {}),
        ...(recreate ? { remote_copies: copies } : stored ? { remote_copies: { ...copies, [serverId]: {
          ...stored, depth, tags, ...(persona ? { persona } : {}),
          ...(replaced ? { submitted_at: new Date().toISOString(), delivery_error: undefined,
            agent_task: undefined, artifacts: {}, snapshot_id: undefined,
            snapshot_crawl_id: undefined, owned_crawl_id: undefined, status: 'accepted' as const } : {}),
        } } } : {}),
      };
    });
    if (!updated) throw new Error(t("Saved snapshot not found."));
    if (recreate && server) {
      await addToArchiveBox({ ...server, persona: selected ?? "Anonymous" }, [snapshot.url], tags, depth, false, false, [snapshotId], false);
    }
    return replaced;
  });
}

export async function syncArchiveBoxSnapshotTags(server: ServerConfiguration,
  snapshot_id: string,
  currentTags: string[],
  nextTags: string[],
): Promise<void> {
  const current = new Set(currentTags.map((tag) => tag.trim()).filter(Boolean));
  const next = new Set(nextTags.map((tag) => tag.trim()).filter(Boolean));
  const added = [...next].filter((tag) => !current.has(tag));
  const removed = [...current].filter((tag) => !next.has(tag));

  for (const tag of added) {
    await postArchiveBoxApi(server, '/api/v1/core/tags/add-to-snapshot/', {
      snapshot_id: snapshot_id,
      tag_name: tag,
    });
  }

  for (const tag of removed) {
    await postArchiveBoxApi(server, '/api/v1/core/tags/remove-from-snapshot/', {
      snapshot_id: snapshot_id,
      tag_name: tag,
    });
  }
}

export async function findArchiveBoxServers(hosts: string[], signal: AbortSignal): Promise<string[]> {
  const origins = [...new Set(hosts.map(host => {
    const explicit = host.includes('://');
    const ipv6 = !explicit && !host.startsWith('[') && host.split(':').length > 2;
    const url = new URL(explicit ? host : ipv6 ? `http://[${host}]` : `http://${host}`);
    if (url.username || url.password || url.hostname.includes('*') || url.search || url.hash || url.pathname !== '/') {
      throw new Error(t('Enter a valid http:// or https:// server URL'));
    }
    if (!explicit && (ipv6 || host.endsWith(']') || !host.includes(':'))) url.port = '5797';
    return url.origin;
  }))];
  await requestServerHostPermission(origins);
  // Check the same API capabilities as the native clients. Discovery never
  // sends sign-in cookies or API keys, even to a previously saved address.
  const results = await Promise.all(origins.map(async origin => {
    try {
      const response = await serverFetch(`${origin}/api/v1/openapi.json`, {
        credentials: 'omit', redirect: 'error', cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      });
      if (!response.ok) return false;
      const schema = await response.json();
      const paths = Object.keys(schema.paths);
      return /archivebox/i.test(schema.info.title) &&
        ['/cli/add', '/auth/check_api_token'].every(route => paths.some(path => path.endsWith(route)));
    } catch {
      return false;
    }
  }));
  return origins.filter((_, index) => results[index]);
}

export async function testServerUrl(serverUrl: string): Promise<void> {
  const server = serverBaseUrl(serverUrl);
  await ensureServerHostPermission(server);
  const endpoint = server === localServer ? '/api/v1/openapi.json' : '/api/';
  let response = await fetchWithTimeout(`${server}${endpoint}`, { method: 'GET', mode: 'cors' });
  if (response.ok) return;
  if (response.status === 404) {
    response = await fetchWithTimeout(server, { method: 'GET', mode: 'cors' });
    if (response.ok) return;
  }
  throw serverUrlError(`${response.status} ${response.statusText}`, server);
}

export async function testApiKey(serverUrl: string, apiKey: string): Promise<{ user_id: string | number; username?: string }> {
  const archiveboxServerUrl = serverBaseUrl(serverUrl);
  await ensureServerHostPermission(archiveboxServerUrl);
  if (!apiKey) {
    throw new Error(t("API key required"));
  }

  const response = await fetchWithTimeout(`${archiveboxServerUrl}/api/v1/auth/check_api_token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    mode: 'cors',
    body: JSON.stringify({ token: apiKey }),
  });

  if (!response.ok) {
    throw serverUrlError(`${response.status} ${response.statusText}`, archiveboxServerUrl);
  }

  // username was added to this response in ArchiveBox 0.9.x; older servers
  // send only user_id, which must keep working (the caller falls back to "system").
  const data = (await response.json()) as { user_id?: string | number; username?: unknown };
  if (!data.user_id) {
    throw new Error(t("Invalid API key response"));
  }
  return { user_id: data.user_id, ...(typeof data.username === 'string' && data.username ? { username: data.username } : {}) };
}

export async function findSubmittedSnapshot(server: ServerConfiguration, url: string): Promise<{ id: string; created_at: string; crawl_id?: string; persona?: string | null } | null> {
  const origin = serverBaseUrl(server.server);
  await ensureServerHostPermission(origin);
  let newest: { id: string; created_at: string; crawl_id?: string; persona?: string | null } | null = null;
  let offset = 0;
  while (true) {
    const query = new URLSearchParams({ url, with_archiveresults: 'false', limit: '200', offset: String(offset) });
    const response = await fetchWithTimeout(`${origin}/api/v1/core/snapshots?${query}`, {
      headers: apiHeaders(server.token), credentials: 'include', redirect: 'error', cache: 'no-store',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    const data = await response.json() as { items?: Array<{ id?: string; url?: string; created_at?: string; status?: string; crawl_id?: string; persona?: string | null }>; count?: number };
    if (!Array.isArray(data.items) || !Number.isInteger(data.count) || data.count! < 0) throw new Error(t('Invalid snapshot lookup response.'));
    for (const item of data.items) {
      if (item.url !== url || !item.id || !item.created_at || !Number.isFinite(Date.parse(item.created_at))) throw new Error(t('Invalid snapshot lookup result.'));
      if (item.status === 'deleting') continue;
      if (!newest || Date.parse(item.created_at) > Date.parse(newest.created_at)) newest = { id: item.id, created_at: item.created_at, crawl_id: item.crawl_id, persona: item.persona };
    }
    offset += data.items.length;
    if (offset >= data.count!) return newest;
    if (!data.items.length) throw new Error(t('Incomplete snapshot lookup response.'));
  }
}

// Retention must not use cached submission state as proof of current connectivity.
export async function snapshotExistsOnServer(snapshot: Snapshot, server: ServerConfiguration): Promise<boolean> {
  try {
    const origin = serverBaseUrl(server.server);
    if (snapshot.remote_copies?.[server.id]?.submitted_to !== origin) return false;
    const id = snapshot.remote_copies?.[server.id]?.snapshot_id;
    if (!id) return false;
    const response = await fetchWithTimeout(
      origin + '/api/v1/core/snapshot/' + encodeURIComponent(id) + '?with_archiveresults=false',
      { headers: apiHeaders(server.token), credentials: 'include', redirect: 'error', cache: 'no-store' },
    );
    if (!response.ok) return false;
    const remote = await response.json() as { id?: string; url?: string };
    return typeof remote.id === 'string'
      && remote.id.replaceAll('-', '') === id.replaceAll('-', '') && remote.url === snapshot.url;
  } catch {
    return false;
  }
}

export async function submitSnapshot(
  server: ServerDestination,
  snapshot: Snapshot,
  captureReady?: Promise<void> | (() => Promise<void>),
  onAccepted?: (receipt: ArchiveSubmissionReceipt) => void,
  only_new?: boolean,
  tabId?: number,
): Promise<ArchiveSubmissionReceipt> {
  return await navigator.locks.request<Promise<ArchiveSubmissionReceipt>>(`archivebox-delivery:${snapshot.id}`, { mode: 'shared' }, async () => {
    const selected = await resolvePersona(server, snapshot, tabId);
    server = selected;
    let captureAttempted = false;
    const captureAndDeliver = (remoteId?: string) => navigator.locks.request(`archivebox-capture-delivery:${snapshot.id}`, async () => {
      // Acceptance stays concurrent, but a later capture must not replace these local bytes mid-upload.
      if (!captureAttempted) {
        captureAttempted = true;
        await (typeof captureReady === 'function' ? captureReady() : captureReady);
      }
      if (remoteId) {
        const captured = await getSnapshot(snapshot.id);
        const { uploadSnapshotCaptureArtifactsToArchiveBox } = await import('./archiveboxArtifacts');
        if (captured) await uploadSnapshotCaptureArtifactsToArchiveBox(server, captured, remoteId);
      }
    });
    let result: ArchiveSubmissionReceipt;
    try {
      await syncPersonaCookies(selected, snapshot.url);
      result = await addToArchiveBox(server, [snapshot.url], snapshot.tags, snapshot.depth ?? 0,
        false, false, [snapshot.id], only_new);
    } catch (error) {
      // Saving locally must survive an unavailable server, just like an ordinary local save.
      await captureAndDeliver();
      throw error;
    }
    onAccepted?.(result);
    try {
      const accepted: Snapshot = { ...snapshot, remote_copies: { ...snapshot.remote_copies, [server.id]: {
        status: 'accepted', submitted_to: serverBaseUrl(server.server),
        ...(result.crawl_id ? { crawl_id: result.crawl_id } : {}), persona: server.persona,
      } } };
      // Legacy HTML confirmation does not prove completion through the
      // modern metadata/artifact APIs. Keep the durable accepted receipt and
      // leave it accepted until a later explicit verification can complete it.
      if (result.legacy) { await captureAndDeliver(); return result; }
      const metadata = await syncArchiveBoxSnapshotMetadata(server, accepted);
      if (!metadata.id) throw new Error(t('Server did not confirm the saved snapshot.'));
      const reused = Boolean(metadata.crawl_id && result.crawl_id && metadata.crawl_id.replaceAll('-', '') !== result.crawl_id.replaceAll('-', ''));
      const previous = snapshot.remote_copies?.[server.id];
      const sameSnapshot = previous?.snapshot_id?.replaceAll('-', '') === metadata.id.replaceAll('-', '');
      const previousOwner = previous?.owned_crawl_id || previous?.crawl_id;
      const owned = !reused || (sameSnapshot && Boolean(metadata.crawl_id && previousOwner
        && metadata.crawl_id.replaceAll('-', '') === previousOwner.replaceAll('-', '')));
      await updateSnapshot(snapshot.id, (item) => item.remote_copies?.[server.id]?.crawl_id === result.crawl_id ? {
        ...item, remote_copies: { ...item.remote_copies, [server.id]: {
          ...item.remote_copies?.[server.id], status: 'accepted', submitted_to: serverBaseUrl(server.server), snapshot_id: metadata.id, snapshot_crawl_id: metadata.crawl_id,
          owned_crawl_id: owned ? metadata.crawl_id : undefined,
          artifacts: sameSnapshot ? previous?.artifacts : {},
          ...(metadata.persona !== undefined ? { persona: metadata.persona } : reused ? { persona: snapshot.remote_copies?.[server.id]?.persona } : {}),
          ...(reused ? { submitted_at: metadata.created_at } : {}),
        } },
      } : item);
      // ONLY_NEW can resolve to somebody else's older capture. Its artifacts and persona are immutable here.
      // A retry of our own snapshot may finish its uploads. A URL resolving to
      // another submission's older snapshot still must not overwrite its files.
      await captureAndDeliver(owned ? metadata.id : undefined);
      await updateSnapshot(snapshot.id, (item) => item.remote_copies?.[server.id]?.crawl_id === result.crawl_id ? {
        ...item, remote_copies: { ...item.remote_copies, [server.id]: { ...item.remote_copies[server.id]!, status: 'complete' } },
      } : item);
      return result;
    } catch (error) {
      await captureAndDeliver().catch(() => undefined);
      await updateSnapshot(snapshot.id, (item) => item.remote_copies?.[server.id]?.crawl_id === result.crawl_id ? {
        ...item, remote_copies: { ...item.remote_copies, [server.id]: {
          ...item.remote_copies[server.id]!, delivery_error: error instanceof Error ? error.message : String(error),
        } },
      } : item);
      throw error;
    }
  });
}

export async function removeFreshOwnedCapture(server: ServerDestination, snapshot: Snapshot): Promise<void> {
  const snapshotId = snapshot.id;
  const expectedCrawl = snapshot.remote_copies?.[server.id]?.crawl_id;
  // Wait for metadata to establish actual ownership, including a fast persona change just after acceptance.
  await navigator.locks.request(`archivebox-delivery:${snapshotId}`, async () => {
    const copy = (await getSnapshot(snapshotId))?.remote_copies?.[server.id];
    const age = Date.now() - Date.parse(copy?.submitted_at || '');
    // A receipt alone is not ownership: ONLY_NEW may have reused an older capture.
    if (!copy?.snapshot_id || copy.submitted_to !== serverBaseUrl(server.server) || copy.crawl_id !== expectedCrawl
      || !copy.crawl_id || !copy.snapshot_crawl_id || !(age >= 0 && age < 120_000)
      || copy.snapshot_crawl_id.replaceAll('-', '') !== copy.crawl_id.replaceAll('-', '')) return;
    await ensureServerHostPermission(server.server);
    const origin = serverBaseUrl(server.server);
    for (const [path, method, body] of [
      [`/api/v1/crawls/crawl/${encodeURIComponent(copy.crawl_id)}`, 'PATCH', JSON.stringify({ action: 'cancel' })],
      [`/api/v1/core/snapshot/${encodeURIComponent(copy.snapshot_id)}`, 'DELETE', undefined],
    ] as const) {
      const response = await fetchWithTimeout(origin + path, { method, body, headers: apiHeaders(server.token),
        credentials: 'include', mode: 'cors', redirect: 'error' });
      if (response.status === 404) continue; // The user may already have removed this capture on the server.
      if (!response.ok) {
        const error = await response.json().catch(() => null) as { detail?: string } | null;
        throw new Error(`HTTP ${response.status}: ${error?.detail || response.statusText}`);
      }
    }
  });
}

// Separate from URL/capture submission; the server resolves authoritative context.
export async function submitAgentTask(server: ServerDestination, snapshot: Snapshot, task: string): Promise<AgentTaskReceipt> {
  if (!server.token) throw new Error(t("An administrator API key is required for AI tasks."));
  const snapshotId = snapshot.remote_copies?.[server.id]?.snapshot_id;
  if (!snapshotId) throw new Error(t("Wait for this capture to be submitted before sending an AI task."));
  await ensureServerHostPermission(server.server);
  // The API alias works on split API/admin origins without forwarding keys across redirects.
  const response = await fetchWithTimeout(`${serverBaseUrl(server.server)}/api/v1/agent/tasks/`, {
    method: 'POST', headers: apiHeaders(server.token), credentials: 'omit', redirect: 'error',
    body: JSON.stringify({ snapshot_id: snapshotId, task }),
  }, 120_000);
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    if (typeof result?.error === 'string') throw new Error(result.error);
    if (response.status === 404 || response.status === 405) throw new Error(t("Upgrade this ArchiveBox server to use capture AI tasks."));
    throw new Error(t("Unable to submit AI task ($1).", response.status));
  }
  if (!result || typeof result.session_id !== 'string' || !/^ses_[A-Za-z0-9]+$/.test(result.session_id)
    || result.snapshot_id?.replaceAll('-', '') !== snapshotId.replaceAll('-', '')
    || typeof result.session_url !== 'string') throw new Error(t("Invalid AI task response from server."));
  const sessionUrl = new URL(result.session_url);
  requireHttpServerUrl(sessionUrl.href);
  if (!sessionUrl.pathname.endsWith('/admin/agent/') || sessionUrl.searchParams.get('session') !== result.session_id) {
    throw new Error(t("Invalid AI session link from server."));
  }
  return result as AgentTaskReceipt;
}
