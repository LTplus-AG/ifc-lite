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

// Evaluate only literals and simple event comparisons for the PR being audited.
// An unknown runtime value must remain a dependency of the condition.
function prEvent(op, literal) {
  return (literal.toLowerCase() === 'pull_request') === (op === '==');
}

export function prOutput(raw) {
  const value = String(raw ?? '').trim();
  if (!value.includes('${{')) return value.toLowerCase();
  const expression = value.match(/^\$\{\{\s*(.*?)\s*\}\}$/s)?.[1];
  const event = expression?.match(/^github\s*\.\s*event_name\s*(==|!=)\s*'([^']*)'$/i);
  if (event) return String(prEvent(event[1], event[2]));
  return expression?.match(/^(?:'(true|false)'|(true|false))$/i)?.[0].replaceAll("'", '').toLowerCase();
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
    const clauses = body.split('&&').map(clause => {
      const text = clause.trim();
      const grouped = text.startsWith('(') && text.endsWith(')');
      const arms = (grouped ? text.slice(1, -1) : text).split('||').map(s => s.trim());
      if (arms.length < 2 || (!grouped && body.includes('&&'))) return clause;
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
