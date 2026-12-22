import type { CSSProperties } from 'react';
import hues from './tag-color-hues.json';

// Fixed topic hue projection of Stanford GloVe Wikipedia 2014 + Gigaword 5 (50d).
// Data: PDDL 1.0, https://nlp.stanford.edu/projects/glove/
// Input: Gensim glove-wiki-gigaword-50, MD5 c289bc5d7f2f02c6dc9f2f9b67641813.
// First 20,000 entries; cosine score >= 0.50 and margin >= 0.04 against nine topic centroids.
// 30: food cooking recipe restaurant bakery kitchen meal beverages
// 65: money banking investment business finance stock economic currency
// 115: garden plants vegetables agriculture forest wildlife animals biodiversity
// 155: medicine medical doctor health healthcare therapy hospital clinical
// 198: sea marine ocean sailing boat water lake beach
// 235: programming software coding developer computing code algorithms linux
// 278: camera photograph photography video cinema movies media photos
// 315: music songs album musician guitar jazz concert orchestra
// 350: politics legislation government election law policy president democracy
// Add the same-threshold Science cluster; preserve previous assignments outside it.
// 220: quantum particle electron atom cosmic astronomy relativity wavelength spectroscopy cosmology photon astrophysics
// Shared by browser tag-colors.js and Django tag_colors.py.
const archiveBoxTagColorHues: Record<string, number> = hues;

// Match ArchiveBox admin's templates/static/tag-colors.js, including the
// topic hues in tag-color-hues.js, even when the extension is offline.
function archiveBoxTagHashHue(text: string) {
  let hue = 0;
  for (const char of text) hue = (hue * 31 + char.codePointAt(0)!) % 360;
  return hue;
}

export function tagColors(name: string): CSSProperties {
  // Match Python str.strip() and iterate Unicode code points, not UTF-16 units.
  const trimmed = String(name || '').replace(/^[\p{White_Space}\x1c-\x1f]+|[\p{White_Space}\x1c-\x1f]+$/gu, '');
  const normalized = trimmed.toLowerCase();
  let hue = archiveBoxTagHashHue(normalized);
  const topics = new Set<number>();
  for (const word of normalized.match(/[\p{L}\p{N}]+/gu) || []) {
    if (Object.hasOwn(archiveBoxTagColorHues, word)) topics.add(archiveBoxTagColorHues[word]!);
  }
  if (topics.size === 1) hue = (topics.values().next().value! + hue % 17 - 8 + 360) % 360;
  else if (!topics.size) {
    const namespace = normalized.match(/^([a-z]{3,})[-_:][a-z]{2}/);
    if (namespace) hue = (archiveBoxTagHashHue(namespace[1]!) + hue % 17 - 8 + 360) % 360;
  }
  return {
    '--tag-bg': `hsl(${hue}, 70%, 92%)`,
    '--tag-border': `hsl(${hue}, 60%, 82%)`,
    '--tag-fg': `hsl(${hue}, 35%, 28%)`,
  } as CSSProperties;
}
