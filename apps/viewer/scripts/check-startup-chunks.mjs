#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard on the shape of the viewer's startup JS (#13220) and cross-chunk
 * evaluation safety:
 *
 * - index.html makes the browser fetch at most MAX_EAGER_JS_FILES JS files
 *   before first paint. Without the boot chunk group (vite-chunks.ts) Rolldown
 *   gave every module shared between startup and a lazy chunk its own chunk:
 *   671 files, most under 2 KB, all requested at once on a cold load. The eager
 *   byte ceiling in tests/perf-ratchets/bundle.json does not see that, because
 *   the bytes barely change.
 * - No two startup chunks import each other, directly or through others. In a
 *   cycle one chunk runs before a chunk it reads from, which can throw a TDZ
 *   error before any error boundary exists. A group that claims a startup
 *   module outside the boot chunk while importing from it makes one.
 * - Across ALL built chunks (including lazy chunks), no multi-chunk static
 *   import cycle may evaluate `class ... extends <Base>` where `<Base>` is a
 *   binding imported from another chunk in the same cycle. That evaluation
 *   order throws `TypeError: Class extends value undefined` at runtime, while
 *   benign vendor-internal cycles (e.g. `apache-arrow` extending local bases)
 *   are left untouched.
 *
 * Runs at the tail of the viewer's `build` script, like check-tla-chunk-await.
 */

import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../../../scripts/lib/is-main-entry.mjs';
import { eagerJsFiles, resolveAsset } from '../../../scripts/perf-ratchet/measure-bundle.mjs';
import { findRecursionCycles } from '../../../scripts/lib/refwalk-cycles.mjs';
import { chunkImports, lazyChunks, readIndexHtml, startupChunks } from './startup-chunks.mjs';

/** A stock build needs 6 and a hosted build 15; raise it only for a reason. */
export const MAX_EAGER_JS_FILES = 16;

const STATIC_IMPORT_BINDINGS_RE = /(?:^|[;\n}])\s*import(?:\s+|(?=[{*]))([^;]*?)\bfrom\s*["']([^"']+)["']/g;
const CLASS_EXTENDS_RE = /\bclass(?:\s+[A-Za-z0-9_$]+)?\s+extends\s+([A-Za-z0-9_$]+)(?:\.[A-Za-z0-9_$]+)*/g;

/** Startup chunks (paths relative to `directory`) that sit on an import cycle, one array per cycle. */
function startupCycles(directory, chunks) {
  const graph = new Map([...chunks].map(([file, code]) => [file, new Set(chunkImports(directory, file, code))]));
  // findRecursionCycles maps every member to its cycle; keep one entry per cycle.
  return [...new Set(findRecursionCycles(graph).values())].map((cycle) => cycle.map((file) => relative(directory, file)).sort());
}

/** Local identifiers imported by `file` from any chunk inside `targetSet`. */
function importedIdsFromTargets(directory, file, code, targetSet) {
  const ids = new Set();
  for (const match of code.matchAll(STATIC_IMPORT_BINDINGS_RE)) {
    const specifier = match[2];
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(specifier)) continue;
    const target = specifier.startsWith('/')
      ? resolveAsset(directory, specifier)
      : resolveAsset(directory, `/${relative(directory, resolve(dirname(file), specifier))}`);
    if (!targetSet.has(target)) continue;
    const clause = match[1].trim();
    const nsMatch = clause.match(/^\*\s*as\s+([A-Za-z0-9_$]+)$/);
    if (nsMatch) { ids.add(nsMatch[1]); continue; }
    const braceStart = clause.indexOf('{');
    const braceEnd = clause.lastIndexOf('}');
    if (braceStart >= 0 && braceEnd > braceStart) {
      const beforeBrace = clause.slice(0, braceStart).replace(/,\s*$/, '').trim();
      if (/^[A-Za-z0-9_$]+$/.test(beforeBrace)) ids.add(beforeBrace);
      for (const spec of clause.slice(braceStart + 1, braceEnd).split(',')) {
        const local = spec.trim().match(/(?:^|\bas\s+)([A-Za-z0-9_$]+)$/)?.[1];
        if (local) ids.add(local);
      }
    } else if (/^[A-Za-z0-9_$]+$/.test(clause)) {
      ids.add(clause);
    }
  }
  return ids;
}

