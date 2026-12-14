/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Reads a workflow's `on.pull_request` branch and path triggers.

function findFlowEnd(tail) {
  let quote = '';
  for (let i = 1; i < tail.length; i += 1) {
    const c = tail[i];
    if (quote === "'") {
      if (c === "'" && tail[i + 1] === "'") i += 1;
      else if (c === "'") quote = '';
    } else if (quote === '"') {
      if (c === '\\') i += 1;
      else if (c === '"') quote = '';
    } else if (c === "'" || c === '"') quote = c;
    else if (c === ']') return i;
  }
  return -1;
}

function parseFlowList(tail, field, raw) {
  const close = tail.startsWith('[') ? findFlowEnd(tail) : -1;
  if (close === -1 || !/^\s*(?:#.*)?$/.test(tail.slice(close + 1))) {
    throw new Error(
      `parseWorkflowPrPaths: on.pull_request.${field} has unsupported inline value (${JSON.stringify(raw.trim())}).`,
    );
  }
  const inner = tail.slice(1, close).trim();
  if (inner === '') return [];
  const items = [];
  for (let i = 0; i < inner.length; ) {
    while (i < inner.length && /\s/.test(inner[i])) i += 1;
    const q = inner[i];
    if (q === "'" || q === '"') {
      i += 1;
      let val = '';
      for (; i < inner.length; i += 1) {
        if (q === "'" && inner[i] === "'" && inner[i + 1] === "'") { val += "'"; i += 1; continue; }
        if (q === '"' && inner[i] === '\\') {
          if (inner[i + 1] !== '"' && inner[i + 1] !== '\\') {
            throw new Error(`parseWorkflowPrPaths: unsupported escape in on.pull_request.${field}: ${JSON.stringify(raw.trim())}`);
          }
          val += inner[i + 1];
          i += 1;
          continue;
        }
        if (inner[i] === q) break;
        val += inner[i];
      }
      if (inner[i] !== q) throw new Error(`parseWorkflowPrPaths: unterminated string in on.pull_request.${field}: ${JSON.stringify(raw.trim())}`);
      i += 1;
      if (!val) throw new Error(`parseWorkflowPrPaths: empty pattern in on.pull_request.${field}`);
      items.push(val);
    } else {
      const start = i;
      while (i < inner.length && inner[i] !== ',') i += 1;
      const val = inner.slice(start, i).trim();
      if (!val || /[\s'"[\]{}]/.test(val)) {
        throw new Error(`parseWorkflowPrPaths: invalid branch entry ${JSON.stringify(val)} in on.pull_request.${field}`);
      }
      items.push(val);
    }
    while (i < inner.length && /\s/.test(inner[i])) i += 1;
    if (i < inner.length) {
      if (inner[i] !== ',') {
        throw new Error(`parseWorkflowPrPaths: expected ',' in on.pull_request.${field}: ${JSON.stringify(raw.trim())}`);
      }
      i += 1;
      while (i < inner.length && /\s/.test(inner[i])) i += 1;
      if (i >= inner.length) {
        throw new Error(`parseWorkflowPrPaths: trailing ',' in on.pull_request.${field}: ${JSON.stringify(raw.trim())}`);
      }
    }
  }
  return items;
}

function branchPatternMatchesMain(pattern) {
  if (!pattern) throw new Error('parseWorkflowPrPaths: empty branch pattern');
  if (/[[\]{}()@!|]/.test(pattern)) {
    throw new Error(`parseWorkflowPrPaths: unsupported branch glob syntax in ${JSON.stringify(pattern)}`);
  }
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        if ((out === '' || out.endsWith('/')) && pattern[i + 2] === '/') { out += '(?:.*/)?'; i += 1; }
        else out += '.*';
        i += 1;
      } else out += '[^/]*';
    } else if (c === '?' || c === '+') {
      if (!i || /[/*?+\\]/.test(pattern[i - 1])) {
        throw new Error(`parseWorkflowPrPaths: unsupported branch quantifier in ${JSON.stringify(pattern)}`);
      }
      out += c;
    } else {
      out += c.replace(/[.^$\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`).test('main');
}

function branchListMatchesMain(patterns) {
  let matched = false;
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (branchPatternMatchesMain(pattern.slice(1))) matched = false;
    } else if (branchPatternMatchesMain(pattern)) {
      matched = true;
    }
  }
  return matched;
}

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
  let seenPr = false;
  let inPr = false;
  let list = null;
  let paths = null;
  let pathsIgnore = null;
  let branches = null;
  let branchesIgnore = null;
  for (let i = onAt + 1; i < lines.length; i += 1) {
    const raw = lines[i];
    if (/^\S/.test(raw)) break;
    if (/^\s*#/.test(raw)) continue;
    const prKey = raw.match(/^ {2}pull_request:(.*)$/);
    if (prKey) {
      const tail = prKey[1].trim();
      if (tail !== '' && !tail.startsWith('#')) {
        throw new Error(
          `parseWorkflowPrPaths: on.pull_request is written inline (${JSON.stringify(raw.trim())}). ` +
            'Use a block mapping so branch and path triggers cannot be bypassed.',
        );
      }
      seenPr = true;
      inPr = true;
      continue;
    }
    if (/^ {2}\S/.test(raw)) {
      inPr = false;
      list = null;
      continue;
    }
    if (!inPr) continue;
    const branchKey = raw.match(/^ {4}(branches(?:-ignore)?):(.*)$/);
    if (branchKey) {
      const tail = branchKey[2].trim();
      const target = tail !== '' && !tail.startsWith('#') ? parseFlowList(tail, branchKey[1], raw) : [];
      list = tail !== '' && !tail.startsWith('#') ? null : target;
      if (branchKey[1] === 'branches-ignore') branchesIgnore = target;
      else branches = target;
      continue;
    }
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
    if (/^ {4}(?!-(?:\s|$))\S/.test(raw)) {
      list = null;
      continue;
    }
    if (list) {
      const trimmed = raw.trim();
      if (trimmed === '') continue;
      const isBranchList = list === branches || list === branchesIgnore;
      const singleEntry = trimmed.match(/^-\s*'([^']+)'(?:\s+#.*)?$/);
      const doubleEntry = trimmed.match(/^-\s*"((?:[^"\\]|\\["\\])+)"(?:\s+#.*)?$/);
      const bareEntry = isBranchList ? trimmed.match(/^-\s*([^\s#'"][^\s#]*)(?:\s+#.*)?$/) : null;
      const value = singleEntry?.[1] ?? (doubleEntry ? doubleEntry[1].replace(/\\(["\\])/g, '$1') : bareEntry?.[1]);
      if (!value) {
        const field = list === branchesIgnore ? 'branches-ignore' : list === branches ? 'branches' : list === pathsIgnore ? 'paths-ignore' : 'paths';
        throw new Error(
          `parseWorkflowPrPaths: unparseable entry in on.pull_request.${field}: ` +
            `${JSON.stringify(trimmed)}. Dropping it silently would shorten the trigger list ` +
            'and turn a covered gate input into a reported violation.',
        );
      }
      // GitHub applies `paths:` in order and a `!` entry re-excludes; callers
      // test any-match, which would read the negation as coverage.
      if (list === paths && value.startsWith('!')) {
        throw new Error(
          `parseWorkflowPrPaths: on.pull_request.paths has a negated entry (${value}). ` +
            'Order-dependent negation is not evaluated, so refusing rather than reading it as coverage.',
        );
      }
      list.push(value);
    }
  }
  const triggersOnPr = seenPr
    && (!branches || branchListMatchesMain(branches))
    && (!branchesIgnore || !branchListMatchesMain(branchesIgnore));
  return { triggersOnPr, paths, pathsIgnore };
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

export function unwrap(expression) {
  return expression.replace(/^\s*\$\{\{([\s\S]*)\}\}\s*$/, '$1').trim();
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

export function stripActionsStrings(text) {
  return text.replace(/'(?:''|[^'])*'/g, (s) => `'${' '.repeat(Math.max(0, s.length - 2))}'`);
}

export function replaceOutsideStrings(text, pattern, replacer) {
  const single = new RegExp(pattern.source, pattern.flags.replace('g', ''));
  const re = new RegExp(`'(?:''|[^'])*'|(${pattern.source})`, pattern.flags);
  return text.replace(re, (match, hit) => (hit === undefined ? match : hit.replace(single, replacer)));
}

export const hasStatusCheck = (condition) => Boolean(
  condition && /\b(?:always|success|failure|cancelled)\s*\(\s*\)/i.test(stripActionsStrings(condition)),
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
  for (const { globs } of exclusionEntries) {
    const implied = [...allFilters.entries()].flatMap(([wf, wfFilters]) =>
      [...wfFilters.keys()]
        .filter((key) => implies(globs, wfFilters.get(key)))
        .map((key) => `${wf}\0${key}`));
    const started = prTriggers.map((paths, i) => (impliesWorkflow(globs, paths, workflowPathRegExp) ? i : -1)).filter((i) => i >= 0);
    groups.set(JSON.stringify([implied, started]), { implied, started });
  }
  if (groups.size > 8) {
    const names = [...groups.values()].map((group) =>
      [...new Set(group.implied.filter((key) => excludedSet.has(key)).map((key) => key.slice(key.indexOf('\0') + 1)))].join('+'));
    throw new Error(`Too many negative path filters to prove mixed PR coverage (${names.join(', ')}). Consolidate negative filters or use positive triggers.`);
  }
  const variants = [{ extra: new Set(), started: new Set(), excluded: new Set() }];
  for (const { implied, started } of groups.values()) {
    const excludedNames = [...new Set(implied.filter((key) => excludedSet.has(key)).map((key) => key.slice(key.indexOf('\0') + 1)))];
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
  return `${base}, and no glob in that job’s filters matches this file. Add ${file} to ${names.join(', ')} or route it to a reachable invocation.`;
}
