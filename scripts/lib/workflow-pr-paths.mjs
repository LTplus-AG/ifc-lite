/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Reads a workflow's `on.pull_request` paths / paths-ignore trigger.

/**
 * `on.pull_request.paths` for a workflow, or `null` when it has none (= all
 * paths). `pathsIgnore` is `on.pull_request.paths-ignore` the same way. It
 * excludes, so `paths: null` beside it still means "everything else".
 *
 * FAILS CLOSED ON SHAPES IT DOES NOT PARSE. `null` here means "this workflow
 * triggers on everything", which is the widest possible coverage claim -- so a
 * `paths:` block quietly parsed as absent is not a degraded answer, it is the
 * opposite answer, and it hides exactly the uncovered gate input the coverage
 * checks exist to find. Two shapes therefore throw rather than return:
 *
 *   - an INLINE list (`paths: ['rust/**']`). The block-scalar matcher requires
 *     an empty tail after the colon, so an inline list fell through to the
 *     "some other key" branch and left `paths` at `null`.
 *   - an UNQUOTED or otherwise unrecognised entry inside a block list. That one
 *     errs the safe way -- a short list under-claims coverage and over-reports
 *     violations -- but a finding derived from a silently truncated trigger
 *     list is noise a reader cannot distinguish from a real hole.
 */
export function parseWorkflowPrPaths(text) {
  const lines = text.split('\n');
  const onAt = lines.findIndex((l) => /^on:\s*$/.test(l));
  if (onAt === -1) return { triggersOnPr: false, paths: null, pathsIgnore: null };
  let inPr = false;
  let list = null;
  let paths = null;
  let pathsIgnore = null;
  for (let i = onAt + 1; i < lines.length; i += 1) {
    const raw = lines[i];
    if (/^\S/.test(raw)) break;
    if (/^\s*#/.test(raw)) continue;
    if (/^ {2}pull_request:\s*$/.test(raw)) {
      inPr = true;
      continue;
    }
    if (/^ {2}\S/.test(raw)) {
      inPr = false;
      list = null;
      continue;
    }
    if (!inPr) continue;
    const pathsKey = raw.match(/^ {4}(paths(?:-ignore)?):(.*)$/);
    if (pathsKey) {
      const tail = pathsKey[2].trim();
      if (tail !== '' && !tail.startsWith('#')) {
        throw new Error(
          `parseWorkflowPrPaths: on.pull_request.${pathsKey[1]} is written inline ` +
            `(${JSON.stringify(raw.trim())}). Only the block-list form is parsed, and reading ` +
            'this as "no path filter" would claim the workflow triggers on everything. ' +
            'Rewrite it as a block list, or teach this parser the inline form.',
        );
      }
      list = [];
      if (pathsKey[1] === 'paths-ignore') pathsIgnore = list;
      else paths = list;
      continue;
    }
    if (/^ {4}\S/.test(raw)) {
      list = null;
      continue;
    }
    if (list) {
      const trimmed = raw.trim();
      if (trimmed === '') continue;
      const entry = trimmed.match(/^-\s*'([^']+)'$/) || trimmed.match(/^-\s*"([^"]+)"$/);
      if (!entry) {
        throw new Error(
          `parseWorkflowPrPaths: unparseable entry in on.pull_request.paths: ` +
            `${JSON.stringify(trimmed)}. Dropping it silently would shorten the trigger list ` +
            'and turn a covered gate input into a reported violation.',
        );
      }
      // GitHub applies `paths:` in order and a `!` entry re-excludes; callers
      // test any-match, which would read the negation as coverage.
      if (list === paths && entry[1].startsWith('!')) {
        throw new Error(
          `parseWorkflowPrPaths: on.pull_request.paths has a negated entry (${entry[1]}). ` +
            'Order-dependent negation is not evaluated, so refusing rather than reading it as coverage.',
        );
      }
      list.push(entry[1]);
    }
  }
  return { triggersOnPr: inPrSeen(lines, onAt), paths, pathsIgnore };
}

function inPrSeen(lines, onAt) {
  for (let i = onAt + 1; i < lines.length; i += 1) {
    if (/^\S/.test(lines[i])) break;
    if (/^ {2}pull_request:/.test(lines[i])) return true;
  }
  return false;
}

// Actions uses doubled single quotes for an apostrophe inside a literal.
// Split only at real operators. Leave grouping to the caller's grammar.
export function splitOperator(text, operator) {
  let depth = 0;
  const parts = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "'") {
      if (quoted && text[i + 1] === "'") i++;
      else quoted = !quoted;
    } else if (!quoted && text[i] === '(') depth++;
    else if (!quoted && text[i] === ')') {
      if (--depth < 0) throw new Error('Unbalanced workflow condition');
    } else if (!quoted && depth === 0 && text.startsWith(operator, i)) {
      parts.push(text.slice(start, i));
      start = i + operator.length;
      i = start - 1;
    }
  }
  if (depth) throw new Error('Unbalanced workflow condition');
  if (quoted) throw new Error('Unterminated string in workflow condition');
  return [...parts, text.slice(start)];
}