/**
 * Multi-chunk SCCs across all built JS files where any chunk executes
 * `class ... extends <Base>` referencing a binding imported from another chunk
 * in the same SCC (real cross-chunk TDZ evaluation hazard).
 */
function crossChunkExtendsHazards(directory, allChunks) {
  const graph = new Map([...allChunks].map(([file, code]) => [file, new Set(chunkImports(directory, file, code))]));
  const components = [...new Set(findRecursionCycles(graph).values())].filter((cycle) => cycle.length > 1);
  const hazards = [];
  for (const cycle of components) {
    const cycleSet = new Set(cycle);
    for (const file of cycle) {
      const code = allChunks.get(file) ?? '';
      const importedFromCycle = importedIdsFromTargets(directory, file, code, cycleSet);
      if (importedFromCycle.size === 0) continue;
      const bases = new Set();
      for (const match of code.matchAll(CLASS_EXTENDS_RE)) {
        if (importedFromCycle.has(match[1])) bases.add(match[1]);
      }
      if (bases.size > 0) {
        const members = cycle.map((member) => relative(directory, member)).sort();
        hazards.push(
          `${relative(directory, file)} extends [${[...bases].sort().join(', ')}] across ${members.length}-chunk cycle `
          + `(${members.slice(0, 6).join(' <-> ')}${members.length > 6 ? ', ...' : ''})`,
        );
      }
    }
  }
  return hazards.sort();
}

/** The eager JS files of a built viewer `dist/`; throws on micro-chunk storms, startup cycles, or cross-chunk `class extends` TDZ cycles. */
export async function checkStartupChunks(directory) {
  const { files } = eagerJsFiles(directory, await readIndexHtml(directory));
  if (files.length > MAX_EAGER_JS_FILES) {
    throw new Error(`index.html loads ${files.length} JS files eagerly, more than ${MAX_EAGER_JS_FILES}. `
      + 'Startup modules belong in the boot chunk (apps/viewer/vite-chunks.ts, viewerCodeSplitting): '
      + 'a module that startup loads is probably claimed by a group outside bootDefersTo, or matched by notBootCode.');
  }
  const eager = await startupChunks(directory);
  const cycles = startupCycles(directory, eager);
  if (cycles.length) {
    throw new Error(`Startup chunks import each other: ${cycles.map((cycle) => cycle.join(' <-> ')).join('; ')}. `
      + 'A chunk group or vendor chunk holds a startup module that imports from the boot chunk, which imports it back. '
      + 'Let the boot group take that module, or, for a vendor chunk, add the dependency it reads from boot to its vendorChunk bucket '
      + '(apps/viewer/vite-chunks.ts).');
  }
  const allChunks = new Map(eager);
  for await (const [file, code] of lazyChunks(directory, eager)) allChunks.set(file, code);
  const extendsHazards = crossChunkExtendsHazards(directory, allChunks);
  if (extendsHazards.length) {
    throw new Error(`Circular chunks evaluate class extends across an import cycle (TDZ hazard): ${extendsHazards.join('; ')}. `
      + 'A non-recursive lazy chunk group probably left sibling modules unclaimed so they landed in an upper-layer chunk '
      + '(check apps/viewer/vite-chunks-lazy.ts).');
  }
  return files;
}

if (isMainEntry(import.meta.url)) {
  const directory = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
  const files = await checkStartupChunks(directory);
  console.log(`startup chunks: index.html loads ${files.length} JS files eagerly (max ${MAX_EAGER_JS_FILES}), no startup cycles or cross-chunk class-extends TDZ cycles.`);
}
