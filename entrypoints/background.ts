import { confirmFromBackground } from '@/src/lib/manualArchive';
import { siteCookieSource, urlRulesMatch } from '@/src/lib/siteRules';
import { copySiteCookiesToPersona, handleActionMenu, rebuildActionMenus, saveCurrentTab } from '@/src/lib/actionMenu';
import { defaultServers, requireServer } from '@/src/lib/server_registry';
import { configureLocalRetention, withSnapshotArtifacts } from '@/src/lib/retention';
import { configureCookieSync } from '@/src/lib/cookieSync';
import { editSubmittedCapture, hasServerHostPermission, submitAgentTask, findSubmittedSnapshot, removeFreshOwnedCapture, submitSnapshot, addToArchiveBox, archiveBoxServerUrlMatches, archiveBoxSnapshotUrl, isArchiveablePageUrl, isConfiguredArchiveBoxUrl, removeFromArchiveBox, supportsArchiveBoxApi, testApiKey, testServerUrl } from '@/src/lib/archivebox';
import { archiveableTabPage } from '@/src/lib/archiveboxUrlExclusions';
import { singleFileCompanion, singleFileCaptureUnavailableMessage, mhtmlUnsupportedMessage, supportsMhtmlCapture } from '@/src/lib/browserCapabilities';
import { setUiLanguage, t } from '@/src/lib/i18n';
import { addSnapshots, appendSnapshotScreenshotParts, cropScreenshot, ensureSnapshot, getSnapshot, latestSnapshotForUrl, updateSnapshot, writeSnapshotMhtmlBytes, writeSnapshotScreenshot, writeSnapshotScreenshotParts, writeSnapshotSingleFileHtml } from '@/src/lib/models';
import { createSnapshot } from '@/src/lib/snapshots';
import { getArchiveBoxServerUrl, getConfig, getPersonas, setConfig, updateServer } from '@/src/lib/storage';
import { maxScreenshotPngDimensionPixels } from '@/src/lib/types';
import type { RuntimeMessage, RuntimeResponse, Snapshot, SnapshotMhtml, SnapshotScreenshot, SnapshotSingleFile } from '@/src/lib/types';
import { ensureArtifactSnapshotId, uploadSnapshotCaptureArtifactsToArchiveBox } from '@/src/lib/archiveboxArtifacts';
import { compactUuid } from '@/src/lib/uuid';

type PageMetrics = {
  viewportWidth: number;
  viewportHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  originalX: number;
  originalY: number;
};

type ScrollResult = PageMetrics & {
  scrollX: number;
  scrollY: number;
  userCanceled?: boolean;
};

type ChromeRuntimeApi = {
  lastError?: {
    message?: string;
  };
};

type ChromePageCaptureApi = {
  saveAsMHTML(
    details: { tabId: number },
    callback?: (mhtmlData?: Blob) => void,
  ): Promise<Blob | undefined> | void;
};

type ScriptingApi = {
  executeScript<T = unknown>(details:
    | {
      target: { tabId: number };
      files: string[];
    }
    | {
      target: { tabId: number };
      func: () => T;
    }
  ): Promise<Array<{ result?: T }>>;
};

type CaptureArtifactOptions = {
  screenshot?: boolean;
  viewportScreenshot?: boolean;
  mhtml?: boolean;
  singlefile?: boolean;
};

type ScreenshotPartCanvas = {
  canvas: OffscreenCanvas;
  context: OffscreenCanvasRenderingContext2D;
  height: number;
  width: number;
  xStart: number;
  yStart: number;
};

const minCaptureVisibleTabIntervalMs = 700;
const maxFullPageScreenshotScrollCaptures = 20;
const testScreenshotPngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
let captureVisibleTabReadyAt = 0;
let captureVisibleTabQueue: Promise<void> = Promise.resolve();
const canceledScreenshotCaptures = new Set<string>();
const completedCanceledScreenshotCaptures = new Set<string>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

async function withCaptureVisibleTabQuota<T>(task: () => Promise<T>): Promise<T> {
  const previous = captureVisibleTabQueue;
  let releaseQueue: () => void = () => undefined;
  captureVisibleTabQueue = new Promise((resolve) => {
    releaseQueue = resolve;
  });

  await previous.catch(() => undefined);
  try {
    const waitMs = Math.max(0, captureVisibleTabReadyAt - Date.now());
    if (waitMs > 0) await sleep(waitMs);
    captureVisibleTabReadyAt = Date.now() + minCaptureVisibleTabIntervalMs;

    try {
      return await task();
    } catch (error) {
      if (!errorMessage(error).includes('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND')) {
        throw error;
      }
      await sleep(minCaptureVisibleTabIntervalMs * 2);
      captureVisibleTabReadyAt = Date.now() + minCaptureVisibleTabIntervalMs;
      return task();
    }
  } finally {
    releaseQueue();
  }
}

function getChromeApis(): {
  pageCapture?: ChromePageCaptureApi;
  runtime?: ChromeRuntimeApi;
} {
  return (globalThis as unknown as {
    chrome?: {
      pageCapture?: ChromePageCaptureApi;
      runtime?: ChromeRuntimeApi;
    };
  }).chrome || {};
}

function getScriptingApi(): ScriptingApi | undefined {
  return (browser as unknown as { scripting?: ScriptingApi }).scripting;
}

function chromeLastError(): string {
  return getChromeApis().runtime?.lastError?.message || '';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function blobToArrayBuffer(blob: Blob, label: string): Promise<ArrayBuffer> {
  try {
    return await blob.arrayBuffer();
  } catch (arrayBufferError) {
    if (typeof FileReader === 'function') {
      try {
        return await new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(reader.error || arrayBufferError);
          reader.onload = () => {
            if (reader.result instanceof ArrayBuffer) resolve(reader.result);
            else reject(new Error(t("Unable to read $1 as binary data.", label)));
          };
          reader.readAsArrayBuffer(blob);
        });
      } catch {
        // Try one more standards-based path below; Chromium can represent large
        // blobs with temporary files, and one reader may fail while another works.
      }
    }

    try {
      return await new Response(blob).arrayBuffer();
    } catch (responseError) {
      throw new Error(t("Failed to read $1: $2", label, errorMessage(responseError || arrayBufferError)));
    }
  }
}

async function refreshUiLanguage(): Promise<void> {
  const { ui_language } = await getConfig();
  setUiLanguage(ui_language);
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header = '', base64 = ''] = dataUrl.split(',');
  const mimeType = header.match(/^data:(.*?);base64$/)?.[1] || 'image/png';
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  return new Blob([bytes], { type: mimeType });
}