// Strip a pair only if it encloses the entire expression.
export function ungroup(raw) {
  let text = raw.trim();
  while (text.startsWith('(') && text.endsWith(')')) {
    let depth = 0;
    for (const m of text.matchAll(/'(?:[^']|'')*'|[()]/g)) {
      if (m[0] === '(') depth++;
      if (m[0] === ')' && --depth === 0 && m.index !== text.length - 1) return text;
    }
    if (depth) throw new Error('Unbalanced workflow condition');
    text = text.slice(1, -1).trim();
  }
  return text;
}

export const hasStatusCheck = (condition) => Boolean(
  condition && /\b(?:always|success|failure|cancelled)\s*\(\s*\)/i.test(condition.replace(/'(?:''|[^'])*'/g, '')),
);

export function satisfiable(evalGuard, alwaysSkipped, varDeps, varFilters) {
  const total = varDeps.length + varFilters.length;
  if (total > 8) return true;
  for (let mask = 0; mask < (1 << total); mask++) {
    const skipped = new Set(alwaysSkipped);
    for (let i = 0; i < varDeps.length; i++) if (mask & (1 << i)) skipped.add(varDeps[i]);
    const active = new Set();
    for (let i = 0; i < varFilters.length; i++) if (mask & (1 << (varDeps.length + i))) active.add(varFilters[i]);
    if (evalGuard((name) => active.has(name), skipped.size ? skipped : undefined)) return true;
  }
  return false;
}

/** True when every glob in `source` is matched by `target` (identical or literal subtree). */
export const implies = (source, target) => source.every((glob) => target.some((pattern) =>
  glob === pattern || (/^[\w./-]+\/\*\*$/.test(pattern) && glob.startsWith(pattern.slice(0, -2)))));

// Lane globs (`dorny/paths-filter`) treat `?` as one character; GitHub `on.pull_request.paths`
// treats `?` and `+` as quantifiers on the preceding character. Credit containment only when
// both dialects agree.
export const impliesWorkflow = (source, target, workflowPathRegExp) => source.every((glob) => target.some((pattern) =>
  (!/[?+]/.test(pattern) && !/[?+]/.test(glob) && glob === pattern) ||
  (!/[*?+]/.test(glob) && workflowPathRegExp(pattern).test(glob)) ||
  (/^[\w./-]+\/\*\*$/.test(pattern) && glob.startsWith(pattern.slice(0, -2)) && !glob.split('/').includes('..'))));

export function buildMixedVariants(exclusionEntries, allFilters, prTriggers, workflowPathRegExp) {
  const groups = new Map();
  const excludedSet = new Set(exclusionEntries.map(({ workflow, name }) => `${workflow}\0${name}`));
  for (const { workflow, globs } of exclusionEntries) {
    const wfFilters = allFilters.get(workflow);
    const implied = [...wfFilters.keys()]
      .filter((key) => implies(globs, wfFilters.get(key)))
      .map((key) => `${workflow}\0${key}`);
    const started = prTriggers.map((paths, i) => (impliesWorkflow(globs, paths, workflowPathRegExp) ? i : -1)).filter((i) => i >= 0);
    groups.set(JSON.stringify([implied, started]), { implied, started });
  }
  if (groups.size > 8) {
    const names = [...groups.values()].map((group) =>
      group.implied.filter((key) => excludedSet.has(key)).map((key) => key.slice(key.indexOf('\0') + 1)).join('+'));
    throw new Error(`Too many negative path filters to prove mixed PR coverage (${names.join(', ')}). Consolidate negative filters or use positive triggers.`);
  }
  const variants = [{ extra: new Set(), started: new Set(), excluded: new Set() }];
  for (const { implied, started } of groups.values()) {
    const excludedNames = implied.filter((key) => excludedSet.has(key)).map((key) => key.slice(key.indexOf('\0') + 1));
    variants.push(...variants.map((v) => ({
      extra: new Set([...v.extra, ...implied]),
      started: new Set([...v.started, ...started]),
      excluded: new Set([...v.excluded, ...excludedNames]),
    })));
  }
  return variants;
}

export function blockedMessage(file, gate, sites, { site, id, names, excluded }) {
  const base = `${file} cannot trigger ${gate}. The gate runs in ${sites.join(', ')}`;
  const jobId = site.split(':')[1];
  if (excluded?.length) {
    return `${base}, but ${site} is blocked by exclusion (${excluded.join(', ')}). Narrow that exclusion or add a reachable invocation for that mixed PR.`;
  }
  if (!names?.length) {
    const kind = id === jobId ? 'that job' : 'that prerequisite';
    return `${base}, but ${site} is blocked by ${id}’s condition. Enable ${kind} or route ${file} to a reachable invocation.`;
  }
  if (id !== jobId) {
    return `${base}, but ${site} is blocked by prerequisite ${id}’s filter (${names.join(', ')}). Widen that filter, enable the prerequisite, or route ${file} to a reachable invocation.`;
  }
  return `${base}, and no glob in that job’s filters matches this file.`;
}
