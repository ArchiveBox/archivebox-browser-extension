import { readFileSync } from 'node:fs';
import { urlPresets } from '../src/lib/urlPresets';

// Resolve lines at build/export time so both apps can point to the original
// definitions without shipping a second copy of the TypeScript source.
export function presetSources(revision: string) {
  const base = `https://github.com/ArchiveBox/archivebox-browser-extension/blob/${revision}/src/lib/`;
  const definitions = readFileSync('src/lib/urlPresets.ts', 'utf8').split('\n');
  const domains = readFileSync('src/lib/urlPresetDomains.ts', 'utf8').split('\n');
  return Object.fromEntries(Object.keys(urlPresets).map(key => {
    // The NSFW rule only references the hashed list. Link to the list itself.
    const hashed = key === 'nsfw';
    const lines = hashed ? domains : definitions;
    const start = lines.findIndex(line => line.startsWith(hashed ? 'export const nsfw =' : `  ${key}: {`));
    if (start < 0) throw new Error(`Missing URL preset definition for ${key}`);
    return [key, base + (hashed ? 'urlPresetDomains.ts' : 'urlPresets.ts') + '#L' + (start + 1)];
  }));
}
