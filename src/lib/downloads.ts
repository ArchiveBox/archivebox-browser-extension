import { Zip, ZipDeflate } from 'fflate';
import type { Snapshot } from './types';

// Walks a selection in bounded batches (see forEachSnapshot in models.ts), so
// exports never hold every selected snapshot at once.
export type SnapshotBatches = (fn: (batch: Snapshot[]) => Promise<void>) => Promise<void>;

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  // Revoking synchronously can cancel the download before it starts.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Chromium can silently drop a burst of downloads from one click. Keep the
// first file intact for direct download, then stream a ZIP if a second arrives.
export function createFileDownload() {
  let first: { path: string; blob: Blob } | undefined;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk as Uint8Array<ArrayBuffer>);
  });
  const compress = async (path: string, blob: Blob) => {
    const entry = new ZipDeflate(path, { level: 6 });
    zip.add(entry);
    entry.push(new Uint8Array(await blob.arrayBuffer()), true);
  };
  return {
    async add(path: string, blob: Blob) {
      if (first) {
        await compress(first.path, first.blob);
        first = undefined;
      } else if (!chunks.length) {
        first = { path, blob };
        return;
      }
      await compress(path, blob);
    },
    save(zipName: string) {
      if (first) return downloadBlob(first.blob, first.path);
      if (!chunks.length) return;
      zip.end();
      downloadBlob(new Blob(chunks, { type: 'application/zip' }), zipName);
    },
  };
}

function csvEscape(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

export function exportDateSegment(date = new Date()): string {
  return date.toISOString().slice(0, 10).replaceAll('-', '');
}

export function archiveboxExportBaseName(date = new Date()): string {
  return `${exportDateSegment(date)}__archivebox_export`;
}

// The file is assembled from per-batch string parts; a Blob made of parts
// does not need them joined into one string first.
export async function snapshotCsvBlob(batches: SnapshotBatches): Promise<Blob> {
  const parts = ['id,timestamp,url,title,tags'];
  await batches(async (batch) => {
    parts.push(...batch.map((snapshot) => '\n' + [
      snapshot.id,
      snapshot.timestamp,
      csvEscape(snapshot.url),
      csvEscape(snapshot.title || ''),
      csvEscape(snapshot.tags.join(';')),
    ].join(',')));
  });
  return new Blob(parts, { type: 'text/csv;charset=utf-8;' });
}

// Same text as JSON.stringify(allSnapshots, null, 2), built one item at a time.
export async function snapshotJsonBlob(batches: SnapshotBatches): Promise<Blob> {
  const parts: string[] = [];
  await batches(async (batch) => {
    for (const snapshot of batch) {
      parts.push(`${parts.length ? ',' : ''}\n  ${JSON.stringify(snapshot, null, 2).replaceAll('\n', '\n  ')}`);
    }
  });
  return new Blob(parts.length ? ['[', ...parts, '\n]'] : ['[]'], { type: 'application/json;charset=utf-8' });
}

// Use the same snapshot fields as JSON, but keep each record on one line.
export async function snapshotJsonlBlob(batches: SnapshotBatches): Promise<Blob> {
  const parts: string[] = [];
  await batches(async batch => {
    for (const snapshot of batch) parts.push(JSON.stringify(snapshot) + '\n');
  });
  return new Blob(parts, { type: 'application/x-ndjson;charset=utf-8' });
}

export async function snapshotTxtBlob(batches: SnapshotBatches): Promise<Blob> {
  const parts: string[] = [];
  await batches(async batch => {
    for (const snapshot of batch) parts.push(snapshot.url + '\n');
  });
  return new Blob(parts, { type: 'text/plain;charset=utf-8' });
}

function xmlText(value: string) {
  // Imported titles can contain characters XML 1.0 forbids even as entities.
  return value.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export async function snapshotRssBlob(batches: SnapshotBatches): Promise<Blob> {
  const parts = ['<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>\n',
    '<title>ArchiveBox Snapshots</title><link>https://archivebox.io/</link><description>Saved URLs</description>\n'];
  // Local captures have no public replay URL. Use the original page for the
  // link and the snapshot ID to distinguish repeated saves of the same URL.
  await batches(async batch => {
    for (const snapshot of batch) {
      const date = new Date(snapshot.timestamp);
      parts.push(
        '<item><title>' + xmlText(snapshot.title || snapshot.url) + '</title>',
        '<link>' + xmlText(snapshot.url) + '</link>',
        '<guid isPermaLink="false">' + xmlText(snapshot.id) + '</guid>',
        Number.isFinite(date.getTime()) ? '<pubDate>' + date.toUTCString() + '</pubDate>' : '',
        snapshot.tags.map(tag => '<category>' + xmlText(tag) + '</category>').join(''),
        '</item>\n',
      );
    }
  });
  parts.push('</channel></rss>\n');
  return new Blob(parts, { type: 'application/rss+xml;charset=utf-8' });
}