async function usesFastTestCapture(): Promise<boolean> {
  const { archivebox_test_fast_capture = false } = await browser.storage.local.get('archivebox_test_fast_capture');
  return archivebox_test_fast_capture === true;
}

function capturePositions(size: number, viewportSize: number): number[] {
  if (size <= viewportSize) return [0];
  const positions: number[] = [];
  for (let position = 0; position < size; position += viewportSize) {
    positions.push(position);
  }
  const finalPosition = Math.max(0, size - viewportSize);
  if (positions[positions.length - 1] !== finalPosition) positions.push(finalPosition);
  return positions;
}

function createScreenshotPartCanvases(width: number, height: number): ScreenshotPartCanvas[] {
  const parts: ScreenshotPartCanvas[] = [];
  for (let yStart = 0; yStart < height; yStart += maxScreenshotPngDimensionPixels) {
    const partHeight = Math.min(maxScreenshotPngDimensionPixels, height - yStart);
    for (let xStart = 0; xStart < width; xStart += maxScreenshotPngDimensionPixels) {
      const partWidth = Math.min(maxScreenshotPngDimensionPixels, width - xStart);
      const canvas = new OffscreenCanvas(partWidth, partHeight);
      const context = canvas.getContext('2d');
      if (!context) throw new Error(t("Unable to prepare screenshot canvas."));
      parts.push({ canvas, context, height: partHeight, width: partWidth, xStart, yStart });
    }
  }
  return parts;
}

function drawBitmapIntoScreenshotParts(
  parts: ScreenshotPartCanvas[],
  bitmap: ImageBitmap,
  sourceWidth: number,
  sourceHeight: number,
  destinationX: number,
  destinationY: number,
  destinationWidth: number,
  destinationHeight: number,
): void {
  const destinationRight = destinationX + destinationWidth;
  const destinationBottom = destinationY + destinationHeight;

  for (const part of parts) {
    const intersectLeft = Math.max(destinationX, part.xStart);
    const intersectTop = Math.max(destinationY, part.yStart);
    const intersectRight = Math.min(destinationRight, part.xStart + part.width);
    const intersectBottom = Math.min(destinationBottom, part.yStart + part.height);
    if (intersectLeft >= intersectRight || intersectTop >= intersectBottom) continue;

    const intersectWidth = intersectRight - intersectLeft;
    const intersectHeight = intersectBottom - intersectTop;
    const sourceX = ((intersectLeft - destinationX) / destinationWidth) * sourceWidth;
    const sourceY = ((intersectTop - destinationY) / destinationHeight) * sourceHeight;
    const sourceSliceWidth = (intersectWidth / destinationWidth) * sourceWidth;
    const sourceSliceHeight = (intersectHeight / destinationHeight) * sourceHeight;

    part.context.drawImage(
      bitmap,
      sourceX,
      sourceY,
      sourceSliceWidth,
      sourceSliceHeight,
      intersectLeft - part.xStart,
      intersectTop - part.yStart,
      intersectWidth,
      intersectHeight,
    );
  }
}

async function writeBitmapScreenshotParts(
  snapshot: Snapshot,
  bitmap: ImageBitmap,
  width: number,
  height: number,
  viewport = false,
): Promise<SnapshotScreenshot> {
  const partCanvases = createScreenshotPartCanvases(width, height);
  drawBitmapIntoScreenshotParts(
    partCanvases,
    bitmap,
    width,
    height,
    0,
    0,
    width,
    height,
  );
  const partBlobs = await Promise.all(partCanvases.map(async (part) => ({
    blob: await part.canvas.convertToBlob({ type: 'image/png' }),
    x: part.xStart,
    y: part.yStart,
    width: part.canvas.width,
    height: part.canvas.height,
  })));
  return writeSnapshotScreenshotParts(snapshot, partBlobs, width, height, viewport);
}

async function captureVisibleTabPng(tab: Browser.tabs.Tab, url: string): Promise<Blob> {
  if (typeof browser.tabs.captureVisibleTab !== 'function') {
    throw new Error(t("Screenshot capture is not available in this browser."));
  }
  const dataUrl = await withCaptureVisibleTabQuota(async () => {
    const [visible] = await browser.tabs.query({ active: true, windowId: tab.windowId });
    if (visible?.id !== tab.id || visible?.url !== url || visible.discarded || (visible.pendingUrl && visible.pendingUrl !== url)) {
      throw new Error(t("The tab is unavailable for local capture."));
    }
    return browser.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  });
  return dataUrlToBlob(dataUrl);
}

async function captureVisibleScreenshot(tab: Browser.tabs.Tab, snapshot: Snapshot, viewport = false): Promise<SnapshotScreenshot> {
  if (typeof tab.id !== 'number') throw new Error(t("No tab ID available for screenshot capture."));
  if (typeof tab.windowId !== 'number') throw new Error(t("No window ID available for screenshot capture."));
  if (typeof createImageBitmap !== 'function') {
    throw new Error(t("Screenshot capture is not available in this browser."));
  }
  const current = await browser.tabs.get(tab.id);
  if (current.url !== snapshot.url || current.discarded) throw new Error(t("The tab is unavailable for local capture."));
  await browser.tabs.update(tab.id, { active: true }).catch(() => undefined);
  const blob = await captureVisibleTabPng(tab, snapshot.url);
  const bitmap = await createImageBitmap(blob);
  const width = bitmap.width;
  const height = bitmap.height;
  if (width > maxScreenshotPngDimensionPixels || height > maxScreenshotPngDimensionPixels) {
    const screenshot = await writeBitmapScreenshotParts(snapshot, bitmap, width, height, viewport);
    bitmap.close();
    return screenshot;
  }
  bitmap.close();
  return writeSnapshotScreenshot(snapshot, blob, width, height, viewport);
}

function screenshotProgressTotal(metrics: PageMetrics | ScrollResult, captured: number): number {
  const scrollY = 'scrollY' in metrics ? metrics.scrollY : 0;
  const remainingHeight = Math.max(0, metrics.scrollHeight - scrollY - metrics.viewportHeight);
  const remainingScrolls = Math.ceil(remainingHeight / Math.max(1, metrics.viewportHeight));
  return Math.min(1 + maxFullPageScreenshotScrollCaptures, Math.max(captured, captured + remainingScrolls));
}

function sendScreenshotProgress(
  snapshot_id: string,
  captured: number,
  total: number,
  phase: 'visible' | 'scrolling' | 'done' | 'canceled',
): void {
  browser.runtime.sendMessage<RuntimeMessage>({
    type: 'screenshot_capture_progress',
    snapshot_id,
    captured,
    total: Math.max(captured, total),
    phase,
  }).catch(() => undefined);
}

