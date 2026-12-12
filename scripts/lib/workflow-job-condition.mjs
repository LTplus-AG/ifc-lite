/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A job's whole `if:` expression, or `null` when the job has none.
 *
 * test.yml writes long conditions as `>-` block scalars, and the terms that
 * path-gate a job usually sit on the second line or later. Reading only the
 * key's own line returned `>-`, which names no filter, so the job read as
 * "runs on every path" (`revert-oracle` did, and its unreachable inputs went
 * unreported). Handled: block scalars (`>`, `|`, with chomping and indentation
 * indicators), plain scalars continued on deeper-indented lines, and quoted
 * scalars. Line folding does not matter here: the callers match terms with
 * `\s*` between tokens, so lines are joined with a space.
 *
 * FAILS CLOSED. An `if:` it cannot read throws: returning `null` or a partial
 * expression would claim the job runs on more paths than it does.
 */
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
    // The no-install consumers only need the simple, single-line all step.
    const all = changes.text.match(/^      (?:- )? *id: all\n        run: ([^\n]+)$/m);
    if (all) declarations.changes.steps = [{ id: 'all', run: all[1] }];
    declarations.changes.outputs = Object.fromEntries(jobField(changes.text, 'outputs').map(field => {
      const key = field.match(/^([\w-]+):\s+\S/);
      if (!key) throw new Error(`Unsupported changes output: ${field}`);
      const value = field.slice(field.indexOf(':') + 1).trim();
      return [key[1], value.replace(/^(['"])(.*)\1$/, '$2')];
    }));
  }
  const target = jobs.find(job => job.id === jobId);
  if (!target) throw new Error(`Missing job ${jobId}`);
  declarations[jobId].needs = jobField(target.text, 'needs').map(field => {
    const name = field.match(/^(?:-\s+)?([\w-]+)$/);
    if (!name) throw new Error(`Unsupported needs entry for ${jobId}: ${field}`);
    return name[1];
  });
  return declarations;
}

// Actions uses doubled single quotes for an apostrophe inside a literal.
// Split only at real operators. Leave grouping to the caller's grammar.
export function splitOperator(text, operator) {
  const parts = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "'") {
      if (quoted && text[i + 1] === "'") i++;
      else quoted = !quoted;
    } else if (!quoted && text.startsWith(operator, i)) {
      parts.push(text.slice(start, i));
      start = i + operator.length;
      i = start - 1;
    }
  }
  if (quoted) throw new Error('Unterminated string in workflow condition');
  return [...parts, text.slice(start)];
}

export function directFilterExport(value, name, steps) {
  const expr = String(value).trim().match(/^\$\{\{\s*(.*?)\s*\}\}$/s)?.[1];
  if (!expr) return false;
  const arms = splitOperator(expr, '||').map(a => a.replace(/\s*\.\s*/g, '.').trim());
  if (arms.at(-1) !== `steps.filter.outputs.${name}`) return false;
  if (arms.length === 1) return true;
  if (arms.length !== 2 || arms[0] !== `steps.all.outputs.${name}`) return false;
  // A string "false" is truthy and would shadow the paths-filter result.
  const producers = (steps ?? []).filter(step => step.id === 'all');
  if (producers.length !== 1) return false;
  const loop = producers[0].run?.trim().match(/^for k in ([\w -]+); do echo "\$k=true" >> "\$GITHUB_OUTPUT"; done$/);
  return loop?.[1].split(/ +/).includes(name) ?? false;
}

function booleanOnPR(term) {
  if (/^(true|false)$/i.test(term)) return term.toLowerCase() === 'true';
  const event = term.match(/^github\s*\.\s*event_name\s*(==|!=)\s*'((?:[^']|'')*)'$/i);
  if (event) return prEvent(event[1], event[2]);
  return undefined;
}

// Evaluate only literals and simple event comparisons for the PR being audited.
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

function armValue(arm, outputs) {
  const event = arm.match(/^github\.event_name\s*(==|!=)\s*'([^']*)'$/i);
  if (event) return prEvent(event[1], event[2]);
  const output = arm.match(/^needs\.changes\.outputs\.([\w-]+)\s*(==|!=)\s*'([^']*)'$/);
  if (!output) return undefined;
  const value = prOutput(outputs[output[1]]);
  if (value === undefined) return undefined;
  return (value === output[3].toLowerCase()) === (output[2] === '==');
}

// Fold complete flat disjunctions only. A true arm removes the path constraint;
// a false arm contributes no paths. Preserve an impossible clause for diagnosis.
export function pruneConstantAlternatives(condition, outputs) {
  if (!condition.includes('||')) return condition;
  return condition.replace(/^(\s*\$\{\{)?([\s\S]*?)(\}\}\s*)?$/, (_, start, body, end) => {
    const terms = splitOperator(body, '&&');
    const clauses = terms.map(clause => {
      const text = clause.trim();
      const grouped = text.startsWith('(') && text.endsWith(')');
      const arms = splitOperator(grouped ? text.slice(1, -1) : text, '||').map(s => s.trim());
      if (arms.length < 2 || (!grouped && terms.length > 1)) return clause;
      if (!arms.every(a => /^(?:github\.event_name|needs\.changes\.outputs\.[\w-]+)\s*(?:==|!=)\s*'[^']*'$/i.test(a))) return clause;
      const values = arms.map(arm => armValue(arm, outputs));
      if (values.includes(true)) return 'true';
      const viable = arms.filter((arm, i) => values[i] !== false);
      if (!viable.length || viable.length === arms.length) return clause;
      return viable.length === 1 ? viable[0] : '(' + viable.join(' || ') + ')';
    });
    return (start ?? '') + clauses.join('&&') + (end ?? '');
  });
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

// Only credit the known controls for ordinary PRs. A similarly named output
// from an arbitrary step can suppress every canary run.
export function ordinaryPrControl(name, value) {
  const expression = String(value).trim().match(/^\$\{\{\s*(.*?)\s*\}\}$/s)?.[1];
  if (!expression) return false;
  const push = "(github.event_name == 'push' && startsWith(github.ref, 'refs/heads/queue/'))";
  const head = "(startsWith(github.head_ref, 'mergify/merge-queue/') || startsWith(github.head_ref, 'queue/'))";
  const controls = {
    noop: "steps.noop.outputs.noop || 'false'",
    replay: "steps.pushreplay.outputs.replay || 'false'",
    batch: `steps.lane.outputs.batch || ((${head} || ${push}) && 'true' || 'false')`,
    queue_push: `${push} && 'true' || 'false'`,
  };
  return Object.hasOwn(controls, name) && controls[name] === expression;
}
