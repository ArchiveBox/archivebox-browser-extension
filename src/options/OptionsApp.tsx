import { confirmManualArchive, manualArchiveReview } from '@/src/lib/manualArchive';
import { ServerDiscovery } from './ServerDiscovery';
import { SetupGuide } from './SetupGuide';
import { UrlRules } from './UrlRules';
import { localServer } from '@/src/lib/localServer';
import { activeServer, requireServer } from '@/src/lib/server_registry';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Braces,
  FileJson,
  FileText,
  Rss,
  Table,
  Camera,
  ScanLine,
  FileCode2,
  HardDrive,
  Server,
  Zap,
  CheckCircle2,
  Cookie,
  Plus,
  RefreshCw,
  ShieldCheck,
  Clock3,
  ChevronDown,
  ChevronRight,
  Globe,
  Database,
  Download,
  ExternalLink,
  FileInput,
  ListFilter,
  ArrowDownWideNarrow,
  Check,
  Library,
  Tag,
  Tags,
  Search,
  Settings2,
  Trash2,
  Upload,
  UserRoundCog,
  X,
  type LucideIcon,
} from 'lucide-react';
import { tagColors } from './tag-colors';
import { TagChip, TagInputChip, TagList } from '@/src/components/Tags';
import { SnapshotSyncStatus } from '@/src/components/SnapshotSyncStatus';
import { refreshSnapshotArtifactReceipts } from '@/src/lib/archiveboxArtifacts';
import { getServerPersonas, submitSnapshot, addToArchiveBox, archiveBoxServerUrlMatches, isArchiveablePageUrl, removeFromArchiveBox, requestServerHostPermission, syncArchiveBoxSnapshotTags, testApiKey, testServerUrl } from '@/src/lib/archivebox';
import { defaultTabManagerPlusExtensionId, mhtmlUnsupportedMessage, supportsMhtmlCapture, supportsDirectBrowserImport, singleFileCompanion } from '@/src/lib/browserCapabilities';
import { siteHostname, urlRulesMatch } from '@/src/lib/siteRules';
import { loadBookmarkSnapshots, loadHistorySnapshots, loadSafariExportSnapshots, type SafariImportSource } from '@/src/lib/browserData';
import { formatCookiesForExport, getCookiesByDomain } from '@/src/lib/cookies';
import { CookieSitePicker } from './CookieSitePicker';
import { cookieSiteDomain, groupCookieSites, isPublicSite } from '@/src/lib/cookieSites';
import {
  archiveboxExportBaseName,
  createFileDownload,
  downloadBlob,
  snapshotCsvBlob,
  snapshotJsonBlob,
  snapshotJsonlBlob,
  snapshotRssBlob,
  snapshotTxtBlob,
  type SnapshotBatches,
} from '@/src/lib/downloads';
import {
  addSnapshots,
  assertLocalCaptureStorageAvailable,
  countSnapshots,
  deleteSnapshots,
  forEachSnapshot,
  getSnapshot,
  getSnapshots,
  listSnapshots,
  onSnapshotsChanged,
  composeSnapshotScreenshotBlob,
  readSnapshotFiles,
  readSnapshotMhtmlBlob,
  readSnapshotScreenshotBlob,
  readSnapshotScreenshotBlobs,
  readSnapshotSingleFileBlob,
  savedSnapshotUrls,
  snapshotTagCounts,
  snapshotDomain,
  snapshotDomainCounts,
  prepareDomainGroups,
  type DomainCount,
  updateSnapshot,
  updateSnapshots,
  type SnapshotSort,
  type SnapshotQuery,
  type SidebarSort,
} from '@/src/lib/models';
import { renderMhtmlToHtml } from '@/src/lib/mhtml';
import { createSnapshot } from '@/src/lib/snapshots';
import { setUiLanguage, t, uiLanguages } from '@/src/lib/i18n';
import { getCookieSyncStates, disablePersonaCookieSync, syncPersonaManually, type CookieSyncState } from '@/src/lib/cookieSync';
import { currentPersonaSettings, detectPersonaLocation } from '@/src/lib/personaSettings';
import { compactUuid, uuidv7 } from '@/src/lib/uuid';
import {
  configStorageKeys,
  defaultConfig,
  defaultPersona,
  ensurePersonas,
  getConfig,
  getPersonas,
  setActivePersona,
  updateServer,
  removeServer,
  mutatePersonas,
  updatePersona,
} from '@/src/lib/storage';
import type { ConfigPatch, ConfigState, Persona, RuntimeMessage, RuntimeResponse, Snapshot, StoredCookie } from '@/src/lib/types';
import { maxScreenshotPngDimensionPixels, retentionDurations } from '@/src/lib/types';

type Tab = 'urls' | 'config' | 'profiles' | 'import';
type Status = { kind: 'idle' | 'success' | 'error' | 'warning'; text: string };

function snapshotSyncStatus(snapshot: Snapshot, serverId: string, pending?: Status & { serverId: string }): Status {
  // Popup/background submissions never populate this page's transient sync map.
  // Acceptance is durable even while uploads run; use the selected server's receipt.
  const receipt = snapshot.remote_copies?.[serverId];
  if (receipt?.delivery_error) return { kind: 'warning', text: t("URL submitted. Capture upload failed: $1", receipt.delivery_error) };
  if (receipt) return { kind: 'success', text: t("Submitted") };
  if (pending?.serverId === serverId) return pending;
  return { kind: 'idle', text: t("Not synced") };
}
type ImportItem = Snapshot & { selected: boolean; isNew: boolean };
type PersonaSettingKey = keyof Persona['settings'];
type EditablePersonaSettingKey = Exclude<PersonaSettingKey, 'geolocation'>;
type SavedUrlSortKey = SnapshotSort['key'];
// Either explicit ids, or every snapshot matching a search except some, so
// "select all" covers 100k+ snapshots without loading them.
type Selection = { all: false; ids: Set<string> } | { all: true; query: SnapshotQuery; except: Set<string> };
const noSelection: Selection = { all: false, ids: new Set() };
const savedUrlPageSize = 100;
const firstFilteredRows = 4;
const sidebarSortOptions = [
  { key: 'count', label: 'Most snapshots' },
  { key: 'name', label: 'Alphabetical' },
  { key: 'newest', label: 'Newest snapshot first' },
] as const;
function readSidebarSort(params: URLSearchParams): SidebarSort {
  return sidebarSortOptions.find(option => option.key === params.get('sidebar_sort'))?.key ?? 'count';
}
// Keep the metadata downloads and the files in ZIP in sync.
const snapshotExports = [
  { format: 'rss', build: snapshotRssBlob, Icon: Rss },
  { format: 'csv', build: snapshotCsvBlob, Icon: Table },
  { format: 'jsonl', build: snapshotJsonlBlob, Icon: Braces },
  { format: 'json', build: snapshotJsonBlob, Icon: FileJson },
  { format: 'txt', build: snapshotTxtBlob, Icon: FileText },
];
type SortDirection = 'asc' | 'desc';
type OptionTab = { id: Tab; label: string; Icon: LucideIcon };
type LocalCaptureConfigKey = 'save_viewport_screenshots_locally' | 'save_screenshots_locally' | 'save_mhtml_locally' | 'save_singlefile_locally';
type TabManagerPlusTab = {
  favIconUrl?: string;
  title?: string;
  url?: string;
};
type TabManagerPlusSession = {
  date?: number | string;
  id?: string;
  name?: string;
  tabs?: TabManagerPlusTab[];
};
type TabManagerPlusResponse = {
  error?: string;
  message?: string;
  ok?: boolean;
  sessions?: TabManagerPlusSession[];
};
type MhtmlViewerState = {
  error?: string;
  html?: string;
  loading: boolean;
  partCount?: number;
  rawMhtml?: string;
  snapshot?: Snapshot;
  title?: string;
};
type ScreenshotViewerState = {
  hasViewport?: boolean;
  blobs?: Blob[];
  error?: string;
  loading: boolean;
  objectUrls?: string[];
  snapshot?: Snapshot;
  title?: string;
};
type HtmlViewerState = {
  blob?: Blob;
  error?: string;
  html?: string;
  loading: boolean;
  snapshot?: Snapshot;
  title?: string;
};

const today = new Date();
const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
const tabManagerPlusSavedSessionsMethod = 'tabManagerPlus.getSavedSessions';
function dateInputValue(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function tagSafeText(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w.-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function dateTag(prefix: string, value: number | string | undefined): string {
  const parsed = typeof value === 'number' || typeof value === 'string' ? new Date(value) : new Date();
  const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  const hour = `${date.getHours()}`.padStart(2, '0');
  const minute = `${date.getMinutes()}`.padStart(2, '0');
  return `${prefix}-${year}${month}${day}${hour}${minute}`;
}

function tabManagerPlusSessionTag(session: TabManagerPlusSession): string {
  const namedTag = tagSafeText(session.name || '');
  return namedTag || dateTag('tab-manager-plus', session.date);
}

function tabManagerPlusSessionsToSnapshots(sessions: TabManagerPlusSession[]): Snapshot[] {
  return sessions.flatMap((session) => {
    const sourceTag = 'tab-manager-plus';
    const sessionTag = tabManagerPlusSessionTag(session);
    const tags = [...new Set([sourceTag, sessionTag])];
    const timestamp = new Date(session.date || Date.now());
    const timestampIso = Number.isNaN(timestamp.getTime()) ? new Date().toISOString() : timestamp.toISOString();
    return (session.tabs || [])
      .filter((tab): tab is TabManagerPlusTab & { url: string } => Boolean(tab.url && isHttpUrl(tab.url)))
      .map((tab) => ({
        ...createSnapshot(tab.url, tags, tab.title || '', tab.favIconUrl || null),
        timestamp: timestampIso,
      }));
  });
}

function snapshotDate(snapshot: Snapshot): string {
  return new Date(snapshot.timestamp).toLocaleString(document.documentElement.lang);
}

function SnapshotDate({ snapshot }: { snapshot: Snapshot }) {
  const date = new Date(snapshot.timestamp);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  const hour = `${date.getHours()}`.padStart(2, '0');
  const minute = `${date.getMinutes()}`.padStart(2, '0');
  return (
    <time dateTime={snapshot.timestamp} title={snapshotDate(snapshot)} dir="ltr">
      <span>{year}-{month}-{day}</span>
      <span>{hour}:{minute}</span>
    </time>
  );
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function serverUrlBase(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

function safeFileSegment(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unknown';
}

function snapshotScreenshotDownloadName(snapshot: Snapshot, partIndex = 0): string {
  let host = 'unknown';
  try {
    host = new URL(snapshot.url).hostname;
  } catch {
    host = snapshot.title || snapshot.id;
  }
  const suffix = partIndex === 0 ? 'screenshot.png' : `screenshot-${partIndex}.png`;
  return `${snapshot.timestamp.slice(0, 10).replaceAll('-', '')}-${safeFileSegment(host)}-${safeFileSegment(snapshot.id)}-${suffix}`;
}

async function screenshotFiles(snapshot: Snapshot) {
  const screenshot = snapshot.screenshot || snapshot.viewport_screenshot;
  if (!screenshot) return [];
  // A scrolling capture can have many overlapping viewports. Export a single
  // image when it fits the capture canvas, preserving tiles for larger pages.
  if (Math.max(screenshot.width, screenshot.height) <= maxScreenshotPngDimensionPixels) {
    const blob = await composeSnapshotScreenshotBlob(screenshot);
    return blob ? [{ path: snapshotScreenshotDownloadName(snapshot), blob }] : [];
  }
  const { blobs } = await readSnapshotScreenshotBlobs(screenshot);
  return blobs.map((blob, i) => ({ path: snapshotScreenshotDownloadName(snapshot, i), blob }));
}

function snapshotMhtmlDownloadName(snapshot: Snapshot): string {
  let host = 'unknown';
  try {
    host = new URL(snapshot.url).hostname;
  } catch {
    host = snapshot.title || snapshot.id;
  }
  return `${snapshot.timestamp.slice(0, 10).replaceAll('-', '')}-${safeFileSegment(host)}-${safeFileSegment(snapshot.id)}-snapshot.mhtml`;
}

function snapshotSingleFileDownloadName(snapshot: Snapshot): string {
  let host = 'unknown';
  try {
    host = new URL(snapshot.url).hostname;
  } catch {
    host = snapshot.title || snapshot.id;
  }
  return snapshot.singlefile?.filename || `${snapshot.timestamp.slice(0, 10).replaceAll('-', '')}-${safeFileSegment(host)}-${safeFileSegment(snapshot.id)}-singlefile.html`;
}


function extensionUrl(path: string): string {
  return (browser.runtime.getURL as (path: string) => string)(path);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function SnapshotFavicon({ url }: { url?: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed) return <span className="snapshot-favicon-placeholder" aria-hidden="true" />;
  return <img src={url} alt="" onError={() => setFailed(true)} />;
}

function SnapshotScreenshotThumb({ snapshot }: { snapshot: Snapshot }) {
  const container = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [objectUrl, setObjectUrl] = useState('');
  const screenshot = snapshot.screenshot || snapshot.viewport_screenshot;

  // Native image lazy loading starts after we have opened the original
  // capture. Keep file reads and blob URLs near the viewport instead.
  useEffect(() => {
    if (!container.current || !screenshot?.path) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry!.isIntersecting), { rootMargin: '200px' });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [screenshot?.path]);

  useEffect(() => {
    setObjectUrl('');
    if (!visible || !screenshot?.path) return;
    let cancelled = false;
    let nextObjectUrl = '';
    readSnapshotScreenshotBlob(screenshot).then((blob) => {
      if (!blob || cancelled) return;
      nextObjectUrl = URL.createObjectURL(blob);
      setObjectUrl(nextObjectUrl);
    });
    return () => {
      cancelled = true;
      if (nextObjectUrl) URL.revokeObjectURL(nextObjectUrl);
    };
  }, [visible, screenshot?.path]);

  return (
    <div className="snapshot-preview" ref={container}>
      {objectUrl && (
        <a
          className="snapshot-screenshot-link"
          href={extensionUrl(`/options.html?screenshot=${encodeURIComponent(snapshot.id)}`)}
          target="_blank"
          rel="noopener noreferrer"
          title={t("Open local screenshot: $1", screenshot?.path || '')}
        >
          <img className="snapshot-screenshot-thumb" src={objectUrl} alt="" loading="lazy" />
        </a>
      )}
    </div>
  );
}

function SnapshotArchiveTitleLink({ snapshot }: { snapshot: Snapshot }) {
  const title = snapshot.title || t("Untitled page");

  const capture = snapshot.singlefile?.path
    ? { view: 'singlefile', label: t("SingleFile HTML"), path: snapshot.singlefile.path }
    : snapshot.mhtml?.path
      ? { view: 'mhtml', label: t("MHTML snapshot"), path: snapshot.mhtml.path }
      : null;

  if (!capture) {
    return <strong title={title}>{title}</strong>;
  }

  return (
    <a
      className="saved-url-mhtml-link"
      href={extensionUrl(`/options.html?${capture.view}=${encodeURIComponent(snapshot.id)}`)}
      target="_blank"
      rel="noopener noreferrer"
      title={t("Open local $1 snapshot: $2", capture.label, capture.path)}
    >
      <strong>{title}</strong>
    </a>
  );
}

function MhtmlViewer({ snapshot_id }: { snapshot_id: string }) {
  const [state, setState] = useState<MhtmlViewerState>({ loading: true });
  const [frameLoadCount, setFrameLoadCount] = useState(0);
  const frameRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadMhtml() {
      setState({ loading: true });
      try {
        const snapshot = await getSnapshot(snapshot_id);
        if (!snapshot) throw new Error(t("Saved URL not found"));
        const blob = await readSnapshotMhtmlBlob(snapshot.mhtml);
        if (!blob) throw new Error(t("Local MHTML snapshot not found"));

        const rawMhtml = await blob.text();
        let html = '';
        let title = snapshot.title || t("MHTML Snapshot");
        let partCount = 0;
        let error = '';

        try {
          const rendered = renderMhtmlToHtml(rawMhtml, snapshot.url);
          html = rendered.html;
          title = rendered.title || title;
          partCount = rendered.partCount;
        } catch (renderError) {
          error = t("Unable to render captured page preview: $1", (renderError as Error).message);
          html = [
            '<!doctype html>',
            '<html>',
            `<head><title>${escapeHtml(t("MHTML Snapshot"))}</title></head>`,
            '<body><pre style="white-space: pre-wrap; word-break: break-word;">',
            escapeHtml(rawMhtml),
            '</pre></body>',
            '</html>',
          ].join('');
        }

        if (!cancelled) {
          setState({
            error,
            html,
            loading: false,
            partCount,
            rawMhtml,
            snapshot,
            title,
          });
        }
      } catch (error) {
        if (!cancelled) {
          setState({
            error: (error as Error).message,
            loading: false,
          });
        }
      }
    }

    loadMhtml();
    return () => {
      cancelled = true;
    };
  }, [snapshot_id]);

  function exportMhtml() {
    if (!state.rawMhtml || !state.snapshot) return;
    downloadBlob(
      new Blob([state.rawMhtml], { type: 'multipart/related' }),
      snapshotMhtmlDownloadName(state.snapshot),
    );
  }

  useEffect(() => {
    if (!state.rawMhtml || !state.snapshot) return undefined;

    function handleSaveShortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      exportMhtml();
    }

    const frameDocument = frameRef.current?.contentDocument;
    window.addEventListener('keydown', handleSaveShortcut, { capture: true });
    frameDocument?.addEventListener('keydown', handleSaveShortcut, { capture: true });

    return () => {
      window.removeEventListener('keydown', handleSaveShortcut, { capture: true });
      frameDocument?.removeEventListener('keydown', handleSaveShortcut, { capture: true });
    };
  }, [frameLoadCount, state.rawMhtml, state.snapshot]);

  const backUrl = extensionUrl(`/options.html?highlight=${encodeURIComponent(snapshot_id)}`);
  const title = state.title || state.snapshot?.title || t("MHTML Snapshot");

  return (
    <main className="app mhtml-viewer-page">
      <header className="mhtml-viewer-header">
        <div className="mhtml-viewer-header__text">
          <p>{t("Local MHTML Snapshot")}</p>
          <h1>{title}</h1>
          {state.snapshot ? (
            <a href={state.snapshot.url} target="_blank" rel="noreferrer">{state.snapshot.url}</a>
          ) : null}
        </div>
        <div className="mhtml-viewer-header__actions">
          {state.partCount ? <span className="status">{t("$1 parts", state.partCount)}</span> : null}
          <a className="button-link" href={backUrl}>{t("Saved URLs")}</a>
          <button className="icon-button" type="button" onClick={exportMhtml} disabled={!state.rawMhtml}>
            <Download size={15} />
            {t("Export MHTML")}
          </button>
        </div>
      </header>

      {state.loading ? <div className="mhtml-viewer-empty">{t("Loading local MHTML snapshot...")}</div> : null}
      {state.error ? (
        <div className={`status ${state.html ? 'warning' : 'error'}`}>
          <AlertTriangle size={14} />
          {state.error}
        </div>
      ) : null}
      {state.html ? (
        <iframe
          ref={frameRef}
          className="mhtml-viewer-frame"
          onLoad={() => setFrameLoadCount((count) => count + 1)}
          sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin"
          srcDoc={state.html}
          title={title}
        />
      ) : null}
    </main>
  );
}

function SingleFileViewer({ snapshot_id }: { snapshot_id: string }) {
  const [state, setState] = useState<HtmlViewerState>({ loading: true });

  useEffect(() => {
    let cancelled = false;

    async function loadSingleFile() {
      setState({ loading: true });
      try {
        const snapshot = await getSnapshot(snapshot_id);
        if (!snapshot) throw new Error(t("Saved URL not found"));
        const blob = await readSnapshotSingleFileBlob(snapshot.singlefile);
        if (!blob) throw new Error(t("Local SingleFile HTML snapshot not found"));

        const html = await blob.text();
        if (!cancelled) {
          setState({
            blob,
            html,
            loading: false,
            snapshot,
            title: snapshot.title || t("SingleFile HTML Snapshot"),
          });
        }
      } catch (error) {
        if (!cancelled) {
          setState({
            error: (error as Error).message,
            loading: false,
          });
        }
      }
    }

    loadSingleFile();
    return () => {
      cancelled = true;
    };
  }, [snapshot_id]);

  function exportSingleFile() {
    if (!state.blob || !state.snapshot) return;
    downloadBlob(state.blob, snapshotSingleFileDownloadName(state.snapshot));
  }

  useEffect(() => {
    if (!state.blob || !state.snapshot) return undefined;

    function handleSaveShortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      exportSingleFile();
    }

    window.addEventListener('keydown', handleSaveShortcut, { capture: true });
    return () => window.removeEventListener('keydown', handleSaveShortcut, { capture: true });
  }, [state.blob, state.snapshot]);

  const backUrl = extensionUrl(`/options.html?highlight=${encodeURIComponent(snapshot_id)}`);
  const title = state.title || state.snapshot?.title || t("SingleFile HTML Snapshot");
  const singlefile = state.snapshot?.singlefile;

  return (
    <main className="app mhtml-viewer-page">
      <header className="mhtml-viewer-header">
        <div className="mhtml-viewer-header__text">
          <p>{t("Local SingleFile HTML Snapshot")}</p>
          <h1>{title}</h1>
          {state.snapshot ? (
            <a href={state.snapshot.url} target="_blank" rel="noreferrer">{state.snapshot.url}</a>
          ) : null}
        </div>
        <div className="mhtml-viewer-header__actions">
          {singlefile ? <span className="status">{Math.ceil(singlefile.size / 1024)} KB</span> : null}
          <a className="button-link" href={backUrl}>{t("Saved URLs")}</a>
          <button className="icon-button" type="button" onClick={exportSingleFile} disabled={!state.blob}>
            <Download size={15} />
            {t("Export HTML")}
          </button>
        </div>
      </header>

      {state.loading ? <div className="mhtml-viewer-empty">{t("Loading local SingleFile HTML snapshot...")}</div> : null}
      {state.error ? (
        <div className="status error">
          <AlertTriangle size={14} />
          {state.error}
        </div>
      ) : null}
      {state.html ? (
        <iframe
          className="mhtml-viewer-frame"
          sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin"
          srcDoc={state.html}
          title={title}
        />
      ) : null}
    </main>
  );
}

