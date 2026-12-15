/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const patterns = {
  'palette-class': /(?<![\w-])(?:bg|text|border(?:-[trblxyse])?|ring|ring-offset|outline|fill|stroke|divide|from|via|to|placeholder|accent|caret|decoration|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)(?:\/\d{1,3})?(?![\w-])/g,
  'bw-class': /(?<![\w-])(?:bg|text|border(?:-[trblxyse])?|ring|ring-offset|outline|fill|stroke|divide|from|via|to|placeholder|accent|caret|decoration|shadow)-(?:white|black)(?:\/\d{1,3})?(?![\w-])/g,
  'hex-literal': /(?<=['"`[(,\s:])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9A-Za-z_-])/g,
  'arbitrary-value': /(?<![\w-])-?(?:text|p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy]|w|h|size|min-w|max-w|min-h|max-h|rounded(?:-[a-z]{1,2})?|bg|border(?:-[trblxyse])?|leading|tracking|shadow|ring|font|top|left|right|bottom|inset(?:-[xy])?|z)-\[[^\]\s]+\]/g,
  'native-control': /<(?:button|input|select|textarea)(?=[\s/>])/g,
};

const emptyCounts = () => Object.fromEntries(Object.keys(patterns).sort().map((key) => [key, 0]));

/** Preserve strings and template expressions, masking comments without joining tokens. */
function stripComments(text) {
  const output = [];
  const stack = [{ kind: 'code', depth: 0 }];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    const state = stack.at(-1);
    if (state.kind === 'line' || state.kind === 'block') {
      output.push(char === '\n' || char === '\r' ? char : ' ');
      if (state.kind === 'line' && /[\n\r]/.test(char)) stack.pop();
      else if (state.kind === 'block' && char === '*' && next === '/') {
        output.push(' ');
        i++;
        stack.pop();
      }
      continue;
    }
    output.push(char);
    if (state.kind === 'string' || state.kind === 'template') {
      if (char === '\\') {
        if (next !== undefined) output.push(text[++i]);
      } else if (char === state.quote) stack.pop();
      // A quote string cannot span lines, so a newline ends it. Without this an
      // apostrophe in JSX text ("Don't") swallowed the rest of the file and left
      // later comments, with their "#1234" issue refs, counted as hex colours.
      else if (state.kind === 'string' && (char === '\n' || char === '\r')) stack.pop();
      else if (state.kind === 'template' && char === '$' && next === '{') {
        output.push(text[++i]);
        stack.push({ kind: 'code', depth: 1 });
      }
      continue;
    }
    if (char === '/' && (next === '/' || next === '*')) {
      output[output.length - 1] = ' ';
      output.push(' ');
      stack.push({ kind: next === '/' ? 'line' : 'block' });
      i++;
    } else if ((char === '"' || char === "'") && /[\p{L}\p{N}_]/u.test(text[i - 1] ?? '')) {
      // A JS string never opens right after an identifier character, so this is
      // a word-internal apostrophe in JSX text ("Don't"), not a delimiter.
    } else if (char === '"' || char === "'" || char === '`') {
      stack.push({ kind: char === '`' ? 'template' : 'string', quote: char });
    } else if (state.depth && char === '{') state.depth++;
    else if (state.depth && char === '}' && --state.depth === 0) stack.pop();
  }
  return output.join('');
}

/** `scripts/ui-drift-preserved.json`: the snapshot of the two exceptions below. */
export const PRESERVED_PATH = 'scripts/ui-drift-preserved.json';

/** No exceptions: every match counts. */
export const NO_PRESERVED = Object.freeze({ selects: {}, draftingHex: {} });

const SELECT_TAG = '<select';

/**
 * #13381's approved drafting paper/ink, fixed in code so a snapshot edit
 * cannot widen it: only these files, only these values, at most these counts.
 * `draftingHex` in the snapshot may only lower them.
 */
export const DRAFTING_CEILING = Object.freeze({
  'apps/viewer/src/components/viewer/Drawing2DCanvas.tsx': Object.freeze({ '#000000': 1 }),
  'apps/viewer/src/components/viewer/DrawingRuleItems.tsx': Object.freeze({ '#000000': 2, '#808080': 2 }),
});

/** Sum of an object's values. */
export const sum = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);

/**
 * #13381's two explicit exceptions, read from {@link PRESERVED_PATH}. Both are
 * capped snapshots, never a rule: `selects` maps a file to how many native
 * `<select>` elements it had when the snapshot was taken, and `draftingHex`
 * maps a 2D drafting file to how many times each paper/ink value appeared
 * (keys lowercased here). Anything past a cap, in any other file, or of any
 * other value still counts.
 */
