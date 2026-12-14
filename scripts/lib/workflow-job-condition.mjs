/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { hasStatusCheck, satisfiable, splitOperator, stripActionsStrings, ungroup, unwrap } from './workflow-pr-paths.mjs';
export { splitOperator, ungroup, unwrap };

// Read the entire job guard, including folded, continued and quoted scalars.
// Only an absent guard returns null. Partial guards can falsely grant coverage.
const BLOCK = /^[>|](?:[1-9]?[-+]?|[-+][1-9])(?:\s+#.*)?$/;
const indent = (l) => l.length - l.trimStart().length;

export function jobCondition(jobText, jobId = '(unnamed)') {
  const lines = jobText.split('\n');
  const at = lines.findIndex((l) => /^ {4}if:/.test(l));
  if (at === -1) return null;
  const body = [];
  for (const raw of lines.slice(at + 1)) {
    if (raw.trim() === '') continue;
    if (!/^ {5,}\S/.test(raw)) break; // a sibling key ends the scalar
    body.push(raw);
  }
  const unreadable = (why) => new Error(`job ${jobId}: cannot read \`${lines[at].trim()}\` (${why})`);
  let first = lines[at].replace(/^ {4}if:/, '').trim().replace(/^#.*$/, '');
  if (first === '' && BLOCK.test(body[0]?.trim() ?? '')) first = body.shift().trim();
  // A block scalar's body is content, `#` included; a line less indented than
  // its first is a YAML error, not something to fold in.
  if (BLOCK.test(first)) {
    if (body.length === 0) throw unreadable('empty block scalar');
    // An explicit indentation indicator allows lines below the first's indent.
    const explicit = /^[>|][-+]?[1-9]/.test(first);
    if (!explicit && body.some((l) => indent(l) < indent(body[0]))) throw unreadable('block scalar line under-indented');
    return body.map((l) => l.trim()).join(' ');
  }
  // Flow scalars may start on the next line; ` #` after the value is a comment.
  const parts = [first, ...body.map((l) => l.trim())].filter(Boolean);
  if (parts.length === 0) throw unreadable('empty scalar');
  const text = parts.join(' ');
  const lastHas = (comment) => !comment || parts.at(-1).endsWith(comment.trim());
  const single = text.match(/^'((?:[^']|'')*)'(\s+#.*)?$/);
  if (single && lastHas(single[2])) return single[1].replaceAll("''", "'");
  // Escapes other than \" and \\ cannot appear in a sane condition; refuse them.
  const double = text.match(/^"((?:[^"\\]|\\["\\])*)"(\s+#.*)?$/);
  if (double && lastHas(double[2])) return double[1].replace(/\\(["\\])/g, '$1');
  if (/^['"]/.test(text)) throw unreadable('unterminated or unsupported quoted scalar');
  // Not a string expression: a flow collection, null, an anchor, alias, tag or reserved indicator.
  if (/^[[{&*!%@`]/.test(text) || /^(?:~|null|Null|NULL)$/.test(text)) throw unreadable('not a plain string');
  // A comment ends a plain scalar; one before its last line is not something to guess past.
  const cut = parts.findIndex((l) => /(?:^|\s)#/.test(l));
  if (cut !== -1 && cut < parts.length - 1) throw unreadable('comment inside a plain scalar');
  const plain = text.replace(/\s+#.*$/, '');
  if (/:\s|:$/.test(plain)) throw unreadable('`: ` in a plain scalar is a mapping');
  return plain;
}

// The base-stale workflow checks out main without installing dependencies.
// Read only direct job needs and changes output names from splitJobs slabs.
// Unsupported syntax must never silently grant access to a dependency.
function jobField(text, key) {
  const lines = text.split('\n');
  const index = lines.findIndex(line => line.startsWith(`    ${key}:`));
  if (index < 0) return [];
  const value = lines[index].slice(5 + key.length).replace(/\s+#.*$/, '').trim();
  if (value) {
    if (key === 'needs' && /^[\w-]+$/.test(value)) return [value];
    const flow = key === 'needs' ? /^\[(.*)\]$/ : /^\{(.*)\}$/;
    const match = value.match(flow);
    if (!match) throw new Error(`Unsupported ${key} declaration: ${value}`);
    const entries = match[1].trim() ? match[1].split(',').map(field => field.trim()) : [];
    // Accept only complete, simple scalars. A comma inside a quoted value
    // must not manufacture another key, as in {rust: 'true, lane: true'}.
    if (key === 'outputs' && entries.some(entry => !/^[\w-]+:\s+(?:[\w.-]+|'[^']*'|"[^"\\]*")$/.test(entry))) {
      throw new Error('Unsupported outputs mapping. Use one output per line.');
    }
    return entries;
  }
  const fields = [];
  for (const line of lines.slice(index + 1)) {
    if (!line.trim()) continue;
    if (!line.startsWith('      ')) break;
    fields.push(line.trim().replace(/\s+#.*$/, ''));
  }
  return fields;
}

export function jobDeclarations(jobs, jobId) {
  const declarations = Object.fromEntries(jobs.map(({ id }) => [id, {}]));
  const changes = jobs.find(job => job.id === 'changes');
  if (changes) {
    for (const block of changes.text.split(/^      - /m).slice(1)) {
      const id = block.match(/^(?:        )?id: (all|filter|lane|noop|release|pushreplay)\s*$/m)?.[1];
      if (!id) continue;
      const run = block.match(/^(?:        )?run: (.+)$/m)?.[1];
      const uses = block.match(/^(?:        )?uses:\s*(\S+)/m)?.[1];
      const guard = jobCondition(('        ' + block).replace(/^    /gm, ''), id);
      (declarations.changes.steps ??= []).push({ id, run, uses, if: guard ?? undefined });
    }
    declarations.changes.if = jobCondition(changes.text, 'changes') ?? undefined;
    declarations.changes.outputs = Object.fromEntries(jobField(changes.text, 'outputs').map(field => {
      const key = field.match(/^([\w-]+):\s+\S/);
      if (!key) throw new Error(`Unsupported changes output: ${field}`);
      const value = field.slice(field.indexOf(':') + 1).trim();
      return [key[1], value.replace(/^(['"])(.*)\1$/, '$2')];
    }));
  }
  const pending = [jobId];
  while (pending.length) {
    const id = pending.pop();
    const target = jobs.find(job => job.id === id);
    if (!target) throw new Error(`Missing job ${id}`);
    if (declarations[id].needs) continue;
    declarations[id].needs = jobField(target.text, 'needs').map(field => {
      const name = field.match(/^(?:-\s+)?([\w-]+)$/);
      if (!name) throw new Error(`Unsupported needs entry for ${id}: ${field}`);
      return name[1];
    });
    pending.push(...declarations[id].needs);
  }
  return declarations;
}

// Actions helpers live in workflow-pr-paths.mjs to keep this module concise.

const push = "(github.event_name == 'push' && startsWith(github.ref, 'refs/heads/queue/'))";
const head = "(startsWith(github.head_ref, 'mergify/merge-queue/') || startsWith(github.head_ref, 'queue/'))";
function uniqueStep(steps, id) {
  const matches = steps.filter(step => step.id === id);
  return matches.length === 1 ? matches[0] : undefined;
}
function decidesLane(steps = []) {
  const lane = uniqueStep(steps, 'lane');
  return lane?.run?.trim() === 'node scripts/ci-pr-lane.mjs --decide' && lane.if === undefined;
}
function validNoop(step) {
  return step?.run?.trim() === 'node scripts/ci-verdict-replay.mjs --probe' &&
    step.if === "github.event_name == 'pull_request' && github.event.action == 'edited'";
}
function activeFilter(steps = []) {
  const step = uniqueStep(steps, 'filter');
  if (!step?.uses?.startsWith('dorny/paths-filter@')) return false;
  if (step.if === undefined) return true;
  const guard = unwrap(String(step.if));
  if (booleanOnPR(guard) === true) return true;
  for (const producer of steps) {
    if (producer.id === 'release' && producer.run?.trim() !== 'node scripts/ci-release-lane.mjs --decide') return false;
    if (producer.id === 'noop' && !validNoop(producer)) return false;
  }
  return decidesLane(steps) && guard ===
    `github.event_name != 'merge_group' && !(steps.lane.outputs.batch == 'true' || (${head} || ${push})) && steps.noop.outputs.noop != 'true' && steps.release.outputs.lane != 'lean'`;
}

export function directFilterExport(value, name, steps) {
  if (!activeFilter(steps)) return false;
  const expr = String(value).trim().match(/^\$\{\{\s*(.*?)\s*\}\}$/s)?.[1];
  if (!expr) return false;
  const arms = splitOperator(expr, '||').map(a => a.replace(/\s*\.\s*/g, '.').trim());
  if (arms.at(-1) !== `steps.filter.outputs.${name}`) return false;
  if (arms.length === 1) return true;
  if (arms.length !== 2 || arms[0] !== `steps.all.outputs.${name}`) return false;
  // A string "false" is truthy and would shadow the paths-filter result.
  const producer = uniqueStep(steps, 'all');
  const guard = unwrap(String(producer?.if ?? ''));
  if (guard !== "github.event_name == 'merge_group'" && (!decidesLane(steps) || guard !==
    `(github.event_name == 'merge_group' || (steps.lane.outputs.batch == 'true' || (${head} || ${push}))) && steps.noop.outputs.noop != 'true'`)) return false;
  const loop = producer.run?.trim().match(/^for k in ([\w -]+); do echo "\$k=true" >> "\$GITHUB_OUTPUT"; done$/);
  return loop?.[1].split(/ +/).includes(name) ?? false;
}
function booleanOnPR(term) {
  if (/^(true|false)$/i.test(term)) return term.toLowerCase() === 'true';
  const event = term.match(/^github\s*\.\s*event_name\s*(==|!=)\s*'((?:[^']|'')*)'$/i);
  if (event) return prEvent(event[1], event[2]);
  // On pull_request the ref is refs/pull/<number>/merge, never a branch or tag.
  const ref = term.match(/^github\s*\.\s*ref\s*(==|!=)\s*'([^']*)'$/i);
  if (ref && !/^refs\/pull\/\d+\/merge$/i.test(ref[2])) return ref[1] === '!=';
  return undefined;
}

// An unknown runtime value must remain a dependency of the condition.
function prEvent(op, literal) {
  return (literal.toLowerCase() === 'pull_request') === (op === '==');
}

export function prOutput(raw) {
  const value = String(raw ?? '');
  if (!value.includes('${{')) return value.toLowerCase();
  const expression = value.match(/^\$\{\{\s*(.*?)\s*\}\}$/s)?.[1];
  if (!expression) return undefined;
  const literal = expression.match(/^'(true|false)'$/i);
  if (literal) return literal[1].toLowerCase();
  const groups = splitOperator(expression, '||').map(group =>
    splitOperator(group, '&&').map(term => booleanOnPR(term.trim())));
  if (groups.some(group => group.includes(undefined))) return undefined;
  return String(groups.some(group => group.every(Boolean)));
}
export function runsOnPR(job) {
  if ([job?.needs ?? []].flat().length > 0) return false;
  if (job?.if === undefined) return true;
  const check = raw => {
    const text = ungroup(raw);
    const or = splitOperator(text, '||');
    if (or.length > 1) return or.some(check);
    const and = splitOperator(text, '&&');
    return and.length > 1 ? and.every(check) : booleanOnPR(text) === true || /^always\s*\(\s*\)$/i.test(text);
  };
  return check(unwrap(String(job.if)));
}

function armValue(arm, outputs, runs = true) {
  const event = arm.match(/^github\.event_name\s*(==|!=)\s*'([^']*)'$/i);
  if (event) return prEvent(event[1], event[2]);
  const output = arm.match(/^needs\.changes\.outputs\.([\w-]+)(?:\s*(==|!=)\s*'([^']*)')?$/);
  if (!output) return undefined;
  const value = prOutput(outputs[output[1]]);
  if (value === undefined) return undefined;
  const eq = v => !output[2] ? v !== '' : (v === output[3].toLowerCase()) === (output[2] === '==');
  const result = eq(value);
  return runs || eq('') === result ? result : undefined;
}

// OR binds less tightly than AND. Fold complete alternatives only, keeping
// an impossible expression intact so the caller can name the failing guard.
export function pruneConstantAlternatives(condition, outputs, changesJob) {
  if (!condition.includes('||')) return condition;
  const runs = runsOnPR(changesJob);
  function simplify(raw) {
    const text = ungroup(raw);
    const arms = splitOperator(text, '||');
    if (arms.length > 1) {
      const values = arms.map(simplify);
      if (values.includes(true)) return true;
      const remaining = values.filter(v => v !== false);
      return !remaining.length ? false : remaining.length === 1 ? remaining[0] : '(' + remaining.join(' || ') + ')';
    }
    const terms = splitOperator(text, '&&');
    if (terms.length > 1) {
      const values = terms.map(simplify);
      if (values.includes(false)) return false;
      return values.filter(v => v !== true).join(' && ') || true;
    }
    return armValue(text, outputs, runs) ?? text;
  }
  const result = simplify(unwrap(condition));
  return result === false ? condition : String(result);
}

// Find negation of the comparison itself or any enclosing group, ignoring
// operators inside Actions strings and groups that have already closed.
export function negatedReference(prefix) {
  const groups = [];
  let negated = false;
  for (const [token] of prefix.matchAll(/'(?:[^']|'')*'|!=|\S/g)) {
    if (token === '(') groups.push(negated);
    if (token === ')') groups.pop();
    negated = token === '!';
  }
  return negated || groups.includes(true);
}

// Only credit ordinary PR controls from their known producers.
export function ordinaryPrControl(name, value, steps = []) {
  const expression = String(value).trim().match(/^\$\{\{\s*(.*?)\s*\}\}$/s)?.[1];
  if (!expression) return false;
  if (name === 'noop' && !validNoop(uniqueStep(steps, 'noop'))) return false;
  if ((name === 'batch' || name === 'lane') && !decidesLane(steps)) return false;
  if (name === 'replay') {
    const step = uniqueStep(steps, 'pushreplay');
    if (step?.if !== "github.event_name == 'push' && github.ref == 'refs/heads/main'" ||
        step.run?.trim() !== 'node scripts/ci-push-replay.mjs --probe') return false;
  }
  const controls = {
    lane: "steps.lane.outputs.lane || 'full'",
    noop: "steps.noop.outputs.noop || 'false'",
    replay: "steps.pushreplay.outputs.replay || 'false'",
    batch: `steps.lane.outputs.batch || ((${head} || ${push}) && 'true' || 'false')`,
    queue_push: `${push} && 'true' || 'false'`,
  };
  return Object.hasOwn(controls, name) && controls[name] === expression;
}

const laneControls = new Set([
  'always()', '!cancelled()', "!contains(needs.*.result, 'cancelled')",
  'github.event.pull_request.draft != true', 'github.event.pull_request.draft == false',
  'github.event.pull_request.head.repo.full_name == github.repository',
  "github.event.action != 'labeled'",
  "github.event.pull_request.head.ref != 'changeset-release/main'",
  "!inputs.bisect_sha", 'inputs.diagnostic_6516 != true',
  "!contains(github.event.pull_request.labels.*.name, 'revert-oracle-exempt')",
  "!" + head.replaceAll('github.head_ref', 'github.event.pull_request.head.ref'),
  `!(${head} && github.event.pull_request.user.login == 'mergify[bot]')`,
]);

export function pathPredicate(expression, filters, outputs, exclusions, steps, optIn) {
  function compile(raw) {
    const text = ungroup(raw);
    for (const operator of ['||', '&&']) {
      const parts = splitOperator(text, operator);
      if (parts.length < 2) continue;
      const tests = parts.map(compile);
      return operator === '||'
        ? (match, skipped) => tests.some(test => test(match, skipped))
        : (match, skipped) => tests.every(test => test(match, skipped));
    }
    if (/^success\s*\(\s*\)$/i.test(text)) return (_, skipped) => !skipped?.size;
    if (/^!\s*success\s*\(\s*\)$/i.test(text)) return (_, skipped) => Boolean(skipped?.size);
    if (/^(?:failure|cancelled)\s*\(\s*\)$/i.test(text)) return () => false;
    if (/^!\s*(?:failure|cancelled)\s*\(\s*\)$/i.test(text)) return () => true;
    if (/^always\s*\(\s*\)$/i.test(text)) return () => true;
    const result = text.match(/^needs\s*\.\s*([\w-]+)\s*\.\s*result\s*(==|!=)\s*'([^']+)'$/i);
    if (laneControls.has(text) || text === optIn) return () => true;
    if (result) return (_, skipped) => {
      const status = skipped?.has(result[1]) ? 'skipped' : 'success';
      return (result[3].toLowerCase() === status) === (result[2] === '==');
    };
    const constant = armValue(text, outputs) ?? booleanOnPR(text);
    if (constant !== undefined) {
      if (!/^needs\s*\.\s*changes\s*\.\s*outputs\s*\./i.test(text)) return () => constant;
      const name = text.match(/^needs\s*\.\s*changes\s*\.\s*outputs\s*\.\s*([\w-]+)/i)[1];
      const off = armValue(text, { [name]: '' }) ?? false;
      return (_, skipped) => (skipped?.has('changes') ? off : constant);
    }
    if (/^needs\.changes\.outputs\.lane (?:==|!=) 'fast'$/.test(text)) {
      return () => !exclusions || (text.includes('==') === !!optIn?.startsWith('vars.CI_PR_') && ordinaryPrControl('lane', outputs.lane, steps));
    }
    const term = text.match(/^needs\.changes\.outputs\.([\w-]+)\s*(==|!=)\s*'true'$/i);
    if (term && !filters.has(term[1]) && term[2] === '!=' && ordinaryPrControl(term[1], outputs[term[1]], steps)) return () => true;
    // Unknowns cannot prove coverage, or prove that a local check can be skipped.
    if (!term || !filters.has(term[1])) return () => !exclusions;
    if (term[2] === '!=') exclusions?.add(term[1]);
    return (match, skipped) => (!skipped?.has('changes') && match(term[1])) === (term[2] === '==');
  }
  return compile(unwrap(expression));
}

// Each prerequisite inherits the opt-in context of the job running the gate.
export function jobBlockers(jobs, declarations, filters, gatingFilters, exclusions) {
  const byId = new Map(jobs.map(job => [job.id, job]));
  const cache = new Map();
  const visiting = new Set();
  function visit(id, optIn) {
    const key = id + '\0' + (optIn ?? '');
    if (cache.has(key)) return cache.get(key);
    const job = byId.get(id);
    if (!job || visiting.has(id)) throw new Error(`Missing or cyclic dependency: ${id}`);
    visiting.add(id);
    const dependencies = [];
    const guard = jobCondition(job.text, id);
    for (const dependency of [declarations[id].needs ?? []].flat()) {
      const dep = visit(dependency, optIn);
      if (dep.blocker) dependencies.push({ dependency, check: dep.blocker, canRun: dep.canRun });
    }
    let test, expr = '';
    const names = gatingFilters(job.text, id, filters, declarations, condition => {
      expr = condition;
      test = pathPredicate(condition, filters, declarations.changes?.outputs ?? {}, exclusions, declarations.changes?.steps, optIn);
    });
    visiting.delete(id);
    const explicit = hasStatusCheck(guard);
    const evalGuard = !test
      ? (_, skipped) => !skipped?.size
      : explicit
        ? test
        : (match, skipped) => !skipped?.size && test(match, skipped);
    const alwaysSkipped = new Set(dependencies.filter(d => !d.canRun).map(d => d.dependency));
    const varDeps = dependencies.filter(d => d.canRun).map(d => d.dependency);
    const varFilters = [...new Set([...stripActionsStrings(expr).matchAll(/\bneeds\.changes\.outputs\.([\w-]+)/gi)].map(m => m[1]).filter(n => filters.has(n)))];
    const canRun = !explicit && alwaysSkipped.size ? false : satisfiable(evalGuard, alwaysSkipped, varDeps, varFilters);
    const blocker = !dependencies.length && !test ? null : (match, audit = Boolean(exclusions)) => {
      let reason;
      const fixed = new Set();
      const maybe = [];
      for (const { dependency, check, canRun: depCanRun } of dependencies) {
        const blocked = check(match, audit);
        if (!blocked) continue;
        reason ??= blocked;
        if (!depCanRun) fixed.add(dependency);
        else maybe.push(dependency);
      }
      const allSkipped = fixed.size || maybe.length ? new Set([...fixed, ...maybe]) : undefined;
      if (!evalGuard(match, allSkipped)) return allSkipped && evalGuard(match) ? reason : { id, names };
      if (audit && maybe.length) {
        if (maybe.length > 8) {
          throw new Error(`Too many optional path-gated prerequisites on ${id} (${maybe.join(', ')}) to prove mixed-PR coverage.`);
        }
        for (let mask = 0; mask < (1 << maybe.length) - 1; mask++) {
          const skipped = new Set(fixed);
          for (let i = 0; i < maybe.length; i++) if (mask & (1 << i)) skipped.add(maybe[i]);
          if (!evalGuard(match, skipped)) return { id, names: null };
        }
      }
      return null;
    };
    const entry = { blocker, canRun };
    cache.set(key, entry);
    return entry;
  }
  return id => visit(id, byId.get(id)?.optIn).blocker;
}