function ScreenshotViewer({ snapshot_id }: { snapshot_id: string }) {
  const [state, setState] = useState<ScreenshotViewerState>({ loading: true });

  useEffect(() => {
    let cancelled = false;
    let objectUrls: string[] = [];

    async function loadScreenshot() {
      setState({ loading: true });
      try {
        const snapshot = await getSnapshot(snapshot_id);
        if (!snapshot) throw new Error(t("Saved URL not found"));
        const { blobs, hasViewport } = await readSnapshotScreenshotBlobs(snapshot.screenshot || snapshot.viewport_screenshot);
        if (blobs.length === 0) throw new Error(t("Local screenshot not found"));

        const nextObjectUrls = blobs.map((blob) => URL.createObjectURL(blob));
        if (cancelled) {
          nextObjectUrls.forEach((url) => URL.revokeObjectURL(url));
          return;
        }
        objectUrls = nextObjectUrls;
        setState({
          blobs,
          hasViewport,
          loading: false,
          objectUrls,
          snapshot,
          title: snapshot.title || t("Screenshot"),
        });
      } catch (error) {
        if (!cancelled) {
          setState({
            error: (error as Error).message,
            loading: false,
          });
        }
      }
    }

    loadScreenshot();
    return () => {
      cancelled = true;
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [snapshot_id]);

  async function exportScreenshot() {
    if (!state.blobs?.length || !state.snapshot) return;
    try {
      const download = createFileDownload();
      for (const file of await screenshotFiles(state.snapshot)) await download.add(file.path, file.blob);
      download.save(snapshotScreenshotDownloadName(state.snapshot).replace(/\.png$/, '.zip'));
    } catch (error) {
      setState({ ...state, error: (error as Error).message });
    }
  }

  useEffect(() => {
    if (!state.blobs?.length || !state.snapshot) return undefined;

    function handleSaveShortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      exportScreenshot();
    }

    window.addEventListener('keydown', handleSaveShortcut, { capture: true });
    return () => window.removeEventListener('keydown', handleSaveShortcut, { capture: true });
  }, [state.blobs, state.snapshot]);

  const backUrl = extensionUrl(`/options.html?highlight=${encodeURIComponent(snapshot_id)}`);
  const title = state.title || state.snapshot?.title || t("Screenshot");
  const screenshot = state.snapshot?.screenshot || state.snapshot?.viewport_screenshot;
  const screenshotObjectUrls = state.objectUrls || [];
  const visibleScreenshotUrl = state.hasViewport ? screenshotObjectUrls[0] : undefined;
  const fullPageScreenshotUrls = visibleScreenshotUrl && screenshotObjectUrls.length > 1 ? screenshotObjectUrls.slice(1) : screenshotObjectUrls;
  const screenshotHtml = state.objectUrls?.length ? [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="color-scheme" content="light">',
    `<title>${escapeHtml(title)}</title>`,
    '<style>',
    'html,body{margin:0;min-height:100%;background:#1c1814;overflow-x:hidden;}',
    'body{padding:0;}',
    'img{display:block;width:100%;max-width:none;height:auto;background:#fff;}',
    '.screenshot-separator{display:flex;align-items:center;gap:12px;margin:0;padding:14px 18px;background:#1c1814;color:#f7efe4;font:700 12px ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.04em;text-transform:uppercase;}',
    '.screenshot-separator::before,.screenshot-separator::after{content:"";height:1px;flex:1;background:#7a6653;}',
    '</style>',
    '</head>',
    '<body>',
    ...fullPageScreenshotUrls.map((objectUrl, index) => (
      `<img src="${objectUrl}" alt="${escapeHtml(title)}${screenshotObjectUrls.length > 1 ? ` ${index + 1}` : ''}">`
    )),
    ...(visibleScreenshotUrl && screenshotObjectUrls.length > 1 ? [
      `<div class="screenshot-separator">${escapeHtml(t("Initial visible-area screenshot"))}</div>`,
      `<img src="${visibleScreenshotUrl}" alt="${escapeHtml(t("Initial visible-area screenshot"))}">`,
    ] : []),
    '</body>',
    '</html>',
  ].join('') : '';

  return (
    <main className="app mhtml-viewer-page">
      <header className="mhtml-viewer-header">
        <div className="mhtml-viewer-header__text">
          <p>{t("Local Screenshot")}</p>
          <h1>{title}</h1>
          {state.snapshot ? (
            <a href={state.snapshot.url} target="_blank" rel="noreferrer">{state.snapshot.url}</a>
          ) : null}
        </div>
        <div className="mhtml-viewer-header__actions">
          {screenshot ? <span className="status">{screenshot.width}x{screenshot.height}{screenshot.parts && screenshot.parts.length > 1 ? ` · ${t("$1 parts", screenshot.parts.length)}` : ''}</span> : null}
          <a className="button-link" href={backUrl}>{t("Saved URLs")}</a>
          <button className="icon-button" type="button" onClick={exportScreenshot} disabled={!state.blobs?.length}>
            <Download size={15} />
            {t("Export PNG")}
          </button>
        </div>
      </header>

      {state.loading ? <div className="mhtml-viewer-empty">{t("Loading local screenshot...")}</div> : null}
      {state.error ? (
        <div className="status error">
          <AlertTriangle size={14} />
          {state.error}
        </div>
      ) : null}
      {screenshotHtml ? (
        <iframe
          className="mhtml-viewer-frame screenshot-viewer-frame"
          sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin"
          srcDoc={screenshotHtml}
          title={title}
        />
      ) : null}
    </main>
  );
}

const extensionDetails: Record<string, string> = {
  chrome: 'https://chromewebstore.google.com/detail/archivebox-exporter/habonpimjphpdnmcfkaockjnffodikoj',
  edge: 'https://microsoftedge.microsoft.com/addons/detail/archivebox/dmlljpjhnfjgchbkcgheebcffocgooeh',
  firefox: 'https://addons.mozilla.org/firefox/addon/archivebox-exporter/',
  safari: 'https://app.archivebox.io/',
};

export default function OptionsApp() {
  const [, setLanguageLoaded] = useState(false);

  useEffect(() => {
    // OptionsMain follows storage itself. A second initial read could override
    // a language selected while the page was loading.
    const params = new URLSearchParams(window.location.search);
    if (!['setup', 'screenshot', 'mhtml', 'singlefile'].some(key => params.has(key))) return;
    getConfig().then((storedConfig) => {
      setUiLanguage(storedConfig.ui_language);
      setLanguageLoaded(true);
    }).catch(() => setLanguageLoaded(true));
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('screenshot') || params.get('mhtml') || params.get('singlefile');
    if (!id) return;
    let active = true;
    async function checkCapture() {
      const snapshot = await getSnapshot(id!);
      if (active && !snapshot) {
        // Unload rendered captures and blob URLs when their local record expires.
        window.location.replace(extensionUrl('/options.html'));
      }
    }
    const unsubscribe = onSnapshotsChanged(({ ids }) => {
      if (ids.includes(id)) void checkCapture();
    });
    void checkCapture();
    return () => { active = false; unsubscribe(); };
  }, []);

  const params = new URLSearchParams(window.location.search);
  const screenshotSnapshotId = params.get('screenshot');
  if (screenshotSnapshotId) {
    return <ScreenshotViewer snapshot_id={screenshotSnapshotId} />;
  }
  const mhtmlSnapshotId = params.get('mhtml');
  if (mhtmlSnapshotId) {
    return <MhtmlViewer snapshot_id={mhtmlSnapshotId} />;
  }
  const singleFileSnapshotId = params.get('singlefile');
  if (singleFileSnapshotId) {
    return <SingleFileViewer snapshot_id={singleFileSnapshotId} />;
  }
  if (params.has("setup")) return <SetupGuide />;
  return <OptionsMain />;
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const viewport = window.matchMedia(query);
    const resize = () => setMatches(viewport.matches);
    resize();
    viewport.addEventListener('change', resize);
    return () => viewport.removeEventListener('change', resize);
  }, [query]);
  return matches;
}

