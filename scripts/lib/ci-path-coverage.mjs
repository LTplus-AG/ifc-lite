/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { directFilterExport, jobCondition, negatedReference, prOutput, pruneConstantAlternatives, runsOnPR } from './workflow-job-condition.mjs';
import { implies, replaceOutsideStrings, stripActionsStrings } from './workflow-pr-paths.mjs';

// Every trigger is asked about every path, so each pattern is compiled once.
function compiledOnce(compile) {
  const built = new Map();
  return (glob) => {
    if (!built.has(glob)) built.set(glob, compile(glob));
    return built.get(glob);
  };
}

// Lane globs use picomatch semantics. A subtree also covers its directory.
export const globToRegExp = compiledOnce((glob) => compileGlob(glob));

// GitHub workflow paths quantify the previous literal. They have a cache of
// their own, because in the paths-filter ? consumes a separate character.
export const workflowPathRegExp = compiledOnce((glob) => compileGlob(glob, true));

function compileGlob(glob, workflow = false) {
  if (typeof glob !== 'string' || glob.length === 0) {
    throw new Error('globToRegExp: empty glob');
  }
  if (/[[\]{}()@!|]/.test(glob) || (!workflow && glob.includes('+'))) {
    // Brace/extglob/character-class syntax is legal picomatch and none of the
    // filters use it. Refuse rather than mistranslate.
    throw new Error(`globToRegExp: unsupported glob syntax in ${JSON.stringify(glob)}`);
  }
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        // `**` crosses separators; `/**` at the end also matches the bare dir and
        // `**/` is zero or more directories, as GitHub's `paths:` reads them.
        if ((out === '' || out.endsWith('/')) && glob[i + 2] === '/') { out += '(?:.*/)?'; i += 1; }
        else if (out.endsWith('/') && i + 2 === glob.length) out = `${out.slice(0, -1)}(?:/.*)?`;
        else out += workflow || (out === '' && i + 2 === glob.length) ? '.*' : '[^/]*';
        i += 1;
      } else {
        out += '[^/]*';
      }
      continue;
    }
    if (workflow && (c === '?' || c === '+')) {
      if (!i || /[/*?+\\]/.test(glob[i - 1])) {
        throw new Error(`Unsupported workflow quantifier in ${JSON.stringify(glob)}. Use it after a literal character.`);
      }
      out += c;
      continue;
    }
    if (c === '?') {
      out += '[^/]';
      continue;
    }
    out += c.replace(/[.^$\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/** True when every glob in `source` is matched by `target` (identical or literal subtree). */
export { implies };

/** True when `path` (repo-relative, POSIX) is matched by any glob in `globs`. */
export function matchesAny(path, globs, compile = globToRegExp) {
  return globs.some((g) => compile(g).test(path));
}

/**
 * Pull the `changes` job's `filters: |` block scalar out of test.yml and return
 * `Map<filterName, string[]>`.
 *
 * Hand-rolled rather than YAML-parsed because the gate scripts run with no
 * third-party dependencies available. The block scalar is a flat two-level
 * shape (`name:` then `- 'glob'`), so the parse is exact for it and throws on
 * anything it does not recognise -- it never silently returns a short list,
 * which would read as "no holes".
 */
export function parseFilterBlock(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^\s*filters:\s*\|\s*$/.test(l));
  if (start === -1) throw new Error('parseFilterBlock: no `filters: |` block found');
  const bodyIndent = lines[start].match(/^(\s*)/)[1].length;

  const filters = new Map();
  let current = null;
  for (let i = start + 1; i < lines.length; i += 1) {
    const raw = lines[i];
    if (raw.trim() === '') continue;
    const indent = raw.match(/^(\s*)/)[1].length;
    if (indent <= bodyIndent) break; // block scalar ended
    const line = raw.trim();
    if (line.startsWith('#')) continue;
    const name = line.match(/^([A-Za-z_][A-Za-z0-9_-]*):$/);
    if (name) {
      current = name[1];
      filters.set(current, []);
      continue;
    }
    const entry = line.match(/^-\s*'([^']+)'$/) || line.match(/^-\s*"([^"]+)"$/);
    if (entry) {
      if (!current) throw new Error(`parseFilterBlock: glob before any filter name: ${line}`);
      filters.get(current).push(entry[1]);
      continue;
    }
    throw new Error(`parseFilterBlock: unrecognised line in filter block: ${JSON.stringify(line)}`);
  }
  if (filters.size === 0) throw new Error('parseFilterBlock: filter block parsed to zero filters');
  for (const [name, globs] of filters) {
    if (globs.length === 0) throw new Error(`parseFilterBlock: filter ${name} has no globs`);
  }
  return filters;
}

/**
 * Split a workflow's `jobs:` mapping into `{ id, text }` slabs.
 *
 * `text` is the job's whole body, comments stripped -- callers regex over it
 * for `node scripts/...` invocations. Stripping comments matters: test.yml
 * mentions `check-module-size.test.mjs` in a comment right above the step that
 * runs it, and a comment mention is not an invocation.
 */
export function splitJobs(text) {
  const lines = text.split('\n');
  const jobsAt = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (jobsAt === -1) return [];
  const jobs = [];
  let current = null;
  for (let i = jobsAt + 1; i < lines.length; i += 1) {
    const raw = lines[i];
    const header = raw.match(/^ {2}([A-Za-z_][A-Za-z0-9_-]*):\s*$/);
    if (header) {
      current = { id: header[1], lines: [] };
      jobs.push(current);
      continue;
    }
    if (!current) continue;
    if (/^\S/.test(raw)) break; // back to a top-level key
    if (/^\s*#/.test(raw)) continue; // comment-only line
    current.lines.push(raw);
  }
  return jobs.map((j) => ({ id: j.id, text: j.lines.join('\n') }));
}

// Not path filters: `noop` (the no-op `edited` probe, scripts/ci-verdict-replay.mjs), `replay`/`replay_run`/`replay_queue` (the push replay, scripts/ci-push-replay.mjs) and `batch`/`queue_push` (the run's event) say nothing about paths, so a job gated on them alone still reads as "every path".
const NON_FILTER_OUTPUTS = new Set(['noop', 'replay', 'replay_run', 'replay_queue', 'batch', 'queue_push']);

// Other outputs describe lane selection and native build status, not path globs.
const JOB_METADATA = new Set(['lane', 'release_lane', 'native_adapter', 'native_inputs', 'wasm_prebuilt']);
function isPathFilterOutput(name, filters) {
  return filters?.has(name) || (!NON_FILTER_OUTPUTS.has(name) && (!filters || !JOB_METADATA.has(name)));
}

const OUTPUT_REFERENCE = /\bneeds\s*\.\s*changes\s*\.\s*outputs\s*\.\s*([\w-]+)/gi;

export class PathConditionError extends Error {}

export function checkedCondition(condition, id, filters, jobs, simplify = true) {
  // Literal access to unrelated jobs is equivalent to a dotted dependency.
  let cond = replaceOutsideStrings(
    replaceOutsideStrings(condition, /\bneeds\s*\[\s*'([\w-]+)'\s*\]/gi, (access, name) => name.toLowerCase() === 'changes' ? access : `needs.${name}`),
    /\bneeds\s*\.\s*([\w-]+)\s*\[\s*'result'\s*\]/gi, 'needs.$1.result',
  );
  cond = replaceOutsideStrings(cond, OUTPUT_REFERENCE, 'needs.changes.outputs.$1');
  const unquoted = stripActionsStrings(cond);
  // Bracket access can hide a filter from the dotted-name scan below.
  const bracketAccess = /\bneeds(?:\s*\.\s*changes(?:\s*\.\s*outputs)?)?\s*\[/i;
  if (bracketAccess.test(unquoted) || /\bneeds\.changes\.outputs\b(?!\.[\w-]+)/i.test(unquoted)) {
    throw new PathConditionError(`${id}'s if: must use dotted access to changes outputs; got: ${cond}`);
  }
  if (jobs) {
    const outputs = jobs.changes?.outputs ?? {};
    const needs = [jobs[id]?.needs ?? []].flat();
    for (const [, dependency] of unquoted.matchAll(/\bneeds\s*\.\s*([\w-]+)/gi)) {
      if (!needs.includes(dependency) || !Object.hasOwn(jobs, dependency)) {
        throw new PathConditionError(`${id} requires a direct dependency on ${dependency} and a matching job`);
      }
    }
    for (const reference of unquoted.matchAll(OUTPUT_REFERENCE)) {
      const name = reference[1];
      if (isPathFilterOutput(name, filters) && !filters.has(name)) {
        throw new PathConditionError(`${id} reads unknown filter ${name}, which changes does not define`);
      }
      if (!Object.hasOwn(outputs, name)) {
        throw new PathConditionError(`${id} reads undeclared changes output ${name}. Export it in changes.outputs.`);
      }
      if (/\bsteps(?:\s*\.\s*filter(?:\s*\.\s*outputs)?)?\s*\[/i.test(String(outputs[name]))) {
        throw new PathConditionError(`${id} needs dotted access in the export of ${name}. Use steps.filter.outputs.<filter>.`);
      }
      const raw = outputs[name];
      const source = String(raw).match(/\bsteps\s*\.\s*filter\s*\.\s*outputs\s*\.\s*([\w-]+)/i)?.[1];
      if (filters.has(name) && directFilterExport(raw, name, jobs.changes.steps)) continue;
      if (source || (filters.has(name) && prOutput(raw) === undefined)) {
        throw new PathConditionError(`${id} reads ${name} wired to ${source ?? 'an unknown producer'}. Export the matching filter directly without transforming it.`);
      }
    }
    const runs = runsOnPR(jobs.changes);
    if (simplify) cond = pruneConstantAlternatives(cond, outputs, jobs.changes);
    for (const reference of stripActionsStrings(cond).matchAll(OUTPUT_REFERENCE)) {
      const name = reference[1];
      const value = prOutput(outputs[name]);
      if (value === undefined) continue;
      const suffix = cond.slice(reference.index + reference[0].length);
      const comparison = suffix.match(/^\s*(==|!=)\s*'([^']*)'/);
      if (!comparison && value === '') throw new PathConditionError(`${id} cannot run with empty bare output ${name}`);
      if (comparison && (runs || ('' === comparison[2].toLowerCase()) !== (comparison[1] === '=='))) {
        const equal = value.toLowerCase() === comparison[2].toLowerCase();
        if (equal !== (comparison[1] === '==')) {
          throw new PathConditionError(`${id} cannot satisfy ${comparison[0].trim()} for constant output ${name}. Export the live value or change the condition.`);
        }
      }
    }
  }
  return cond;
}

export function referencedFilters(condition, filters) {
  const names = [...stripActionsStrings(condition).matchAll(OUTPUT_REFERENCE)].map(m => m[1]);
  return names.filter(name => isPathFilterOutput(name, filters));
}

/**
 * POSITIVE terms only: `needs.changes.outputs.docs == 'true'` gates the job on
 * `docs`, while the `frontend != 'true'` in the same expression only makes the
 * job run LESS often and so cannot add coverage. Returns `null` for a job with
 * no filter reference. Other job conditions can still prevent the job from running.
 */
export function gatingFilters(jobText, jobId, filters, jobs, onCondition) {
  const raw = jobCondition(jobText, jobId);
  if (raw === null) return null;
  const expr = checkedCondition(raw, jobId, filters, jobs);
  const positives = [];
  let gated = false;
  // Classify each occurrence, even repeated mentions of the same name.
  // Otherwise a partially parsed OR can silently drop an entire set of paths.
  for (const reference of stripActionsStrings(expr).matchAll(OUTPUT_REFERENCE)) {
    const name = reference[1];
    if (!isPathFilterOutput(name, filters)) continue;
    if (filters && !filters.has(name)) throw new PathConditionError(`job ${jobId} gates on unknown filter ${name}`);
    if (negatedReference(expr.slice(0, reference.index))) {
      throw new PathConditionError(`job ${jobId} uses a negated filter ${name}. Use a positive comparison for coverage.`);
    }
    const suffix = expr.slice(reference.index + reference[0].length);
    const comparison = suffix.match(/^\s*(==|!=)\s*'true'(?=\s*(?:\)\s*)*(?:$|&&|\|\||\}\}))/i);
    if (!comparison) {
      throw new PathConditionError(`job ${jobId} cannot classify filter ${name}. Use needs.changes.outputs.${name} == 'true' or != 'true'.`);
    }
    gated = true;
    if (comparison[1] === '==') positives.push(name);
  }
  onCondition?.(expr);
  return gated ? positives : null;
}

