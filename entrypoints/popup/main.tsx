import { confirmManualArchive } from '@/src/lib/manualArchive';
import { localServer } from '@/src/lib/localServer';
import { defaultServers, requireServer, serverLabel } from '@/src/lib/server_registry';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { Sparkles, LoaderCircle, Check, X, Trash2, Eye, Settings, ExternalLink } from 'lucide-react';
import { TagChip, TagInputChip, TagList } from '@/src/components/Tags';
import { archiveBoxDomainCrawlUrl, archiveBoxServerUrlMatches, findSubmittedSnapshot, getServerPersonas, type ServerPersona, hasServerHostPermission, removeFromArchiveBox, requestServerHostPermission } from '@/src/lib/archivebox';
import { archiveableTabPage } from '@/src/lib/archiveboxUrlExclusions';
import { ensureArtifactSnapshotId, uploadSnapshotCaptureArtifactsToArchiveBox } from '@/src/lib/archiveboxArtifacts';
import { mhtmlUnsupportedMessage, singleFileCompanion, supportsMhtmlCapture } from '@/src/lib/browserCapabilities';
import { setUiLanguage, t } from '@/src/lib/i18n';
import { addSnapshots, assertLocalCaptureStorageAvailable, deleteSnapshotFiles, deleteSnapshots, ensureSnapshot, getSnapshot, onSnapshotsChanged, putSnapshots, snapshotTags, updateSnapshot } from '@/src/lib/models';
import { createSnapshot } from '@/src/lib/snapshots';
import { getConfig, getPersonas } from '@/src/lib/storage';
import { resolvePersona } from '@/src/lib/personaSelection';
import { cookieSiteDomain, countSiteCookies } from '@/src/lib/cookieSites';
import { getCookieSyncStates } from '@/src/lib/cookieSync';
import { PersonaMenu } from './PersonaMenu';
import type { ArchiveDepth, RuntimeMessage, RuntimeResponse, Snapshot, ServerDestination } from '@/src/lib/types';
import { compactUuid } from '@/src/lib/uuid';
import { submissionAge, submissionMessage } from '@/src/lib/submissionStatus';
import './style.css';

type RemoteArchiveStatus = 'checking' | 'not_archived' | 'archived' | 'sync_failed' | 'unavailable';
type LocalArchiveStatus = 'saved' | 'unsaved' | 'removed';
type ScreenshotCaptureState = {
  phase: 'idle' | 'visible' | 'capturing' | 'canceling';
  captured: number;
  total: number;
  snapshot_id?: string;
};
type ActivePage = {
  favIconUrl?: string | null;
  suspended: boolean;
  tabId: number;
  title: string;
  url: string;
  windowId: number;
};

class TabAccessRequired extends Error {}

function crawlDepthOptions(): Array<{
  value: ArchiveDepth;
  label: string;
}> {
  return [
    { value: 0, label: t("Depth 0: just this page") },
    { value: 1, label: t("Depth 1: linked pages within") },
    { value: 2, label: t("Depth 2: links two hops out") },
    { value: 3, label: t("Depth 3: links three hops out") },
    { value: 4, label: t("Depth 4: maximum allowed") },
  ];
}

async function getActivePage(): Promise<ActivePage> {
  const registry = await getConfig();
  const extensionOrigin = browser.runtime.getURL('');
  const pageForTab = (tab?: Browser.tabs.Tab): ActivePage | null => {
    if (!tab?.id || tab.url?.startsWith(extensionOrigin)) return null;
    const page = archiveableTabPage(tab);
    if (!page || registry.servers.some((server) => server.server && archiveBoxServerUrlMatches(server.server, page.url))) return null;
    return { ...page, tabId: tab.id, title: page.title || t("Untitled page"), windowId: tab.windowId };
  };
  const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (activeTab?.id && activeTab.url === undefined && !(await browser.permissions.contains({ permissions: ['tabs'] }))) {
    throw new TabAccessRequired(t("Allow tab access to save this tab’s original URL."));
  }
  const active = pageForTab(activeTab);
  if (active) return active;
  if (!activeTab?.url || !/^(chrome|moz)-extension:/i.test(activeTab.url) || activeTab.url.startsWith(extensionOrigin)) {
    const fallback = (await browser.tabs.query({ currentWindow: true }))
      .sort((left, right) => (right.lastAccessed || 0) - (left.lastAccessed || 0))
      .map(pageForTab)
      .find(page => page !== null);
    if (fallback) return fallback;
  }
  throw new Error(t("Open a website tab, then click the ArchiveBox extension to save it."));
}

function toArchiveDepth(value: number): ArchiveDepth {
  if (value <= 0) return 0;
  if (value === 1) return 1;
  if (value === 2) return 2;
  if (value === 3) return 3;
  return 4;
}

// The page's newest snapshot, created on first open.
async function getCurrentSnapshot(activePage: ActivePage): Promise<{
  currentSnapshot: Snapshot;
  created: boolean;
}> {
  const { snapshot, created } = await ensureSnapshot(createSnapshot(activePage.url, [], activePage.title, activePage.favIconUrl || null));
  return { currentSnapshot: snapshot, created };
}

function unsavedSnapshot(activePage: ActivePage | null): Snapshot | null {
  if (!activePage) return null;
  return createSnapshot(activePage.url, [], activePage.title, activePage.favIconUrl || null);
}

