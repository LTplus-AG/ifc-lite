/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `scripts/` file graph behind part 2a of `scripts/check-test-wiring.mjs`:
 * every script file, what each one imports or spawns, and which of them
 * execute in CI (directly wired, then closed over those references).
 * `findScriptFiles` takes the gate's `fail` callback the way
 * `listWorkspacePackages` does, so a missing `scripts/` still stops the gate
 * by name.
 */

import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { workflowInvokes } from './test-wiring-workflows.mjs';

export const SKIP_DIRS = new Set(['node_modules', 'dist', 'pkg', 'build', 'coverage', '.turbo']);

/** Any script file, gate-named or not — the graph 2a's transitive reach walks. */
const SCRIPT_FILE_RE = /\.(?:mjs|js|cjs)$/;
/** A gate's own harness is not itself a gate, in any of the three extensions. */
export const TEST_SUFFIX_RE = /\.(?:test|spec)\.(?:mjs|js|cjs)$/;

/**
 * Every script file under `scripts/`, at ANY depth, relative to `root` and
 * POSIX-separated. The gate's `findScriptTests` filters this same walk, for
 * the same reason. A flat `readdirSync` here would make the two halves of this
 * checker disagree about whether `scripts/` has subdirectories: 2b walks the
 * whole tree, and its own failure text tells authors to MOVE FILES BETWEEN
 * DIRECTORIES, which is advice that walks straight into a flat scan's blind
 * spot. `scripts/ci/check-anything.mjs` is not a special case; it is what that
 * advice produces.
 */
export function findScriptFiles(root, fail) {
  const scriptsDir = join(root, 'scripts');
  if (!existsSync(scriptsDir)) fail(`no search root: ${scriptsDir} does not exist`);
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry) || entry.startsWith('.')) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (SCRIPT_FILE_RE.test(entry)) found.push(relative(root, full).split('\\').join('/'));
    }
  };
  walk(scriptsDir);
  return found.sort();
}

/** POSIX path arithmetic only — `resolveRef` never touches the filesystem. */
function resolveRef(dir, token) {
  if (token.startsWith('scripts/')) return token;
  const parts = [];
  for (const seg of `${dir}/${token}`.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

/**
 * Blank `//` and block comments to spaces, keeping newlines and every offset,
 * so a filename NAMED IN PROSE cannot be read as a reference.
 *
 * This is load-bearing rather than tidiness. This repo's comment convention
 * puts filenames in BACKTICKS — `` `scripts/check-x.mjs` `` — and a backtick is
 * a quote, so "only quoted tokens count" does not exclude prose at all: a
 * one-line historical note in any already-wired script would otherwise confer
 * reach on a gate nothing runs, which is the exact absence the gate exists to
 * find. This module's own `reachableScriptFiles` comment names
 * `scripts/lib/server-bin-tag-read.mjs` that way.
 *
 * Strings are tracked so a `'https://…'` is not mistaken for a comment. Regex
 * literals are not, which can only DROP a reference (a red), never invent one.
 */
function blankScriptComments(source) {
  let out = '';
  let i = 0;
  let quote = '';
  while (i < source.length) {
    const ch = source[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      out += i < source.length ? '  ' : '';
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * The `scripts/` files a given script's source names, resolved to repo-relative
 * paths — its static imports, its `spawn`/`fork` targets, anything it opens by
 * path. Comments are blanked first and only then do QUOTED tokens count, so a
 * filename mentioned in prose or a header comment is not mistaken for a
 * reference; a bare specifier (`'./x.mjs'`, or the `'verify-worker.mjs'` that a
 * `path.join(HERE, ...)` hands to a worker) resolves against the referencing
 * file's own directory, and a token already rooted at `scripts/` is taken as
 * written. Anything not resolving to a file in `known` is dropped.
 */
export function referencedScriptFiles(source, fromRel, known) {
  const out = new Set();
  const dir = fromRel.slice(0, fromRel.lastIndexOf('/'));
  for (const [, token] of blankScriptComments(source).matchAll(/['"`]([\w./-]+\.(?:mjs|js|cjs))['"`]/g)) {
    const candidate = resolveRef(dir, token);
    if (known.has(candidate)) out.add(candidate);
  }
  return out;
}

/**
 * True when some workflow, some root package.json script CI reaches, or some
 * workspace script a fanned-out task reaches, runs `rel` DIRECTLY.
 */
function directlyWired(rel, { workflows, pkgScripts, reachedNames, tasks, workspaces }) {
  if (workflowInvokes(workflows, rel)) return true;
  if (Object.keys(pkgScripts).some((n) => pkgScripts[n].includes(rel) && reachedNames.has(n))) return true;
  // A workspace package's own script, reached by a task CI fans out. The path
  // there is relative (`../../scripts/<name>`), so it still contains `rel`.
  return workspaces.some(({ scripts }) =>
    Object.entries(scripts).some(([task, cmd]) => tasks.has(task) && cmd.includes(rel)),
  );
}

/**
 * Every `scripts/` file that EXECUTES in CI: the directly-wired ones, closed
 * transitively over what each of them imports or spawns.
 *
 * This is the same transitivity 2a already applies to package.json scripts
 * (`check-changesets.mjs` <- `lint` <- the Lint job), one layer down, and the
 * recursive scan makes it necessary rather than optional: below the top level,
 * `check-`/`verify-` names belong to library modules and worker entrypoints at
 * least as often as to gates. `scripts/lib/server-bin-tag-read.mjs`
 * is a module the workflow-wired release gate imports, and demanding
 * a workflow step of it would be a false positive, not a finding. A file a
 * running gate imports does run.
 *
 * TWO EDGES ARE DELIBERATELY NOT FOLLOWED, because each would let this check
 * pass the very absence it exists to find:
 *
 *   - A COMMENT. See `blankScriptComments`: prose names files in backticks
 *     here, so an unwired gate mentioned in any wired script's header would
 *     otherwise read as reachable.
 *   - A TEST FILE. A gate's harness spawns the gate, so expanding through
 *     `check-x.test.mjs` would make 2a satisfiable by 2b — the `node --test`
 *     step wired, the gate step forgotten, the gate never run against the
 *     repo. Tests are still reached; they just confer nothing.
 *
 * `all` is `findScriptFiles`'s result; the gate walks once and passes it in.
 */
export function reachableScriptFiles(root, all, context) {
  const known = new Set(all);
  const reached = new Set(all.filter((rel) => directlyWired(rel, context)));
  // A TEST never confers reach on what it names. A gate's own harness spawns
  // the gate by construction, so expanding through `check-x.test.mjs` would
  // make 2a satisfiable by 2b: wire the `node --test` step, leave the gate
  // step out, and the gate that never runs against the REPO reads as wired.
  // That is #3062 exactly, and it is what the 2a/2b split exists to reject.
  const queue = [...reached].filter((rel) => !TEST_SUFFIX_RE.test(rel.slice(rel.lastIndexOf('/') + 1)));
  while (queue.length > 0) {
    const rel = queue.pop();
    let source;
    try {
      source = readFileSync(join(root, rel), 'utf8');
    } catch {
      continue; // an unreadable neighbour narrows the reach, it never widens it
    }
    for (const ref of referencedScriptFiles(source, rel, known)) {
      if (reached.has(ref)) continue;
      reached.add(ref);
      if (!TEST_SUFFIX_RE.test(ref.slice(ref.lastIndexOf('/') + 1))) queue.push(ref);
    }
  }
  return reached;
}