/**
 * Repo-relative paths a gate script READS, derived from its own source.
 *
 * Two literal shapes, both of which the real gates use:
 *   - a quoted string that is itself a repo path (`'packages'`, `'apps'`,
 *     `'.github/workflows'`, `'apps/landing/src/content/bench-rows.html'`)
 *   - `join(ROOT, 'tests', 'benchmark', 'baseline.json')` and the same shape
 *     with any root identifier
 *
 * A literal only survives if it EXISTS in the repo and (#7026) is spelled as the
 * repo spells it: `'Deploy'` resolves to `deploy/` where the filesystem folds
 * case, and is not a path. Both predicates are injected so this stays pure.
 */
/**
 * Not a repo INPUT even though it resolves: the tree root, its parent (every
 * gate computes ROOT as `join(dirname(...), '..')`), and git's own directory.
 * Left in, `.` makes every gate read the whole repo and the check says nothing.
 */
const NOT_AN_INPUT = new Set(['.', '..', '.git', '']);

function normalise(p) {
  return p.replace(/\/+$/, '').replace(/^\.\//, '');
}

/**
 * A `..` segment leaves the repo, so whatever it resolves to is not a repo
 * input and no filter could ever name it. `join(ROOT, '..', '..', x)` in a
 * gate's own test fixtures otherwise walks out of the checkout entirely.
 */
const escapesRepo = (p) => p.split('/').includes('..');

export function deriveInputs(source, onDisk, spelledExactly = () => true) {
  const found = new Set(), exists = (p) => onDisk(p) && spelledExactly(p);

  for (const m of source.matchAll(/\bjoin\(\s*([A-Za-z_$][\w$]*)\s*,\s*([^)]*)\)/g)) {
    const args = m[2];
    if (/[^\s,'"\w./$-]/.test(args)) continue; // an expression, not a literal path
    const parts = [...args.matchAll(/'([^']*)'|"([^"]*)"/g)].map((p) => p[1] ?? p[2]);
    if (parts.length === 0) continue;
    const candidate = normalise(parts.join('/').replace(/\/+/g, '/'));
    if (!NOT_AN_INPUT.has(candidate) && !escapesRepo(candidate) && exists(candidate)) found.add(candidate);
  }

  for (const m of source.matchAll(/'([^'\n]+)'|"([^"\n]+)"/g)) {
    const raw = m[1] ?? m[2];
    if (!raw || raw.includes('${') || raw.includes(' ')) continue;
    if (!/^[\w.][\w./-]*$/.test(raw)) continue;
    const lit = normalise(raw);
    if (NOT_AN_INPUT.has(lit) || escapesRepo(lit)) continue;
    if (exists(lit)) found.add(lit);
  }

  return dropSubsumed([...found]);
}

/**
 * Drop `packages/bcf` when `packages` is already in the set.
 *
 * Purely an economy -- a subtree cannot be covered when its parent is not, so
 * the answer is identical. Without it, `check-module-size.mjs` names all 38
 * workspace packages individually and each one is walked again.
 */
export function dropSubsumed(paths) {
  const sorted = [...new Set(paths)].sort();
  return sorted
    .filter((p) => !sorted.some((q) => q !== p && p.startsWith(`${q}/`)))
    .sort();
}

/**
 * Translate a `.gitignore` into globs over repo-relative POSIX paths.
 *
 * WHY THIS EXISTS. The gate derives a job's inputs by walking the tree. A walk
 * over the WORKING tree sees whatever happens to be on disk: `node_modules`
 * after an install, a package's `dist` after a build, the `.ifc` corpus under
 * `tests/models` after the fixture cache warms. None of those are committed, so none of them
 * can ever be what a `paths:` filter matches -- but their presence changed the
 * VERDICT. The check passed on a developer's clean checkout and failed in CI
 * on the identical commit, which makes it not a check at all. Restricting the
 * walk to what git tracks makes the answer a function of the commit alone.
 *
 * Read from the committed `.gitignore` rather than by shelling out to
 * `git check-ignore`, so the synthetic trees in the harness -- which are not
 * git repositories -- run the SAME exclusion the real repository runs. A
 * fallback path for "not a repo" would be a second behaviour nothing tests.
 *
 * The supported subset is exactly what this repository's `.gitignore` uses.
 * Anything else THROWS: a pattern silently dropped is a tree the walk wanders
 * back into, which is the defect this function exists to remove.
 *
 * @param {string} text
 * @returns {string[]} globs consumable by {@link matchesAny}.
 */
export function gitignoreToGlobs(text) {
  const out = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('!')) {
      // A re-inclusion means the ignore set is no longer a plain union and
      // ordering starts to matter. Refusing is the honest answer.
      throw new Error(`gitignoreToGlobs: negation is not supported: ${JSON.stringify(line)}`);
    }
    if (line.includes('\\')) {
      throw new Error(`gitignoreToGlobs: escapes are not supported: ${JSON.stringify(line)}`);
    }

    const trailingSlash = line.endsWith('/');
    let body = trailingSlash ? line.slice(0, -1) : line;
    const anchored = body.startsWith('/');
    if (anchored) body = body.slice(1);
    if (body === '') {
      throw new Error(`gitignoreToGlobs: empty pattern: ${JSON.stringify(line)}`);
    }

    // git anchors a pattern to the repo root as soon as it contains a slash
    // anywhere but the end; otherwise it matches at every depth.
    const rooted = anchored || body.includes('/');
    const bases = rooted ? [body] : [body, `**/${body}`];
    for (const base of bases) {
      // Both the node itself and everything under it: git ignoring a directory
      // ignores its whole subtree, and the walk must be able to ask either
      // question.
      out.push(base, `${base}/**`);
      // `a/**/b` in git matches ZERO or more intervening directories, so
      // `tests/models/**/*.ifc` covers `tests/models/AB22.ifc`. `globToRegExp`
      // renders `**` as `.*`, which needs the separators on both sides and so
      // would miss the zero-directory case -- and missing it is what left the
      // corpus visible to the walk in the first place. Emit the collapsed form
      // alongside rather than loosening the shared translator, which decides a
      // different question for the filter globs.
      if (base.includes('/**/')) {
        const collapsed = base.replaceAll('/**/', '/');
        out.push(collapsed, `${collapsed}/**`);
      }
    }
  }
  return out;
}