async function ensureArchiveBoxContentScript(tab: Browser.tabs.Tab): Promise<void> {
  if (!tab.id) throw new Error(t("No tab ID available."));
  const permitted = await browser.permissions.contains({ permissions: ['scripting'] }).catch(() => true);
  if (!permitted) {
    throw new Error(t("Screenshot capture permission denied"));
  }

  const scripting = getScriptingApi();
  if (!scripting) {
    throw new Error(t("The scripting API is not available in this browser."));
  }

  await scripting.executeScript({
    target: { tabId: tab.id },
    files: ['content-scripts/archivebox.js'],
  });
}

async function measureScreenshotPage(tab: Browser.tabs.Tab): Promise<PageMetrics> {
  if (!tab.id) throw new Error(t("No tab ID available."));
  if (tab.discarded || !isArchiveablePageUrl(tab.url || '')) throw new Error(t("The tab is unavailable for local capture."));
  const scripting = getScriptingApi();
  if (!scripting) {
    throw new Error(t("The scripting API is not available in this browser."));
  }

  const [result] = await scripting.executeScript<PageMetrics>({
    target: { tabId: tab.id },
    func: () => {
      const documentElement = document.documentElement;
      const body = document.body;
      return {
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        scrollWidth: Math.max(
          documentElement.scrollWidth,
          body?.scrollWidth || 0,
          documentElement.clientWidth,
        ),
        scrollHeight: Math.max(
          documentElement.scrollHeight,
          body?.scrollHeight || 0,
          documentElement.clientHeight,
        ),
        originalX: window.scrollX,
        originalY: window.scrollY,
      };
    },
  });
  if (!result?.result) throw new Error(t("Unable to measure page for screenshot capture."));
  return result.result;
}

async function attachScreenshotToSnapshot(snapshot_id: string, screenshot: SnapshotScreenshot, viewport = false): Promise<void> {
  await updateSnapshot(snapshot_id, (snapshot) => ({ ...snapshot, [viewport ? 'viewport_screenshot' : 'screenshot']: screenshot }));
}

async function attachMhtmlToSnapshot(snapshot_id: string, mhtml: SnapshotMhtml): Promise<void> {
  await updateSnapshot(snapshot_id, (snapshot) => ({ ...snapshot, mhtml }));
}

async function attachSingleFileToSnapshot(snapshot_id: string, singlefile: SnapshotSingleFile): Promise<void> {
  await updateSnapshot(snapshot_id, (snapshot) => ({ ...snapshot, singlefile }));
}

async function captureFullPageScreenshot(tab: Browser.tabs.Tab, snapshot: Snapshot): Promise<SnapshotScreenshot> {
  if (!tab.id) throw new Error(t("No tab ID available for screenshot capture."));
  if (typeof tab.windowId !== 'number') throw new Error(t("No window ID available for screenshot capture."));
  if (typeof createImageBitmap !== 'function') {
    throw new Error(t("Full-page screenshot stitching is not available in this browser."));
  }
  await ensureArchiveBoxContentScript(tab);

  const metrics = await browser.tabs.sendMessage<RuntimeMessage, PageMetrics>(tab.id as number, {
    type: 'screenshot_get_metrics',
  });

  const viewportWidth = Math.max(1, Math.floor(metrics.viewportWidth));
  const viewportHeight = Math.max(1, Math.floor(metrics.viewportHeight));
  const pageWidth = Math.max(viewportWidth, Math.floor(metrics.scrollWidth));
  const pageHeight = Math.max(viewportHeight, Math.floor(metrics.scrollHeight));
  // A recapture replaces the previous numbered sequence. Appending to it
  // would display both runs and upload obsolete pages from the first one.
  const baseScreenshot = await captureVisibleScreenshot(tab, snapshot);
  if (pageWidth <= viewportWidth && pageHeight <= viewportHeight) return baseScreenshot;
  await attachScreenshotToSnapshot(snapshot.id, baseScreenshot);

  const capturedPositions = new Set<string>();
  const partBlobs: Array<{ blob: Blob; x: number; y: number; width: number; height: number }> = [];
  let outputWidth = baseScreenshot.width;
  let outputHeight = 0;
  let scrollTargetY = 0;
  let canceled = false;
  sendScreenshotProgress(snapshot.id, 1, screenshotProgressTotal(metrics, 1), 'scrolling');

  try {
    for (let scrollCount = 0; scrollCount < maxFullPageScreenshotScrollCaptures; scrollCount += 1) {
      if (canceledScreenshotCaptures.has(snapshot.id)) {
        canceled = true;
        break;
      }

      const scroll = await browser.tabs.sendMessage<RuntimeMessage, ScrollResult>(tab.id as number, {
        type: 'screenshot_scroll',
        x: 0,
        y: scrollTargetY,
      });
      if (scroll.userCanceled) {
        canceled = true;
        break;
      }
      const key = `${scroll.scrollX}:${scroll.scrollY}`;
      if (capturedPositions.has(key)) break;
      capturedPositions.add(key);

      const blob = await captureVisibleTabPng(tab, snapshot.url);
      const bitmap = await createImageBitmap(blob);
      try {
        // The last scroll clamps to the bottom of the document. Crop in
        // bitmap pixels before saving, so local viewing, exports and server
        // uploads all get the same non-overlapping strips, even on HiDPI.
        const scale = bitmap.height / scroll.viewportHeight;
        const top = Math.round(scroll.scrollY * scale);
        const overlap = outputHeight - top;
        if (overlap < 0 || overlap >= bitmap.height) break;
        const height = bitmap.height - overlap;
        const width = bitmap.width;
        partBlobs.push({
          blob: overlap ? await cropScreenshot(bitmap, overlap) : blob,
          x: 0, y: outputHeight, width, height,
        });
        outputWidth = Math.max(outputWidth, width);
        outputHeight += height;
      } finally {
        bitmap.close();
      }

      const captured = 1 + partBlobs.length;
      const total = screenshotProgressTotal(scroll, captured);
      sendScreenshotProgress(snapshot.id, captured, total, 'scrolling');

      const refreshedMetrics = await browser.tabs.sendMessage<RuntimeMessage, PageMetrics>(tab.id as number, {
        type: 'screenshot_get_metrics',
      }).catch(() => scroll);
      const bottomY = Math.max(0, refreshedMetrics.scrollHeight - refreshedMetrics.viewportHeight);
      if (scroll.scrollY >= bottomY) break;
      scrollTargetY = Math.min(bottomY, scroll.scrollY + refreshedMetrics.viewportHeight);
    }
  } finally {
    await browser.tabs.sendMessage<RuntimeMessage, unknown>(tab.id, {
      type: 'screenshot_restore_scroll',
      x: metrics.originalX,
      y: metrics.originalY,
    }).catch(() => undefined);
    canceledScreenshotCaptures.delete(snapshot.id);
  }

  if (partBlobs.length === 0) {
    if (canceled) {
      completedCanceledScreenshotCaptures.add(snapshot.id);
      sendScreenshotProgress(snapshot.id, 1, 1, 'canceled');
    }
    return baseScreenshot;
  }
  const screenshot = await appendSnapshotScreenshotParts(snapshot, baseScreenshot, partBlobs, outputWidth, outputHeight);
  if (canceled) completedCanceledScreenshotCaptures.add(snapshot.id);
  sendScreenshotProgress(
    snapshot.id,
    screenshot.parts?.length || 1,
    screenshot.parts?.length || 1,
    canceled ? 'canceled' : 'done',
  );
  return screenshot;
}