export function loadPreserved(repoRoot) {
  const path = join(repoRoot, PRESERVED_PATH);
  if (!existsSync(path)) throw new Error(`Missing ${PRESERVED_PATH}; without it every preserved site would count as drift`);
  const data = JSON.parse(readFileSync(path, 'utf8'));
  const invalid = (why) => new Error(`Invalid ${PRESERVED_PATH}: ${why}`);
  const plain = (value) => value && typeof value === 'object' && !Array.isArray(value);
  const counts = (value) => plain(value) && Object.values(value).every((n) => Number.isSafeInteger(n) && n > 0);
  // Only .tsx: hex-literal and native-control are never counted in .ts files.
  const scanned = (file) => file.endsWith('.tsx') && isScannedPath(file);
  if (!plain(data) || data.version !== 1) throw invalid('expected an object with version 1');
  if (!counts(data.selects) || !Object.keys(data.selects).every(scanned)) {
    throw invalid('selects must map scanned apps/viewer/src/**/*.tsx paths to positive counts');
  }
  if (!plain(data.draftingHex)) throw invalid('draftingHex must be an object');
  const draftingHex = {};
  for (const [file, caps] of Object.entries(data.draftingHex)) {
    if (!scanned(file) || !counts(caps)) throw invalid(`draftingHex.${file} must be a scanned .tsx path mapping hex values to positive counts`);
    draftingHex[file] = {};
    for (const [hex, n] of Object.entries(caps)) {
      const key = hex.toLowerCase();
      if (!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(key)) throw invalid(`draftingHex.${file}: ${hex} is not a hex colour`);
      if (!(n <= DRAFTING_CEILING[file]?.[key])) {
        throw invalid(`draftingHex.${file}: ${hex} x${n} is outside #13381's approved drafting values (DRAFTING_CEILING)`);
      }
      draftingHex[file][key] = n;
    }
  }
  return { selects: data.selects, draftingHex };
}

/**
 * Rows `after` gained over `before` (the merge base's snapshot): a file or
 * drafting value with no row there, or a cap above its old one. A file git
 * pairs as a rename keeps its old row (`renamedFrom` maps new path to old).
 * {@link DRAFTING_CEILING} bounds drafting rows absolutely; this stops them
 * growing back once main has lowered them.
 */
export function snapshotGrowth(before, after, renamedFrom = new Map()) {
  const row = (rows, path) => (Object.hasOwn(rows ?? {}, path) ? rows[path] : undefined);
  const old = (rows, path) => row(rows, path) ?? (renamedFrom.has(path) ? row(rows, renamedFrom.get(path)) : undefined);
  const grew = (label, was, cap) => (was === undefined ? [`${label}: new row (cap ${cap})`]
    : cap > was ? [`${label}: cap raised ${was} -> ${cap}`] : []);
  const beforeHex = (path) => Object.fromEntries(Object.entries(old(before.draftingHex, path) ?? {})
    .map(([hex, n]) => [hex.toLowerCase(), n]));
  return [
    ...Object.entries(after.selects).flatMap(([path, cap]) => grew(path, old(before.selects, path), cap)),
    ...Object.entries(after.draftingHex).flatMap(([path, caps]) => Object.entries(caps)
      .flatMap(([hex, cap]) => grew(`${path} ${hex}`, beforeHex(path)[hex], cap))),
  ];
}

/**
 * Occurrences in one source file, split into `counted` (drift) and
 * `preserved` (inside a snapshot cap). `raw = counted + preserved` per category;
 * `draftingHex` breaks the preserved hex down per value.
 */
export function classifySource(text, { path, preserved = NO_PRESERVED }) {
  const source = stripComments(text);
  const counted = emptyCounts();
  const kept = emptyCounts();
  const keptHex = {};
  for (const [category, pattern] of Object.entries(patterns)) {
    if (!path.endsWith('.tsx') && ['hex-literal', 'native-control'].includes(category)) continue;
    const matches = [...source.matchAll(pattern)].map((match) => match[0]);
    let keep = 0;
    if (category === 'native-control') {
      keep = Math.min(preserved.selects[path] ?? 0, matches.filter((tag) => tag === SELECT_TAG).length);
    } else if (category === 'hex-literal') {
      const left = { ...preserved.draftingHex[path] };
      for (const hex of matches.map((value) => value.toLowerCase())) {
        if (left[hex] > 0) { keep++; left[hex]--; keptHex[hex] = (keptHex[hex] ?? 0) + 1; }
      }
    }
    counted[category] = matches.length - keep;
    kept[category] = keep;
  }
  return { counted, preserved: kept, draftingHex: keptHex };
}

/** Whether `scanTree` measures this repo-relative path: primitives and tests deliberately own raw values. */
export function isScannedPath(path) {
  return /^apps\/viewer\/src\/.+\.tsx?$/.test(path) && !/\.(?:test|spec)\.tsx?$|\.d\.ts$/.test(path)
    && !/^apps\/viewer\/src\/(?:test|components\/ui)\//.test(path);
}

/**
 * Scan tracked working-tree contents only; primitives deliberately own raw values.
 * `totals`/`files` are drift; `preserved` holds the snapshot's sites (with
 * `draftingHex` per value), reported beside them but never counted toward the
 * drift total or the ratchet.
 */
export function scanTree(repoRoot, { preserved = loadPreserved(repoRoot) } = {}) {
  const paths = execFileSync('git', ['ls-files', '-z', '--', 'apps/viewer/src/'], {
    cwd: repoRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  }).split('\0').filter(Boolean).sort();
  const totals = emptyCounts();
  const files = {};
  const kept = { totals: emptyCounts(), files: {}, draftingHex: {} };
  for (const path of paths) {
    if (!isScannedPath(path)) continue;
    const result = classifySource(readFileSync(join(repoRoot, path), 'utf8'), { path, preserved });
    files[path] = result.counted;
    for (const category of Object.keys(totals)) {
      totals[category] += result.counted[category];
      kept.totals[category] += result.preserved[category];
    }
    if (Object.values(result.preserved).some(Boolean)) kept.files[path] = result.preserved;
    if (Object.keys(result.draftingHex).length) kept.draftingHex[path] = result.draftingHex;
  }
  return { totals, files, preserved: kept };
}
