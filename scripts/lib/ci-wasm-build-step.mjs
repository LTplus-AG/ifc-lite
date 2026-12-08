/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The WASM build cache keys on scripts/ci-wasm-build.sh and on the env the
 * Plan step sees. A workflow step that calls that script with anything extra
 * (`env:` on the step, `FOO=1 bash …`, a second command in `run:`) builds
 * something the key does not describe. This checks the calling workflow's
 * steps; `plan` turns the cache off for the run when it finds a problem.
 *
 * A line-based reader, not a YAML parser, and deliberately strict: anything
 * it does not recognise as the one allowed shape is a problem, which costs a
 * source build and nothing else. A step is a `- ` item indented under
 * `steps:`; the same item at the indent of `steps:` is not recognised.
 */

export const BUILD_SCRIPT = 'scripts/ci-wasm-build.sh';
export const BUILD_RUN = `bash ${BUILD_SCRIPT}`;
const ALLOWED_KEYS = new Set(['name', 'id', 'if', 'run']);
// A line opening a block scalar (`run: |`, `key: >-`, `key: !!str |`).
const BLOCK_SCALAR = /:\s*(?:[!&]\S*\s+)*[|>][-+0-9]*\s*(#.*)?$/;

const indentOf = (line) => line.length - line.trimStart().length;
const isCode = (line) => line.trim() !== '' && !line.trimStart().startsWith('#');

/** Line `index` and the lines that enclose it by indentation, innermost first. */
function enclosingLines(lines, index) {
  const chain = [index];
  let indent = indentOf(lines[index]);
  for (let i = index - 1; i >= 0 && indent > 0; i -= 1) {
    if (isCode(lines[i]) && indentOf(lines[i]) < indent) {
      chain.push(i);
      indent = indentOf(lines[i]);
    }
  }
  return chain;
}

/**
 * The step in `chain`: a `- ` item whose parent is a `steps:` key. Everything
 * under a block scalar (`run: |`, `key: >-`) is text, even a `steps:` line, so
 * the search starts at the outermost block scalar's own line.
 */
function stepStart(lines, chain) {
  const block = chain.findLastIndex((i) => BLOCK_SCALAR.test(lines[i]));
  for (let n = Math.max(block, 0); n + 1 < chain.length; n += 1) {
    const isItem = /^\s*- /.test(lines[chain[n]]);
    if (isItem && /^steps:\s*(#.*)?$/.test(lines[chain[n + 1]].trim())) return chain[n];
  }
  return -1;
}

/** Problems with the steps of `workflowText` that run the build script. */
export function buildStepProblems(workflowText) {
  const lines = workflowText.split('\n');
  const problems = [];
  const starts = new Set();
  lines.forEach((line, index) => {
    if (!isCode(line) || !line.includes(BUILD_SCRIPT)) return;
    const chain = enclosingLines(lines, index);
    const start = stepStart(lines, chain);
    if (start >= 0) {
      starts.add(start);
      return;
    }
    // Trigger filters (#13055 added the script to `on.push.paths`) run nothing.
    if (/^(on|"on"|'on'):/.test(lines[chain.at(-1)])) return;
    problems.push(`line ${index + 1} names ${BUILD_SCRIPT} outside any step (a \`- \` item indented under \`steps:\`)`);
  });
  if (starts.size === 0) problems.push(`no step runs ${BUILD_RUN}`);
  for (const start of starts) {
    const dash = indentOf(lines[start]);
    // The step's keys line up with the first one, however far past the dash.
    const firstKey = lines[start].replace(/^\s*-\s+/, '');
    const keyIndent = lines[start].length - firstKey.length;
    const where = `step at line ${start + 1}`;
    const keys = [];
    let run = null;
    let continued = null;
    for (let i = start; i < lines.length; i += 1) {
      const line = i === start ? `${' '.repeat(keyIndent)}${firstKey}` : lines[i];
      if (!isCode(line)) continue;
      if (i > start && indentOf(line) <= dash) break;
      if (indentOf(line) !== keyIndent) {
        // Every value in the allowed shape fits on its key's line. A deeper
        // line continues one: YAML folds `&& more` or `- more` into `run:`.
        continued ??= i + 1;
        continue;
      }
      const match = line.trim().match(/^([\w-]+):(.*)$/);
      if (!match) {
        // A quoted key, a flow mapping, anything not `key:`: not the shape.
        keys.push(line.trim());
        continue;
      }
      keys.push(match[1]);
      if (match[1] === 'run') run = match[2].trim();
    }
    if (continued) problems.push(`${where} continues a value on line ${continued}`);
    for (const key of keys.filter((k) => !ALLOWED_KEYS.has(k))) problems.push(`${where} sets \`${key}:\``);
    if (run !== BUILD_RUN) problems.push(`${where} runs \`${run ?? '(nothing)'}\`, not exactly \`${BUILD_RUN}\``);
  }
  return problems;
}

/** `.github/workflows/test.yml` out of GITHUB_WORKFLOW_REF (`owner/repo/<path>@<ref>`). */
export function workflowPath(env) {
  const ref = env.GITHUB_WORKFLOW_REF ?? '';
  const prefix = `${env.GITHUB_REPOSITORY ?? ''}/`;
  // The first `@` after the path: a branch name may contain `@`, a workflow
  // path may not.
  const at = ref.indexOf('@', prefix.length);
  if (!env.GITHUB_REPOSITORY || !ref.startsWith(prefix) || at < prefix.length) {
    throw new Error(`cannot locate the calling workflow from GITHUB_WORKFLOW_REF='${ref}'`);
  }
  return ref.slice(prefix.length, at);
}