async function captureMhtml(tab: Browser.tabs.Tab, snapshot: Snapshot): Promise<SnapshotMhtml> {
  if (!tab.id) throw new Error(t("No tab ID available for MHTML capture."));
  if (!supportsMhtmlCapture) throw new Error(mhtmlUnsupportedMessage());
  const hasPermission = await browser.permissions.contains({ permissions: ['pageCapture'] }).catch(() => false);
  if (!hasPermission) throw new Error(t("MHTML capture permission denied"));

  const pageCapture = getChromeApis().pageCapture;
  if (!pageCapture) {
    throw new Error(t("MHTML capture is not available in this browser."));
  }

  // Re-check the tab right before capturing: the user may have navigated away
  // (to the same-but-different or a non-capturable page) or closed the tab while
  // a previous step (permission prompt, screenshot scroll, server upload) was
  // running. Capturing a stale or navigating tab is what produces "Cannot find
  // the tab for this request"; capturing a navigated tab would also save the
  // wrong page's bytes under this snapshot's URL, so require the URL to match.
  const liveTab = await browser.tabs.get(tab.id).catch(() => null);
  if (!liveTab || typeof liveTab.id !== 'number') {
    throw new Error(t("The tab is no longer available for MHTML capture."));
  }
  if (liveTab.discarded || !isArchiveablePageUrl(liveTab.url || '')) {
    throw new Error(t("This page cannot be captured as MHTML."));
  }
  if (liveTab.url !== snapshot.url || (liveTab.pendingUrl && liveTab.pendingUrl !== snapshot.url)) {
    throw new Error(t("The tab navigated to a different page before MHTML capture."));
  }
  if (liveTab.status && liveTab.status !== 'complete') {
    throw new Error(t("The tab is still loading and cannot be captured yet."));
  }

  const tabId = liveTab.id;
  // Root cause (traced empirically): chrome.pageCapture.saveAsMHTML
  // intermittently hands an MV3 service worker a Blob whose backing temp file
  // Chromium has already deleted. The Blob still reports the correct `size`
  // (cached metadata), but every read method -- arrayBuffer(), Response(blob),
  // FileReader, Response(blob.stream()) -- fails identically with "A requested
  // file or directory could not be found" (surfaced through fetch as "Failed to
  // fetch"), and the same Blob never becomes readable no matter how long we
  // wait. It is independent of read method, read timing, and how long the page
  // has been settled. Because the file is gone, the only recovery is to ask the
  // browser for a brand new capture (fresh file). A re-capture reads cleanly, so
  // retry the whole capture a few times on that specific transient failure.
  // Captures are serialized (see saveAsMhtmlBytes) so two captures never run at
  // once and tear down each other's temp file.
  const maxAttempts = 3;
  let bytes: ArrayBuffer | undefined;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (attempt > 0) {
      const stillThere = await browser.tabs.get(tabId).catch(() => null);
      if (stillThere?.url !== snapshot.url || stillThere.discarded || (stillThere.pendingUrl && stillThere.pendingUrl !== snapshot.url)) {
        throw new Error(t("The tab is no longer available for MHTML capture."));
      }
    }
    try {
      bytes = await saveAsMhtmlBytes(pageCapture, tabId);
      break;
    } catch (error) {
      lastError = error;
      if (!isTransientMhtmlReadError(error)) throw new Error(errorMessage(error));
    }
  }
  if (!bytes) throw new Error(errorMessage(lastError));

  return writeSnapshotMhtmlBytes(snapshot, bytes);
}

// A failed read of a saveAsMHTML Blob whose backing temp file vanished. These
// are recoverable by re-capturing; other errors (permission, missing tab) are
// not, so we must not retry those.
function isTransientMhtmlReadError(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase();
  return message.includes('failed to fetch')
    || message.includes('could not be found')
    || message.includes('failed to read');
}

let mhtmlCaptureQueue: Promise<unknown> = Promise.resolve();

// Reads one MHTML capture as bytes, serialized so concurrent captures (for
// example an auto-archive on page load overlapping a manual save) never run at
// the same time and tear down each other's blob handle.
function saveAsMhtmlBytes(pageCapture: ChromePageCaptureApi, tabId: number): Promise<ArrayBuffer> {
  const run = mhtmlCaptureQueue.catch(() => undefined).then(() => new Promise<ArrayBuffer>((resolve, reject) => {
    pageCapture.saveAsMHTML({ tabId }, (mhtmlData) => {
      const error = chromeLastError();
      if (error) {
        reject(new Error(`chrome.pageCapture.saveAsMHTML failed: ${error}`));
        return;
      }
      if (!mhtmlData) {
        reject(new Error(t("MHTML capture returned an empty file.")));
        return;
      }
      blobToArrayBuffer(mhtmlData, t("generated MHTML data")).then(resolve, reject);
    });
  }));
  mhtmlCaptureQueue = run.catch(() => undefined);
  return run;
}

type SingleFileCaptureResult = {
  content?: string;
  filename?: string;
  error?: string;
};

class SingleFileUnavailableError extends Error {}

function describeSingleFileCaptureError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/receiving end does not exist|extension (?:was )?not found/i.test(message)) {
    return new SingleFileUnavailableError(singleFileCaptureUnavailableMessage());
  }
  if (message === 'SingleFile capture was not approved for this extension') {
    return new Error(t("Allow ArchiveBox in SingleFile’s External capture API settings, then try again."));
  }
  return new Error(message);
}