function OptionsMain() {
  const sectionFromHash = (): Tab => ({ Configuration: 'config', Personas: 'profiles', Import: 'import' } as Record<string, Tab>)[window.location.hash.slice(1)] || 'urls';
  const [tab, setTab] = useState<Tab>(sectionFromHash);
  // Tablets have room for column headers. Keep filters next to search
  // until there is also space for the sidebar alongside the table.
  const mobile = useMediaQuery('(max-width: 720px)');
  const filtersInMenu = useMediaQuery('(max-width: 900px)');
  const menuParams = new URLSearchParams(window.location.search);
  const menuStatus = menuParams.get('menu_status') || '';
  const cookieSourceUrl = menuParams.get('cookie_url') || '';
  const initialSite = cookieSourceUrl && URL.canParse(cookieSourceUrl)
    ? cookieSiteDomain(new URL(cookieSourceUrl).hostname) : '';
  const cookieSourceTab = Number(menuParams.get('cookie_tab'));
  const [copyingSiteCookies, setCopyingSiteCookies] = useState(false);
  const historySite = (() => {
    const value = menuParams.get('history_site') || '';
    try { return value && new URL('https://' + value).hostname === value ? value : ''; } catch { return ''; }
  })();
  const historyTag = historySite.length <= 92 ? `history-${historySite}` : 'history-90d';
  const historySubmitLock = useRef(false);
  const [historySubmissionStarted, setHistorySubmissionStarted] = useState(false);
  const [historyCrawl, setHistoryCrawl] = useState<{ id: string; url: string }>();
  useEffect(() => {
    const restore = () => setTab(sectionFromHash());
    window.addEventListener('hashchange', restore);
    return () => window.removeEventListener('hashchange', restore);
  }, []);
  // Saved URLs shows a window of the matching snapshots, loaded from the
  // database a page at a time; nothing here holds the whole collection.
  const [snapshots, setSnapshotsState] = useState<Snapshot[]>([]);
  const [hasMoreSnapshots, setHasMoreSnapshots] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const [matchingCount, setMatchingCount] = useState(0);
  const [activeTag, setActiveTag] = useState(() => menuParams.get('tag') || '');
  const [activeDomain, setActiveDomain] = useState(() => menuParams.get('domain') || '');
  const [domains, setDomains] = useState(() => menuParams.get('sidebar') === 'domains');
  const [domainCounts, setDomainCounts] = useState<DomainCount[]>([]);
  const [viewOpen, setViewOpen] = useState(false);
  const viewButton = useRef<HTMLButtonElement>(null);
  const viewMenu = useRef<HTMLDivElement>(null);
  const [sidebarSort, setSidebarSort] = useState(() => readSidebarSort(menuParams));
  const [sidebarSortOpen, setSidebarSortOpen] = useState(false);
  const sidebarSortButton = useRef<HTMLButtonElement>(null);
  const sidebarSortMenu = useRef<HTMLDivElement>(null);
  const [sidebarSearch, setSidebarSearch] = useState<string | null>(null);
  const [sidebarLimit, setSidebarLimit] = useState(savedUrlPageSize);
  const [tagCounts, setTagCounts] = useState<Array<[string, number]>>([]);
  const [selection, setSelection] = useState<Selection>(noSelection);
  const [filterText, setFilterText] = useState('');
  // The search the table shows: filterText once typing pauses, so each
  // keystroke does not query the database.
  const [searchText, setSearchText] = useState('');
  const [highlightedSnapshotId, setHighlightedSnapshotId] = useState('');
  const [config, setConfigState] = useState<ConfigState>(defaultConfig);
  const [serverStatus, setServerStatus] = useState<Status>({ kind: 'idle', text: '' });
  const [apiStatus, setApiStatus] = useState<Status>({ kind: 'idle', text: '' });
  const [testStatus, setTestStatus] = useState<Status>({ kind: 'idle', text: '' });
  const [localCaptureStatus, setLocalCaptureStatus] = useState<Status>({ kind: 'idle', text: '' });
  const [permissionsStatus, setPermissionsStatus] = useState<Status>({ kind: 'idle', text: '' });
  const [requestingPermissions, setRequestingPermissions] = useState(false);
  const [savedUrlStatus, setSavedUrlStatus] = useState<Status>({ kind: 'idle', text: '' });
  // Feedback should never shift the buttons or crowd out the search field.
  useEffect(() => {
    if (savedUrlStatus.kind !== 'success') return;
    const timer = window.setTimeout(() => setSavedUrlStatus({ kind: 'idle', text: '' }), 4000);
    return () => window.clearTimeout(timer);
  }, [savedUrlStatus]);
  const [importStatus, setImportStatus] = useState<Status>({ kind: 'idle', text: '' });
  const [cookieStatus, setCookieStatus] = useState<Status>({ kind: 'idle', text: '' });
  const [cookieSyncStates, setCookieSyncStates] = useState<Record<string, CookieSyncState>>({});
  const [personaStatus, setPersonaStatus] = useState<Status>({ kind: 'idle', text: '' });
  const [syncStatuses, setSyncStatuses] = useState<Record<string, Status & { serverId: string }>>({});
  const checkedArtifactReceipts = useRef(new Set<string>());
  const [personas, setPersonasState] = useState<Persona[]>([]);
  const [active_persona, setActivePersonaState] = useState('');
  const [anonymousPersonaId, setAnonymousPersonaId] = useState('');
  const [cookiesByDomain, setCookiesByDomain] = useState<Record<string, StoredCookie[]>>({});
  const [selectedCookieSites, setSelectedCookieSites] = useState<Set<string>>(new Set());
  const [selectedCookieDomains, setSelectedCookieDomains] = useState<Set<string>>(new Set());
  const [viewedPersonaId, setViewedPersonaId] = useState('');
  const [cookiesLoaded, setCookiesLoaded] = useState(false);
  const [cookiesLoading, setCookiesLoading] = useState(false);
  const [tabIcons, setTabIcons] = useState<Record<string, string>>({});
  const [syncingPersonas, setSyncingPersonas] = useState<Set<string>>(new Set());
  const [importItems, setImportItems] = useState<ImportItem[]>([]);
  const [safariImportSource, setSafariImportSource] = useState<SafariImportSource>('all');
  const [importLoading, setImportLoading] = useState(false);
  const [importFilter, setImportFilter] = useState('');
  const [showNewOnly, setShowNewOnly] = useState(false);
  const [importStartDate, setImportStartDate] = useState(dateInputValue(historySite ? new Date(Date.now() - 90 * 86400000) : yesterday));
  const [importEndDate, setImportEndDate] = useState(dateInputValue(today));
  const [importTags, setImportTags] = useState('');
  const [editingTags, setEditingTags] = useState(false);
  const [tagDraft, setTagDraft] = useState<{ common: string[]; tags: string[] } | null>(null);
  const [savingTags, setSavingTags] = useState(false);
  const [newTag, setNewTag] = useState('');
  const [inlineTagEditor, setInlineTagEditor] = useState<{ snapshot_id: string; value: string } | null>(null);
  const [testUrl, setTestUrl] = useState('');
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [savedUrlSortKey, setSavedUrlSortKey] = useState<SavedUrlSortKey>('date');
  const [savedUrlSortDirection, setSavedUrlSortDirection] = useState<SortDirection>('desc');
  const filterButton = useRef<HTMLButtonElement>(null);
  const exportButton = useRef<HTMLButtonElement>(null);
  const exportMenu = useRef<HTMLDivElement>(null);
  const tagButton = useRef<HTMLButtonElement>(null);
  const tagPopover = useRef<HTMLFormElement>(null);
  const browserLanguage = (() => {
    try {
      return browser.i18n?.getUILanguage?.() || navigator.language || t("Unknown");
    } catch {
      return navigator.language || t("Unknown");
    }
  })();
  const optionTabs: OptionTab[] = [
    { id: 'urls', label: t("Library"), Icon: Library },
    { id: 'profiles', label: t("Personas"), Icon: UserRoundCog },
    { id: 'import', label: t("Bulk Import"), Icon: FileInput },
    { id: 'config', label: t("Settings"), Icon: Settings2 },
  ];

  async function loadPersonas() {
    const personaState = await ensurePersonas();
    if (personaState.personas.some((persona) => persona.name === 'Private')) {
      const { privateSettingsInitialized } = await browser.storage.local.get('privateSettingsInitialized');
      if (!privateSettingsInitialized) {
        const defaults = await currentPersonaSettings();
        personaState.personas = await mutatePersonas((items) => items.map((persona) => persona.name === 'Private'
          ? { ...persona, settings: { ...defaults, ...persona.settings } } : persona));
        await browser.storage.local.set({ privateSettingsInitialized: true });
      }
    }
    setCookieSyncStates(await getCookieSyncStates());
    setPersonasState(personaState.personas);
    const requestedPersona = new URLSearchParams(window.location.search).get('persona');
    setActivePersonaState(personaState.personas.some(persona => persona.id === requestedPersona) ? requestedPersona! : personaState.active_persona);
    setAnonymousPersonaId(personaState.anonymous_persona || '');
  }

  useEffect(() => {
    void loadPersonas();
    const params = new URLSearchParams(window.location.search);
    const search = params.get('search');
    if (search) setFilterText(search);
    setHighlightedSnapshotId(params.get('highlight') || '');

    function restoreFilterFromUrl() {
      const nextParams = new URLSearchParams(window.location.search);
      setFilterText(nextParams.get('search') || '');
      setActiveTag(nextParams.get('tag') || '');
      setActiveDomain(nextParams.get('domain') || '');
      setDomains(nextParams.get('sidebar') === 'domains');
      setSidebarSearch(null);
      setSidebarLimit(savedUrlPageSize);
      setSidebarSort(readSidebarSort(nextParams));
      setHighlightedSnapshotId(nextParams.get('highlight') || '');
    }
    function refreshPersonas(changes: Record<string, { newValue?: unknown }>, area: string) {
      if (area !== 'local') return;
      if (Object.keys(changes).some((key) => key.startsWith('cookie_sync:'))) getCookieSyncStates().then(setCookieSyncStates);
      if (changes.personas) getPersonas().then((state) => setPersonasState(state.personas));
      if (changes.active_persona) setActivePersonaState(String(changes.active_persona.newValue || ''));
    }
    browser.storage.onChanged.addListener(refreshPersonas);
    window.addEventListener('popstate', restoreFilterFromUrl);
    return () => {
      browser.storage.onChanged.removeListener(refreshPersonas);
      window.removeEventListener('popstate', restoreFilterFromUrl);
    };
  }, []);

  useEffect(() => {
    if (!highlightedSnapshotId) return;
    const row = document.querySelector<HTMLElement>('[data-highlighted-snapshot="true"]');
    row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlightedSnapshotId, snapshots]);
  // Thumbnail column only when a row on screen has a screenshot.
  const hasSavedScreenshots = snapshots.some((snapshot) => Boolean((snapshot.screenshot || snapshot.viewport_screenshot)?.path));

  const filteredImportItems = useMemo(() => {
    const lowered = importFilter.toLowerCase();
    return importItems.filter((item) => {
      const matchesFilter = `${item.url} ${item.title}`.toLowerCase().includes(lowered);
      return matchesFilter && (!showNewOnly || item.isNew);
    });
  }, [importItems, importFilter, showNewOnly]);

  const visibleSelectedImportCount = useMemo(
    () => filteredImportItems.filter((item) => item.selected).length,
    [filteredImportItems],
  );

  const viewedPersona = personas.find(item => item.id === viewedPersonaId)
    || personas.find(item => item.id === active_persona) || personas[0];
  const savedCookieSites = useMemo(() => groupCookieSites(viewedPersona?.cookies || {}), [viewedPersona?.cookies]);
  const siteIcons = useMemo(() => {
    const icons: Record<string, string> = {};
    for (const snapshot of snapshots) {
      if (!snapshot.favIconUrl) continue;
      const url = URL.parse(snapshot.url);
      if (!url) continue;
      icons[url.host] = snapshot.favIconUrl;
      icons[cookieSiteDomain(url.hostname)] ??= snapshot.favIconUrl;
    }
    return { ...icons, ...tabIcons };
  }, [snapshots, tabIcons]);

  useEffect(() => {
    if (tab !== 'profiles' || cookiesLoaded) return;
    void browser.permissions.contains({ permissions: ['cookies', 'tabs', 'scripting'], origins: ['*://*/*'] })
      .then(granted => { if (granted) void loadCookies(false); });
  }, [tab]);

  useEffect(() => { setSelectedCookieDomains(new Set()); setSelectedCookieSites(new Set()); }, [viewedPersona?.id, config.active_server_id]);

  const server = activeServer(config);
  const [serverDraft, setServerDraft] = useState<string | null>(null);
  const [tokenDraft, setTokenDraft] = useState<string | null>(null);
  const [savingServer, setSavingServer] = useState(false);
  // Controls below update optimistically, before the background has persisted the
  // change, so what the page shows can briefly differ from what a capture would
  // read from storage. Every settings write runs through trackSave(), and the
  // page exposes aria-busy until all of them settle: assistive tech hears that a
  // save is in progress, and tests have one reliable "persisted" signal instead
  // of racing the write. A counter (not a boolean) keeps nested and overlapping
  // saves from clearing the flag while another write is still in flight.
  const [pendingSaves, setPendingSaves] = useState(0);
  function trackSave<T>(work: () => Promise<T>): Promise<T> {
    setPendingSaves(count => count + 1);
    return work().finally(() => setPendingSaves(count => count - 1));
  }
  // Follow settings written elsewhere: another options tab, the popup, or a
  // background write that finished after this page loaded. Without this a tab
  // kept showing (and re-saving) values that storage no longer holds. While
  // this tab's own saves are in flight their optimistic values are newer than
  // storage, so the effect only runs once they have all settled, and leaving
  // that state (cleanup) drops any read still in flight. `latest` makes sure an
  // older read that resolves late cannot overwrite a newer one.
  useEffect(() => {
    if (pendingSaves > 0) return;
    let active = true;
    let latest = 0;
    const refresh = () => {
      const request = ++latest;
      void getConfig().then(next => {
        if (!active || request !== latest) return;
        setUiLanguage(next.ui_language);
        setConfigState(next);
      }).catch(() => undefined);
    };
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && Object.keys(changes).some(key => configStorageKeys.has(key))) refresh();
    };
    browser.storage.onChanged.addListener(onChanged);
    refresh();
    return () => { active = false; browser.storage.onChanged.removeListener(onChanged); };
  }, [pendingSaves]);
  const server_id = server?.id || '';

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchText(filterText), 200);
    return () => window.clearTimeout(timer);
  }, [filterText]);
  // Keep selection, paging and exports scoped to the same filters.
  const query = useMemo(() => ({ search: searchText, tag: activeTag, domain: activeDomain }), [searchText, activeTag, activeDomain]);
  useEffect(() => setSelection(noSelection), [query]);
  const savedUrlSort = useMemo<SnapshotSort>(() => ({ key: savedUrlSortKey, direction: savedUrlSortDirection }),
    [savedUrlSortKey, savedUrlSortDirection]);
  // How many rows the current search and sort have paged through (excluding
  // a highlighted row added on top): the offset of the next page.
  const queriedRows = useRef(0);
  const firstPage = useRef<{ sort: SnapshotSort; rows: Snapshot[] } | null>(null);
  const latestSnapshotLoad = useRef(0);
  const loadingMore = useRef(false);
  // Sidebar clicks change the match count, never the library total.
  const totalCount = useRef<Promise<number> | null>(null);
  const loadSnapshotWindow = useCallback(async (limit: number) => {
    const request = ++latestSnapshotLoad.current;
    // The previous filter's Load more button can still be in view while
    // this query starts. Its offset is meaningless until the first page lands.
    queriedRows.current = 0;
    loadingMore.current = false;
    const total = totalCount.current ??= countSnapshots();
    const [{ snapshots: rows, hasMore }, matching, saved] = await Promise.all([
      listSnapshots(query, savedUrlSort, { offset: 0, limit }), query.search.trim() || query.tag || query.domain ? countSnapshots(query) : total, total,
    ]);
    // A page opened for one snapshot (?highlight=) shows it even when it is not on the first page.
    const highlighted = highlightedSnapshotId && !rows.some(row => row.id === highlightedSnapshotId)
      ? await getSnapshot(highlightedSnapshotId) : null;
    if (request !== latestSnapshotLoad.current) return;
    queriedRows.current = limit;
    if (!query.search && !query.tag && !query.domain) {
      firstPage.current = { sort: savedUrlSort, rows: rows.slice(0, savedUrlPageSize) };
    }
    setSnapshotsState([...(highlighted ? [highlighted] : []), ...rows]);
    setHasMoreSnapshots(hasMore);
    setMatchingCount(matching);
    setSavedCount(saved);
    if (!saved) tagPopover.current?.hidePopover();
  }, [query, savedUrlSort, highlightedSnapshotId]);
  useEffect(() => {
    // Sparse hosts and tags need separate IndexedDB reads for each row's
    // captures and receipts. Show a few complete rows immediately, then
    // let the visible Load more button fill the rest of the viewport.
    void loadSnapshotWindow(query.tag || query.domain ? firstFilteredRows : savedUrlPageSize);
  }, [loadSnapshotWindow, query]);
  const hasLibrary = tab === 'urls' && savedCount > 0 && !filtersInMenu;
  useEffect(() => {
    // Prepare the other sidebar view after the first paint, in small
    // batches so a search or a selection can read between them.
    if (!hasLibrary || !window.requestIdleCallback) return;
    const idle = window.requestIdleCallback(() => { void prepareDomainGroups(); });
    return () => window.cancelIdleCallback(idle);
  }, [hasLibrary]);
  // Sidebar counts cover the whole library. Changing the URL search or
  // paging the sidebar must not make the other list reload.
  const [sidebarRevision, setSidebarRevision] = useState(0);
  const loadedTags = useRef('');
  useEffect(() => {
    // Switching back to an unchanged tag list should not queue another
    // full-history ranking ahead of the user's first click.
    const key = JSON.stringify([sidebarLimit, sidebarRevision, sidebarSort, sidebarSearch || '']);
    if (!domains && loadedTags.current === key) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const args = [sidebarLimit + 1, sidebarSort, sidebarSearch || ''] as const;
      if (domains) {
        void snapshotDomainCounts(...args).then(counts => { if (!cancelled) setDomainCounts(counts); });
      } else {
        void snapshotTagCounts(...args).then(counts => {
          if (cancelled) return;
          loadedTags.current = key;
          setTagCounts(counts);
        });
      }
    }, sidebarSearch ? 150 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [domains, sidebarLimit, sidebarRevision, sidebarSort, sidebarSearch]);
  // Writes from any context (popup, background sync, another tab) reload the
  // rows already on screen. Keep the subscription across filter changes
  // so the domain cache never misses a write or resets on each click.
  const refreshSnapshots = useEffectEvent(() => {
    totalCount.current = null;
    void loadSnapshotWindow(Math.max(savedUrlPageSize, queriedRows.current));
    setSidebarRevision(value => value + 1);
  });
  useEffect(() => {
    let timer = 0;
    const unsubscribe = onSnapshotsChanged(() => {
      firstPage.current = null;
      window.clearTimeout(timer);
      timer = window.setTimeout(refreshSnapshots, 100);
    });
    return () => { window.clearTimeout(timer); unsubscribe(); };
  }, []);
  useEffect(() => {
    const ids = new Set(snapshots.map((snapshot) => snapshot.id));
    setInlineTagEditor((current) => current && ids.has(current.snapshot_id) ? current : null);
  }, [snapshots]);
  async function loadMoreSnapshots() {
    const offset = queriedRows.current;
    if (!offset || loadingMore.current) return;
    const request = latestSnapshotLoad.current;
    loadingMore.current = true;
    try {
      // Keep the second read short so rapid clicks can switch filters
      // without waiting for an entire page of offscreen results.
      const limit = offset < savedUrlPageSize && (query.tag || query.domain)
        ? Math.min(savedUrlPageSize, Math.ceil(window.innerHeight / 60)) : savedUrlPageSize;
      const { snapshots: rows, hasMore } = await listSnapshots(query, savedUrlSort, { offset, limit });
      if (request !== latestSnapshotLoad.current) return;
      queriedRows.current = offset + limit;
      setHasMoreSnapshots(hasMore);
      setSnapshotsState((current) => [...current, ...rows.filter((row) => !current.some((item) => item.id === row.id))]);
    } finally {
      if (request === latestSnapshotLoad.current) loadingMore.current = false;
    }
  }
  const loadMoreRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const button = loadMoreRef.current;
    if (!button || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) void loadMoreSnapshots(); });
    observer.observe(button);
    return () => observer.disconnect();
  });

  const selectedCount = selection.all ? Math.max(0, matchingCount - selection.except.size) : selection.ids.size;
  useEffect(() => {
    if (!selectedCount || tab !== 'urls') setExportMenuOpen(false);
  }, [selectedCount, tab]);
  const allMatchingSelected = selection.all && selection.except.size === 0 && matchingCount > 0;
  function isSelected(id: string) {
    return selection.all ? !selection.except.has(id) : selection.ids.has(id);
  }
  // Walks a selection in database batches. Snapshots deleted meanwhile are skipped.
  function selectedBatches(current: Selection = selection): SnapshotBatches {
    return async (fn) => {
      if (current.all) {
        await forEachSnapshot(current.query, async (batch) => {
          const chosen = batch.filter((snapshot) => !current.except.has(snapshot.id));
          if (chosen.length) await fn(chosen);
        });
        return;
      }
      const ids = [...current.ids];
      for (let start = 0; start < ids.length; start += savedUrlPageSize) {
        const batch = await getSnapshots(ids.slice(start, start + savedUrlPageSize));
        if (batch.length) await fn(batch);
      }
    };
  }

  useEffect(() => {
    if (!server) return;
    const candidates = snapshots.filter(snapshot => {
      const copy = snapshot.remote_copies?.[server.id];
      const key = `${server.id}:${snapshot.id}:${copy?.snapshot_id}:${copy?.crawl_id}`;
      if (!copy?.snapshot_id || copy.artifacts !== undefined || checkedArtifactReceipts.current.has(key)) return false;
      checkedArtifactReceipts.current.add(key);
      return true;
    });
    // Recover historical receipts sequentially; the list stays usable offline.
    void (async () => {
      for (const snapshot of candidates) await refreshSnapshotArtifactReceipts(server, snapshot).catch(() => undefined);
    })();
  }, [snapshots, server_id]);
  const [server_personas, setServerPersonas] = useState<Array<{ id: string; name: string }>>([]);
  const [persona_error, setPersonaError] = useState('');
  useEffect(() => {
    let current = true;
    setServerPersonas([]);
    setPersonaError('');
    if (server?.token) getServerPersonas(server).then(
      (items) => { if (current) setServerPersonas(items); },
      (error) => { if (current) setPersonaError(error instanceof Error ? error.message : String(error)); },
    );
    return () => { current = false; };
  }, [server?.id, server?.server, server?.token]);
  function destination() { return requireServer(config, server_id); }
  function saveServer(patch: Parameters<typeof updateServer>[1]) {
    return trackSave(() => saveServerNow(patch));
  }
  async function saveServerNow(patch: Parameters<typeof updateServer>[1]) {
    const id = server?.id ?? null;
    setSavingServer(true);
    if (id && patch.policy) setConfigState((current) => ({
      ...current,
      server_policies: { ...current.server_policies, [id]: { ...destination().policy, ...patch.policy } },
    }));
    try {
      if (patch.server?.trim() === '' && id) await removeServer(id);
      else await updateServer(id, patch);
      if (patch.server !== undefined) {
        setServerStatus({ kind: 'idle', text: '' });
        setApiStatus({ kind: 'idle', text: '' });
        // A saved address can select a different server ID. Publish that
        // identity before the key field re-enables, not in a later effect.
        const { servers, active_server_id, default_server_ids, server_policies } = await getConfig();
        setConfigState(current => ({ ...current, servers, active_server_id, default_server_ids, server_policies }));
      }
    } catch (error) {
      setServerStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSavingServer(false);
    }
  }
  const archiveboxServerUrlIsValid = isHttpUrl((server?.server || ''));
  const archiveboxServerBaseUrl = serverUrlBase((server?.server || ''));
  const viewedCookieSyncState = cookieSyncStates[`${server_id}:${viewedPersona?.id}`];
  const syncingCookieDomains = new Set(
    viewedCookieSyncState?.enabled !== false && viewedCookieSyncState?.server_origin === archiveboxServerBaseUrl
      ? viewedCookieSyncState.domains.filter(domain => domain in (viewedPersona?.cookies || {}))
      : [],
  );

  function updateSavedUrlFilter(value: string, tag = activeTag, domain = activeDomain) {
    setFilterText(value);
    setActiveTag(tag);
    setActiveDomain(domain);
    setHighlightedSnapshotId('');
    const url = new URL(window.location.pathname, window.location.href);
    if (value) url.searchParams.set('search', value);
    if (tag) url.searchParams.set('tag', tag);
    if (domain) url.searchParams.set('domain', domain);
    if (domains) url.searchParams.set('sidebar', 'domains');
    if (sidebarSort !== 'count') url.searchParams.set('sidebar_sort', sidebarSort);
    window.history.pushState({}, '', url);
  }

  function selectSidebarFilter(tag: string, domain: string, count: number) {
    // A single sidebar filter preserves the order of the unfiltered page,
    // and the sidebar already has its exact count. Reuse the matching prefix
    // immediately while SQLite reads subsequent matches from cold storage.
    // Combined filters need their own count, so wait for the database there.
    const singleFilter = domains ? domain && !tag : tag && !domain;
    if (singleFilter && !filterText && !searchText && firstPage.current?.sort === savedUrlSort) {
      const matches = firstPage.current.rows.filter(row => {
        if (tag) return row.tags.includes(tag);
        const host = snapshotDomain(row.url);
        return domain.startsWith('*.') ? host?.name === domain.slice(2) : host?.authority === domain;
      });
      if (matches.length) {
        setSelection(noSelection);
        setMatchingCount(count);
        setSnapshotsState(matches.slice(0, firstFilteredRows));
        setHasMoreSnapshots(false);
      }
    }
    updateSavedUrlFilter(filterText, tag, domain);
    if (filtersInMenu) document.getElementById('saved-url-filters')?.hidePopover();
  }

  function updateSidebarView(showDomains: boolean) {
    setDomains(showDomains);
    setSidebarSearch(null);
    setSidebarLimit(savedUrlPageSize);
    const url = new URL(window.location.href);
    if (showDomains) url.searchParams.set('sidebar', 'domains');
    else url.searchParams.delete('sidebar');
    window.history.replaceState(window.history.state, '', url);
  }

  function updateSidebarSort(sort: SidebarSort) {
    setSidebarSort(sort);
    setSidebarLimit(savedUrlPageSize);
    const url = new URL(window.location.href);
    if (sort === 'count') url.searchParams.delete('sidebar_sort');
    else url.searchParams.set('sidebar_sort', sort);
    window.history.replaceState(window.history.state, '', url);
  }

  function updateSavedUrlSort(key: SavedUrlSortKey) {
    if (savedUrlSortKey === key) {
      setSavedUrlSortDirection((direction) => direction === 'asc' ? 'desc' : 'asc');
      return;
    }
    setSavedUrlSortKey(key);
    setSavedUrlSortDirection(key === 'date' ? 'desc' : 'asc');
  }

  function savedUrlSortIndicator(key: SavedUrlSortKey) {
    if (savedUrlSortKey !== key) return '↕';
    return savedUrlSortDirection === 'asc' ? '↑' : '↓';
  }

  async function exportSelectedSnapshots({ format, build }: typeof snapshotExports[number]) {
    if (!selectedCount) return;
    const blob = await build(selectedBatches());
    downloadBlob(blob, `${archiveboxExportBaseName()}.${format}`);
  }

  async function exportSelectedFiles(format: 'png' | 'mhtml' | 'singlefile' | 'zip') {
    if (!selectedCount) return;
    const baseName = archiveboxExportBaseName();
    const batches = selectedBatches();
    const download = createFileDownload();
    let downloaded = 0;
    let missing = 0;
    try {
      if (format === 'zip') {
        setSavedUrlStatus({ kind: 'idle', text: t("Building ZIP export for $1 snapshots...", selectedCount) });
        for (const { format, build } of snapshotExports) {
          await download.add(`${baseName}.${format}`, await build(batches));
        }
      }
      await batches(async batch => {
        for (const snapshot of batch) {
          if (format === 'zip' || format === 'png') {
            const files = format === 'zip' ? await readSnapshotFiles(snapshot) : await screenshotFiles(snapshot);
            for (const { path, blob } of files) await download.add(path, blob);
            downloaded += files.length;
            if (!files.length) missing++;
          } else {
            const blob = format === 'mhtml' ? await readSnapshotMhtmlBlob(snapshot.mhtml) : await readSnapshotSingleFileBlob(snapshot.singlefile);
            if (!blob) {
              missing++;
              continue;
            }
            // SingleFile may reuse the same page title on different captures.
            const name = format === 'mhtml' ? snapshotMhtmlDownloadName(snapshot) : snapshotSingleFileDownloadName(snapshot);
            await download.add(selectedCount > 1 ? `${safeFileSegment(snapshot.id)}/${name.split(/[\\/]/).pop()}` : name, blob);
            downloaded++;
          }
        }
      });
      download.save(`${baseName}.zip`);
    } catch (error) {
      setSavedUrlStatus({ kind: 'error', text: (error as Error).message });
      return;
    }

    if (format === 'zip') {
      setSavedUrlStatus({ kind: 'success', text: t("Exported ZIP with $1 local artifacts", downloaded) });
      return;
    }
    const label = format === 'png' ? (downloaded === 1 ? t("Screenshot") : t("screenshots"))
      : format === 'mhtml' ? (downloaded === 1 ? t("MHTML snapshot") : t("MHTML snapshots"))
      : downloaded === 1 ? t("SingleFile HTML") : t("SingleFile HTML snapshots");
    if (!downloaded) {
      setSavedUrlStatus({ kind: 'warning', text: t("No selected snapshots have $1", label) });
      return;
    }
    setSavedUrlStatus({
      kind: missing ? 'warning' : 'success',
      text: missing ? t("Downloaded $1 $2; $3 missing", downloaded, label, missing) : t("Downloaded $1 $2", downloaded, label),
    });
  }

  function toggleSnapshot(id: string) {
    setSelection((current) => {
      const ids = new Set(current.all ? current.except : current.ids);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return current.all ? { ...current, except: ids } : { all: false, ids };
    });
  }

  async function updateSnapshotTags(snapshot_id: string, change: (tags: string[]) => string[], message: string) {
    const existingSnapshot = await getSnapshot(snapshot_id);
    if (existingSnapshot?.remote_copies?.[server_id]?.snapshot_id) {
      try {
        await syncArchiveBoxSnapshotTags(destination(), existingSnapshot.remote_copies![server_id]!.snapshot_id!, existingSnapshot.tags, change(existingSnapshot.tags));
      } catch (error) {
        setSavedUrlStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
        return;
      }
    }
    await updateSnapshot(snapshot_id, (snapshot) => ({ ...snapshot, tags: change(snapshot.tags) }));
    setSavedUrlStatus({ kind: 'success', text: message });
  }

  async function addInlineTag(snapshot: Snapshot, selectedTag?: string) {
    const tag = selectedTag || (inlineTagEditor?.snapshot_id === snapshot.id ? inlineTagEditor.value.trim() : '');
    if (!tag) {
      setInlineTagEditor(null);
      return;
    }
    await updateSnapshotTags(snapshot.id, tags => [...new Set([...tags, tag])], t("Added tag \"$1\"", tag));
    setInlineTagEditor(null);
  }

  async function removeSnapshotTag(snapshot: Snapshot, tag: string) {
    await updateSnapshotTags(
      snapshot.id,
      tags => tags.filter((item) => item !== tag),
      t("Removed tag \"$1\"", tag),
    );
  }

  function saveConfig(patch: ConfigPatch) {
    return trackSave(() => saveConfigNow(patch));
  }
  async function saveConfigNow(patch: ConfigPatch) {
    if (patch.ui_language) setUiLanguage(patch.ui_language);
    setConfigState(current => ({ ...current, ...patch, capture_retention_ms: Object.fromEntries(
      Object.entries({ ...current.capture_retention_ms, ...patch.capture_retention_ms }).filter(([, value]) => value !== null),
    ) }));
    // Dispatch before yielding: the background completes this write even if
    // the options page is immediately reloaded or closed.
    const response: RuntimeResponse = await browser.runtime.sendMessage({ type: 'set_config', patch } satisfies RuntimeMessage);
    if (!response.ok) throw new Error(response.errorMessage || t('Unable to save settings.'));
  }

  async function testServer() {
    if (!archiveboxServerUrlIsValid) {
      setServerStatus({ kind: 'warning', text: t("Enter a valid http:// or https:// server URL") });
      return;
    }
    setServerStatus({ kind: 'idle', text: t("ArchiveBox needs permission to connect to this server URL so it can test the connection.") });
    try {
      await requestServerHostPermission(archiveboxServerBaseUrl);
    } catch (error) {
      setServerStatus({ kind: 'error', text: (error as Error).message });
      return;
    }
    setServerStatus({ kind: 'idle', text: t("Testing ArchiveBox server...") });
    try {
      await testServerUrl(archiveboxServerBaseUrl);
      setServerStatus({ kind: 'success', text: t("Server is reachable") });
    } catch (error) {
      setServerStatus({ kind: 'error', text: (error as Error).message || t("Server test failed") });
    }
  }

  async function testApiKeyValue() {
    if (!archiveboxServerUrlIsValid) {
      setApiStatus({ kind: 'warning', text: t("Enter a valid http:// or https:// server URL") });
      return;
    }
    setApiStatus({ kind: 'idle', text: t("ArchiveBox needs permission to connect to this server URL so it can test the API key.") });
    try {
      await requestServerHostPermission(archiveboxServerBaseUrl);
    } catch (error) {
      setApiStatus({ kind: 'error', text: (error as Error).message });
      return;
    }
    setApiStatus({ kind: 'idle', text: t("Testing ArchiveBox API key...") });
    try {
      const { user_id, username } = await testApiKey(archiveboxServerBaseUrl, (server?.token || ''));
      setApiStatus({ kind: 'success', text: t("API key is valid: user_id = $1", user_id || '') });
      if (username && username !== server?.username) await saveServer({ username });
      setServerPersonas(await getServerPersonas(destination()));
      setPersonaError('');
    } catch (error) {
      setApiStatus({ kind: 'error', text: (error as Error).message || t("API key test failed") });
    }
  }

  async function testUrlPatterns() {
    if (!isArchiveablePageUrl(testUrl.trim())) {
      setTestStatus({ kind: 'error', text: t("Please enter a URL to test") });
      return;
    }
    // Test against the canonical address a browser reports for a visited tab.
    const url = new URL(testUrl.trim()).href;
    if (config.servers.some(item => item.server && archiveBoxServerUrlMatches(item.server, url))) {
      setTestStatus({ kind: 'warning', text: t("ArchiveBox server URLs are ignored.") });
      return;
    }

    let shouldArchive = false;
    try {
      shouldArchive = urlRulesMatch(config.match_urls, url, config.match_url_presets);
    } catch (error) {
      setTestStatus({ kind: 'error', text: t("Error with match pattern: $1", (error as Error).message) });
      return;
    }

    try {
      if (urlRulesMatch(config.exclude_urls, url, config.exclude_url_presets)) {
        setTestStatus({ kind: 'warning', text: t("URL is excluded from auto-archiving") });
        return;
      }
    } catch (error) {
      setTestStatus({ kind: 'error', text: t("Error with exclude pattern: $1", (error as Error).message) });
      return;
    }

    if (!shouldArchive) {
      setTestStatus({ kind: 'warning', text: t("URL does not match the auto-archive pattern") });
      return;
    }

    try {
      setTestStatus({ kind: 'idle', text: t("ArchiveBox needs permission to connect to your configured server so it can submit the test URL.") });
      if (!archiveboxServerUrlIsValid) {
        setTestStatus({ kind: 'warning', text: t("Enter a valid http:// or https:// server URL") });
        return;
      }
      await requestServerHostPermission(archiveboxServerBaseUrl);
      setTestStatus({ kind: 'idle', text: t("Submitting test URL...") });
      await addToArchiveBox(destination(), [url], ['test']);
      setTestStatus({ kind: 'success', text: t("URL was submitted to ArchiveBox") });
      setTestUrl('');
    } catch (error) {
      setTestStatus({ kind: 'error', text: (error as Error).message });
    }
  }

  async function requestAllPermissions() {
    if (typeof browser.permissions?.request !== 'function') {
      setPermissionsStatus({ kind: 'warning', text: t("This browser does not support requesting optional permissions here.") });
      return;
    }
    const manifest = browser.runtime.getManifest();
    const optional = manifest.optional_permissions || [];
    const dataCollection = typeof (browser.runtime as { getBrowserInfo?: unknown }).getBrowserInfo === 'function'
      ? (manifest.browser_specific_settings?.gecko as { data_collection_permissions?: { optional?: string[] } } | undefined)?.data_collection_permissions?.optional || []
      : [];
    const isOrigin = (permission: string) => permission === '<all_urls>' || permission.includes('://');
    const request = {
      permissions: [...new Set(optional.filter((permission) => !isOrigin(permission)))] as Parameters<typeof browser.permissions.request>[0]['permissions'],
      origins: [...new Set([...(manifest.optional_host_permissions || []), ...optional.filter(isOrigin)])],
      ...(dataCollection.length ? { data_collection: [...new Set(dataCollection)] } : {}),
    };
    if (!request.permissions?.length && !request.origins.length && !dataCollection.length) {
      setPermissionsStatus({ kind: 'success', text: t("This extension build has no optional permissions to request.") });
      return;
    }
    setRequestingPermissions(true);
    setPermissionsStatus({ kind: 'idle', text: t("Waiting for permission approval...") });
    try {
      // Keep request() in the click handler before any await to preserve the user gesture.
      await browser.permissions.request(request);
      const granted = typeof browser.permissions.contains === 'function'
        ? await browser.permissions.contains(request) : false;
      const actual = dataCollection.length && typeof browser.permissions.getAll === 'function'
        ? await browser.permissions.getAll() as { data_collection?: string[] } : undefined;
      const dataGranted = dataCollection.every((permission) => actual?.data_collection?.includes(permission));
      setPermissionsStatus(granted && dataGranted
        ? { kind: 'success', text: t("All requested permissions are granted.") }
        : { kind: 'warning', text: t("Not all requested permissions were granted.") });
    } catch (error) {
      setPermissionsStatus({ kind: 'error', text: t("This browser could not grant the requested permissions: $1", error instanceof Error ? error.message : String(error)) });
    } finally {
      setRequestingPermissions(false);
    }
  }

  function updateAutoArchive(enabled: boolean) {
    return trackSave(() => updateAutoArchiveNow(enabled));
  }
  async function updateAutoArchiveNow(enabled: boolean) {
    if (enabled) {
      setTestStatus({ kind: 'idle', text: t("Automatic archiving needs tabs and site access so it can detect matching pages as you browse.") });
      const granted = await browser.permissions.request({
        permissions: ['tabs'],
        origins: ['<all_urls>'],
      });
      if (!granted && !(await browser.permissions.contains({ permissions: ['tabs'], origins: ['<all_urls>'] }).catch(() => false))) return;
    }
    await saveConfig({ enable_auto_archive: enabled });
    setTestStatus({ kind: 'idle', text: '' });
  }

  async function requestLocalCaptureStorage(): Promise<boolean> {
    const storageManager = navigator.storage as StorageManager & {
      persist?: () => Promise<boolean>;
    };
    const persistentStorage = await storageManager.persist?.().catch(() => false) || false;
    try {
      await assertLocalCaptureStorageAvailable();
    } catch (error) {
      setLocalCaptureStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
      return false;
    }

    setLocalCaptureStatus({
      kind: 'success',
      text: persistentStorage
          ? t("Local capture saving enabled with persistent storage")
          : t("Local capture storage enabled"),
    });
    return true;
  }

  async function requestMhtmlCapturePermission(): Promise<boolean> {
    if (!supportsMhtmlCapture) {
      setLocalCaptureStatus({ kind: 'warning', text: mhtmlUnsupportedMessage() });
      return false;
    }

    setLocalCaptureStatus({ kind: 'idle', text: t("MHTML capture needs permission to save the current tab as a browser-generated MHTML file.") });
    const granted = await browser.permissions.request({ permissions: ['pageCapture'] }).catch(() => false);
    if (!granted && !(await browser.permissions.contains({ permissions: ['pageCapture'] }).catch(() => false))) {
      setLocalCaptureStatus({ kind: 'error', text: t("MHTML capture permission denied") });
      return false;
    }
    return true;
  }

  async function requestScreenshotCapturePermission(): Promise<boolean> {
    setLocalCaptureStatus({ kind: 'idle', text: t("Full-page screenshots need scripting permission only to scroll the current tab and restore it after capture.") });
    const granted = await browser.permissions.request({ permissions: ['scripting'] }).catch(() => false);
    if (!granted && !(await browser.permissions.contains({ permissions: ['scripting'] }).catch(() => false))) {
      setLocalCaptureStatus({ kind: 'error', text: t("Screenshot capture permission denied") });
      return false;
    }
    return true;
  }

  // Tracked from the click: the permission prompt and the possible revert below
  // must not leave a gap where the page reports every save as settled.
  function updateLocalCaptureSetting(key: LocalCaptureConfigKey, enabled: boolean) {
    return trackSave(() => updateLocalCaptureSettingNow(key, enabled));
  }
  async function updateLocalCaptureSettingNow(key: LocalCaptureConfigKey, enabled: boolean) {
    if (enabled && key === 'save_screenshots_locally' && !(await requestScreenshotCapturePermission())) return;
    if (enabled && key === 'save_mhtml_locally' && !(await requestMhtmlCapturePermission())) return;

    await saveConfig({ [key]: enabled });
    if (enabled) {
      if (!(await requestLocalCaptureStorage())) {
        await saveConfig({ [key]: false });
      }
      return;
    }

    if (!enabled) {
      if (key === 'save_screenshots_locally') {
        await browser.permissions.remove({ permissions: ['scripting'] }).catch(() => false);
      }
      setLocalCaptureStatus({ kind: 'idle', text: '' });
    } else {
      setLocalCaptureStatus({ kind: 'success', text: t("Local capture storage enabled") });
    }
  }

  async function loadTabIcons() {
    const icons: Record<string, string> = {};
    for (const tab of await browser.tabs.query({})) {
      const url = tab.url && URL.parse(tab.url);
      if (!url || !tab.favIconUrl) continue;
      icons[url.host] = tab.favIconUrl;
      icons[cookieSiteDomain(url.hostname)] ??= tab.favIconUrl;
    }
    setTabIcons(icons);
  }

  useEffect(() => {
    // A tab knows its page's declared icon even if /favicon.ico is blank.
    // Without optional tab permission the browser omits restricted fields.
    if (domains && tab === 'urls') void loadTabIcons();
  }, [domains, tab]);

  async function loadCookies(requestPermission = true) {
    setCookiesLoading(true);
    setCookieStatus({ kind: 'idle', text: '' });
    try {
      const granted = requestPermission && await browser.permissions.request({
        permissions: ['cookies', 'tabs', 'scripting'], origins: ['*://*/*'],
      });
      if (!granted && !(await browser.permissions.contains({ permissions: ['cookies', 'tabs', 'scripting'], origins: ['*://*/*'] }))) {
        setCookieStatus({ kind: 'error', text: t("Cookie permission denied") });
        return;
      }
      const nextCookies = await getCookiesByDomain();
      setCookiesByDomain(nextCookies);
      setSelectedCookieDomains(current => new Set([...current].filter(domain => domain in nextCookies)));
      setCookiesLoaded(true);
      await loadTabIcons();
    } catch (error) {
      setCookieStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setCookiesLoading(false);
    }
  }

  async function copyMenuSiteCookies() {
    if (!viewedPersona || !cookieSourceUrl || !Number.isInteger(cookieSourceTab)) return;
    setCopyingSiteCookies(true);
    try {
      const response: RuntimeResponse = await browser.runtime.sendMessage({
        type: 'copy_site_cookies', tab_id: cookieSourceTab, expected_url: cookieSourceUrl, persona_id: viewedPersona.id,
      } satisfies RuntimeMessage);
      if (!response.ok || !response.siteCookies) throw new Error(response.errorMessage || t('No cookies were copied.'));
      setPersonasState((await getPersonas()).personas);
      setCookieStatus({ kind: 'success', text: t('$1 site cookies saved locally to $2. No server sync was requested.', response.siteCookies.count, response.siteCookies.personaName) });
    } catch (error) {
      setCookieStatus({ kind: 'error', text: error instanceof Error ? error.message : t('No cookies were copied.') });
    } finally { setCopyingSiteCookies(false); }
  }

  async function importSelectedCookies(targetPersonaId: string) {
    const targetPersona = personas.find((persona) => persona.id === targetPersonaId);
    if (!targetPersona) {
      setCookieStatus({ kind: 'warning', text: t("Select a profile to copy cookies into") });
      return;
    }
    if (selectedCookieDomains.size === 0) {
      setCookieStatus({ kind: 'warning', text: t("No cookie domains selected") });
      return;
    }
    const selectedCount = selectedCookieDomains.size;
    const nextPersonas = await mutatePersonas((items) => items.map((persona) => {
      if (persona.id !== targetPersonaId) return persona;
      const cookies = { ...persona.cookies };
      const cookie_sites = { ...persona.cookie_sites };
      for (const site of selectedCookieSites) {
        // A site can be expanded and individual hosts unchecked before Add.
        if (![...selectedCookieDomains].some(domain => cookieSiteDomain(domain) === site)) continue;
        const excluded = Object.keys(cookiesByDomain).filter(domain =>
          cookieSiteDomain(domain) === site && !selectedCookieDomains.has(domain) && !syncingCookieDomains.has(domain));
        cookie_sites[site] = [...new Set([...(cookie_sites[site] || []), ...excluded])];
      }
      selectedCookieDomains.forEach((domain) => {
        const site = cookieSiteDomain(domain);
        if (Object.hasOwn(cookie_sites, site)) cookie_sites[site] = cookie_sites[site]!.filter(host => host !== domain);
        const available = cookiesByDomain[domain] || cookies[domain];
        if (available) cookies[domain] = available;
      });
      return { ...persona, cookies, cookie_sites, last_used: new Date().toISOString() };
    }));
    setPersonasState(nextPersonas);
    setSelectedCookieDomains(new Set());
    setSelectedCookieSites(new Set());
    const persona = nextPersonas.find((item) => item.id === targetPersonaId);
    setCookieStatus({
      kind: 'success',
      text: t("Copied $1 domain cookies to $2", selectedCount, persona?.name || targetPersona.name),
    });
    const syncState = cookieSyncStates[`${server_id}:${targetPersonaId}`];
    if (persona && syncState && syncState.enabled !== false && syncState.server_origin === archiveboxServerBaseUrl) {
      await syncPersona(persona);
    }
  }

  async function createPersona() {
    const name = prompt(t("Enter name for new profile:"));
    if (!name) return;
    const persona = {
      ...defaultPersona(name),
      settings: await currentPersonaSettings(),
    };
    const nextPersonas = await mutatePersonas((items) => [...items, persona]);
    setPersonasState(nextPersonas);
    setViewedPersonaId(persona.id);
    await chooseActivePersona(persona);
    setPersonaStatus({ kind: 'success', text: t("Created profile \"$1\"", name) });
  }

  async function savePersona(persona: Persona, patch: Partial<Persona>) {
    await updatePersona(persona.id, (item) => ({ ...item, ...patch }));
    setPersonasState((await getPersonas()).personas);
  }

  async function deletePersona(id: string) {
    if (!confirm(t("Delete this profile? This cannot be undone."))) return;
    const nextPersonas = await mutatePersonas((items) => items.filter((persona) => persona.id !== id));
    setPersonasState(nextPersonas);
    if (active_persona === id) {
      const nextActive = nextPersonas[0]?.id || '';
      setActivePersonaState(nextActive);
      await setActivePersona(nextActive);
    }
    setPersonaStatus({ kind: 'success', text: t("Profile deleted") });
  }

  async function chooseActivePersona(persona: Persona) {
    setActivePersonaState(persona.id);
    await setActivePersona(persona.id);
    if (server) await saveServer({ persona: persona.name, policy: { local_persona_id: persona.id } });
  }

  async function detectPersonaSettings(persona: Persona) {
    // Start the location request directly in the click handler, before awaiting storage.
    const location = detectPersonaLocation().then((geolocation) => ({ geolocation, error: '' }),
      (error: GeolocationPositionError) => ({ geolocation: null, error: error.message }));
    const settings = await currentPersonaSettings();
    await updatePersona(persona.id, (item) => ({ ...item, settings: { ...item.settings, ...settings } }));
    setPersonasState((await getPersonas()).personas);
    setPersonaStatus({ kind: 'idle', text: t('Browser settings updated; waiting for location permission or position.') });
    const result = await location;
    if (result.geolocation) {
      await updatePersona(persona.id, (item) => ({ ...item, settings: {
        ...item.settings, geolocation: result.geolocation,
        geography: `${result.geolocation!.latitude}, ${result.geolocation!.longitude}`,
      } }));
    }
    setPersonasState((await getPersonas()).personas);
    setPersonaStatus({ kind: result.error ? 'warning' : 'success', text: result.error
      ? t("Browser settings updated; location unavailable: $1", result.error)
      : t("Updated browser settings for $1", persona.name) });
  }

  async function syncPersona(persona: Persona) {
    setSyncingPersonas(current => new Set(current).add(persona.id));
    try {
      const latestPersonas = (await getPersonas()).personas;
      const personaToSync = latestPersonas.find((item) => item.id === persona.id) || persona;
      setPersonaStatus({ kind: 'idle', text: '' });
      await requestServerHostPermission(archiveboxServerBaseUrl);
      const response = await syncPersonaManually(destination(), personaToSync.id);
      const persona_id = response.persona?.id;
      const persona_url = persona_id
        ? `${archiveboxServerBaseUrl}/admin/personas/persona/${persona_id}/change/`
        : personaToSync.remote_personas?.[server_id]?.url;
      await savePersona(personaToSync, {
        last_used: new Date().toISOString(),
        remote_personas: { ...personaToSync.remote_personas, ...(persona_id && persona_url ? { [server_id]: { id: persona_id, url: persona_url } } : {}) },
      });
      setPersonaStatus({ kind: 'idle', text: '' });
    } catch (error) {
      setPersonaStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSyncingPersonas(current => { const next = new Set(current); next.delete(persona.id); return next; });
      setCookieSyncStates(await getCookieSyncStates());
    }
  }

  async function togglePersonaSync(persona: Persona, enabled: boolean) {
    if (enabled) return syncPersona(persona);
    const id = `${server_id}:${persona.id}`;
    setCookieSyncStates(current => ({ ...current, [id]: { ...current[id]!, enabled: false } }));
    try {
      await disablePersonaCookieSync(server_id, persona.id);
    } catch (error) {
      setPersonaStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setCookieSyncStates(await getCookieSyncStates());
    }
  }

  async function updatePersonaSetting(persona: Persona, key: EditablePersonaSettingKey, value: string) {
    await updatePersona(persona.id, (item) => {
      const settings = { ...item.settings, [key]: value };
      if (key === 'geography') {
        const parts = value.split(',').map(part => Number(part.trim()));
        settings.geolocation = parts.length === 2 && value.trim() && parts.every(Number.isFinite)
          && Math.abs(parts[0]!) <= 90 && Math.abs(parts[1]!) <= 180
          ? { latitude: parts[0]!, longitude: parts[1]! } : null;
      }
      return { ...item, settings };
    });
    setPersonasState((await getPersonas()).personas);
  }

  async function removePersonaDomains(persona: Persona, domains: string[]) {
    const removeDomains = (item: Persona) => {
      const cookies = { ...item.cookies };
      domains.forEach(domain => delete cookies[domain]);
      const cookie_sites = { ...item.cookie_sites };
      for (const [site, excluded] of Object.entries(cookie_sites)) {
        if (!Object.keys(cookies).some(host => cookieSiteDomain(host) === site)) delete cookie_sites[site];
        else cookie_sites[site] = [...new Set([...excluded, ...domains.filter(host => cookieSiteDomain(host) === site)])];
      }
      return { ...item, cookies, cookie_sites };
    };
    setPersonasState(items => items.map(item => item.id === persona.id ? removeDomains(item) : item));
    setSelectedCookieDomains(current => new Set([...current].filter(domain => !domains.includes(domain))));
    try {
      await trackSave(() => updatePersona(persona.id, removeDomains));
    } catch (error) {
      setCookieStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setPersonasState((await getPersonas()).personas);
    }
  }

  // Marks which import candidates are already saved (by URL); with selectNew,
  // the unsaved ones start selected.
  async function toImportItems(candidates: Snapshot[], selectNew = false): Promise<ImportItem[]> {
    const saved = await savedSnapshotUrls(candidates.map((item) => item.url));
    return candidates.map((item) => ({ ...item, selected: selectNew && !saved.has(item.url), isNew: !saved.has(item.url) }));
  }

  async function loadSafariFiles(files: File[]) {
    if (!files.length) return;
    setImportLoading(true);
    setImportItems([]);
    setImportStatus({ kind: 'idle', text: t('Reading Safari export…') });
    try {
      const items = await toImportItems(await loadSafariExportSnapshots(files, safariImportSource, importStartDate, importEndDate));
      setImportItems(items);
      setImportStatus({ kind: 'success', text: t('Loaded $1 Safari URLs', items.length) });
    } catch (error) {
      setImportStatus({ kind: 'error', text: (error as Error).message });
    } finally { setImportLoading(false); }
  }

  async function loadHistory() {
    if (!browser.runtime.getManifest().optional_permissions?.includes('history')) {
      setImportStatus({ kind: 'warning', text: t("History import is not supported in this browser.") });
      return;
    }
    setImportStatus({ kind: 'idle', text: t("History import needs history permission so browser history URLs can be added to the saved URL list.") });
    const granted = await browser.permissions.request({ permissions: ['history'] });
    if (!granted && !(await browser.permissions.contains({ permissions: ['history'] }).catch(() => false))) {
      setImportStatus({ kind: 'error', text: t("History permission denied") });
      return;
    }
    if (typeof browser.history?.search !== 'function') {
      setImportStatus({ kind: 'warning', text: t("History import is not supported in this browser.") });
      return;
    }
    try {
      const items = await toImportItems(await loadHistorySnapshots(importStartDate, importEndDate, historySite || undefined));
      setImportItems(items);
      setImportStatus({ kind: 'success', text: t("Loaded $1 history URLs", items.length) });
    } catch (error) {
      setImportStatus({ kind: 'error', text: (error as Error).message });
    }
  }

  async function loadBookmarks() {
    if (!browser.runtime.getManifest().optional_permissions?.includes('bookmarks')) {
      setImportStatus({ kind: 'warning', text: t("Bookmark import is not supported in this browser.") });
      return;
    }
    setImportStatus({ kind: 'idle', text: t("Bookmark import needs bookmarks permission so bookmark URLs can be added to the saved URL list.") });
    const granted = await browser.permissions.request({ permissions: ['bookmarks'] });
    if (!granted && !(await browser.permissions.contains({ permissions: ['bookmarks'] }).catch(() => false))) {
      setImportStatus({ kind: 'error', text: t("Bookmark permission denied") });
      return;
    }
    if (typeof browser.bookmarks?.getTree !== 'function') {
      setImportStatus({ kind: 'warning', text: t("Bookmark import is not supported in this browser.") });
      return;
    }
    const items = await toImportItems(await loadBookmarkSnapshots());
    setImportItems(items);
    setImportStatus({ kind: 'success', text: t("Loaded $1 bookmark URLs", items.length) });
  }

  async function loadTabManagerPlus() {
    const extensionId = config.tab_manager_plus_extension_id || defaultTabManagerPlusExtensionId;
    setImportStatus({ kind: 'idle', text: t("Requesting saved sessions from Tab Manager Plus.") });
    try {
      const response = await browser.runtime.sendMessage(extensionId, {
        method: tabManagerPlusSavedSessionsMethod,
        displayName: 'ArchiveBox',
      }) as TabManagerPlusResponse;
      if (!response?.ok) {
        const message = response?.error === 'approval_required'
          ? t("Approve ArchiveBox in Tab Manager Plus options, then click Import from Tab Manager Plus again.")
          : response?.message || response?.error || t("Tab Manager Plus did not return saved sessions.");
        setImportStatus({ kind: response?.error === 'approval_required' ? 'warning' : 'error', text: message });
        return;
      }
      const items = await toImportItems(tabManagerPlusSessionsToSnapshots(response.sessions || []), true);
      setImportItems(items);
      setImportStatus({ kind: 'success', text: t("Loaded $1 Tab Manager Plus URLs", items.length) });
    } catch (error) {
      setImportStatus({ kind: 'error', text: `${t("Failed to import from Tab Manager Plus")}: ${(error as Error).message}` });
    }
  }

  async function queueSiteHistory() {
    if (historySubmitLock.current) return;
    const selected = importItems.filter(item => item.selected && item.isNew);
    const scoped = [...new Map(selected.filter(item => siteHostname(item.url) === historySite)
      .map(item => [item.url, item])).values()];
    if (!scoped.length || selected.some(item => siteHostname(item.url) !== historySite)) {
      setImportStatus({ kind: 'warning', text: t('Select history URLs from $1 before queuing.', historySite) });
      return;
    }
    if (!server?.token || !archiveboxServerUrlIsValid) {
      setImportStatus({ kind: 'warning', text: t('Configure an ArchiveBox server and API key before queuing a history crawl.') });
      return;
    }
    if (scoped.some(item => config.servers.some(configured => archiveBoxServerUrlMatches(configured.server, item.url)))) {
      setImportStatus({ kind: 'warning', text: t('ArchiveBox server URLs are ignored.') });
      return;
    }
    if (!confirmManualArchive(config, scoped.map(item => item.url))) return;
    historySubmitLock.current = true;
    setImportLoading(true);
    setImportStatus({ kind: 'idle', text: t('Queuing $1 selected URLs in one crawl…', scoped.length) });
    try {
      await requestServerHostPermission(archiveboxServerBaseUrl);
    } catch (error) {
      historySubmitLock.current = false;
      setImportLoading(false);
      setImportStatus({ kind: 'error', text: (error as Error).message });
      return;
    }
    setHistorySubmissionStarted(true);
    const tags = [...new Set([historyTag, ...importTags.split(',').map(tag => tag.trim()).filter(Boolean)])];
    try {
      // Exactly one POST with all reviewed URLs. Do not fall back to the web
      // form, split the list or retry after any ambiguous response.
      const receipt = await addToArchiveBox(server, scoped.map(item => item.url), tags, 0, false, false, [], true, { requireBatchApi: true });
      if (receipt.legacy) throw new Error(t('ArchiveBox did not confirm the history crawl.'));
      const crawlId = receipt.crawl_id;
      const serverBase = new URL(server.server).href.replace(/\/$/, '');
      if (serverBase !== localServer && /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(crawlId)) {
        setHistoryCrawl({ id: crawlId, url: `${serverBase}/admin/crawls/crawl/${crawlId}/change/` });
      }
      const confirmed = new Set(receipt.queued_urls);
      const accepted = scoped.filter(item => confirmed.has(item.url));
      const submitted_at = new Date().toISOString();
      try {
        await addSnapshots(accepted.map(({ selected: _selected, isNew: _isNew, ...snapshot }) => ({
          ...snapshot,
          id: uuidv7(),
          tags: [...new Set([...snapshot.tags, ...tags])],
          remote_copies: { [server.id]: {
            status: 'accepted', submitted_at, submitted_to: serverBase,
            crawl_id: crawlId, persona: server.persona, artifacts: {},
          } },
        })), { skipSavedUrls: true });
      } catch {
        setImportStatus({ kind: 'warning', text: t('Crawl $1 was accepted, but saving its URLs locally did not finish. Do not submit it again.', crawlId) });
        return;
      }
      const complete = accepted.length === scoped.length;
      setImportStatus({ kind: complete ? 'success' : 'warning', text: complete
        ? t('Queued $1 URLs in one crawl, tagged $2.', accepted.length, historyTag)
        : t('Crawl $1 confirmed $2 of $3 URLs. Check it before submitting any remaining URLs.', crawlId, accepted.length, scoped.length) });
      setImportItems(current => current.map(item => ({
        ...item, selected: false, isNew: item.isNew && !confirmed.has(item.url),
      })));
    } catch (error) {
      setImportStatus({ kind: 'error', text: t('Crawl not confirmed: $1. Check the server’s Crawls before submitting again.', (error as Error).message) });
    } finally {
      setImportLoading(false);
    }
  }

  async function importSelectedUrls() {
    if (historySite) return queueSiteHistory();
    const tagsToAdd = importTags.split(',').map((tag) => tag.trim()).filter(Boolean);
    const selected = importItems.filter((item) => item.selected);
    if (!selected.length) {
      setImportStatus({ kind: 'warning', text: t("No items selected") });
      return;
    }
    if (!confirmManualArchive(config, selected.map(item => item.url))) return;
    const selectedIds = new Set(selected.map((item) => item.id));
    const imported = selected.map(({ selected: _selected, isNew: _isNew, ...snapshot }) => ({
      ...snapshot,
      id: uuidv7(),
      tags: [...new Set([...snapshot.tags, ...tagsToAdd])],
    }));
    await addSnapshots(imported);
    setImportItems(importItems.map((item) => selectedIds.has(item.id)
      ? { ...item, selected: false, isNew: false }
      : item));
    setImportTags('');
    updateSavedUrlFilter('', '', '');
    setImportStatus({ kind: 'success', text: t("Successfully imported $1 URLs", imported.length) });
    setTab('urls');
  }

  function setAllVisibleImportItems(selected: boolean) {
    const visibleIds = new Set(filteredImportItems.filter((item) => item.isNew).map((item) => item.id));
    setImportItems((current) => current.map((item) => visibleIds.has(item.id) ? { ...item, selected } : item));
  }

  async function syncSelected() {
    if (!selectedCount) {
      setSavedUrlStatus({ kind: 'warning', text: t("No snapshots selected") });
      return;
    }
    setSavedUrlStatus({ kind: 'idle', text: t("ArchiveBox needs permission to connect to your configured server so it can sync selected URLs.") });
    if (!archiveboxServerUrlIsValid) {
      setSavedUrlStatus({ kind: 'warning', text: t("Enter a valid http:// or https:// server URL") });
      return;
    }
    try {
      await requestServerHostPermission(archiveboxServerBaseUrl);
    } catch (error) {
      setSavedUrlStatus({ kind: 'error', text: (error as Error).message });
      return;
    }
    // Review the entire selection before the first upload. Keep only IDs
    // between batches so later additions to a live search cannot slip in.
    const review = manualArchiveReview(await getConfig());
    const ids = new Set<string>();
    await selectedBatches()(async batch => {
      for (const snapshot of batch) {
        review.check(snapshot.url);
        ids.add(snapshot.id);
      }
    });
    const question = review.prompt();
    if (question && !window.confirm(question)) {
      setSavedUrlStatus({ kind: 'idle', text: '' });
      return;
    }
    setSavedUrlStatus({ kind: 'idle', text: t("Syncing $1 snapshots...", ids.size) });
    let failed = 0;
    let synced = 0;
    await selectedBatches({ all: false, ids })(async (batch) => {
      for (const snapshot of batch) {
        synced += 1;
        setSyncStatuses((current) => ({
          ...current,
          [snapshot.id]: { kind: 'warning', text: t("Syncing..."), serverId: server_id },
        }));
        try {
          await submitSnapshot(destination(), snapshot);
          setSyncStatuses((current) => ({
            ...current,
            [snapshot.id]: { kind: 'success', text: t("Synced"), serverId: server_id },
          }));
        } catch (error) {
          failed += 1;
          setSyncStatuses((current) => ({
            ...current,
            [snapshot.id]: { kind: 'error', text: (error as Error).message, serverId: server_id },
          }));
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    });
    setSavedUrlStatus(failed
      ? { kind: 'error', text: `${t("Sync failed")}: ${failed}/${synced}` }
      : { kind: 'success', text: t("Finished syncing $1 snapshots", synced) });
  }

  useLayoutEffect(() => {
    const panel = viewOpen ? viewMenu.current : sidebarSortOpen ? sidebarSortMenu.current : editingTags ? tagPopover.current : exportMenu.current;
    const button = viewOpen ? viewButton.current : sidebarSortOpen ? sidebarSortButton.current : editingTags ? tagButton.current : exportButton.current;
    if ((!editingTags && !exportMenuOpen && !viewOpen && !sidebarSortOpen) || !panel || !button) return;

    // The native popover floats above the table. Follow the trigger as the
    // toolbar wraps and keep the form above the phone's on-screen keyboard.
    const viewport = window.visualViewport;
    const position = () => {
      const rect = button.getBoundingClientRect();
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      const top = Math.max(viewport?.offsetTop ?? 0, Math.min(rect.bottom + 6, bottom - 180));
      panel.style.top = `${top}px`;
      panel.style.maxHeight = `${bottom - top - 8}px`;
      const rtl = getComputedStyle(button).direction === 'rtl';
      const alignLeft = mobile && exportMenuOpen ? !rtl : rtl;
      const left = alignLeft ? rect.left : rect.right - panel.offsetWidth;
      panel.style.left = `${Math.max(8, Math.min(left, document.documentElement.clientWidth - panel.offsetWidth - 8))}px`;
    };
    position();
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    return () => {
      window.removeEventListener('scroll', position, true);
      window.removeEventListener('resize', position);
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
    };
  }, [editingTags, exportMenuOpen, viewOpen, sidebarSortOpen, mobile, filtersInMenu]);

  useEffect(() => {
    if (!editingTags) return;
    // A large selection can still be loading when the user dismisses the
    // editor. Its result must never replace the next selection's draft.
    let cancelled = false;
    let common: string[] | undefined;
    void selectedBatches()(async batch => {
      for (const snapshot of batch) {
        common = common ? common.filter(tag => snapshot.tags.includes(tag)) : snapshot.tags;
        if (!common.length) break;
      }
    }).then(() => {
      if (!cancelled) setTagDraft({ common: common ?? [], tags: common ?? [] });
    }).catch(error => {
      if (cancelled) return;
      tagPopover.current?.hidePopover();
      setSavedUrlStatus({ kind: 'error', text: String(error) });
    });
    return () => { cancelled = true; };
  }, [editingTags, selection]);

  function addTag(tag: string) {
    if (!tagDraft || !tag.trim()) return;
    setTagDraft({ ...tagDraft, tags: [...new Set([...tagDraft.tags, tag.trim()])] });
    setNewTag('');
    tagPopover.current?.querySelector('input')?.focus();
  }

  async function saveTagChanges() {
    if (!tagDraft || savingTags || !selectedCount) return;
    const count = selectedCount;
    // Only shared tags are displayed. Apply the edit to each record's own
    // tags so saving a mixed selection cannot erase its other labels.
    const desired = new Set(tagDraft.tags);
    if (newTag.trim()) desired.add(newTag.trim());
    const removed = new Set(tagDraft.common.filter(tag => !desired.has(tag)));
    const added = [...desired].filter(tag => !tagDraft.common.includes(tag));
    const edited = (tags: string[]) => [...new Set([...tags.filter(tag => !removed.has(tag)), ...added])];
    setSavingTags(true);
    try {
      await selectedBatches()(async (batch) => {
        for (const snapshot of batch) {
          const remoteId = snapshot.remote_copies?.[server_id]?.snapshot_id;
          if (remoteId) await syncArchiveBoxSnapshotTags(destination(), remoteId, snapshot.tags, edited(snapshot.tags));
        }
        await updateSnapshots(batch.map(snapshot => snapshot.id), snapshot => ({ ...snapshot, tags: edited(snapshot.tags) }));
      });
      tagPopover.current?.hidePopover();
      setSavedUrlStatus({ kind: 'success', text: t("Updated tags on $1 snapshots", count) });
    } catch (error) {
      setSavedUrlStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSavingTags(false);
    }
  }

  async function deleteSelectedSnapshots() {
    const count = selectedCount;
    if (!count) return;
    if (!confirm(t("Delete $1 snapshots?", count))) return;

    const current = selection;
    setSelection(noSelection);
    let deleted = 0;
    const serverErrors: string[] = [];
    await selectedBatches(current)(async (batch) => {
      await deleteSnapshots(batch.map((snapshot) => snapshot.id));
      deleted += batch.length;
      for (const snapshot of batch) {
        if (!snapshot.remote_copies?.[server_id]?.snapshot_id) continue;
        try {
          await removeFromArchiveBox(destination(), snapshot);
        } catch (error) {
          serverErrors.push(error instanceof Error ? error.message : String(error));
        }
      }
    });

    if (serverErrors.length) {
      setSavedUrlStatus({
        kind: 'warning',
        text: t("Deleted $1 local snapshots. Failed to delete $2 from server: $3", deleted, serverErrors.length, [...new Set(serverErrors)].join('; ')),
      });
      return;
    }
    setSavedUrlStatus({ kind: 'success', text: t("Deleted selected snapshots") });
  }

  async function writeClipboardText(text: string) {
    if (typeof navigator.clipboard?.writeText !== 'function') {
      throw new Error(t("Clipboard writing is not available in this browser."));
    }

    await navigator.clipboard.writeText(text);
  }

  async function copyPersonaCookies(persona: Persona) {
    try {
      const domainCount = Object.keys(persona.cookies).length;
      const cookieCount = Object.values(persona.cookies).reduce((sum, cookies) => sum + cookies.length, 0);
      await writeClipboardText(formatCookiesForExport(persona.cookies));
      setPersonaStatus({
        kind: 'success',
        text: t("$1 domain logins ($2 cookies) copied for $3", domainCount, cookieCount, persona.name),
      });
    } catch (error) {
      setPersonaStatus({
        kind: 'error',
        text: t("Failed to copy cookies: $1", error instanceof Error ? error.message : String(error)),
      });
    }
  }

  async function copyDomainCookies(domain: string, cookies: StoredCookie[]) {
    try {
      await writeClipboardText(formatCookiesForExport({ [domain]: cookies }));
      setCookieStatus({
        kind: 'success',
        text: t("$1 cookies copied for $2", cookies.length, domain),
      });
    } catch (error) {
      setCookieStatus({
        kind: 'error',
        text: t("Failed to copy cookies: $1", error instanceof Error ? error.message : String(error)),
      });
    }
  }

  // A sidebar click updates the active filter before the new rows arrive.
  // Reuse the previous table during that render instead of building every
  // tag chip, status popover and thumbnail twice.
  const snapshotRows = useMemo(() => snapshots.map((snapshot) => {
      const syncStatus = snapshotSyncStatus(snapshot, server_id, syncStatuses[snapshot.id]);
      // Keep the full original link while leaving the scheme out of the visible row.
      const scheme = snapshot.url.match(/^https?:\/\//i)?.[0] ?? '';
      return (
        <tr
          className={highlightedSnapshotId === snapshot.id ? 'snapshot-row--highlighted' : ''}
          data-highlighted-snapshot={highlightedSnapshotId === snapshot.id ? 'true' : undefined}
          key={snapshot.id}
        >
          <td className="saved-url-table__check">
            <input type="checkbox" checked={isSelected(snapshot.id)} onChange={() => toggleSnapshot(snapshot.id)} />
          </td>
          <td className="saved-url-date"><SnapshotDate snapshot={snapshot} /></td>
          <td className="saved-url-main">
            <div className="saved-url-main-layout">
              {(snapshot.screenshot?.path || snapshot.viewport_screenshot?.path) && <SnapshotScreenshotThumb snapshot={snapshot} />}
              <div className="saved-url-title-row">
                <SnapshotArchiveTitleLink snapshot={snapshot} />
                <a className="snapshot-url" href={snapshot.url} title={snapshot.url} target="_blank" rel="noopener noreferrer">
                  <SnapshotFavicon url={snapshot.favIconUrl} />
                  <code dir="ltr"><span hidden>{scheme}</span>{snapshot.url.slice(scheme.length)}</code>
                </a>
              </div>
            </div>
          </td>
          <td className="saved-url-tags">
            <TagList>
              {snapshot.tags.map((tag) => (
                <TagChip key={tag} label={tag} style={tagColors(tag)} onRemove={() => removeSnapshotTag(snapshot, tag)} removeTitle={t("Remove tag $1", tag)} />
              ))}
              {inlineTagEditor?.snapshot_id === snapshot.id ? (
                <TagInputChip
                  value={inlineTagEditor.value}
                  autoFocus
                  placeholder={t("tag")}
                  excludedTags={snapshot.tags}
                  onCommit={(tag) => addInlineTag(snapshot, tag)}
                  onCancel={() => setInlineTagEditor(null)}
                  onBlur={() => {
                    if (!inlineTagEditor.value.trim()) setInlineTagEditor(null);
                  }}
                  onChange={(value) => setInlineTagEditor({ snapshot_id: snapshot.id, value })}
                />
              ) : (
                <TagChip label="+" variant="add" onClick={() => {
                  setInlineTagEditor({ snapshot_id: snapshot.id, value: '' });
                }} title={t("Add tag")} />
              )}
            </TagList>
          </td>
          <td className="saved-url-sync">
            {server?.server && server.server !== localServer && (
              <a className="snapshot-server-link" href={`${server.server.replace(/\/$/, '')}/archive/${snapshot.url}`}
                target="_blank" rel="noopener noreferrer" title={t("ArchiveBox")} aria-label={t("ArchiveBox")}>
                <ExternalLink size={14} aria-hidden="true" />
              </a>
            )}
            <SnapshotSyncStatus snapshot={snapshot} serverId={server_id} serverName={server?.name || ''} urlStatus={syncStatus} />
          </td>
        </tr>
      );
    }), [snapshots, config, selection, syncStatuses, inlineTagEditor, highlightedSnapshotId]);

  const findLabel = domains ? t("Find a domain") : t("Find a tag");
  const sortLabel = domains ? t("Sort domains") : t("Sort tags");
  const sidebarEntries = domains ? domainCounts : tagCounts;
  const counts = <span className="saved-url-count">{t("$1 visible / $2 saved · $3 selected", matchingCount, savedCount, selectedCount)}</span>;
  const selectAllLabel = allMatchingSelected ? t("Deselect all visible URLs") : t("Select all visible URLs");
  const selectAll = (
    <input type="checkbox" aria-label={selectAllLabel} checked={allMatchingSelected} disabled={!matchingCount}
      onChange={event => {
        setSelection(event.currentTarget.checked ? { all: true, query, except: new Set() } : noSelection);
        event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
      }} />
  );
  const sortButton = (key: SavedUrlSortKey) => (
    <button className="sort-header" onClick={() => updateSavedUrlSort(key)}>
      <span>{key === 'date' ? t("Date Added") : t("Title")}</span>
      <b>{savedUrlSortIndicator(key)}</b>
    </button>
  );

  return (
    <main className="app" aria-busy={pendingSaves > 0}>
      {menuStatus && <p role="status" className="status status-idle">{menuStatus}</p>}
      {historySite && tab === 'import' && <p role="status">{t('History review is scoped to $1, initially the last 90 days. Load history and review the URLs before queuing one crawl.', historySite)}</p>}
      <header className="topbar">
        <div className="topbar__brand">
          <img src={extensionUrl('icon/48.png')} alt="" />
          <h1>{t("ArchiveBox")}</h1>
        </div>
        <nav className="tabs" aria-label={t("Options sections")}>
          {optionTabs.map(({ id, label, Icon }) => (
            <button key={id} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined}
              aria-label={label} title={label} onClick={() => setTab(id)}>
              {!mobile && <Icon aria-hidden="true" size={14} />}
              <span>{label}{id === 'profiles' && <small> ({t("Cookies")})</small>}</span>
            </button>
          ))}
        </nav>
      </header>

      {tab === 'urls' && (
        <section className="layout">
          <div className="panel wide">
            <div className="toolbar saved-url-toolbar">
              <div className="search-field">
                {!activeTag && !activeDomain && <Search size={14} aria-hidden="true" />}
                {activeDomain && <TagChip label={activeDomain.replace(/^\*\./, '')} removeTitle={t("Clear domain filter")}
                  onRemove={() => updateSavedUrlFilter(filterText, activeTag, '')} />}
                {activeTag && <TagChip label={activeTag} style={tagColors(activeTag)} removeTitle={t("Clear tag filter")}
                  onRemove={() => updateSavedUrlFilter(filterText, '')} />}
                <input type="search" aria-label={t("Search by URL, title, or tags")} value={filterText} onChange={(event) => updateSavedUrlFilter(event.currentTarget.value)} placeholder={(activeTag || activeDomain) && mobile ? t("Search") : t("Search by URL, title, or tags")} />
              </div>
              {filtersInMenu && (
                <button ref={filterButton} className="filter-button" popoverTarget="saved-url-filters"
                  title={t("Filters")} aria-label={t("Filters")}>
                  <ListFilter size={18} aria-hidden="true" />
                  {!mobile && t("Filters")}
                </button>
              )}
              {!mobile && counts}
              {selectedCount > 0 && <div className="saved-url-actions">
                <button className="icon-button" ref={tagButton} title={t("Tags")} aria-label={t("Tags")} disabled={savingTags}
                  popoverTarget="edit-tags" aria-haspopup="dialog" aria-expanded={editingTags}>
                  <Tags size={16} aria-hidden="true" />
                  <span>{t("Tags")}</span>
                  {!mobile && <ChevronDown size={13} aria-hidden="true" />}
                </button>
                <div className="export-menu">
                  <button
                    className="icon-button"
                    title={t("Export")} aria-label={t("Export")}
                    ref={exportButton} popoverTarget="snapshot-export-menu"
                    aria-expanded={exportMenuOpen}
                    aria-haspopup="menu"
                  >
                    <Download size={16} aria-hidden="true" />
                    <span>{t("Export")}</span>
                    {!mobile && <ChevronDown size={13} aria-hidden="true" />}
                  </button>
                  <div ref={exportMenu} id="snapshot-export-menu" className="library-menu" popover="auto"
                    role="menu" aria-label={t("Export")} onToggle={event => setExportMenuOpen(event.newState === 'open')}>
                    {snapshotExports.map(item => (
                      <button key={item.format} role="menuitem" popoverTarget="snapshot-export-menu" popoverTargetAction="hide"
                        onClick={() => exportSelectedSnapshots(item)}>
                        <item.Icon aria-hidden="true" />{item.format.toUpperCase()}
                      </button>
                    ))}
                    <hr />
                    <button role="menuitem" popoverTarget="snapshot-export-menu" popoverTargetAction="hide" onClick={() => exportSelectedFiles('png')}>
                      <Camera aria-hidden="true" />PNG ({t("Screenshot")})
                    </button>
                    <button role="menuitem" popoverTarget="snapshot-export-menu" popoverTargetAction="hide" onClick={() => exportSelectedFiles('mhtml')}>
                      <FileCode2 aria-hidden="true" />{t("MHTML")}
                    </button>
                    <button role="menuitem" popoverTarget="snapshot-export-menu" popoverTargetAction="hide" onClick={() => exportSelectedFiles('singlefile')}>
                      <FileCode2 aria-hidden="true" />{t("SingleFile HTML")}
                    </button>
                    <button role="menuitem" popoverTarget="snapshot-export-menu" popoverTargetAction="hide" onClick={() => exportSelectedFiles('zip')}>
                      <Archive aria-hidden="true" />{t("ZIP")}
                    </button>
                  </div>
                </div>
                <button className="icon-button" title={t("Sync")} aria-label={t("Sync")} onClick={syncSelected}>
                  <RefreshCw size={16} aria-hidden="true" />
                  <span>{t("Sync")}</span>
                </button>
                <button title={t("Delete")} aria-label={t("Delete")} onClick={deleteSelectedSnapshots} className="icon-button">
                  <Trash2 size={16} aria-hidden="true" />
                  <span>{t("Delete")}</span>
                </button>
              </div>}
            </div>
            {savedUrlStatus.text && (
              <div className={`saved-url-feedback status ${savedUrlStatus.kind}`} role="status">
                {savedUrlStatus.text}
                <button aria-label={t("Close")} onClick={() => setSavedUrlStatus({ kind: 'idle', text: '' })}><X size={16} /></button>
              </div>
            )}
            <form id="edit-tags" className="tag-editor" ref={tagPopover} popover="auto" role="dialog" aria-label={t("Edit Tags")}
              onToggle={event => {
                setEditingTags(event.newState === 'open');
                setTagDraft(null);
                setNewTag('');
              }}
              onSubmit={event => { event.preventDefault(); void saveTagChanges(); }}>
              <header>
                <h2>{t("Edit Tags")}</h2>
                <span>{t("Selected snapshots: $1", selectedCount)}</span>
              </header>
              {tagDraft && <>
                <TagList className="tag-editor-container">
                  {tagDraft.tags.map(tag => (
                    <TagChip key={tag} label={tag} style={tagColors(tag)} removeTitle={t("Remove tag $1", tag)}
                      onRemove={() => setTagDraft({ ...tagDraft, tags: tagDraft.tags.filter(item => item !== tag) })} />
                  ))}
                  <div className="tag-editor-input">
                    <TagInputChip value={newTag} placeholder={t("Add tag")} autoFocus
                      excludedTags={tagDraft.tags} onCommit={addTag} onChange={setNewTag} />
                    <button type="button" disabled={!newTag.trim() || savingTags} onClick={() => addTag(newTag)}>{t("Add")}</button>
                  </div>
                </TagList>
                <footer>
                  <button type="button" popoverTarget="edit-tags" popoverTargetAction="hide">{t("cancel")}</button>
                  <button type="submit" disabled={savingTags}>{t("Save Changes")}</button>
                </footer>
              </>}
            </form>
            <div className="saved-url-table-wrap">
              <table className={hasSavedScreenshots ? 'saved-url-table saved-url-table--with-screenshots' : 'saved-url-table'}>
                {!mobile && <thead>
                  <tr>
                    <th className="saved-url-table__check">{selectAll}</th>
                    <th aria-sort={savedUrlSortKey === 'date' ? (savedUrlSortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                      {sortButton('date')}
                    </th>
                    <th aria-sort={savedUrlSortKey === 'title' ? (savedUrlSortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                      {sortButton('title')}
                    </th>
                    <th>{t("Tags")}</th>
                    <th>{t("Status")}</th>
                  </tr>
                </thead>}
                <tbody>
                  {snapshotRows}
                </tbody>
              </table>
              {hasMoreSnapshots && <button type="button" className="load-more" ref={loadMoreRef} onClick={() => void loadMoreSnapshots()}>{t("Load more")}</button>}
              {snapshots.length === 0 && <EmptyState title={t("No saved URLs match this view")} detail={t("Save a page with the toolbar button or import URLs from browser history/bookmarks.")} />}
            </div>
          </div>
          <aside id="saved-url-filters" className="panel tags-panel" data-mode={domains ? 'domains' : 'tags'} popover={filtersInMenu ? 'auto' : undefined}
            onBeforeToggle={event => {
              const button = filterButton.current;
              if (event.newState === 'open' && button) {
                event.currentTarget.style.top = `${window.scrollY + button.getBoundingClientRect().bottom + 6}px`;
              }
            }}>
            {mobile && <>
              {counts}
              <label>{selectAll}{selectAllLabel}</label>
              <div className="saved-url-sort">{sortButton('date')}{sortButton('title')}</div>
            </>}
            <header className="tags-header">
              {sidebarSearch === null ? <>
                <button type="button" className="sidebar-view" ref={viewButton} popoverTarget="library-view-menu"
                  title={t("Choose sidebar view")} aria-label={t("Choose sidebar view")} aria-haspopup="menu" aria-expanded={viewOpen}>
                  {domains ? <Globe size={15} /> : <Tag size={15} />}
                  <span>{domains ? t("Domains") : t("Tags")}</span><ChevronDown size={13} />
                </button>
                <div className="library-menu" id="library-view-menu" ref={viewMenu} popover="auto" role="menu"
                  aria-label={t("Choose sidebar view")} onToggle={event => setViewOpen(event.newState === 'open')}>
                  {[{ label: t("Tags"), Icon: Tag, value: false }, { label: t("Domains"), Icon: Globe, value: true }].map(({ label, Icon, value }) => (
                    <button key={label} type="button" role="menuitemradio" aria-checked={domains === value}
                      popoverTarget="library-view-menu" popoverTargetAction="hide" onClick={() => updateSidebarView(value)}>
                      <Icon aria-hidden="true" />{label}{domains === value && <Check aria-hidden="true" />}
                    </button>
                  ))}
                </div>
              </> : (
                <input type="search" aria-label={findLabel} placeholder={findLabel + '…'} autoFocus
                  value={sidebarSearch} onChange={event => { setSidebarSearch(event.currentTarget.value); setSidebarLimit(savedUrlPageSize); }}
                  onKeyDown={event => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      setSidebarSearch(null);
                      setSidebarLimit(savedUrlPageSize);
                    }
                  }} />
              )}
              <button type="button" className="icon-button" title={sidebarSearch === null ? findLabel : t("Close")}
                aria-label={sidebarSearch === null ? findLabel : t("Close")} aria-expanded={sidebarSearch !== null}
                onClick={() => { setSidebarSearch(sidebarSearch === null ? '' : null); setSidebarLimit(savedUrlPageSize); }}>
                {sidebarSearch === null ? <Search size={16} /> : <X size={16} />}
              </button>
              <button type="button" className="icon-button" ref={sidebarSortButton} title={sortLabel} aria-label={sortLabel}
                aria-haspopup="menu" aria-expanded={sidebarSortOpen} popoverTarget="library-sort-menu">
                <ArrowDownWideNarrow size={17} />
              </button>
              <div className="library-menu" id="library-sort-menu" ref={sidebarSortMenu} popover="auto" role="menu"
                aria-label={sortLabel} onToggle={event => setSidebarSortOpen(event.newState === 'open')}>
                {sidebarSortOptions.map(({ key, label }) => (
                  <button type="button" key={key} role="menuitemradio" aria-checked={key === sidebarSort}
                    popoverTarget="library-sort-menu" popoverTargetAction="hide" onClick={() => updateSidebarSort(key)}>
                    {t(label)}{key === sidebarSort && <Check aria-hidden="true" />}
                  </button>
                ))}
              </div>
            </header>
            {sidebarSearch && !sidebarEntries.length && <p>{domains ? t("No matching domains.") : t("No matching tags.")}</p>}
            {domains ? domainCounts.slice(0, sidebarLimit).map(row => (
              <DomainRow key={row.name} row={row} sort={sidebarSort} revision={sidebarRevision}
                icons={siteIcons} active={activeDomain} onSelect={(domain, count) =>
                  selectSidebarFilter(activeTag, activeDomain === domain ? '' : domain, count)} />
            )) : tagCounts.slice(0, sidebarLimit).map(([tag, count]) => (
              <button
                key={tag}
                className={activeTag === tag ? 'active' : ''} aria-pressed={activeTag === tag}
                onClick={() => selectSidebarFilter(activeTag === tag ? '' : tag, activeDomain, count)}
              >
                <Tag size={14} aria-hidden="true" style={tagColors(tag)} />
                <span>{tag}</span>
                <b>{count}</b>
              </button>
            ))}
            {sidebarEntries.length > sidebarLimit && (
              <button type="button" className="load-more" onClick={() => setSidebarLimit(limit => limit + savedUrlPageSize)}>{t("Load more")}</button>
            )}
          </aside>
        </section>
      )}

      {tab === 'config' && (
        <section className="config-grid">
          <header className="config-heading">
            <div><h1>{t('Configuration')}</h1><p>{t('Choose what to capture, where to send it, and how long to keep it.')}</p></div>
            <span className="config-autosave"><CheckCircle2 size={14} aria-hidden="true" />{t('Changes save automatically')}</span>
          </header>
          <section className="panel config-card" aria-labelledby="connection-heading">
            <div className="config-card-heading"><span className="config-section-icon"><Server size={20} aria-hidden="true" /></span><div><h2 id="connection-heading">{t('Server connection')}</h2><p>{t('Your destination for archived pages and captures.')}</p></div></div>
          {import.meta.env.BROWSER === 'safari' && (
            <p className="help-text">{t('The extension uses the ArchiveBox app server registry until you save a connection here. Cookie sync permissions are configured separately for each server.')}</p>
          )}
          <ServerDiscovery saved={config.servers} active={archiveboxServerBaseUrl} disabled={savingServer}
            connected={Boolean(archiveboxServerBaseUrl) && (serverStatus.kind === 'success' || apiStatus.kind === 'success')}
            select={address => saveServer({ server: address })} />
          {archiveboxServerBaseUrl === localServer && <a href="options.html?setup#Local" target="_blank" rel="noreferrer">{t('Open local server')}</a>}
          <Field label={t("ArchiveBox Server URL")}>
            <input dir="ltr" aria-label={t("ArchiveBox Server URL")} disabled={savingServer} value={serverDraft ?? server?.server ?? ''} onChange={(event) => setServerDraft(event.currentTarget.value)} onBlur={async () => { if (serverDraft !== null) { await saveServer({ server: serverDraft }); setServerDraft(null); } }} placeholder={t("http://localhost:5797 or https://archivebox.example.com")} />
            {archiveboxServerBaseUrl !== localServer && <button disabled={!archiveboxServerUrlIsValid} onClick={() => window.open(`${archiveboxServerBaseUrl}/admin`, '_blank')}>{t("Admin")}</button>}
            {archiveboxServerBaseUrl !== localServer && <button disabled={!archiveboxServerUrlIsValid} onClick={() => window.open(`${archiveboxServerBaseUrl}/admin/login/`, '_blank')}>{t("Login")}</button>}
            <button disabled={!archiveboxServerUrlIsValid} onClick={testServer}>{t("Test")}</button>
            <StatusBadge status={serverStatus} />
          </Field>
          <p className="help-text">
            {t("The base URL of your self-hosted ArchiveBox server. Local HTTP servers such as")} <code dir="ltr">http://localhost:5797</code> {t("are supported, as are HTTPS deployments.")}
          </p>
          <Field label={t("API Key")}>
            <input dir="ltr" aria-label={t("API Key")} type="password" disabled={savingServer || !server} value={tokenDraft ?? server?.token ?? ''} onChange={(event) => setTokenDraft(event.currentTarget.value)} onBlur={async () => { if (tokenDraft !== null) { await saveServer({ token: tokenDraft.trim() }); setTokenDraft(null); } }} placeholder="... abcexamplekey1234 ..." />
            {archiveboxServerBaseUrl !== localServer && <button disabled={!archiveboxServerUrlIsValid} onClick={() => window.open(`${archiveboxServerBaseUrl}/admin/api/apitoken/add/`, '_blank')}>{t("Generate")}</button>}
            <button disabled={!archiveboxServerUrlIsValid} onClick={testApiKeyValue}>{t("Test")}</button>
            <StatusBadge status={apiStatus} />
          </Field>
          {(['logged-in', 'anonymous'] as const).map(kind => {
            const anonymous = kind === 'anonymous';
            const localId = anonymous ? (server?.policy.anonymous_persona === undefined ? anonymousPersonaId : server.policy.anonymous_local_persona_id) : server?.policy.local_persona_id;
            const selected = personas.find(item => item.id === localId)?.name || (anonymous ? server?.policy.anonymous_persona : server?.persona) || 'Default';
            const label = anonymous ? t('Default anonymous persona') : t('Default logged-in persona');
            return <Field key={kind} label={label}>
            <select aria-label={label} value={selected} disabled={!server?.token}
              onChange={(event) => { const name = event.currentTarget.value; const id = personas.find(item => item.name === name)?.id;
                void saveServer(anonymous ? { policy: { anonymous_persona: name, anonymous_local_persona_id: id } }
                  : { persona: name === 'Default' ? null : name, policy: { local_persona_id: id } }); }}>
              {[...new Set(['Default', selected, ...personas.map(item => item.name), ...server_personas.map((item) => item.name)])].map((name) => (
                <option key={name} value={name}>{name === 'Default' ? t('Default') : name}</option>
              ))}
            </select>
          </Field>; })}
          {persona_error && <p className="status error">{persona_error}</p>}
          <p className="help-text">{t('Pages without site cookies or browser storage use the anonymous default. Other pages use the logged-in default. Override either in the popup. Profile sync is optional; anonymous profiles can include selected account cookies.')}</p>
          <div className="doc-links">
            <a href="https://github.com/ArchiveBox/archivebox-browser-extension#setup" target="_blank" rel="noopener noreferrer">{t("Extension setup guide")}</a>
            <a href="https://github.com/ArchiveBox/ArchiveBox/wiki/Configuration#public_index--public_snapshots--public_add_view" target="_blank" rel="noopener noreferrer">{t("ArchiveBox server config")}</a>
            <a href="https://demo.archivebox.io/api/v1/docs" target="_blank" rel="noopener noreferrer">{t("REST API docs")}</a>
          </div>
          </section>
          <section className="panel config-card" aria-labelledby="outputs-heading">
            <div className="config-card-heading"><span className="config-section-icon"><HardDrive size={20} aria-hidden="true" /></span><div><h2 id="outputs-heading">{t('Capture & storage')}</h2><p>{t('Keep a copy in this browser, send it to your ArchiveBox server, or do both.')}</p></div></div>
            <div className="capture-grid">
              <div className="capture-grid-head" aria-hidden="true"><span>{t('Output type')}</span><span><HardDrive size={13} />{t('Save locally')}</span><span><Upload size={13} />{t('Upload')}</span><span><Clock3 size={13} />{t('Keep locally')}</span></div>
              <div className="capture-output capture-output--metadata">
                <div className="capture-output-name"><span className="capture-output-icon capture-output-icon--metadata"><Database size={21} aria-hidden="true" /></span><div><h3>{t('Page details')}</h3><p>{t('URL, title, tags & upload history')}</p></div></div>
                <label className="capture-choice"><span>{t('Save locally')}</span><input className="config-switch" type="checkbox" aria-label={t('Save snapshot metadata locally')} checked={config.save_snapshots_locally} onChange={event => saveConfig({ save_snapshots_locally: event.currentTarget.checked })} /></label>
                <label className="capture-choice"><span>{t('Upload')}</span><input className="config-switch" type="checkbox" aria-label={t('Upload snapshot metadata to server')} checked={Boolean(server?.policy.upload_metadata_to_server)} onChange={event => saveServer({ policy: event.currentTarget.checked ? { upload_metadata_to_server: true }
                  // Captures upload into the server's snapshot, so they stop with it.
                  : { upload_metadata_to_server: false, upload_viewport_screenshots_to_server: false, upload_screenshots_to_server: false, upload_mhtml_to_server: false, upload_singlefile_to_server: false } })} /></label>
                <label className="capture-retention"><span>{t('Keep locally')}</span><select aria-label={t('Snapshot metadata retention')} disabled={!config.save_snapshots_locally} value={config.save_snapshots_locally ? config.local_retention_ms : 'uploaded'} onChange={event => saveConfig({ local_retention_ms: event.currentTarget.value === 'never' ? 'never' : Number(event.currentTarget.value) as ConfigState['local_retention_ms'] })}>
                  {!config.save_snapshots_locally && <option value="uploaded">{t('Until uploaded')}</option>}
                  <option value="60000">{t('1 minute')}</option><option value="86400000">{t('1 day')}</option><option value="2592000000">{t('30 days')}</option><option value="7776000000">{t('90 days')}</option><option value="never">{t('Keep forever')}</option>
                </select></label>
              </div>
              {([
                { kind: 'viewport_screenshot', icon: Camera, title: t('Screenshot'), detail: t('The visible part of the page · PNG'), local: 'save_viewport_screenshots_locally', upload: 'upload_viewport_screenshots_to_server', localLabel: t('Save viewport screenshots locally'), uploadLabel: t('Upload viewport screenshots to server'), retentionLabel: t('Viewport screenshot retention') },
                { kind: 'screenshot', icon: ScanLine, title: t('Full-page screenshot'), detail: t('The entire page, top to bottom · PNG'), local: 'save_screenshots_locally', upload: 'upload_screenshots_to_server', localLabel: t('Save full-page screenshots locally'), uploadLabel: t('Upload full-page screenshots to server'), retentionLabel: t('Full-page screenshot retention') },
                { kind: 'mhtml', icon: FileCode2, title: t('Web page'), detail: t('A copy you can open offline · MHTML'), local: 'save_mhtml_locally', upload: 'upload_mhtml_to_server', localLabel: t('Save MHTML snapshots locally'), uploadLabel: t('Upload MHTML snapshots to server'), retentionLabel: t('MHTML retention') },
                { kind: 'singlefile', icon: FileCode2, title: t('SingleFile HTML'), detail: t('Approve ArchiveBox in SingleFile on the first capture.'), local: 'save_singlefile_locally', upload: 'upload_singlefile_to_server', localLabel: t('Save SingleFile HTML snapshots locally'), uploadLabel: t('Upload SingleFile HTML snapshots to server'), retentionLabel: t('SingleFile retention') },
              ] as const).map(output => {
                if (output.kind === 'singlefile' && !singleFileCompanion) return null;
                const available = output.kind !== 'mhtml' || supportsMhtmlCapture;
                return <div className="capture-output" key={output.kind}>
                  <div className="capture-output-name"><span className={`capture-output-icon capture-output-icon--${output.kind}`}><output.icon size={21} aria-hidden="true" /></span><div><h3>{output.title}</h3><p>{available ? output.detail : mhtmlUnsupportedMessage()}{output.kind === 'singlefile' && singleFileCompanion && <> <a href={singleFileCompanion.url} target="_blank" rel="noreferrer">{t('Install SingleFile')}</a></>}</p></div></div>
                  <label className="capture-choice"><span>{t('Save locally')}</span><input className="config-switch" type="checkbox" aria-label={output.localLabel} disabled={!available} checked={available && config[output.local]} onChange={event => updateLocalCaptureSetting(output.local, event.currentTarget.checked)} /></label>
                  <label className="capture-choice"><span>{t('Upload')}</span><input className="config-switch" type="checkbox" aria-label={output.uploadLabel} disabled={!available} checked={available && Boolean(server?.policy[output.upload])} onChange={event => saveServer({ policy: { [output.upload]: event.currentTarget.checked, ...(event.currentTarget.checked ? { upload_metadata_to_server: true } : {}) } })} /></label>
                  <label className="capture-retention"><span>{t('Keep locally')}</span><select aria-label={output.retentionLabel} disabled={!available} value={config.capture_retention_ms[output.kind] ?? 'snapshot'} onChange={event => {
                    const value = event.currentTarget.value;
                    void saveConfig({ capture_retention_ms: { [output.kind]: value === 'snapshot' ? null : value === 'never' ? 'never' : Number(value) as ConfigState['local_retention_ms'] } });
                  }}>
                    <option value="snapshot">{t('Same as page details')}</option>
                    {retentionDurations.filter(value => config.local_retention_ms === 'never' || (value !== 'never' && value <= config.local_retention_ms)).map(value => <option key={value} value={value}>{t(value === 'never' ? 'Keep forever' : value === 60000 ? '1 minute' : value === 86400000 ? '1 day' : value === 2592000000 ? '30 days' : '90 days')}</option>)}
                  </select></label>
                </div>;
              })}
            </div>
            <StatusBadge status={localCaptureStatus} />
            <details className="config-cleanup-help"><summary><ShieldCheck size={15} aria-hidden="true" />{t('Safe cleanup: server copies are always kept')}</summary><p>{t('The countdown starts after upload. Before removing a local copy, ArchiveBox checks that the server still has it.')}</p></details>
          </section>
          <section className="panel config-card" aria-labelledby="automatic-heading">
            <div className="config-card-heading"><span className="config-section-icon"><Zap size={20} aria-hidden="true" /></span><div><h2 id="automatic-heading">{t('Automatic Archiving')}</h2></div><label className="config-auto-toggle"><input className="config-switch" type="checkbox" aria-label={t('Enable automatic archiving')} checked={config.enable_auto_archive} onChange={event => updateAutoArchive(event.currentTarget.checked)} /><span>{config.enable_auto_archive ? t('On') : t('Off')}</span></label></div>
            {(['match_urls', 'exclude_urls'] as const).map(name => (
              <UrlRules key={name} name={name} value={config[name]}
                selected={name === 'match_urls' ? config.match_url_presets : config.exclude_url_presets}
                onChange={patch => {
                  setTestStatus({ kind: 'idle', text: '' });
                  void saveConfig(patch);
                }} />
            ))}
          <Field label={t("Test URL")}>
            <input
              aria-label={t("Test URL")}
              value={testUrl}
              onChange={event => { setTestUrl(event.currentTarget.value); setTestStatus({ kind: 'idle', text: '' }); }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  testUrlPatterns();
                }
              }}
              dir="ltr" placeholder="https://news.ycombinator.com/news"
            />
            <button onClick={testUrlPatterns}>{t("Submit Test")}</button>
            <StatusBadge status={testStatus} />
          </Field>
          </section>
          <section className="panel config-card" aria-labelledby="preferences-heading">
            <div className="config-card-heading"><span className="config-section-icon"><Settings2 size={20} aria-hidden="true" /></span><div><h2 id="preferences-heading">{t('Extension preferences')}</h2><p>{t('Language and browser access.')}</p></div></div>
            <div className="config-preferences">
          <Field label={t("Language")}>
            <select aria-label={t("Language")} value={config.ui_language} onChange={(event) => saveConfig({ ui_language: event.currentTarget.value as ConfigState['ui_language'] })}>
              <option value="auto">{t("Browser default ($1)", browserLanguage)}</option>
              {Object.entries(uiLanguages).map(([code, name]) => (
                <option key={code} value={code} lang={code.replace('_', '-')}>{name}</option>
              ))}
            </select>
          </Field>
              <div className="field"><span>{t('Browser permissions')}</span><div><button disabled={requestingPermissions} onClick={requestAllPermissions}><ShieldCheck size={15} aria-hidden="true" />{t('Request all permissions')}</button><StatusBadge status={permissionsStatus} /></div></div>
            </div>
          </section>
        </section>
      )}

      {tab === 'profiles' && (
        <section className="panel cookies-panel">
          <div className="cookies-heading">
            <div className="cookies-heading-title"><Cookie size={19} aria-hidden="true" /><h2>{t('Cookies & profiles')}</h2></div>
            <button onClick={createPersona}><Plus size={15} aria-hidden="true" />{t('New Profile')}</button>
          </div>
          {cookieSourceUrl && <div className="toolbar cookie-source">
            <p>{t('Choose a Persona below, then copy cookies for this source site: $1', menuParams.get('site') || cookieSourceUrl)}</p>
            <button disabled={!viewedPersona || copyingSiteCookies} onClick={copyMenuSiteCookies}>
              {t("Save this site's cookies to $1 (local only)", viewedPersona?.name || t('selected Persona'))}
            </button>
            <StatusBadge status={cookieStatus} />
          </div>}
          <div className="persona-tabs" role="tablist" aria-label={t('Archiving profiles')}>
            {personas.map((persona, index) => <button key={persona.id} id={`persona-tab-${persona.id}`} role="tab" aria-label={persona.name} title={persona.name}
              aria-selected={viewedPersona?.id === persona.id} aria-controls="persona-panel" tabIndex={viewedPersona?.id === persona.id ? 0 : -1}
              onClick={() => { setViewedPersonaId(persona.id); setPersonaStatus({ kind: 'idle', text: '' }); }}
              onKeyDown={event => {
                let next = index;
                if (event.key === 'ArrowRight') next = (index + 1) % personas.length;
                else if (event.key === 'ArrowLeft') next = (index - 1 + personas.length) % personas.length;
                else if (event.key === 'Home') next = 0;
                else if (event.key === 'End') next = personas.length - 1;
                else return;
                event.preventDefault(); setViewedPersonaId(personas[next]!.id);
                document.getElementById(`persona-tab-${personas[next]!.id}`)?.focus();
              }}>
              <UserRoundCog size={15} aria-hidden="true" /><span>{persona.name}</span>
              {persona.id === active_persona && <span className="persona-active-dot" title={t('Used for archiving')} />}
              <small aria-hidden="true">{groupCookieSites(persona.cookies || {}).length}</small>
            </button>)}
          </div>
          {viewedPersona && (() => {
            const persona = viewedPersona;
            const syncState = cookieSyncStates[`${server_id}:${persona.id}`];
            const sameServer = syncState?.server_origin === archiveboxServerBaseUrl;
            const autoSync = !!syncState && sameServer && syncState.enabled !== false;
            const syncing = syncingPersonas.has(persona.id);
            const cookieCount = savedCookieSites.reduce((sum, site) => sum + site.cookieCount, 0);
            return <article className={`persona${persona.id === active_persona ? ' active' : ''}`} key={persona.id} id="persona-panel" role="tabpanel" aria-labelledby={`persona-tab-${persona.id}`}>
              <div className="persona-overview">
                <div className="persona-identity"><input aria-label={t('Profile name')} value={persona.name} onChange={event => savePersona(persona, { name: event.currentTarget.value })} />
                  <span>{t('$1 sites', savedCookieSites.length)}<span aria-hidden="true"> · </span>{t('$1 cookies', cookieCount)}</span></div>
                <div className="persona-actions">
                  {persona.id === active_persona ? <span className="persona-current"><CheckCircle2 size={14} aria-hidden="true" />{t('Used for archiving')}</span>
                    : <button onClick={() => chooseActivePersona(persona)}>{t('Use for archiving')}</button>}
                  <button className="cookie-icon-button" title={t('Export cookies.txt')} aria-label={t('Export cookies.txt')} onClick={() => copyPersonaCookies(persona)}><Download size={16} aria-hidden="true" /></button>
                  <button className="cookie-icon-button" title={t('Delete profile')} aria-label={t('Delete profile')} onClick={() => deletePersona(persona.id)}><Trash2 size={15} aria-hidden="true" /></button>
                </div>
              </div>
              <div className="persona-sync-bar">
                <label className="toggle"><input type="checkbox" checked={autoSync || syncing} disabled={!server?.token || syncing}
                  onChange={event => togglePersonaSync(persona, event.currentTarget.checked)} />{t('Auto-sync')}</label>
                <span className="persona-sync-destination" title={server?.server || t('Connect a server in Configuration')}>{server?.name || t('No server connected')}</span>
                <span className="persona-sync-time" role="status"><Clock3 size={13} aria-hidden="true" />{sameServer && syncState?.last_synced_at
                    ? <span>{t('Last synced')} <time dateTime={syncState.last_synced_at} title={new Date(syncState.last_synced_at).toLocaleString(document.documentElement.lang)}>{new Date(syncState.last_synced_at).toLocaleTimeString(document.documentElement.lang)}</time></span>
                    : t('Never synced')}</span>
                {archiveboxServerBaseUrl !== localServer && persona.remote_personas?.[server_id]?.url && <a className="persona-sync-link persona-sync-link--synced" href={persona.remote_personas[server_id]!.url} target="_blank" rel="noopener noreferrer" title={t('Open ArchiveBox persona')} aria-label={t('Open ArchiveBox persona')}><ExternalLink size={14} aria-hidden="true" /></a>}
                <button aria-label={t('Sync now')} disabled={!server?.token || syncing} onClick={() => syncPersona(persona)}><RefreshCw size={14} className={syncing || (autoSync && syncState?.pending) ? 'is-spinning' : ''} aria-hidden="true" />{syncing ? t('Syncing…') : t('Sync now')}</button>
              </div>
              {syncState && !sameServer && <p role="status" className="status warning">{t('Cookie sync paused: sync this profile to the new server manually.')}</p>}
              {autoSync && syncState?.error && <p role="status" className="status error">{t('Cookie sync failed; retrying automatically: $1', syncState.error)}</p>}
              <div className="persona-details-row">
                <details className="persona-settings"><summary><Settings2 size={13} aria-hidden="true" />{t('Browser settings')}<span>{[persona.settings.language, persona.settings.timezone].filter(Boolean).join(' · ')}</span></summary>
                  <div className="settings-grid">
                    {([
                      ['userAgent', t('User Agent')], ['platform', t('Platform')], ['geography', t('Geography')],
                      ['timezone', t('Timezone')], ['language', t('Language')], ['operatingSystem', t('Operating System')],
                      ['viewport', t('Viewport Size')], ['viewportScale', t('CSS Pixel Scale')], ['colorScheme', t('Color Scheme')],
                    ] satisfies Array<[EditablePersonaSettingKey, string]>).map(([key, label]) => <label key={key}><span>{label}</span>
                      {key === 'colorScheme' ? <select value={persona.settings[key] || ''} onChange={event => updatePersonaSetting(persona, key, event.currentTarget.value)}>
                        <option value="">{t('Not set')}</option><option value="light">{t('Light')}</option><option value="dark">{t('Dark')}</option>
                      </select> : <input value={persona.settings[key] || ''} onChange={event => updatePersonaSetting(persona, key, event.currentTarget.value)} />}
                    </label>)}
                  </div>
                  <button onClick={() => detectPersonaSettings(persona)}><RefreshCw size={13} aria-hidden="true" />{t('Detect Settings')}</button>
                </details>
              </div>
            </article>;
          })()}
          <StatusBadge status={personaStatus} />
          <div className="cookie-library-heading"><span>{t('Select sites to add · Expand for individual domains')}</span>
            <button disabled={cookiesLoading} onClick={() => loadCookies()}><RefreshCw size={13} className={cookiesLoading ? 'is-spinning' : ''} aria-hidden="true" />{cookiesLoading ? t('Loading…') : cookiesLoaded ? t('Refresh cookies') : t('Load Browser Cookies')}</button>
          </div>
          <StatusBadge status={cookieStatus} />
          <CookieSitePicker initialSite={initialSite} cookies={{ ...viewedPersona?.cookies, ...cookiesByDomain }} selected={selectedCookieDomains} setSelected={setSelectedCookieDomains} setSelectedSites={setSelectedCookieSites} cachedIcons={siteIcons}
            syncingDomains={syncingCookieDomains} savedDomains={new Set(Object.keys(viewedPersona?.cookies || {}))} loaded={cookiesLoaded} onCopy={copyDomainCookies} onRemove={domains => viewedPersona && removePersonaDomains(viewedPersona, domains)} />
          {selectedCookieDomains.size > 0 && <div className="cookie-selection-bar">
            <span><Cookie size={16} aria-hidden="true" /><strong>{selectedCookieDomains.size === 1 ? t('1 domain selected') : t('$1 domains selected', selectedCookieDomains.size)}</strong></span>
            <button className="cookie-add-button" disabled={!viewedPersona || selectedCookieDomains.size === 0 || syncingPersonas.has(viewedPersona.id)} onClick={() => viewedPersona && importSelectedCookies(viewedPersona.id)}>
              <Plus size={16} aria-hidden="true" />{t('Add to $1', viewedPersona?.name || t('profile'))}
            </button>
          </div>}
        </section>
      )}

      {tab === 'import' && (
        <section className="panel">
          <SectionHeader title={t("Bulk Import URLs")} detail={historySite
            ? t('Queue selected history URLs on $1 as one crawl tagged $2.', server?.server || t('your configured ArchiveBox server'), historyTag)
            : t("Import URLs from browser history or bookmarks into the saved URL list.")} />
          {!historySite && <details open={!supportsDirectBrowserImport}>
            <summary>{t('Import a Safari export')}</summary>
            <p>{t('Safari requires a file export to import existing bookmarks, Reading List, or history. On Mac, choose File → Export Browsing Data to File. On iPhone or iPad, open Settings → Apps → Safari → Export. Select Bookmarks, Reading List, and History as available.')}</p>
            <p>{t('Choose the data and history dates below, then select the exported ZIP, bookmark HTML, or history JSON files. Files are read locally; only URLs you select are imported. Passwords and payment cards are ignored.')}</p>
            <div className="toolbar">
              <label>{t('Safari data to import')}
                <select value={safariImportSource} disabled={importLoading} onChange={event => setSafariImportSource(event.currentTarget.value as SafariImportSource)}>
                  <option value="all">{t('Bookmarks, Reading List, and History')}</option>
                  <option value="bookmarks">{t('Bookmarks')}</option>
                  <option value="readingList">{t('Reading List')}</option>
                  <option value="history">{t('History')}</option>
                </select>
              </label>
              <label>{t('Import Safari Export')}
                <input type="file" accept=".zip,.html,.htm,.json" multiple disabled={importLoading} onChange={event => {
                  const files = Array.from(event.currentTarget.files || []);
                  event.currentTarget.value = '';
                  void loadSafariFiles(files);
                }} />
              </label>
            </div>
          </details>}
          <div className="toolbar">
            {supportsDirectBrowserImport && <>
              <button disabled={importLoading || historySubmissionStarted} onClick={loadHistory}>{t("Load Browser History")}</button>
              {!historySite && <button disabled={importLoading} onClick={loadBookmarks}>{t("Load Browser Bookmarks")}</button>}
            </>}
            <input type="date" aria-label={t('History start date')} disabled={importLoading} value={importStartDate} onChange={(event) => setImportStartDate(event.currentTarget.value)} />
            <input type="date" aria-label={t('History end date')} disabled={importLoading} value={importEndDate} onChange={(event) => setImportEndDate(event.currentTarget.value)} />
            <label className="search-field">
              <Search size={14} aria-hidden="true" />
              <input value={importFilter} onChange={(event) => setImportFilter(event.currentTarget.value)} placeholder={t("Filter URLs and titles")} />
            </label>
            <label className="toggle"><input type="checkbox" checked={showNewOnly} onChange={(event) => setShowNewOnly(event.currentTarget.checked)} /> {t("Show new only")}</label>
            <input value={importTags} onChange={(event) => setImportTags(event.currentTarget.value)} placeholder={t("tags,comma,separated")} />
            <button disabled={importLoading || historySubmissionStarted || !importItems.some(item => item.selected)} onClick={importSelectedUrls}>
              {historySite ? t('Queue One Crawl ($1)', importItems.filter(item => item.selected).length) : t("Import Selected ($1)", visibleSelectedImportCount)}
            </button>
            <StatusBadge status={importStatus} />
            {historyCrawl && <a href={historyCrawl.url} target="_blank" rel="noreferrer">{t('Open Crawl $1', historyCrawl.id)}</a>}
          </div>
          <table className="data-table">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label={t("Select all visible import URLs")}
                    checked={filteredImportItems.length > 0 && filteredImportItems.filter((item) => item.isNew).every((item) => item.selected)}
                    onChange={(event) => setAllVisibleImportItems(event.currentTarget.checked)}
                  />
                </th>
                <th>{t("URL")}</th>
                <th>{t("Title")}</th>
                <th>{t("Timestamp")}</th>
              </tr>
            </thead>
            <tbody>
              {filteredImportItems.map((item) => (
                <tr className={item.isNew ? '' : 'muted'} key={item.id}>
                  <td><input type="checkbox" checked={item.selected} disabled={!item.isNew} onChange={() => setImportItems((current) => current.map((candidate) => candidate.id === item.id ? { ...candidate, selected: !candidate.selected } : candidate))} /></td>
                  <td data-label={t("URL")}><code dir="ltr">{item.url}</code></td>
                  <td data-label={t("Title")}>{item.title}</td>
                  <td data-label={t("Timestamp")}>{snapshotDate(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {importItems.length === 0 && <EmptyState title={t("No import source loaded")} detail={supportsDirectBrowserImport ? t("Choose browser history or bookmarks to review URLs before importing.") : t('Choose a Safari export file to review URLs before importing.')} />}
        </section>
      )}

      <footer className="footer-links">
        <a href="https://github.com/ArchiveBox/archivebox-browser-extension" target="_blank" rel="noopener noreferrer">{t("Extension documentation")}</a>
        <a href="https://github.com/ArchiveBox/ArchiveBox/wiki" target="_blank" rel="noopener noreferrer">{t("ArchiveBox documentation")}</a>
        <a href={extensionDetails[import.meta.env.BROWSER]} target="_blank" rel="noopener noreferrer">{t("Extension details")}</a>
        <a href="https://github.com/ArchiveBox/archivebox-browser-extension/issues" target="_blank" rel="noopener noreferrer">{t("Report an issue")}</a>
        <a href="https://zulip.archivebox.io" target="_blank" rel="noopener noreferrer">{t("Support forum")}</a>
      </footer>
    </main>
  );
}

function DomainFavicon({ name, icon }: { name: string; icon?: string }) {
  const [failed, setFailed] = useState<string[]>([]);
  // Imported bookmarks often have no icon. Ask only the public site
  // itself, without a referrer, and never send the library to a third party.
  const fallback = !name.includes(':') && isPublicSite(name) ? 'https://' + name + '/favicon.ico' : '';
  const src = [icon, fallback].find(url => url && !failed.includes(url));
  return src ? <img src={src} width="14" height="14" alt="" loading="lazy" referrerPolicy="no-referrer"
    onError={() => setFailed(current => [...current, src])} /> : <Globe size={14} aria-hidden="true" />;
}

function DomainRow({ row, sort, revision, icons, active, onSelect }: {
  row: DomainCount; sort: SidebarSort; revision: number; icons: Record<string, string>; active: string; onSelect: (scope: string, count: number) => void;
}) {
  const [expanded, setExpanded] = useState(() => !active.startsWith('*.') && active.endsWith('.' + row.name));
  const [limit, setLimit] = useState(savedUrlPageSize);
  const [hosts, setHosts] = useState<DomainCount[]>([]);
  useEffect(() => {
    if (!expanded || !row.children) return;
    let cancelled = false;
    void snapshotDomainCounts(limit + 1, sort, '', row.name).then(rows => { if (!cancelled) setHosts(rows); });
    return () => { cancelled = true; };
  }, [expanded, row.name, row.children, sort, limit, revision]);

  const icon = row.icon || icons[row.name];
  const scope = '*.' + row.name;
  const toggle = expanded ? t("Hide domains for $1", row.name) : t("Show domains for $1", row.name);
  return <>
    <div className="domain-row">
      {row.children ? <button type="button" aria-expanded={expanded} title={toggle} aria-label={toggle}
        onClick={() => setExpanded(!expanded)}>{expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button> : null}
      <button type="button" className={active === scope ? 'active' : ''} aria-pressed={active === scope}
        title={row.name} onClick={() => onSelect(scope, row.count)}>
        <DomainFavicon name={row.name} icon={icon} />
        <span dir="ltr">{row.name}</span><b>{row.count}</b>
      </button>
    </div>
    {expanded && !!row.children && <>
      {hosts.slice(0, limit).map(host => (
        <button type="button" key={host.name} className={'domain-host' + (active === host.name ? ' active' : '')}
          aria-pressed={active === host.name} title={host.name} onClick={() => onSelect(host.name, host.count)}>
          <DomainFavicon name={host.name} icon={host.icon || icons[host.name] || icon} />
          <span dir="ltr"><strong>{host.name.slice(0, -row.name.length)}</strong>{row.name}</span><b>{host.count}</b>
        </button>
      ))}
      {hosts.length > limit && <button type="button" className="load-more"
        onClick={() => setLimit(value => value + savedUrlPageSize)}>{t("Load more")}</button>}
    </>}
  </>;
}

function SectionHeader({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="section-header">
      <h2>{title}</h2>
      <p>{detail}</p>
    </div>
  );
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="empty-state">
      <strong>{title}</strong>
      <span>{detail}</span>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="field">
      <span>{label}</span>
      <div>{children}</div>
    </div>
  );
}

function StatusBadge({ status }: { status: Status }) {
  if (!status.text) return null;
  return <span className={`status ${status.kind}`}>{status.text}</span>;
}