function ArchiveBoxOverlay() {
  const submittedThisSession = useRef(new Set<string>());
  const [now, setNow] = useState(Date.now);
  const [confirmedRemoteId, setConfirmedRemoteId] = useState<string | null>(null);
  const [activePage, setActivePage] = useState<ActivePage | null>(null);
  const [needsTabAccess, setNeedsTabAccess] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [recentTags, setRecentTags] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [status, setStatus] = useState('');
  const [statusLink, setStatusLink] = useState<{ href: string; label: string; status: string } | null>(null);
  const [ok, setOk] = useState<boolean | null>(null);
  const [depth, setDepth] = useState<ArchiveDepth>(0);
  const [localStatus, setLocalStatus] = useState<LocalArchiveStatus>('unsaved');
  const [remoteStatus, setRemoteStatus] = useState<RemoteArchiveStatus>('not_archived');
  const [remoteDetail, setRemoteDetail] = useState('');
  const [crawlMenuOpen, setCrawlMenuOpen] = useState(false);
  const [destinations, setDestinations] = useState<ServerDestination[]>([]);
  const [tagEdits, setTagEdits] = useState(0);
  const [switching, setSwitching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [lastSync, setLastSync] = useState(new Map<string, string>());
  const [server, setServer] = useState<ServerDestination | null>(null);
  const server_id = server?.id || '';
  const [serverPersonas, setServerPersonas] = useState<ServerPersona[]>([]);
  const [personasLoading, setPersonasLoading] = useState(false);
  const [personasError, setPersonasError] = useState('');
  const [changingPersona, setChangingPersona] = useState(false);
  const [personaMenuOpen, setPersonaMenuOpen] = useState(false);
  const [anonymous, setAnonymous] = useState('');
  const [hasTabCookies, setHasTabCookies] = useState<boolean>();
  const [localCounts, setCookieCounts] = useState(new Map<string, number>());
  const [syncedPersonas, setSyncedPersonas] = useState<string[]>();
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentPrompt, setAgentPrompt] = useState('');
  const [agentSubmitting, setAgentSubmitting] = useState(false);
  const [agentError, setAgentError] = useState('');
  const agentInput = useRef<HTMLInputElement>(null);
  const agentCopy = snapshot?.remote_copies?.[server_id];
  const agentReceipt = agentCopy?.agent_task;
  const agentTask = agentReceipt?.snapshot_id.replaceAll('-', '') === agentCopy?.snapshot_id?.replaceAll('-', '') ? agentReceipt : undefined;
  useEffect(() => { if (agentOpen) agentInput.current?.focus(); }, [agentOpen]);

  async function submitCaptureTask(event: React.FormEvent) {
    event.preventDefault();
    if (!snapshot || !server || agentSubmitting || !agentPrompt.trim()) return;
    setAgentSubmitting(true);
    setAgentError('');
    try {
      await requestServerHostPermission(server.server);
      const response: RuntimeResponse = await browser.runtime.sendMessage({
        type: 'submit_agent_task', server_id: server.id, snapshot_id: snapshot.id, task: agentPrompt.trim(),
      } satisfies RuntimeMessage);
      if (!response.ok || !response.agentTask) throw new Error(response.errorMessage || t("Unable to submit AI task."));
      setSnapshot(current => {
        const copy = current?.remote_copies?.[server.id];
        return current && copy ? { ...current, remote_copies: { ...current.remote_copies, [server.id]: { ...copy, agent_task: response.agentTask } } } : current;
      });
      setAgentOpen(false);
      setAgentPrompt('');
    } catch (error) {
      setAgentError(error instanceof Error ? error.message : String(error));
    } finally {
      setAgentSubmitting(false);
    }
  }

  const selectedPersona = snapshot?.persona_overrides?.[server_id] ?? (snapshot?.remote_copies?.[server_id]?.persona !== undefined ? snapshot.remote_copies[server_id].persona || 'Default' : server?.persona || 'Default');
  useEffect(() => {
    let current = true;
    setServerPersonas([]);
    setCookieCounts(new Map());
    setLastSync(new Map());
    setPersonasError('');
    if (!server) return;
    setPersonasLoading(true);
    setSyncedPersonas(undefined);
    const site = activePage ? cookieSiteDomain(new URL(activePage.url).hostname) : '';
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void getServerPersonas(server, site).then(
        items => { if (current && request === revision) setServerPersonas(items); },
        error => { if (current && request === revision) setPersonasError(error instanceof Error ? error.message : String(error)); },
      ).finally(() => { if (current && request === revision) setPersonasLoading(false); });
      void getPersonas().then(async ({ personas }) => {
        if (!current || request !== revision) return;
        setCookieCounts(new Map(personas.map(persona => [
          persona.name, site ? countSiteCookies(persona.cookies ?? {}, site) : 0,
        ])));
        if (!site) return;
        const states = await getCookieSyncStates();
        // A local copy or a pending sync cannot stand in for a server receipt.
        const origin = new URL(server.server).origin;
        if (!current || request !== revision) return;
        const dates = new Map<string, string>();
        for (const persona of personas) {
          const state = states[`${server.id}:${persona.id}`];
          if (state?.server_origin === origin && state.last_synced_at) dates.set(persona.name, state.last_synced_at);
        }
        setLastSync(dates);
        setSyncedPersonas(personas.filter(persona => {
          const state = states[`${server.id}:${persona.id}`];
          return state?.server_origin === origin && state.last_synced_at &&
            !state.pending && !state.error && state.enabled !== false && state.domains.some(host =>
              cookieSiteDomain(host) === site && persona.cookies[host]?.some(c => !c.expirationDate || c.expirationDate > Date.now() / 1000));
        }).map(persona => persona.name));
      }).catch(error => { if (current && request === revision) setPersonasError(String(error)); });
    };
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && (changes.personas || Object.keys(changes).some(key => key.startsWith('cookie_sync:')))) refresh();
    };
    browser.storage.onChanged.addListener(onChanged);
    refresh();
    return () => {
      current = false;
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, [server?.id, server?.server, server?.token, activePage?.url, hasTabCookies]);
  const submittedAt = snapshot?.remote_copies?.[server_id]?.submitted_at;
  useEffect(() => {
    const timestamp = submittedAt ? Date.parse(submittedAt) : NaN;
    setNow(Date.now());
    if (!Number.isFinite(timestamp) || Date.now() - timestamp >= 120_000) return;
    const timer = setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time - timestamp >= 120_000) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [submittedAt]);
  function destination(): ServerDestination {
    if (!server) throw new Error(t("Server not configured"));
    return server;
  }
  const [faviconFailed, setFaviconFailed] = useState(false);
  const [deleted, setDeleted] = useState<'local' | 'everywhere' | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [screenshotCapture, setScreenshotCapture] = useState<ScreenshotCaptureState>({
    phase: 'idle',
    captured: 0,
    total: 0,
  });

  useEffect(() => {
    const listener = (message: RuntimeMessage) => {
      if (message.type !== 'screenshot_capture_progress') return undefined;
      setScreenshotCapture((current) => {
        if (current.snapshot_id && current.snapshot_id !== message.snapshot_id) return current;
        // Automatic captures run after URL acceptance, so no awaiting popup call
        // will reset this state. Terminal events must also remove input listeners;
        // otherwise normal typing/scrolling cancels a capture that already finished.
        const nextPhase = message.phase === 'scrolling'
          ? 'capturing'
          : message.phase === 'visible'
            ? 'visible'
            : 'idle';
        return {
          phase: nextPhase,
          snapshot_id: message.snapshot_id,
          captured: message.captured,
          total: message.total,
        };
      });
      return undefined;
    };
    browser.runtime.onMessage.addListener(listener);
    return () => browser.runtime.onMessage.removeListener(listener);
  }, []);

  async function refresh(checkServer = false, target = server_id) {
    const config = await getConfig();
    let configured = target ? requireServer(config, target) : defaultServers(config)[0] || null;
    const nextActivePage = activePage || await getActivePage();
    // Opening the toolbar popup is itself a save. Gate the first write and
    // server lookup together, before exposing any capture or upload actions.
    if (!activePage && !confirmManualArchive(config, [nextActivePage.url])) return close();
    setActivePage(nextActivePage);
    const { currentSnapshot: savedSnapshot } = await getCurrentSnapshot(nextActivePage);
    if (configured) {
      const resolved = await resolvePersona(configured, savedSnapshot, nextActivePage.tabId);
      setAnonymous(resolved.anonymous);
      setHasTabCookies(resolved.hasTabCookies);
      configured = resolved;
    }
    setDestinations(config.servers.map(item => requireServer(config, item.id)));
    setServer(configured);
    let currentSnapshot = savedSnapshot;
    const cached = currentSnapshot.remote_copies?.[configured?.id || ''];
    let checkError = '';
    // Recent receipts keep submission instant. After two minutes, check server truth:
    // someone may have deleted the URL, or acceptance may not have persisted it.
    // Never reset the submission age just because a check succeeded.
    if (checkServer && configured && cached && !(Date.now() - Date.parse(cached.submitted_at || '') < 120_000)) {
      setConfirmedRemoteId(null);
      setRemoteStatus('checking');
      setStatus(t("Checking ArchiveBox Server..."));
      try {
        const remote = await findSubmittedSnapshot(configured, currentSnapshot.url);
        setConfirmedRemoteId(remote?.id || null);
        const stored = await updateSnapshot(currentSnapshot.id, item => {
          const latest = item.remote_copies?.[configured.id];
          if (!latest || latest.submitted_at !== cached.submitted_at || latest.snapshot_id !== cached.snapshot_id || latest.crawl_id !== cached.crawl_id) return item;
          const copies = { ...item.remote_copies };
          if (remote) {
            const sameSnapshot = latest?.snapshot_id?.replaceAll('-', '') === remote.id.replaceAll('-', '');
            const sameCrawl = latest.crawl_id && latest.crawl_id === remote.crawl_id;
            copies[configured.id] = {
              ...(sameSnapshot || sameCrawl ? latest! : { status: 'accepted' as const, submitted_to: configured.server }),
              snapshot_id: remote.id,
              snapshot_crawl_id: remote.crawl_id,
              ...(remote.persona !== undefined ? { persona: remote.persona } : {}),
              submitted_at: sameSnapshot && latest?.submitted_at ? latest.submitted_at : remote.created_at,
            };
          } else delete copies[configured.id];
          return { ...item, remote_copies: copies };
        });
        currentSnapshot = stored || currentSnapshot;
      } catch (error) {
        checkError = error instanceof Error ? error.message : String(error);
      }
    }
    const settings = currentSnapshot.remote_copies?.[configured?.id || ''];
    setSnapshot({ ...currentSnapshot, tags: settings?.tags ?? currentSnapshot.tags, depth: settings?.depth ?? currentSnapshot.depth });
    setDepth(settings?.depth ?? currentSnapshot.depth ?? 0);
    setLocalStatus('saved');
    const receipt = currentSnapshot.remote_copies?.[configured?.id || ''];
    setRemoteStatus(receipt ? 'archived' : 'not_archived');
    if (!receipt) {
      setStatus('');
      setOk(null);
    }
    setRemoteDetail('');
    if (!configured) {
      // With no destination the local Saved badge is the final receipt.
      setOk(true);
      setStatus('');
    } else if (receipt) {
      setOk(true);
      setStatus(submissionMessage(settings?.depth ?? currentSnapshot.depth ?? 0));
    } else if (!configured?.policy.upload_metadata_to_server) {
      setOk(null);
      setStatus(t("Saved locally. Server upload is turned off."));
    }
    if (checkError) {
      setOk(false);
      setRemoteStatus('unavailable');
      setRemoteDetail(checkError);
      setStatus(t("Unable to check ArchiveBox Server: $1", checkError));
    } else if (receipt?.delivery_error) {
      setOk(false);
      setRemoteDetail(receipt.delivery_error);
      setStatus(t("URL submitted. Capture upload failed: $1", receipt.delivery_error));
    }
    setRecentTags(await snapshotTags('', currentSnapshot.tags));
  }

  async function ensureConfiguredServerPermission(requestPermission: boolean): Promise<void> {
    const configuredServerUrl = destination().server;
    if (!configuredServerUrl) throw new Error(t("Server not configured"));
    if (requestPermission) {
      await requestServerHostPermission(configuredServerUrl);
      return;
    }
    if (await hasServerHostPermission(configuredServerUrl)) return;
    if (!requestPermission) {
      throw new Error(t("Click Sync to grant ArchiveBox server permission."));
    }
  }

  async function uploadCapturedArtifactIfArchived(
    snapshot_id: string,
    kind: 'screenshot' | 'mhtml',
    artifactLabel: string,
  ): Promise<void> {
    let latestSnapshot = await getSnapshot(snapshot_id);
    const configured = server_id ? requireServer(await getConfig(), server_id) : defaultServers(await getConfig())[0];
    // A capture can start before the popup's initial refresh has populated React
    // state. Its saved receipt, not that render's server/status closure, owns delivery.
    if (!configured || !latestSnapshot?.remote_copies?.[configured.id]) return;
    const connection = await resolvePersona(configured, latestSnapshot);
    if (kind === 'screenshot' && !connection.policy.upload_screenshots_to_server && !connection.policy.upload_viewport_screenshots_to_server) return;
    if (kind === 'mhtml' && !connection.policy.upload_mhtml_to_server) return;

    try {
      setOk(null);
      setStatus(t("Uploading $1 to ArchiveBox Server...", artifactLabel));
      latestSnapshot = await ensureArtifactSnapshotId(connection, latestSnapshot);
      setSnapshot(latestSnapshot);
      await uploadSnapshotCaptureArtifactsToArchiveBox(connection, latestSnapshot);
      setOk(true);
      setRemoteDetail('');
      setStatus(t("Saved local $1 and uploaded to ArchiveBox Server", artifactLabel));
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      setOk(false);
      setRemoteDetail('');
      setStatus(t("Saved local $1. Failed to upload artifact: $2", artifactLabel, errorMessage));
    }
  }

  async function editCapture(edit: { tag: string; add: boolean } | { depth: ArchiveDepth } | { persona: string }) {
    if (!snapshot || deleted || deleteBusy || switching || changingPersona) return;
    const restart = !('tag' in edit);
    if (restart) {
      // The worker owns any replacement POST. Do not let the auto-save effect
      // submit a second copy when it sees the previous receipt disappear.
      submittedThisSession.current.add(`${snapshot.id}:${server_id}`);
      setChangingPersona(true);
    }
    else setTagEdits(n => n + 1);
    try {
      const result = await browser.runtime.sendMessage<RuntimeMessage, RuntimeResponse>({
        type: 'archivebox_edit', server_id, snapshot_id: snapshot.id, edit,
      });
      const updated = await getSnapshot(snapshot.id);
      if (!updated) throw new Error(t("Saved snapshot not found."));
      const copy = updated.remote_copies?.[server_id];
      const nextDepth = copy?.depth ?? updated.depth ?? 0;
      setSnapshot({ ...updated, tags: copy?.tags ?? updated.tags, depth: nextDepth });
      setDepth(nextDepth);
      if (!result.ok) {
        if (!copy) { setConfirmedRemoteId(null); setRemoteStatus('sync_failed'); }
        throw new Error(result.errorMessage || t("Sync failed"));
      }
      // Before manual Sync, a depth or persona edit only changes the local
      // snapshot. Keep the local status until we have a server receipt.
      if (restart && !copy) return;
      if (result.replaced) setConfirmedRemoteId(null);
      setOk(true);
      setStatus(restart ? submissionMessage(nextDepth) : copy ? t("Updated tags on ArchiveBox Server") : t("Saved"));
    } catch (error) {
      showPageError(error);
    } finally {
      if (restart) setChangingPersona(false);
      else setTagEdits(n => n - 1);
    }
  }

  function saveDepth(next: ArchiveDepth) {
    setCrawlMenuOpen(false);
    if (next !== depth) void editCapture({ depth: next });
  }

  async function sendToArchiveBox(
    url: string,
    tags: string[],
    archiveDepth: ArchiveDepth,
    localSnapshotId?: string,
    requestPermission = false,
    onlyNew?: boolean,
    persona = snapshot?.persona_overrides?.[server_id] ?? (snapshot?.remote_copies?.[server_id]?.persona === null ? 'Default' : snapshot?.remote_copies?.[server_id]?.persona) ?? server?.persona ?? undefined,
  ) {
    if (localSnapshotId) submittedThisSession.current.add(`${localSnapshotId}:${destination().id}`);
    setConfirmedRemoteId(null);
    setRemoteStatus('not_archived');
    setRemoteDetail('');
    setStatus(t("Sending URL to ArchiveBox Server..."));
    try {
      await ensureConfiguredServerPermission(requestPermission);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      setOk(false);
      setRemoteStatus('sync_failed');
      setRemoteDetail(errorMessage);
      setStatus(t("Saved locally. Failed to archive on server: $1", errorMessage));
      return;
    }
    const page = activePage || await getActivePage();
    const response = await browser.runtime.sendMessage<RuntimeMessage, RuntimeResponse>({
      type: 'archivebox_add',
      server_id: destination().id,
      tabId: page.tabId,
      ...(page.suspended ? { captureLocal: false } : {}),
      body: {
        urls: [url],
        tags,
        depth: archiveDepth,
        snapshot_ids: localSnapshotId ? [localSnapshotId] : [],
        titles: snapshot?.title ? [snapshot.title] : [],
        only_new: onlyNew,
        persona,
      },
    });
    if (response.ok) {
      if (localSnapshotId) submittedThisSession.current.add(`${localSnapshotId}:${destination().id}`);
      if (localSnapshotId) {
        const updated = await getSnapshot(localSnapshotId);
        if (updated) setSnapshot(updated);
      }
      setOk(true);
      setRemoteDetail('');
      setRemoteStatus('archived');
      setStatus(submissionMessage(archiveDepth));
      console.info(`ArchiveBox: saved ${url} to ArchiveBox server`);
    } else {
      const errorMessage = response.errorMessage || response.error || t("Unknown error");
      setOk(false);
      setRemoteStatus('sync_failed');
      setRemoteDetail(errorMessage);
      setStatus(t("Saved locally. Failed to archive on server: $1", errorMessage));
      console.warn(`ArchiveBox: could not save ${url} to ArchiveBox server: ${errorMessage}`);
    }
  }

  function showPageError(error: unknown) {
    setNeedsTabAccess(error instanceof TabAccessRequired);
    setOk(false);
    setStatus(error instanceof Error ? error.message : String(error));
  }

  async function allowTabAccess() {
    try {
      if (!(await browser.permissions.request({ permissions: ['tabs'] }))) {
        setStatus(t("Permission denied"));
        return;
      }
      setNeedsTabAccess(false);
      await refresh(true);
    } catch (error) {
      showPageError(error);
    }
  }

  useEffect(() => {
    // StrictMode can remount the effect while settings are loading. Only
    // the current mount may prompt or start a save.
    let current = true;
    getConfig()
      .then(({ ui_language }) => {
        setUiLanguage(ui_language);
        document.title = t('Save to ArchiveBox');
      })
      .catch(() => undefined)
      .then(() => current ? refresh(true) : undefined)
      .catch(showPageError);
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') close();
    }
    document.addEventListener('keydown', closeOnEscape);
    return () => { current = false; document.removeEventListener('keydown', closeOnEscape); };
  }, []);

  useEffect(() => {
    if (snapshot && server?.policy.upload_metadata_to_server && !deleted && !switching && !deleteBusy && !snapshot.remote_copies?.[server.id] && !submittedThisSession.current.has(`${snapshot.id}:${server.id}`)) {
      setSubmitting(true);
      void sendToArchiveBox(snapshot.url, snapshot.tags, snapshot.depth ?? 0, snapshot.id)
        .catch(showPageError).finally(() => setSubmitting(false));
    }
  }, [snapshot?.id, server?.id, Boolean(snapshot?.remote_copies?.[server_id]), deleted, switching, deleteBusy]);

  useEffect(() => {
    if (!snapshot || !server) return;
    let active = true;
    const refreshSnapshot = async () => {
      const updated = await getSnapshot(snapshot.id);
      if (!active || !updated) return;
      const copy = updated.remote_copies?.[server.id];
      setSnapshot({ ...updated, tags: copy?.tags ?? updated.tags, depth: copy?.depth ?? updated.depth });
      if (copy?.delivery_error) {
        setOk(false);
        setRemoteDetail(copy.delivery_error);
        setStatus(t("URL submitted. Capture upload failed: $1", copy.delivery_error));
      }
    };
    const unsubscribe = onSnapshotsChanged(({ ids }) => {
      if (ids.includes(snapshot.id)) void refreshSnapshot();
    });
    // Subscribe before reading: the worker may have committed metadata between
    // the fast submission receipt and this popup effect being installed.
    void refreshSnapshot();
    return () => { active = false; unsubscribe(); };
  }, [snapshot?.id, server?.id]);

  useEffect(() => {
    setFaviconFailed(false);
  }, [snapshot?.url, snapshot?.favIconUrl]);

  function changePersona(persona: string) {
    setPersonaMenuOpen(false);
    void editCapture({ persona });
  }

  async function chooseServer(id: string) {
    if (id === server_id || locked || !snapshot || !activePage) return;
    setSwitching(true);
    setPersonaMenuOpen(false);
    setCrawlMenuOpen(false);
    try {
      const next = destinations.find(item => item.id === id);
      if (!next) return;
      await requestServerHostPermission(next.server);
      const config = await getConfig();
      if (requireServer(config, id).server !== next.server || !confirmManualArchive(config, [snapshot.url])) return;
      if (deleted === 'local') await putSnapshots([snapshot]);
      if (deleted === 'everywhere') {
        await addSnapshots([createSnapshot(snapshot.url, snapshot.tags, snapshot.title, snapshot.favIconUrl, depth)]);
      }
      setConfirmedRemoteId(null);
      setAgentPrompt('');
      setAgentOpen(false);
      setInput('');
      await refresh(false, id);
      setDeleted(null);
    } catch (error) { showPageError(error); }
    finally { setSwitching(false); }
  }

  async function syncRemoteSnapshot() {
    if (!snapshot) return;
    // Safari needs the host permission request in the click handler, before
    // reading storage. Still check the latest skip lists before sending a URL.
    try {
      await ensureConfiguredServerPermission(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setOk(false);
      setRemoteStatus('sync_failed');
      setRemoteDetail(message);
      setStatus(t("Saved locally. Failed to archive on server: $1", message));
      return;
    }
    if (!confirmManualArchive(await getConfig(), [snapshot.url])) return;
    await sendToArchiveBox(snapshot.url, snapshot.tags, snapshot.depth ?? depth, snapshot.id);
  }

  const suggestions = useMemo(() => {
    if (!snapshot || localStatus === 'removed') return [];
    return [
      '⭐️',
      activePage ? new URL(activePage.url).hostname.replace(/^www\./, '').replace(/\.com$/, '') : '',
      ...recentTags,
    ]
      .filter(Boolean)
      .filter((tag, index, list) => list.indexOf(tag) === index)
      .filter((tag) => !snapshot.tags.includes(tag))
      .slice(0, 6);
  }, [activePage, recentTags, localStatus, snapshot]);

  function close() {
    window.close();
  }

  function openOptions(id?: string) {
    // Opening settings should not depend on a background worker waking up.
    if (!id) {
      void browser.tabs.create({ url: browser.runtime.getURL('/options.html') });
      return;
    }
    browser.runtime.sendMessage<RuntimeMessage, RuntimeResponse>({
      type: 'open_options',
      id,
    });
  }

  function openCurrentSnapshotInOptions() {
    if (deleted) { openOptions(); return; }
    if (!snapshot?.id) return;
    openOptions(snapshot.id);
  }

  async function removeSnapshot(everywhere: boolean) {
    if (!snapshot || deleteBusy) return;
    setDeleteBusy(true);
    setOk(null);
    setStatus(t('Deleting…'));
    submittedThisSession.current.add(`${snapshot.id}:${server_id}`);
    try {
      // Finish any in-flight submission before reading receipts and deleting its files.
      await navigator.locks.request(`archivebox-delivery:${snapshot.id}`, async () => {
        const current = await getSnapshot(snapshot.id) || snapshot;
        setSnapshot(current);
        if (everywhere) {
          const config = await getConfig();
          for (const id of Object.keys(current.remote_copies || {})) await removeFromArchiveBox(requireServer(config, id), current);
          await deleteSnapshotFiles(current);
        }
        await deleteSnapshots([current.id]);
      });
      setDeleted(everywhere ? 'everywhere' : 'local');
      setLocalStatus('removed');
      if (everywhere) setRemoteStatus('not_archived');
      setStatus(everywhere ? t('Deleted everywhere') : t('Removed from local saved URLs'));
      setOk(true);
    } catch (error) {
      setSnapshot(await getSnapshot(snapshot.id) || snapshot);
      setOk(false);
      setStatus(t('Deletion failed; your local copy is still available: $1', error instanceof Error ? error.message : String(error)));
    } finally { setDeleteBusy(false); }
  }

  async function restoreSnapshot() {
    if (!snapshot || deleteBusy || !confirmManualArchive(await getConfig(), [snapshot.url])) return;
    setDeleteBusy(true);
    try {
      if (deleted === 'local') await putSnapshots([snapshot]);
      else {
        const restored = createSnapshot(snapshot.url, snapshot.tags, snapshot.title, snapshot.favIconUrl, snapshot.depth);
        restored.persona_overrides = { ...snapshot.persona_overrides, [server_id]: selectedPersona };
        await addSnapshots([restored]);
      }
      await refresh();
      setDeleted(null);
      setStatus(t('Restored locally'));
      setOk(true);
    } catch (error) {
      setOk(false);
      setStatus(error instanceof Error ? error.message : String(error));
    } finally { setDeleteBusy(false); }
  }

  async function removeRemoteSnapshot() {
    if (!snapshot || !confirm(t("Remove this URL from the ArchiveBox server?"))) return;
    setStatus(t("ArchiveBox needs permission to connect to your configured server so it can remove this URL."));
    try {
      await ensureConfiguredServerPermission(true);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      setOk(false);
      setRemoteStatus('sync_failed');
      setRemoteDetail(errorMessage);
      setStatus(t("Failed to remove from server: $1", errorMessage));
      return;
    }
    submittedThisSession.current.add(snapshot.id + ':' + server_id);
    const response = await browser.runtime.sendMessage<RuntimeMessage, RuntimeResponse>({
      type: 'archivebox_remove',
      server_id: destination().id,
      snapshot_id: snapshot.id,
    });
    if (response.ok) {
      setOk(null);
      setRemoteStatus('not_archived');
      setRemoteDetail('');
      setStatus(t("Removed from ArchiveBox Server"));
    } else {
      const errorMessage = response.errorMessage || response.error || t("Unknown error");
      setOk(false);
      setRemoteStatus('sync_failed');
      setRemoteDetail(errorMessage);
      setStatus(t("Failed to remove from server: $1", errorMessage));
    }
  }

  async function viewRemoteSnapshot() {
    if (!snapshot) return;
    // Keep submission feedback on successful navigation. A permission request can
    // already be granted; only its actual failure belongs in the status message.
    try {
      await ensureConfiguredServerPermission(true);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      setOk(false);
      setRemoteStatus('sync_failed');
      setRemoteDetail(errorMessage);
      setStatus(t("Failed to open archived copy: $1", errorMessage));
      return;
    }
    const response = await browser.runtime.sendMessage<RuntimeMessage, RuntimeResponse>({
      type: 'open_archivebox_snapshot',
      server_id: destination().id,
      url: snapshot.url,
    });
    if (!response.ok) {
      const errorMessage = response.errorMessage || response.error || t("Unknown error");
      setOk(false);
      setRemoteStatus('sync_failed');
      setRemoteDetail(errorMessage);
      setStatus(t("Failed to open archived copy: $1", errorMessage));
    }
  }

  function openCaptureView(view: 'screenshot' | 'mhtml' | 'singlefile') {
    if (!snapshot?.id) return;
    browser.runtime.sendMessage<RuntimeMessage, RuntimeResponse>({
      type: 'open_options',
      id: snapshot.id,
      view,
    });
  }

  async function ensureMhtmlPermission(): Promise<boolean> {
    setOk(null);
    setStatus(t("MHTML capture needs permission to save the current tab as a browser-generated MHTML file."));
    const granted = await browser.permissions.request({ permissions: ['pageCapture'] }).catch(() => false);
    if (!granted && !(await browser.permissions.contains({ permissions: ['pageCapture'] }).catch(() => false))) {
      setOk(false);
      setStatus(t("MHTML capture permission denied"));
      return false;
    }
    return true;
  }

  async function requestScreenshotScrollPermission(): Promise<boolean> {
    setOk(null);
    setStatus(t("Full-page screenshots need scripting permission only to scroll the current tab and restore it after capture."));
    const granted = await browser.permissions.request({ permissions: ['scripting'] }).catch(() => false);
    if (!granted && !(await browser.permissions.contains({ permissions: ['scripting'] }).catch(() => false))) {
      setOk(null);
      setStatus(t("Saved visible-area screenshot. Full-page scrolling permission denied."));
      return false;
    }
    return true;
  }

  async function screenshotNeedsScrolling(activePageForCapture: ActivePage): Promise<boolean | null> {
    let response: RuntimeResponse;
    try {
      response = await browser.runtime.sendMessage<RuntimeMessage, RuntimeResponse>({
        type: 'measure_screenshot_page',
        tabId: activePageForCapture.tabId,
      });
    } catch {
      return null;
    }
    if (!response.ok) return null;
    return Boolean(response.screenshotNeedsScroll);
  }

  async function ensureLocalCaptureStoragePermission(): Promise<boolean> {
    const storageManager = navigator.storage as StorageManager & {
      persist?: () => Promise<boolean>;
    };
    await storageManager.persist?.().catch(() => false);
    try {
      await assertLocalCaptureStorageAvailable();
    } catch (error) {
      setOk(false);
      setStatus(error instanceof Error ? error.message : String(error));
      return false;
    }
    return true;
  }

  async function cancelScreenshotCapture() {
    const snapshot_id = screenshotCapture.snapshot_id || snapshot?.id;
    if (!snapshot_id) return;
    setScreenshotCapture((current) => ({
      ...current,
      phase: 'canceling',
    }));
    setStatus(t("Canceling screenshot capture..."));
    await browser.runtime.sendMessage<RuntimeMessage, RuntimeResponse>({
      type: 'cancel_snapshot_screenshot',
      snapshot_id,
    }).catch(() => undefined);
  }

  useEffect(() => {
    if (screenshotCapture.phase !== 'capturing') return undefined;

    const scrollCancelWindowMs = 1200;
    const scrollCancelDelta = 900;
    const scrollCancelEvents = 4;
    const keyCancelWindowMs = 1200;
    const keyCancelEvents = 2;
    let cancelRequested = false;
    let scrollStartedAt = 0;
    let scrollDelta = 0;
    let scrollEvents = 0;
    let keyStartedAt = 0;
    let keyEvents = 0;

    function eventTargetIsEditable(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) return false;
      const tagName = target.tagName.toLowerCase();
      return target.isContentEditable || tagName === 'input' || tagName === 'textarea' || tagName === 'select';
    }

    function requestCancel(): void {
      if (cancelRequested) return;
      cancelRequested = true;
      void cancelScreenshotCapture();
    }

    function recordScroll(delta: number): void {
      const now = Date.now();
      if (!scrollStartedAt || now - scrollStartedAt > scrollCancelWindowMs) {
        scrollStartedAt = now;
        scrollDelta = 0;
        scrollEvents = 0;
      }
      scrollDelta += Math.abs(delta);
      scrollEvents += 1;
      if (scrollDelta >= scrollCancelDelta || scrollEvents >= scrollCancelEvents) {
        requestCancel();
      }
    }

    function handleWheel(event: WheelEvent): void {
      recordScroll(Math.abs(event.deltaY) + Math.abs(event.deltaX));
    }

    function handleTouchMove(): void {
      recordScroll(300);
    }

    function handleKey(event: KeyboardEvent): void {
      if (event.key === 'Escape' || eventTargetIsEditable(event.target)) {
        requestCancel();
        return;
      }

      const now = Date.now();
      if (!keyStartedAt || now - keyStartedAt > keyCancelWindowMs) {
        keyStartedAt = now;
        keyEvents = 0;
      }
      keyEvents += 1;
      if (keyEvents >= keyCancelEvents) {
        requestCancel();
      }
    }

    window.addEventListener('wheel', handleWheel, { capture: true, passive: true });
    window.addEventListener('touchmove', handleTouchMove, { capture: true, passive: true });
    window.addEventListener('keydown', handleKey, { capture: true });
    return () => {
      window.removeEventListener('wheel', handleWheel, { capture: true });
      window.removeEventListener('touchmove', handleTouchMove, { capture: true });
      window.removeEventListener('keydown', handleKey, { capture: true });
    };
  }, [screenshotCapture.phase, screenshotCapture.snapshot_id, snapshot?.id]);

  async function captureLocalArtifact(kind: 'screenshot' | 'mhtml' | 'singlefile') {
    if (kind === 'screenshot' && (screenshotCapture.phase === 'capturing' || screenshotCapture.phase === 'canceling')) {
      await cancelScreenshotCapture();
      return;
    }

    setStatusLink(null);
    if (kind === 'mhtml' && !supportsMhtmlCapture) {
      setOk(false);
      setStatus(mhtmlUnsupportedMessage());
      return;
    }
    const nextActivePage = activePage || await getActivePage();
    // Viewing an existing file needs no new decision. A fresh capture can
    // also upload the artifact to a previously synced server snapshot.
    const existing = kind === 'screenshot' ? snapshot?.screenshot || snapshot?.viewport_screenshot : snapshot?.[kind];
    if (!existing && !confirmManualArchive(await getConfig(), [nextActivePage.url])) return;
    setActivePage(nextActivePage);
    const { currentSnapshot } = await getCurrentSnapshot(nextActivePage);
    if (kind === 'screenshot' && (currentSnapshot.screenshot || currentSnapshot.viewport_screenshot)) {
      openCaptureView('screenshot');
      return;
    }
    if (kind === 'mhtml' && currentSnapshot.mhtml) {
      openCaptureView('mhtml');
      return;
    }
    if (kind === 'singlefile' && currentSnapshot.singlefile) {
      openCaptureView('singlefile');
      return;
    }
    if (nextActivePage.suspended) return;
    if (kind === 'mhtml' && !(await ensureMhtmlPermission())) return;

    if (!(await ensureLocalCaptureStoragePermission())) return;
    if (kind === 'screenshot') {
      const visibleLabel = t("visible-area screenshot");
      setStatus(t("Saving local $1...", visibleLabel));
      setOk(null);
      setScreenshotCapture({
        phase: 'visible',
        snapshot_id: currentSnapshot.id,
        captured: 0,
        total: 1,
      });
      const visibleResponse = await browser.runtime.sendMessage<RuntimeMessage, RuntimeResponse>({
        type: 'capture_snapshot_screenshot',
        snapshot_id: currentSnapshot.id,
        tabId: nextActivePage.tabId,
        windowId: nextActivePage.windowId,
        fullPage: false,
      });

      if (!visibleResponse.ok) {
        const errorMessage = visibleResponse.errorMessage || visibleResponse.error || t("Unknown error");
        setOk(false);
        setStatus(t("Failed to save local $1: $2", visibleLabel, errorMessage));
        await refresh();
        return;
      }

      let nextSnapshot = await getSnapshot(currentSnapshot.id) || currentSnapshot;
      setSnapshot({ ...nextSnapshot });
      setLocalStatus('saved');
      setOk(true);
      setStatus(t("Saved local $1", visibleLabel));
      setScreenshotCapture({
        phase: 'visible',
        snapshot_id: currentSnapshot.id,
        captured: 1,
        total: 1,
      });

      let hasScrollPermission = await browser.permissions.contains({ permissions: ['scripting'] }).catch(() => false);
      if (!hasScrollPermission) {
        hasScrollPermission = await requestScreenshotScrollPermission();
      }
      if (!hasScrollPermission) {
        setScreenshotCapture({ phase: 'idle', captured: 0, total: 0 });
        await uploadCapturedArtifactIfArchived(currentSnapshot.id, 'screenshot', t("visible-area screenshot"));
        return;
      }

      const needsScroll = await screenshotNeedsScrolling(nextActivePage);
      if (!needsScroll) {
        setOk(true);
        setStatus(t("Saved local $1", t("screenshot")));
        setScreenshotCapture({ phase: 'idle', captured: 0, total: 0 });
        await uploadCapturedArtifactIfArchived(currentSnapshot.id, 'screenshot', t("screenshot"));
        return;
      }

      const artifactLabel = t("screenshot");
      setStatus(t("Saving local $1...", artifactLabel));
      setOk(null);
      setScreenshotCapture({
        phase: 'capturing',
        snapshot_id: currentSnapshot.id,
        captured: 1,
        total: 2,
      });
      const fullPageResponse = await browser.runtime.sendMessage<RuntimeMessage, RuntimeResponse>({
        type: 'capture_snapshot_screenshot',
        snapshot_id: currentSnapshot.id,
        tabId: nextActivePage.tabId,
        windowId: nextActivePage.windowId,
        fullPage: true,
      });

      nextSnapshot = await getSnapshot(currentSnapshot.id) || currentSnapshot;
      setSnapshot({ ...nextSnapshot });
      setLocalStatus('saved');
      if (!fullPageResponse.ok) {
        const errorMessage = fullPageResponse.errorMessage || fullPageResponse.error || t("Unknown error");
        setOk(false);
        setStatus(t("Saved visible-area screenshot. Failed to save full-page screenshot: $1", errorMessage));
        setScreenshotCapture({ phase: 'idle', captured: 0, total: 0 });
        await uploadCapturedArtifactIfArchived(currentSnapshot.id, 'screenshot', t("visible-area screenshot"));
        return;
      }

      setOk(true);
      setStatus(fullPageResponse.screenshotCanceled
        ? t("Saved partial local $1", artifactLabel)
        : t("Saved local $1", artifactLabel));
      setScreenshotCapture({ phase: 'idle', captured: 0, total: 0 });
      await uploadCapturedArtifactIfArchived(currentSnapshot.id, 'screenshot', artifactLabel);
      return;
    }
    const artifactLabel = kind === 'mhtml' ? t("MHTML snapshot") : t("SingleFile HTML");
    setStatus(t("Saving local $1...", artifactLabel));
    setOk(null);
    const response = await browser.runtime.sendMessage<RuntimeMessage, RuntimeResponse>({
      type: kind === 'mhtml'
          ? 'capture_snapshot_mhtml'
          : 'capture_snapshot_singlefile',
      snapshot_id: currentSnapshot.id,
      tabId: nextActivePage.tabId,
      windowId: nextActivePage.windowId,
    });

    if (!response.ok) {
      await refresh();
      const errorMessage = response.errorMessage || response.error || t("Unknown error");
      setOk(false);
      const message = t("Failed to save local $1: $2", artifactLabel, errorMessage);
      setStatus(message);
      if (kind === 'singlefile' && singleFileCompanion && response.error === 'singlefile_unavailable') {
        setStatusLink({ href: singleFileCompanion.url, label: t("Install SingleFile"), status: message });
      }
      return;
    }

    const nextSnapshot = await getSnapshot(currentSnapshot.id) || currentSnapshot;
    setSnapshot({ ...nextSnapshot });
    setLocalStatus('saved');
    setOk(true);
    setStatus(t("Saved local $1", artifactLabel));
    if (kind === 'mhtml') {
      await uploadCapturedArtifactIfArchived(currentSnapshot.id, kind, artifactLabel);
    } else if (response.singlefileUploaded) {
      setStatus(t("Saved local $1 and uploaded to ArchiveBox Server", artifactLabel));
    } else if (response.singlefileUploadError) {
      setOk(false);
      setStatus(t("Saved local $1. Failed to upload artifact: $2", artifactLabel, response.singlefileUploadError));
    }
  }

  async function addTag(tag: string) {
    if (!snapshot || snapshot.tags.includes(tag)) return;
    setInput('');
    await editCapture({ tag, add: true });
  }

  async function removeTag(tag: string) {
    if (!snapshot) return;
    await editCapture({ tag, add: false });
  }

  const locked = tagEdits > 0 || changingPersona || submitting || switching || deleteBusy;
  const serverPicker = destinations.length > 1 && <select aria-label={t("Server")} value={server_id}
    disabled={locked} onChange={event => void chooseServer(event.target.value)}>
    {destinations.map(item => <option value={item.id} key={item.id}>
      {destinations.some(other => other.id !== item.id && serverLabel(other) === serverLabel(item))
        ? item.server : serverLabel(item)}
    </option>)}
  </select>;
  // Server totals include other devices. Older servers omit the field, so
  // only use a local total when this destination has a current sync receipt.
  const cookieCounts = new Map<string, number>();
  for (const item of serverPersonas) {
    const count = item.site_cookie_count === undefined && syncedPersonas?.includes(item.name)
      ? localCounts.get(item.name) : item.site_cookie_count;
    if (count != null) cookieCounts.set(item.name, count);
  }
  const synced = syncedPersonas?.includes(selectedPersona) && (cookieCounts.get(selectedPersona) ?? 0) > 0;
  const personaStatus = changingPersona ? 'restarting' : !hasTabCookies || !syncedPersonas || personasLoading ? undefined : synced ? 'synced' : 'missing';
  const serverSync = serverPersonas.find(item => item.name === selectedPersona)?.config?.BROWSER_EXTENSION_SYNCED_AT;
  const canViewOnServer = !deleted && server?.server !== localServer && remoteStatus === 'archived';
  const pageTitle = snapshot?.title || activePage?.title || t("Untitled page");
  const pageUrl = snapshot?.url || activePage?.url || '';
  const pageFavicon = snapshot?.favIconUrl || activePage?.favIconUrl || null;
  const suspended = activePage?.suspended;
  const suspendedCaptureTitle = t("Local capture is unavailable while this tab is suspended.");
  const showPageFavicon = Boolean(pageFavicon && !faviconFailed);
  const depthOptions = crawlDepthOptions();
  const currentDepthLabel = depthOptions.find((option) => option.value === depth)?.label || t("Depth 0: just this page");
  const crawlButtonLabel = depth === 0 ? t("Crawl") : t("Crawl Depth: $1", depth);
  const screenshotCaptureActive = screenshotCapture.phase === 'capturing' || screenshotCapture.phase === 'canceling';
  const screenshotCaptureVisible = screenshotCapture.phase === 'visible';
  const screenshotButtonClass = [
    'archivebox-overlay__capture-button',
    (snapshot?.screenshot || snapshot?.viewport_screenshot) || screenshotCaptureVisible ? 'archivebox-overlay__capture-button--saved' : '',
    screenshotCaptureActive ? 'archivebox-overlay__capture-button--capturing' : '',
  ].filter(Boolean).join(' ');
  const savedScreenshotCount = Math.max(1, (snapshot?.screenshot || snapshot?.viewport_screenshot)?.parts?.length || 0);
  const screenshotButtonLabel = screenshotCaptureActive
    ? t("Stop $1/$2", screenshotCapture.captured, screenshotCapture.total || screenshotCapture.captured)
    : screenshotCaptureVisible && screenshotCapture.captured > 0
      ? `✓ ${t("Screenshot")} ${screenshotCapture.captured}/${screenshotCapture.total}`
      : (snapshot?.screenshot || snapshot?.viewport_screenshot)
        ? `✓ ${t("Screenshot")} ${savedScreenshotCount}`
        : t("Screenshot");

  if (!activePage) return (
    <section className="archivebox-overlay" aria-label={t("ArchiveBox save panel")}>
      <p role="status">{status}</p>
      {needsTabAccess && <button className="archivebox-overlay__capture-button" onClick={allowTabAccess}>{t("Allow tab access")}</button>}
    </section>
  );

  return (
    <section className="archivebox-overlay" aria-label={t("ArchiveBox save panel")} aria-busy={deleteBusy}>
      <div className="archivebox-overlay__page">
        <div className="archivebox-overlay__page-heading">
          <button className="archivebox-overlay__page-link archivebox-overlay__page-title" onClick={canViewOnServer ? viewRemoteSnapshot : openCurrentSnapshotInOptions} title={canViewOnServer ? t("View archived copy on server") : t("Show this URL in Saved URLs")}>
            <strong dir="auto" title={pageTitle}>{pageTitle}</strong>
            <span className="archivebox-overlay__page-url">
              <span className="archivebox-overlay__page-link--favicon" aria-hidden="true">
                {showPageFavicon ? (
                  <img src={pageFavicon || ''} alt="" onError={() => setFaviconFailed(true)} />
                ) : (
                  <span className="archivebox-overlay__favicon-placeholder" aria-hidden="true" />
                )}
              </span>
              <code dir="ltr" title={pageUrl}>{pageUrl}</code>
            </span>
          </button>
          {!deleted && <div className="archivebox-overlay__page-actions">
            <button className="archivebox-overlay__delete" onClick={() => removeSnapshot(true)} disabled={!snapshot || locked} title={t('Delete everywhere')} aria-label={t('Delete everywhere')}>
              <X size={24} strokeWidth={2} aria-hidden="true" />
            </button>
            <button className="archivebox-overlay__settings" onClick={() => openOptions()} title={t("Options")} aria-label={t("Options")}>
              <Settings size={24} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>}
        </div>
        {!deleted && !deleteBusy && <TagList className="archivebox-overlay__page-tags">
          {snapshot?.tags.map((tag) => (
            <TagChip key={tag} label={tag} onRemove={() => removeTag(tag)} removeTitle={t("Remove tag $1", tag)} />
          ))}
          {suggestions.map((tag) => (
            <TagChip key={tag} label={tag} suffix="+" variant="suggestion" onClick={() => addTag(tag)} />
          ))}
          {snapshot && localStatus !== 'removed' && (
            <TagInputChip
              value={input}
              placeholder={t("+ tag")}
              excludedTags={snapshot.tags}
              onCommit={addTag}
              onCancel={close}
              onChange={setInput}
              onBlur={(event) => {
                const nextTag = event.currentTarget.value.trim();
                if (nextTag) void addTag(nextTag);
              }}
              autoFocus
            />
          )}
        </TagList>}

      </div>

      {deleted ? <div className="archivebox-overlay__deleted">
        <h2>{deleted === 'everywhere' ? t('Deleted everywhere') : t('Removed locally')}</h2>
        <p>{deleted === 'everywhere' ? t('Restore saves a new capture of this page.') : t('Your server copy is unchanged. Restore brings back the local capture.')}</p>
        <div>{serverPicker}<button onClick={restoreSnapshot} disabled={locked} title={t('Restore')}>{t('Restore')}</button><button className="archivebox-overlay__options-icon" onClick={() => openOptions()} title={t('Options')} aria-label={t('Options')}><Settings size={24} strokeWidth={2} aria-hidden="true" /></button></div>
      </div> : !deleteBusy && <>
      <div className="archivebox-overlay__header">
        <div className="archivebox-overlay__capture-actions">
          <button
            className={screenshotButtonClass}
            onClick={() => captureLocalArtifact('screenshot')}
            disabled={suspended && !(snapshot?.screenshot || snapshot?.viewport_screenshot)}
            title={screenshotCaptureActive
              ? t("Cancel full-page screenshot capture and restore scroll position")
              : (snapshot?.screenshot || snapshot?.viewport_screenshot)
                ? t("Open saved screenshot")
                : suspended ? suspendedCaptureTitle
                  : t("Save a screenshot for this URL. Full-page scrolling may ask for optional scripting permission; denying it saves the visible area.")}
          >
            {screenshotButtonLabel}
          </button>
          {supportsMhtmlCapture ? (
            <button
              className={`archivebox-overlay__capture-button${snapshot?.mhtml ? ' archivebox-overlay__capture-button--saved' : ''}`}
              onClick={() => captureLocalArtifact('mhtml')}
              disabled={suspended && !snapshot?.mhtml}
              title={snapshot?.mhtml ? t("Open saved MHTML snapshot") : suspended ? suspendedCaptureTitle : t("Save an MHTML snapshot for this URL")}
            >
              {snapshot?.mhtml ? `✓ ${t("MHTML")}` : t("MHTML")}
            </button>
          ) : import.meta.env.BROWSER !== 'safari' && (
            <button
              className="archivebox-overlay__capture-button archivebox-overlay__capture-button--disabled"
              onClick={() => captureLocalArtifact('mhtml')}
              disabled={suspended}
              title={mhtmlUnsupportedMessage()}
            >
              {t("MHTML unavailable")}
            </button>
          )}
          {singleFileCompanion && <button
            className={`archivebox-overlay__capture-button${snapshot?.singlefile ? ' archivebox-overlay__capture-button--saved' : ''}`}
            onClick={() => captureLocalArtifact('singlefile')}
            disabled={suspended && !snapshot?.singlefile}
            title={snapshot?.singlefile ? t("Open saved SingleFile HTML snapshot") : suspended ? suspendedCaptureTitle : t("Save a SingleFile HTML snapshot for this URL")}
          >
            {snapshot?.singlefile ? `✓ ${t("SingleFile")}` : t("SingleFile")}
          </button>}
        </div>
        <div className="archivebox-overlay__crawl">
          <button
            className="archivebox-overlay__crawl-button"
            title={currentDepthLabel}
            aria-label={crawlButtonLabel}
            aria-expanded={crawlMenuOpen} disabled={locked}
            onClick={() => { setPersonaMenuOpen(false); setCrawlMenuOpen((open) => !open); }}
          >
            <span className="archivebox-overlay__crawl-label">{crawlButtonLabel}</span>
            <span className="archivebox-overlay__crawl-label--compact" aria-hidden="true">{t("Crawl")}{depth > 0 ? `: ${depth}` : ''}</span>
          </button>
          {crawlMenuOpen && (
            <div className="archivebox-overlay__crawl-menu" role="menu">
              {depthOptions.map((option) => (
                <button
                  key={option.value}
                  className={option.value === depth ? 'selected' : ''}
                  role="menuitem"
                  onClick={() => saveDepth(toArchiveDepth(option.value))}
                >
                  {option.label}
                </button>
              ))}
              <button
                type="button"
                role="menuitem"
                disabled={!server || server.server === localServer || !pageUrl}
                onClick={async () => {
                  setCrawlMenuOpen(false);
                  if (!confirmManualArchive(await getConfig(), [pageUrl])) return;
                  const url = archiveBoxDomainCrawlUrl(destination().server, pageUrl, selectedPersona);
                  void browser.tabs.create({ url }).catch(showPageError);
                }}
              >
                {t("Crawl entire domain")} <ExternalLink size={13} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
          <PersonaMenu key={server_id} lastSync={serverSync || lastSync.get(selectedPersona)} selected={selectedPersona} anonymous={anonymous} status={personaStatus}
            cookieCounts={cookieCounts} names={[...localCounts.keys(), ...serverPersonas.map(item => item.name)]} open={personaMenuOpen}
            disabled={!server || !snapshot || changingPersona || submitting || switching || deleteBusy}
            onToggle={() => { setCrawlMenuOpen(false); setPersonaMenuOpen(open => !open); }}
            onChange={changePersona} onAnonymous={() => void editCapture({ persona: anonymous })} />
          <button type="button" className={`archivebox-overlay__agent-button${agentTask ? ' archivebox-overlay__agent-button--submitted' : ''}`}
            aria-label={agentTask ? t("AI task submitted — open session") : t("Ask AI about this capture")}
            title={agentTask ? t("AI task submitted — open session") : t("Ask AI about this capture")}
            aria-expanded={agentTask ? undefined : agentOpen} aria-controls={agentTask ? undefined : 'capture-agent-form'}
            disabled={!server || !snapshot || agentSubmitting}
            onClick={() => {
              if (agentTask) void browser.tabs.create({ url: agentTask.session_url });
              else { setAgentOpen(open => !open); setCrawlMenuOpen(false); setPersonaMenuOpen(false); }
            }}>
            {agentSubmitting ? <LoaderCircle size={16} className="archivebox-overlay__agent-spinner" aria-hidden="true" />
              : agentTask ? <Check size={16} aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
          </button>
      </div>
      {agentOpen && <form id="capture-agent-form" className="archivebox-overlay__agent-form" onSubmit={submitCaptureTask} aria-label={t("AI capture task")} aria-busy={agentSubmitting}>
        <label htmlFor="capture-agent-task">{t("What should AI do with this capture?")}</label>
        <div>
          <input id="capture-agent-task" ref={agentInput} value={agentPrompt} maxLength={8000} required disabled={agentSubmitting}
            placeholder={t("Archive this whole site...")} onChange={event => setAgentPrompt(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setAgentOpen(false); } }} />
          <button type="submit" disabled={agentSubmitting || !agentPrompt.trim() || !agentCopy?.snapshot_id}>
            {agentSubmitting ? t("Sending…") : t("Send")}
          </button>
        </div>
        {!agentCopy?.snapshot_id && <small>{t("Waiting for this capture to be submitted…")}</small>}
        {agentError && <small role="alert" className="archivebox-overlay__persona-error">{agentError}</small>}
      </form>}

          {personasError && <small className="archivebox-overlay__persona-error">{t("Unable to load personas: $1", personasError)}</small>}
      <div className="archivebox-overlay__states" aria-label={t("Archive status")}>
        <div className="archivebox-overlay__state-row">
          <span className="archivebox-overlay__state-label">{t("Local")}</span>
          <span className={`archivebox-overlay__pill archivebox-overlay__pill--${localStatus}`}>
            {localStatus === 'saved' ? t("Saved") : localStatus === 'removed' ? t("Removed") : t("Unsaved")}
          </span>
          <button className="archivebox-overlay__action" onClick={() => removeSnapshot(false)} disabled={locked || localStatus !== 'saved'} title={t("Remove from local saved URLs")}>
            <Trash2 size={14} aria-hidden="true" />
          </button>
          <button className="archivebox-overlay__action" onClick={openCurrentSnapshotInOptions} disabled={localStatus !== 'saved'} title={t("Show in Saved URLs")}>
            <Eye size={15} aria-hidden="true" />
          </button>
        </div>
        {server && <div className="archivebox-overlay__state-row">
          {serverPicker || <span className="archivebox-overlay__state-label">{t("Server")}</span>}
          <span
            className={`archivebox-overlay__pill archivebox-overlay__pill--${remoteStatus}`}
            title={remoteDetail || undefined}
          >
            <span className="archivebox-overlay__pill-text">{remoteStatus === 'archived'
              ? submissionAge(snapshot?.remote_copies?.[server_id]?.submitted_at, now)
              : remoteStatus === 'checking'
                ? t("Checking server...")
              : remoteStatus === 'unavailable'
                ? t("Connection unavailable")
              : remoteStatus === 'sync_failed'
                ? t("Sync failed")
                : t("Not yet archived")}</span>
            {remoteStatus === 'archived'
              && confirmedRemoteId === snapshot?.remote_copies?.[server_id]?.snapshot_id
              && now - Date.parse(snapshot?.remote_copies?.[server_id]?.submitted_at || '') >= 120_000 && <button className="archivebox-overlay__resubmit" onClick={() => snapshot && sendToArchiveBox(snapshot.url, snapshot.tags, depth, snapshot.id, true, false)}>
              {t("Re-submit")}
            </button>}
          </span>
          {remoteStatus !== 'archived' ? (
            <>
              <button className="archivebox-overlay__action" onClick={syncRemoteSnapshot} disabled={locked || remoteStatus === 'checking'} title={t("Sync to ArchiveBox server")}>
                ↑
              </button>
              <span />
            </>
          ) : (
            <>
              <button className="archivebox-overlay__action" onClick={removeRemoteSnapshot} disabled={locked} title={t("Remove from ArchiveBox server")}>
                <Trash2 size={14} aria-hidden="true" />
              </button>
              {server?.server === localServer ? <span /> : <button className="archivebox-overlay__action" onClick={viewRemoteSnapshot} title={t("View archived copy on server")}>
                <Eye size={15} aria-hidden="true" />
              </button>}
            </>
          )}
        </div>}
      </div>
      </>}

      {status && (!deleted || ok === false) && <small role={ok === false ? 'alert' : 'status'} className={ok === false ? 'archivebox-overlay__status archivebox-overlay__status--error' : 'archivebox-overlay__status'}>
        <span />
        {status}
        {statusLink?.status === status ? (
          <a href={statusLink.href} target="_blank" rel="noreferrer">
            {statusLink.label}
          </a>
        ) : null}
      </small>}
    </section>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ArchiveBoxOverlay />
  </React.StrictMode>,
);