async function captureSingleFileHtml(tab: Browser.tabs.Tab, snapshot: Snapshot): Promise<SnapshotSingleFile> {
  if (!tab.id || tab.url !== snapshot.url || !isArchiveablePageUrl(tab.url)) {
    throw new Error(t("The tab is no longer available for SingleFile capture."));
  }
  if (!singleFileCompanion) throw new Error(t("SingleFile capture is not available in this browser."));
  const { singlefile_extension_id } = await getConfig();
  const sendExternalMessage = browser.runtime.sendMessage as unknown as (
    extensionId: string, message: unknown,
  ) => Promise<SingleFileCaptureResult | false | null | undefined>;

  let pageData: SingleFileCaptureResult | false | null | undefined;
  try {
    pageData = await sendExternalMessage(singlefile_extension_id.trim() || singleFileCompanion.id, {
      method: 'capture-page',
      tabId: tab.id,
      displayName: 'ArchiveBox',
    });
  } catch (error) {
    throw describeSingleFileCaptureError(error);
  }
  // Firefox rejects; SingleFile's Chromium listener returns the same reason in a reply.
  if (pageData == null) throw new SingleFileUnavailableError(t("Install or update SingleFile to version 1.40 or later."));
  if (pageData && pageData.error) throw describeSingleFileCaptureError(pageData.error);
  if (!pageData || typeof pageData.content !== 'string' || !pageData.content) {
    throw new Error(t("SingleFile capture returned an empty file."));
  }
  const currentTab = await browser.tabs.get(tab.id).catch(() => null);
  if (currentTab?.url !== snapshot.url) throw new Error(t("The tab is no longer available for SingleFile capture."));
  return writeSnapshotSingleFileHtml(snapshot, pageData.content, pageData.filename);
}

async function captureAndAttachSnapshotScreenshot(
  tab: Browser.tabs.Tab,
  snapshot: Snapshot,
  fullPage = true,
): Promise<SnapshotScreenshot> {
  return withSnapshotArtifacts(snapshot.id, async () => {
    if (tab.discarded || tab.url !== snapshot.url) throw new Error(t("The tab is unavailable for local capture."));
    if (!(await getSnapshot(snapshot.id))) throw new Error(t("Saved snapshot not found."));
    if (await usesFastTestCapture()) {
      const screenshot = await writeSnapshotScreenshot(snapshot, dataUrlToBlob(testScreenshotPngDataUrl), 1, 1, !fullPage);
      await attachScreenshotToSnapshot(snapshot.id, screenshot, !fullPage);
      return screenshot;
    }

    let screenshot: SnapshotScreenshot;
    if (!fullPage) {
      screenshot = await captureVisibleScreenshot(tab, snapshot, true);
    } else {
      try {
        screenshot = await captureFullPageScreenshot(tab, snapshot);
      } catch (error) {
        console.warn(`Falling back to visible-area screenshot for ${snapshot.url}:`, error);
        screenshot = await captureVisibleScreenshot(tab, snapshot);
      }
    }
    await attachScreenshotToSnapshot(snapshot.id, screenshot, !fullPage);
    console.info(`ArchiveBox: saved screenshot for ${snapshot.url}`);
    return screenshot;
  });
}

async function captureAndAttachSnapshotMhtml(
  tab: Browser.tabs.Tab,
  snapshot: Snapshot,
): Promise<SnapshotMhtml> {
  return withSnapshotArtifacts(snapshot.id, async () => {
    if (tab.discarded || tab.url !== snapshot.url) throw new Error(t("The tab is unavailable for local capture."));
    if (!(await getSnapshot(snapshot.id))) throw new Error(t("Saved snapshot not found."));
    if (await usesFastTestCapture()) {
      const bytes = new TextEncoder().encode([
        'MIME-Version: 1.0',
        'Content-Type: text/html; charset=utf-8',
        '',
        '<!doctype html><title>ArchiveBox test MHTML</title><p>archivebox-popup-integration-fixture</p>',
      ].join('\r\n')).buffer;
      const mhtml = await writeSnapshotMhtmlBytes(snapshot, bytes);
      await attachMhtmlToSnapshot(snapshot.id, mhtml);
      snapshot.mhtml = mhtml;
      return mhtml;
    }

    const mhtml = await captureMhtml(tab, snapshot);
    await attachMhtmlToSnapshot(snapshot.id, mhtml);
    snapshot.mhtml = mhtml;
    console.info(`ArchiveBox: saved MHTML for ${snapshot.url}`);
    return mhtml;
  });
}

async function captureAndAttachSnapshotSingleFile(
  tab: Browser.tabs.Tab,
  snapshot: Snapshot,
): Promise<SnapshotSingleFile> {
  return withSnapshotArtifacts(snapshot.id, async () => {
    if (tab.discarded || tab.url !== snapshot.url) throw new Error(t("The tab is unavailable for local capture."));
    if (!(await getSnapshot(snapshot.id))) throw new Error(t("Saved snapshot not found."));
    const singlefile = await captureSingleFileHtml(tab, snapshot);
    await attachSingleFileToSnapshot(snapshot.id, singlefile);
    snapshot.singlefile = singlefile;
    console.info(`ArchiveBox: saved SingleFile HTML for ${snapshot.url}`);
    return singlefile;
  });
}

async function captureAndAttachSnapshotArtifacts(
  tab: Browser.tabs.Tab,
  snapshot: Snapshot,
  options: CaptureArtifactOptions,
): Promise<void> {
  const errors: string[] = [];
  if (options.viewportScreenshot) {
    await captureAndAttachSnapshotScreenshot(tab, snapshot, false).catch((error) => {
      errors.push(errorMessage(error));
      console.error(`Failed to capture viewport screenshot for ${snapshot.url}:`, error);
    });
  }

  if (options.mhtml) {
    await captureAndAttachSnapshotMhtml(tab, snapshot).catch((error) => {
      errors.push(errorMessage(error));
      console.error(`Failed to capture MHTML for ${snapshot.url}:`, error);
    });
  }

  if (options.singlefile) {
    await captureAndAttachSnapshotSingleFile(tab, snapshot).catch((error) => {
      errors.push(errorMessage(error));
      console.error(`Failed to capture SingleFile HTML for ${snapshot.url}:`, error);
    });
  }

  if (options.screenshot) {
    await captureAndAttachSnapshotScreenshot(tab, snapshot, true).catch((error) => {
      errors.push(errorMessage(error));
      console.error(`Failed to capture screenshot for ${snapshot.url}:`, error);
    });
  }
  if (errors.length) throw new Error(errors.join('; '));
}

async function configuredCaptureOptions(snapshot: Snapshot, created: boolean): Promise<CaptureArtifactOptions> {
  const {
    save_screenshots_locally,
    save_viewport_screenshots_locally,
    save_mhtml_locally,
    save_singlefile_locally,
  } = await getConfig();
  const wantsScreenshot = save_screenshots_locally && (created || !snapshot.screenshot);
  const wantsViewportScreenshot = save_viewport_screenshots_locally && (created || !snapshot.viewport_screenshot);
  const wantsMhtml = supportsMhtmlCapture && save_mhtml_locally && (created || !snapshot.mhtml);
  const wantsSingleFile = save_singlefile_locally && (created || !snapshot.singlefile);

  if (!wantsScreenshot && !wantsViewportScreenshot && !wantsMhtml && !wantsSingleFile) return {};

  return {
    screenshot: wantsScreenshot,
    viewportScreenshot: wantsViewportScreenshot,
    mhtml: wantsMhtml,
    singlefile: wantsSingleFile,
  };
}

async function captureConfiguredSnapshotArtifacts(
  tab: Browser.tabs.Tab,
  snapshot: Snapshot,
  created: boolean,
): Promise<void> {
  const options = await configuredCaptureOptions(snapshot, created);
  if (!options.screenshot && !options.viewportScreenshot && !options.mhtml && !options.singlefile) return;
  await captureAndAttachSnapshotArtifacts(tab, snapshot, options);
}

async function shouldAutoArchive(url: string): Promise<boolean> {
  try {
    if (!isArchiveablePageUrl(url)) return false;
    const config = await getConfig();
    const { enable_auto_archive, match_urls, exclude_urls } = config;
    if (!enable_auto_archive || (!match_urls.trim() && !config.match_url_presets.length)) return false;
    if (config.servers.some((server) => server.server && archiveBoxServerUrlMatches(server.server, url))) return false;

    if (!urlRulesMatch(match_urls, url, config.match_url_presets)) return false;
    if (urlRulesMatch(exclude_urls, url, config.exclude_url_presets)) return false;

    return true;
  } catch (error) {
    console.error('Error checking auto-archive patterns:', error);
    return false;
  }
}

async function syncSnapshotToServer(snapshot: Snapshot, tabId?: number): Promise<boolean> {
  const server = defaultServers(await getConfig())[0];
  if (!server?.policy.upload_metadata_to_server) return false;
  try {
    await submitSnapshot(server, snapshot, undefined, undefined, undefined, tabId);
    return true;
  } catch (error) {
    console.warn(`ArchiveBox: submission to ${server.id} failed: ${errorMessage(error)}`);
    return false;
  }
}

async function autoArchive(
  _tabId: number,
  changeInfo: { status?: string },
  tab: Browser.tabs.Tab,
): Promise<void> {
  if (changeInfo.status !== 'complete' || !tab.url || tab.discarded) return;
  if (!isArchiveablePageUrl(tab.url)) return;

  // Runs for every page load, enabled or not, so it only reads the config
  // before deciding; the saved-URL check is an indexed lookup in addSnapshots.
  if (!(await shouldAutoArchive(tab.url))) return;

  const snapshot = createSnapshot(
    tab.url,
    ['auto-archived'],
    tab.title || '',
    tab.favIconUrl || null,
  );
  if (!(await addSnapshots([snapshot], { skipSavedUrls: true })).length) return;
  console.info(`ArchiveBox: auto-archiving ${snapshot.url}`);

  await captureConfiguredSnapshotArtifacts(tab, snapshot, true).catch((error) => {
    console.error(`Failed to capture local artifacts for ${snapshot.url}:`, error);
  });
  // Capture can outlive a settings change. Do not submit a URL after the user
  // disables automatic archiving or excludes it while its capture is running.
  if (!(await shouldAutoArchive(snapshot.url))) return;
  await syncSnapshotToServer(snapshot, tab.id);
}

async function saveTab(tab: Browser.tabs.Tab, tags: string[] = []): Promise<boolean> {
  if (!tab.id || !tab.url || tab.incognito) return false;
  // Consent belongs to the reviewed page. A different tab or a navigation
  // during the dialog or a multi-tab save needs a separate decision.
  const current = await browser.tabs.get(tab.id).catch(() => undefined);
  if (!current || current.url !== tab.url || current.incognito || current.windowId !== tab.windowId
    || (current.pendingUrl && current.pendingUrl !== tab.url)) return false;
  const page = archiveableTabPage(tab);
  if (!page || await isConfiguredArchiveBoxUrl(page.url)) return false;
  try {
    const saved = await ensureSnapshot(createSnapshot(page.url, [], page.title, page.favIconUrl));
    let snapshot = saved.snapshot;
    if (tags.length) {
      const tagged = await updateSnapshot(snapshot.id, item => ({ ...item, tags: [...new Set([...item.tags, ...tags])] }));
      if (!tagged) return false;
      snapshot = tagged;
    }
    if (!page.suspended) await captureConfiguredSnapshotArtifacts(tab, snapshot, saved.created);
    const submitted = await syncSnapshotToServer(snapshot, tab.id);
    const config = await getConfig();
    // Closing requires a real acknowledged server submission when configured,
    // or a verified durable local record in explicit local-only mode.
    const needsServer = defaultServers(config)[0]?.policy.upload_metadata_to_server;
    return submitted || Boolean(config.save_snapshots_locally && !needsServer && await getSnapshot(snapshot.id));
  } catch {
    return false;
  }
}

// New snapshots are filed under the default server user's folder
// (users/{username}/, see models.ts), so learn that username from the API key.
// Servers older than 0.9.x do not report it; each server+key is asked once per
// worker lifetime, and snapshots fall back to "system" meanwhile.
const checkedServerKeys = new Set<string>();
async function refreshServerUsername(): Promise<void> {
  const server = defaultServers(await getConfig())[0];
  if (!server?.token || server.username || checkedServerKeys.has(`${server.id}:${server.token}`)) return;
  checkedServerKeys.add(`${server.id}:${server.token}`);
  if (!(await hasServerHostPermission(server.server))) return;
  const { username } = await testApiKey(server.server, server.token);
  if (username) await updateServer(server.id, { username });
}

async function getMessageTab(tabId: number): Promise<Browser.tabs.Tab> {
  const tab = await browser.tabs.get(tabId);
  if (!tab?.id) throw new Error(t("No tab ID available."));
  return tab;
}

export default defineBackground(() => {
  // MV3 only delivers the event that wakes a stopped service worker to listeners
  // registered synchronously here. Adding this listener later (after reading the
  // config, or only on onStartup/settings changes) silently dropped page loads
  // after every idle restart, so it is always registered and autoArchive reads
  // enable_auto_archive from storage on each event instead.
  browser.tabs.onUpdated.addListener(autoArchive);
  configureCookieSync();
  configureLocalRetention();
  refreshUiLanguage().catch(() => undefined);
  refreshServerUsername().catch(() => undefined);
  browser.runtime.onInstalled.addListener(({reason}) => {
    if (reason === 'install') void getConfig().then(config => {
      if (!config.servers.length) return browser.tabs.create({url: browser.runtime.getURL('/options.html') + '?setup'});
    });
    void refreshUiLanguage().then(rebuildActionMenus).catch(() => undefined);
  });
  browser.runtime.onStartup.addListener(() => {
    void refreshUiLanguage().then(rebuildActionMenus).catch(() => undefined);
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.server_registry) refreshServerUsername().catch(() => undefined);
    if (area === 'local' && (changes.ui_language || changes.personas)) {
      void refreshUiLanguage().then(rebuildActionMenus).catch(() => undefined);
    }
  });

  browser.contextMenus.onClicked.addListener((item, tab) => {
    void handleActionMenu(item, tab, saveTab);
  });

  browser.commands.onCommand.addListener(async (command, tab) => {
    if (command !== 'save-to-archivebox-action') return;
    await saveCurrentTab(tab ?? (await browser.tabs.query({ active: true, currentWindow: true }))[0], saveTab);
  });

  browser.runtime.onMessage.addListener((
    message: RuntimeMessage,
    _sender,
  ): Promise<RuntimeResponse> | RuntimeResponse => {
    switch (message.type) {
      case 'copy_site_cookies':
        return (async () => {
          // Only the extension's explicit Persona choice UI may request this.
          if (_sender.id !== browser.runtime.id || !_sender.url?.startsWith(browser.runtime.getURL('/'))
            || new URL(_sender.url).pathname !== '/options.html') {
            return { ok: false, errorMessage: t('Open the Persona choice screen first.') };
          }
          try {
            const tab = await getMessageTab(message.tab_id);
            if (!tab.url || siteCookieSource(tab.url) !== message.expected_url) return { ok: false, errorMessage: t('The source tab changed. No cookies were copied.') };
            const siteCookies = await copySiteCookiesToPersona(tab, message.persona_id);
            return { ok: true, siteCookies };
          } catch {
            return { ok: false, errorMessage: t('Site cookies could not be copied. Check HTTPS, this site’s existing cookie permission, the selected Persona and its browser tab. No sync was requested.') };
          }
        })();

      case 'set_config':
        return setConfig(message.patch)
          .then(() => ({ ok: true }))
          .catch((error: Error) => ({ ok: false, errorMessage: error.message }));

      case 'archivebox_add':
        return getConfig().then(async (config) => {
          // The popup already checked before creating the local snapshot.
          // Other callers must confirm before any lookup, removal or POST.
          if (_sender.url !== browser.runtime.getURL('/popup.html') && !(await confirmFromBackground(config, message.body.urls))) {
            throw new Error(t('URL is excluded from auto-archiving'));
          }
          const configuredServer = requireServer(config, message.server_id);
          let server = configuredServer;
          if (message.body.persona !== undefined) {
            const localPersona = configuredServer.policy.local_persona_id
              ? (await getPersonas()).personas.find(item => item.id === configuredServer.policy.local_persona_id)
              : undefined;
            // Existing cookie consent is for that local profile, not a newly selected persona.
            server = { ...configuredServer, persona: message.body.persona, policy: {
              ...configuredServer.policy,
              local_persona_id: localPersona?.name === message.body.persona ? localPersona.id : undefined,
            } };
          }
          const saved = message.body.snapshot_ids?.[0] ? await getSnapshot(message.body.snapshot_ids[0]) : null;
          const snapshot = saved?.url === message.body.urls[0] ? saved : null;
          if (snapshot && message.body.urls.length === 1) {
            if (message.body.replace_fresh) await removeFreshOwnedCapture(server, snapshot);
            const captureReady = message.tabId === undefined || message.captureLocal === false ? undefined : () => getMessageTab(message.tabId!)
              .then(async (tab) => {
                const page = archiveableTabPage(tab);
                if (page?.url !== snapshot.url) throw new Error(t('The tab navigated before capture.'));
                if (!page.suspended) {
                  await captureConfiguredSnapshotArtifacts(tab, snapshot, message.body.only_new === false);
                }
              });
            return new Promise<Awaited<ReturnType<typeof submitSnapshot>>>((resolve, reject) => {
              void submitSnapshot(server, { ...snapshot, tags: message.body.tags, depth: message.body.depth ?? 0,
                ...(message.body.persona === undefined ? {} : { persona_overrides: { ...snapshot.persona_overrides, [server.id]: message.body.persona } }),
              }, captureReady, resolve, message.body.only_new, message.tabId)
                .then(resolve, reject);
            });
          }
          return addToArchiveBox(server, message.body.urls, message.body.tags, message.body.depth ?? 0, false, false, message.body.snapshot_ids || [], message.body.only_new);
        })
          .then((receipt) => ({ ok: true, receipt }))
          .catch((error: Error) => ({ ok: false, errorMessage: error.message }));

      case 'submit_agent_task':
        return (async (): Promise<RuntimeResponse> => await navigator.locks.request<Promise<RuntimeResponse>>(`archivebox-agent:${message.server_id}:${message.snapshot_id}`, async () => {
          const server = requireServer(await getConfig(), message.server_id);
          const snapshot = await getSnapshot(message.snapshot_id);
          if (!snapshot) throw new Error(t("Saved snapshot not found."));
          const copy = snapshot.remote_copies?.[server.id];
          const receipt = copy?.agent_task;
          if (receipt && receipt.snapshot_id.replaceAll('-', '') === copy?.snapshot_id?.replaceAll('-', '')) {
            return { ok: true, agentTask: receipt };
          }
          const agentTask = await submitAgentTask(server, snapshot, message.task);
          await updateSnapshot(snapshot.id, item => {
            const latest = item.remote_copies?.[server.id];
            if (!latest || latest.snapshot_id !== copy?.snapshot_id) return item;
            return { ...item, remote_copies: { ...item.remote_copies, [server.id]: { ...latest, agent_task: agentTask } } };
          });
          // The worker finishes and saves the receipt even if the popup has closed.
          await browser.tabs.create({ url: agentTask.session_url, active: false }).catch(() => undefined);
          return { ok: true, agentTask };
        }))().catch((error: Error) => ({ ok: false, errorMessage: error.message }));

      case 'archivebox_edit':
        // Keep the edit alive if the popup closes between deleting a public
        // capture and receiving the replacement's receipt.
        return getConfig().then(async config => {
          if (_sender.id !== browser.runtime.id || _sender.url !== browser.runtime.getURL('/popup.html')) {
            throw new Error(t("Permission denied"));
          }
          const server = message.server_id ? requireServer(config, message.server_id) : undefined;
          const replaced = await editSubmittedCapture(server, message.snapshot_id, message.edit);
          return { ok: true, replaced };
        }).catch((error: Error) => ({ ok: false, errorMessage: error.message }));

      case 'archivebox_remove':
        return getConfig().then(async (config) => {
          const snapshot = await getSnapshot(message.snapshot_id);
          if (!snapshot) throw new Error(t('Saved URL not found'));
          return removeFromArchiveBox(requireServer(config, message.server_id), snapshot);
        })
          .then(() => ({ ok: true }))
          .catch((error: Error) => ({ ok: false, errorMessage: error.message }));

      case 'capture_snapshot_screenshot': {
        return getSnapshot(message.snapshot_id)
          .then(async (snapshot) => {
            const tab = await getMessageTab(message.tabId);
            if (!snapshot) throw new Error(t("Saved snapshot not found."));
            return captureAndAttachSnapshotScreenshot(tab, snapshot, message.fullPage ?? true);
          })
          .then((screenshot) => {
            const screenshotCanceled = completedCanceledScreenshotCaptures.delete(message.snapshot_id);
            return { ok: true, screenshot, screenshotCanceled };
          })
          .catch((error: Error) => ({ ok: false, errorMessage: error.message }));
      }

      case 'cancel_snapshot_screenshot':
        canceledScreenshotCaptures.add(message.snapshot_id);
        return { ok: true };

      case 'measure_screenshot_page': {
        return getMessageTab(message.tabId)
          .then(measureScreenshotPage)
          .then((metrics) => ({
            ok: true,
            screenshotNeedsScroll: metrics.scrollWidth > metrics.viewportWidth || metrics.scrollHeight > metrics.viewportHeight,
          }))
          .catch((error: Error) => ({ ok: false, errorMessage: error.message }));
      }

      case 'capture_snapshot_mhtml': {
        return getSnapshot(message.snapshot_id)
          .then(async (snapshot) => {
            const tab = await getMessageTab(message.tabId);
            if (!snapshot) throw new Error(t("Saved snapshot not found."));
            return captureAndAttachSnapshotMhtml(tab, snapshot);
          })
          .then((mhtml) => ({ ok: true, mhtml }))
          .catch((error: Error) => ({ ok: false, errorMessage: error.message }));
      }

      case 'capture_snapshot_singlefile': {
        return (async (): Promise<RuntimeResponse> => {
          const snapshot = await getSnapshot(message.snapshot_id);
          const tab = await getMessageTab(message.tabId);
          if (!snapshot) throw new Error(t("Saved snapshot not found."));
          const singlefile = await captureAndAttachSnapshotSingleFile(tab, snapshot);
          // SingleFile may open its permission page and dismiss our native popup.
          // Finish delivery here, only to a previously authorized archive destination.
          try {
            const configured = defaultServers(await getConfig())[0];
            const latest = await getSnapshot(snapshot.id);
            const copy = configured && latest?.remote_copies?.[configured.id];
            if (!configured?.policy.upload_singlefile_to_server || !latest || !copy
              || copy.submitted_to !== new URL(configured.server).toString().replace(/\/$/, '')
              || !(await hasServerHostPermission(configured.server))) return { ok: true, singlefile };
            const current = await ensureArtifactSnapshotId(configured, latest);
            await uploadSnapshotCaptureArtifactsToArchiveBox(configured, current);
            const receipt = (await getSnapshot(current.id))?.remote_copies?.[configured.id]?.artifacts?.singlefile;
            return { ok: true, singlefile, singlefileUploaded: receipt?.status === 'uploaded' };
          } catch (error) {
            return { ok: true, singlefile, singlefileUploadError: error instanceof Error ? error.message : String(error) };
          }
        })().catch((error: Error) => ({
          ok: false, errorMessage: error.message,
          error: error instanceof SingleFileUnavailableError ? 'singlefile_unavailable' : undefined,
        }));
      }

      case 'test_server_url':
        return testServerUrl(message.server)
          .then(() => ({ ok: true }))
          .catch((error: Error) => ({ ok: false, error: error.message }));

      case 'test_api_key':
        return testApiKey(message.server, message.token)
          .then(({ user_id, username }) => ({ ok: true, user_id, username }))
          .catch((error: Error) => ({ ok: false, error: error.message }));

      case 'open_options': {
        const queryKey = message.view === 'screenshot'
          ? 'screenshot'
          : message.view === 'mhtml'
            ? 'mhtml'
            : message.view === 'singlefile'
              ? 'singlefile'
              : 'highlight';
        const url = browser.runtime.getURL(
          `/options.html${message.id ? `?${queryKey}=${encodeURIComponent(message.id)}` : ''}`,
        );
        return browser.tabs.create({ url }).then(() => ({ ok: true }));
      }

      case 'open_archivebox_snapshot':
        return getConfig()
          .then(async (config) => {
            const server = requireServer(config, message.server_id);
            const serverUrl = server.server;
            if (!serverUrl) throw new Error(t("Server not configured"));
            const modernApi = await supportsArchiveBoxApi(serverUrl).catch(() => true);
            let snapshotId: string | undefined;
            if (modernApi) {
              const copy = (await latestSnapshotForUrl(message.url))?.remote_copies?.[server.id];
              snapshotId = copy?.submitted_to === new URL(serverUrl).toString().replace(/\/$/, '') ? copy.snapshot_id : undefined;
              snapshotId ||= (await findSubmittedSnapshot(server, message.url))?.id;
              if (!snapshotId) throw new Error(t("The URL is queued, but its archived copy is not available yet."));
            }
            return browser.tabs.create({ url: archiveBoxSnapshotUrl(serverUrl, message.url, !modernApi, snapshotId) });
          })
          .then(() => ({ ok: true }))
          .catch((error: Error) => ({ ok: false, errorMessage: error.message }));

      default:
        return { ok: false, error: t("Unknown message type") };
    }
  });

});
