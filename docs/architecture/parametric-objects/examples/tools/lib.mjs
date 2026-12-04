/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Shared helpers for the ifcx-param example tools. They follow the rules in
// ../../spec-sketch.md. The lowering and the small evaluator here are provisional
// stand-ins for M0 deliverables, written to check the examples, not a reference evaluator.
import { createHash } from 'node:crypto';

// ---------- RFC 8785, SHA-256, UUIDv5 ----------
// ECMAScript number and string serialisation, members sorted by UTF-16 code units.
export function jcs(x) {
  if (x === null || typeof x !== 'object') {
    if (typeof x === 'number' && !Number.isFinite(x)) throw new Error('non-finite number in preimage');
    return JSON.stringify(x);
  }
  if (Array.isArray(x)) return '[' + x.map(jcs).join(',') + ']';
  return '{' + Object.keys(x).filter((k) => x[k] !== undefined).sort()
    .map((k) => JSON.stringify(k) + ':' + jcs(x[k])).join(',') + '}';
}
export const sha = (s) => 'sha256-' + createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');
export const digestOf = (x) => sha(jcs(x));

export function uuidv5(ns, name) {
  const nsBytes = Buffer.from(ns.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(Buffer.concat([nsBytes, Buffer.from(name, 'utf8')])).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
export const URL_NS = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';
export const ID_NS = uuidv5(URL_NS, 'urn:ifcx-param:identity:1');

export function definitionKey(id) {
  const [dns, ...path] = id.split('/');
  return dns.split('.').reverse().join('.') + '::' + path.join('.');
}

// IFC GlobalId: 128 bits in the IFC base-64 alphabet, 22 characters.
export function globalId(uuid) {
  const A = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
  let n = BigInt('0x' + uuid.replace(/-/g, '')); let s = '';
  for (let i = 0; i < 22; i++) { s = A[Number(n % 64n)] + s; n /= 64n; }
  return s;
}

// ---------- units (a subset of the M0 unit table) ----------
// Exact rational factor to SI and the dimension as base-symbol exponents.
const UNITS = {
  m: [1n, 1n, { m: 1 }], mm: [1n, 1000n, { m: 1 }], cm: [1n, 100n, { m: 1 }],
  in: [254n, 10000n, { m: 1 }], ft: [3048n, 10000n, { m: 1 }],
  m2: [1n, 1n, { m: 2 }], m3: [1n, 1n, { m: 3 }], l: [1n, 1000n, { m: 3 }],
  kg: [1n, 1n, { kg: 1 }], s: [1n, 1n, { s: 1 }], Pa: [1n, 1n, { kg: 1, m: -1, s: -2 }],
  W: [1n, 1n, { kg: 1, m: 2, s: -3 }], rad: [1n, 1n, { rad: 1 }], deg: [null, null, { rad: 1 }],
};
const UNIT_NAMES = new Set(Object.keys(UNITS));
// The fixed double used for degree literals: the binary64 nearest to pi/180.
const DEG = 0.017453292519943295;

function decimalToDouble(q, num = 1n, den = 1n) {
  const neg = q.startsWith('-');
  const [ip, fp = ''] = q.replace('-', '').split('.');
  let n = BigInt(ip + fp) * num; let d = 10n ** BigInt(fp.length) * den;
  const v = ratToDouble(n, d);
  return neg && v !== 0 ? -v : v;
}
// The binary64 nearest to n / d (n >= 0, d > 0), ties to even. Normal range only.
function ratToDouble(n, d) {
  if (n === 0n) return 0;
  // Both exact in binary64: one IEEE division gives the nearest double.
  if (n <= 2n ** 53n && d <= 2n ** 53n) return Number(n) / Number(d);
  const bits = (x) => BigInt(x.toString(2).length);
  let shift = 53n - (bits(n) - bits(d));
  const quot = () => (shift >= 0n ? [n << shift, d] : [n, d << -shift]);
  let [num, den] = quot(); let q = num / den;
  while (q >= 2n ** 53n) { shift -= 1n; [num, den] = quot(); q = num / den; }
  while (q < 2n ** 52n) { shift += 1n; [num, den] = quot(); q = num / den; }
  const r = num - q * den;
  if (2n * r > den || (2n * r === den && (q & 1n))) q += 1n;
  return Number(q) * 2 ** Number(-shift);
}
// A quantity literal {q, u} to its SI double and dimension.
function quantity(lit) {
  const u = UNITS[lit.u];
  if (!u) throw new Error('unknown unit ' + lit.u);
  if (lit.u === 'deg') return { value: norm(decimalToDouble(lit.q) * DEG), dim: u[2] };
  return { value: norm(decimalToDouble(lit.q, u[0], u[1])), dim: u[2] };
}
const norm = (v) => (v === 0 ? 0 : v);
// Any literal cell or default to its evaluation value.
export function si(lit) {
  if (lit === null || lit === undefined) return null;
  if (typeof lit === 'object' && 'q' in lit) return quantity(lit).value;
  if (typeof lit === 'object' && 'enum' in lit) return lit.member;
  return lit;
}

// ---------- expression text -> canonical AST (provisional lowering) ----------
const PRIO = {}; ['=>', '||', '&&', '== !=', '< > <= >=', '+ -', '* /'].forEach((ops, i) => ops.split(' ').forEach((o) => { PRIO[o] = i + 1; }));
const ast = (op, ...args) => ({ op, args });
const litQuantity = (lit) => { const { value, dim } = quantity(lit); return ast('lit', value, dim); };
const memberIds = (members) => members.map((m) => (typeof m === 'string' ? m : m.id));
class Parser {
  constructor(text, enums) {
    this.t = text.slice(1).match(/"(?:[^"\\]|\\.)*"|[0-9]+(?:\.[0-9]+)?|[A-Za-z_]\w*|=>|&&|\|\||[!=<>]=|[^\s]/g) || [];
    this.i = 0; this.enums = enums;
  }
  peek() { return this.t[this.i]; }
  pop() { if (this.i >= this.t.length) throw new Error('unexpected end'); return this.t[this.i++]; }
  expect(x) { const g = this.pop(); if (g !== x) throw new Error(`expected ${x}, got ${g}`); }
  items(end) { const a = []; if (this.peek() !== end) { for (;;) { a.push(this.expr()); if (this.peek() !== ',') break; this.pop(); } } this.expect(end); return a; }
  number(t, sign) {
    // A numeric literal, with an optional unit; unary minus folds into it.
    const q = (sign < 0 ? '-' : '') + t;
    if (UNIT_NAMES.has(this.peek())) return litQuantity({ q, u: this.pop() });
    if (t.includes('.')) return ast('lit', norm(decimalToDouble(q)), {});
    return ast('lit', norm(sign * parseInt(t, 10)));
  }
  expr(min = 1) {
    let n; const t = this.pop();
    if (t === '-' && /^[0-9]/.test(this.peek() || '')) n = this.number(this.pop(), -1);
    else if (t === '-' || t === '!') n = ast(t === '-' ? 'neg' : '!', this.expr(8));
    else if (t === '(') { n = this.expr(); this.expect(')'); }
    else if (t === '[') n = ast('list', ...this.items(']'));
    else if (t.startsWith('"')) n = ast('lit', JSON.parse(t));
    else if (t === 'true' || t === 'false') n = ast('lit', t === 'true');
    else if (/^[0-9]/.test(t)) n = this.number(t, 1);
    else if (UNIT_NAMES.has(t)) throw new Error(`unit name "${t}" used as a name`);
    else if (this.peek() === '(') { this.pop(); n = ast(t, ...this.items(')')); }
    else n = ast('ref', t);
    while (this.peek() === '.') {
      this.pop(); const f = this.pop();
      if (n.op === 'ref' && n.args.length === 1 && this.enums[n.args[0]]) {
        if (!memberIds(this.enums[n.args[0]]).includes(f)) throw new Error('enum member ' + f);
        n = ast('lit', { enum: n.args[0], member: f });
      } else if (n.op === 'ref') n = ast('ref', ...n.args, f);
      else n = ast('get', n, f);
    }
    for (;;) {
      const p = PRIO[this.peek()] || 0; if (p < min) break;
      const op = this.pop(); const rhs = this.expr(p + 1);
      n = op === '=>' ? ast('lambda', n.args[0], rhs) : ast(op, n, rhs);
    }
    return n;
  }
  parse() { const n = this.expr(); if (this.i !== this.t.length) throw new Error('trailing ' + this.t.slice(this.i)); return n; }
}

// Members whose values are expressions, and keys inside them that stay literal.
const EXPRESSION_ROOTS = new Set(['representations', 'interface', 'derived', 'checks', 'properties', 'ifc', 'datums']);
const LITERAL_ONLY = new Set(['default', 'range', 'step', 'max', 'flex', 'migrations', 'label', 'message', 'description']);
const STRUCTURAL = new Set(['id', 'op', 'identifier', 'targetView', 'part', 'style', 'emit', 'of', 'kind', 'class', 'domain',
  'flow', 'system', 'code', 'connectionTypes', 'severity', 'type', 'keyKind', 'shared', 'slot', 'ref', 'index', 'closed',
  'plane', 'offset', 'midpoint', 'in', 'name', 'function']);
const isAstNode = (x) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).sort().join() === 'args,op';
const isTypedLiteral = (x) => x && typeof x === 'object' && !Array.isArray(x)
  && (Object.keys(x).sort().join() === 'q,u' || Object.keys(x).sort().join() === 'enum,member');

// Shape rules for canonical AST nodes that the tools rely on: a ref names an input, derived
// value or context by strings only; a lit holds one value and, for quantities, a dimension.
function checkAst(n) {
  if (n.op === 'ref' && !(n.args.length > 0 && n.args.every((a) => typeof a === 'string'))) throw new Error('malformed ref ' + JSON.stringify(n));
  if (n.op === 'lit' && !(n.args.length === 1 || n.args.length === 2)) throw new Error('malformed lit ' + JSON.stringify(n));
}
export function lower(doc) {
  const enums = doc.enums || {};
  let count = 0;
  const toNode = (v) => {
    if (typeof v === 'string' && v.startsWith('=')) { count++; return new Parser(v, enums).parse(); }
    if (isTypedLiteral(v)) return 'q' in v ? litQuantity(v) : ast('lit', v);
    if (typeof v === 'number') return Number.isInteger(v) ? ast('lit', norm(v)) : ast('lit', norm(v), {});
    return ast('lit', v);
  };
  // expr: whether this value sits in an expression position.
  const walk = (x, key, expr) => {
    if (LITERAL_ONLY.has(key)) return x;
    if (expr && STRUCTURAL.has(key) && (x === null || typeof x !== 'object' || Array.isArray(x) || key === 'ref')) {
      // Structural members stay literal; an expression written there is still lowered.
      return typeof x === 'string' && x.startsWith('=') ? toNode(x) : x;
    }
    // Canonical input: AST nodes are kept, except a quantity literal still in {q, u} form, which is lowered.
    // A bare string argument of an AST node is a name (ref, lambda, get), never a literal.
    if (isAstNode(x)) {
      checkAst(x);
      if (x.op === 'lit') return x.args.length === 1 && isTypedLiteral(x.args[0]) && 'q' in x.args[0] ? litQuantity(x.args[0]) : x;
      return { op: x.op, args: x.args.map((a) => (typeof a === 'string' ? a : walk(a, undefined, true))) };
    }
    if (Array.isArray(x)) return x.map((v) => walk(v, undefined, expr));
    if (x && typeof x === 'object') {
      if (expr && isTypedLiteral(x)) return toNode(x);
      return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v, k, expr)]));
    }
    if (typeof x === 'string' && x.startsWith('=') && !expr) throw new Error(`expression in a literal-only field: ${key}`);
    return expr && x !== null ? toNode(x) : x;
  };
  const out = {};
  for (const [k, v] of Object.entries(doc)) {
    if (EXPRESSION_ROOTS.has(k)) out[k] = walk(v, k, true);
    else if (k === 'inputs') {
      out[k] = Object.fromEntries(Object.entries(v).map(([id, inp]) => {
        const copy = { ...inp };
        if (inp.ui) copy.ui = Object.fromEntries(Object.entries(inp.ui).map(([uk, uv]) => [uk, ['enabled', 'visible'].includes(uk) ? walk(uv, uk, true) : uv]));
        return [id, copy];
      }));
    } else out[k] = v;
  }
  out.form = 'canonical';
  return { doc: out, count };
}

// ---------- digests ----------
const stripPin = (p) => p.split('@')[0];
// Column roles that never affect evaluation.
const NON_EVALUATION_ROLES = new Set(['property', 'article', 'gtin', 'gln', 'status', 'successor', 'validFrom', 'validTo', 'text']);
// Catalog column role to its field in ifclite::param::catalog.
export const ROLE_FIELD = { article: 'articleNumber', gtin: 'gtin', gln: 'gln', status: 'status', successor: 'successor', validFrom: 'validFrom', validTo: 'validTo', text: 'text' };
function stripColumns(t) {
  for (const [cid, col] of Object.entries(t.columns || {})) {
    if (NON_EVALUATION_ROLES.has(col.role)) {
      delete t.columns[cid];
      for (const row of Object.values(t.rows || {})) delete row[cid];
    }
  }
}
// Evaluation digest: metadata removed only at schema-defined locations.
export function evaluationProjection(doc) {
  const d = structuredClone(doc);
  for (const k of ['version', 'licence', 'outputGrant', 'disclaimer', 'migrations', 'flex', 'label', 'description',
    'manufacturer', 'uri', 'classification', 'frameConvention']) delete d[k];
  for (const members of Object.values(d.enums || {})) {
    for (const m of members) if (typeof m === 'object') { delete m.label; delete m.code; }
  }
  for (const inp of Object.values(d.inputs || {})) {
    delete inp.label; delete inp.description; delete inp.ui; delete inp.displayUnit;
    if (inp.type && typeof inp.type === 'object' && inp.type.slot && inp.default) {
      inp.default = { definition: stripPin(inp.default.definition), values: inp.default.values };
    }
  }
  for (const c of Object.values(d.checks || {})) delete c.message;
  for (const t of Object.values(d.tables || {})) {
    if (t.package) { t.package = stripPin(t.package); delete t.digest; }
    stripColumns(t);
  }
  const ops = (x) => {
    if (Array.isArray(x)) return x.forEach(ops);
    if (!x || typeof x !== 'object') return;
    if (x.op === 'use' && x.ref) x.ref = { definition: stripPin(x.ref.definition) };
    Object.values(x).forEach(ops);
  };
  ops(d.representations);
  return d;
}
export const evaluationDigest = (doc) => digestOf(evaluationProjection(doc));
export function packageEvaluationProjection(pkg) {
  const d = structuredClone(pkg);
  for (const k of ['version', 'licence', 'outputGrant', 'migrations', 'label', 'description']) delete d[k];
  stripColumns(d);
  return d;
}

const INPUT_KEY_PREFIXES = ['ifclite::param::value::', 'ifclite::param::bind::', 'ifclite::param::slot::'];
export function inputsHash(attrs) {
  const A = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'ifclite::param::ref' || k === 'ifclite::param::row' || INPUT_KEY_PREFIXES.some((p) => k.startsWith(p))) A[k] = v;
  }
  return digestOf({ v: 'ifcx-param-inputs/1', attributes: A });
}
// outputDigest: the node's own attributes (layer-composed, nothing inherited) without the
// marker, plus its own inherits map, {} when absent.
export const outputPreimage = (ownAttributes, inherits) => ({ attributes: ownAttributes, inherits: inherits || {} });
export function bakedNode(attributes, inherits) {
  const outputDigest = digestOf(outputPreimage(attributes, inherits));
  const path = uuidv5(ID_NS, 'baked/' + outputDigest);
  const node = { path, attributes: { ...attributes, 'ifclite::param::baked': { outputDigest } } };
  if (inherits && Object.keys(inherits).length) node.inherits = inherits;
  return { node, outputDigest, path };
}
// Normalised input values for sourceHash: every declared input after defaults, a material as its
// node path, a slot as its unpinned definition and values, an unset optional as null.
export function normValues(doc, given) {
  const out = {};
  for (const [id, inp] of Object.entries(doc.inputs)) {
    const v = given[id];
    if (inp.type === 'material') out[id] = v?.ref;
    else if (inp.type.slot) { const s = v || inp.default; out[id] = { definition: stripPin(s.definition), values: s.values || {} }; }
    else out[id] = v !== undefined && v !== null ? v : (inp.default !== undefined ? si(inp.default) : null);
  }
  return out;
}
// sourceHash preimage; values are the given input values before normalisation.
export const sourcePreimage = (doc, { values, context = {}, uses = {}, packages = {}, profile, cuts = [] }) => ({
  v: 'ifcx-param-source/1', language: doc.language, definition: evaluationDigest(doc), uses, packages,
  bakeProfile: effectiveProfile(doc, profile), values: normValues(doc, values), context, cuts,
});
// Effective bake profile: Body plus each listed identifier the definition declares, sorted.
// Envelopes declare Clearance.
export function effectiveProfile(doc, profile) {
  const declared = new Set(doc.representations.map((r) => r.identifier));
  if (Object.keys(doc.interface?.envelopes || {}).length) declared.add('Clearance');
  const out = { representations: [...new Set(['Body', ...profile.representations.filter((r) => declared.has(r))])].sort() };
  const readsCut = Object.values(doc.context || {}).some((x) => x.kind === 'viewCut');
  if (readsCut && profile.cutHeight !== undefined) out.cutHeight = profile.cutHeight;
  return out;
}

// ---------- a small evaluator over canonical ASTs, for the scalar parts of the examples ----------
// Unset rule: a missing value key or null cell leaves an input unset. Reading it gives its declared
// default; without a default every read is an error except inside isSet().
// packages maps a table name to the resolved data package of a lookup table pinned by
// {package, digest}; inline tables are read from the definition.
const finite = (v) => { if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('non-finite result'); return norm(v); } return v; };
export function evaluator(doc, given, packages = {}) {
  const values = {};
  for (const [id, inp] of Object.entries(doc.inputs)) {
    if (inp.type === 'material') continue;
    const v = given[id];
    values[id] = v !== undefined && v !== null ? v : (inp.default !== undefined ? si(inp.default) : null);
  }
  const derived = {};
  const get = (name) => {
    if (name in values) { if (values[name] === null) throw new Error('unset input ' + name); return values[name]; }
    if (name in derived) return derived[name];
    if (doc.derived?.[name]) { derived[name] = ev(doc.derived[name].expr); return derived[name]; }
    throw new Error('unbound name ' + name);
  };
  const ev = (n) => {
    checkAst(n);
    const a = n.args;
    switch (n.op) {
      case 'lit': return typeof a[0] === 'object' && a[0] !== null && 'enum' in a[0] ? a[0].member : a[0];
      case 'ref': return get(a[0]);
      case '+': return finite(ev(a[0]) + ev(a[1]));
      case '-': return finite(ev(a[0]) - ev(a[1]));
      case '*': return finite(ev(a[0]) * ev(a[1]));
      case '/': { const d = ev(a[1]); if (d === 0) throw new Error('division by zero'); return finite(ev(a[0]) / d); }
      case 'neg': return finite(-ev(a[0]));
      case '<': return ev(a[0]) < ev(a[1]);
      case '<=': return ev(a[0]) <= ev(a[1]);
      case '>': return ev(a[0]) > ev(a[1]);
      case '>=': return ev(a[0]) >= ev(a[1]);
      case '==': return ev(a[0]) === ev(a[1]);
      case '!=': return ev(a[0]) !== ev(a[1]);
      case '&&': return ev(a[0]) && ev(a[1]);
      case '||': return ev(a[0]) || ev(a[1]);
      case '!': return !ev(a[0]);
      case 'sin': return finite(Math.sin(ev(a[0])));
      case 'cos': return finite(Math.cos(ev(a[0])));
      case 'tan': return finite(Math.tan(ev(a[0])));
      case 'isSet': {
        const name = a[0].op === 'ref' ? a[0].args[0] : null;
        if (!name || !(name in values)) throw new Error('isSet takes an input name');
        return values[name] !== null;
      }
      case 'list': return a.map(ev);
      case 'lookup': return lookup(a);
      default: throw new Error('evaluator does not implement ' + n.op);
    }
  };
  const lookup = ([tableRef, keysNode, colNode, modeNode]) => {
    const name = tableRef.args[0]; const decl = doc.tables?.[name];
    if (!decl) throw new Error('no table ' + name);
    const t = decl.package ? packages[name] : decl;
    if (!t) throw new Error(`lookup package for table ${name} is not resolved`);
    const col = colNode.args[0]; const mode = modeNode.args[0];
    if (mode !== 'exact') throw new Error('only exact lookup here');
    for (const c of [col, ...t.keys]) if (t.columns[c]?.role !== 'lookup') throw new Error(`lookup reads column ${c} whose role is not lookup`);
    const keys = ev(keysNode);
    for (const row of Object.values(t.rows)) if (t.keys.every((k, i) => si(row[k]) === keys[i])) return si(row[col]);
    throw new Error('exact lookup miss');
  };
  const checks = {};
  const run = () => {
    for (const id of Object.keys(doc.derived || {})) get(id);
    let geometry = true;
    for (const [id, c] of Object.entries(doc.checks || {})) {
      checks[id] = ev(c.expr) ? 'pass' : 'fail';
      if (checks[id] === 'fail' && c.severity === 'error') geometry = false;
    }
    return { values, derived, checks, geometry };
  };
  return { ev, run };
}
// Flex cases compared bit-exact: an expected quantity is a decimal that round-trips the evaluated double.
export function runFlex(doc, packages = {}) {
  const results = [];
  (doc.flex || []).forEach((c, i) => {
    const given = Object.fromEntries(Object.entries(c.values).map(([k, v]) => [k, si(v)]));
    const r = evaluator(doc, given, packages).run();
    const problems = [];
    for (const [id, want] of Object.entries(c.expect.derived || {})) {
      const w = si(want); if (!Object.is(w, r.derived[id])) problems.push(`${id}: expected ${w}, computed ${r.derived[id]}`);
    }
    for (const [id, want] of Object.entries(c.expect.checks || {})) if (r.checks[id] !== want) problems.push(`check ${id}: expected ${want}, computed ${r.checks[id]}`);
    if (c.expect.geometry === 'none' && r.geometry) problems.push('expected no geometry');
    results.push({ index: i + 1, problems, derived: r.derived, checks: r.checks });
  });
  return results;
}
// Evaluated port record: optional fields (system, code, connectionTypes, nominalSize) are written
// only when the definition declares them.
export function evalPort(p, ev) {
  const r = { frame: { origin: p.frame.origin.map(ev), axis: p.frame.axis.map(ev), refDirection: p.frame.refDirection.map(ev) },
    domain: p.domain, flow: p.flow };
  for (const k of ['system', 'code', 'connectionTypes']) if (p[k] !== undefined) r[k] = p[k];
  if (p.nominalSize !== undefined) r.nominalSize = ev(p.nominalSize);
  r.size = ev(p.size);
  return r;
}
export const evalPorts = (doc, ev) => Object.fromEntries(Object.entries(doc.interface?.ports || {}).map(([id, p]) => [id, evalPort(p, ev)]));
// An envelope box as a stored mesh.
export function envelopeMesh(e, ev) {
  const [x0, x1] = e.x.map(ev); const [y0, y1] = e.y.map(ev); const [z0, z1] = e.z.map(ev);
  return usdMesh(box(x0, x1, y0, y1, z0, z1));
}
// Lookup tables a definition pins as data packages: table name to {package, digest}.
export const lookupPins = (doc) => Object.fromEntries(Object.entries(doc.tables || {}).filter(([, t]) => t.package));

// ---------- meshes (illustrative bake; coordinates rounded to 1 micrometre) ----------
const r6 = (v) => { const x = Math.round(v * 1e6) / 1e6; return x === 0 ? 0 : x; };
export function box(x0, x1, y0, y1, z0, z1) {
  return {
    points: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    faces: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7],
  };
}
export function merge(...ms) {
  const points = []; const faces = [];
  for (const m of ms) { const o = points.length; points.push(...m.points); faces.push(...m.faces.map((i) => i + o)); }
  return { points, faces };
}
export const translate = (m, dx, dy, dz) => ({ points: m.points.map(([x, y, z]) => [x + dx, y + dy, z + dz]), faces: m.faces });
// Vertical cylinder from z0 up to z1, centre (cx, cy), n segments, capped.
export function cylinderZ(cx, cy, z0, z1, r, n) {
  const points = []; const faces = [];
  for (let k = 0; k < n; k++) { const a = (2 * Math.PI * k) / n; points.push([cx + r * Math.cos(a), cy + r * Math.sin(a), z0]); }
  for (let k = 0; k < n; k++) { const a = (2 * Math.PI * k) / n; points.push([cx + r * Math.cos(a), cy + r * Math.sin(a), z1]); }
  const b = points.length; points.push([cx, cy, z0]); const t = points.length; points.push([cx, cy, z1]);
  for (let k = 0; k < n; k++) {
    const k1 = (k + 1) % n;
    faces.push(k, k1, n + k1, k, n + k1, n + k);
    faces.push(b, k1, k); faces.push(t, n + k, n + k1);
  }
  return { points, faces };
}
// Hollow torus segment about the Z axis through the origin: centre line radius R in the XY plane
// from angle 0 to a, tube radii ro > ri.
export function hollowBend(R, ro, ri, a, nSweep, nRing) {
  const points = []; const faces = [];
  const ring = (rr) => { const base = points.length;
    for (let j = 0; j <= nSweep; j++) { const t = (a * j) / nSweep;
      for (let k = 0; k < nRing; k++) { const p = (2 * Math.PI * k) / nRing; const rho = R + rr * Math.cos(p);
        points.push([rho * Math.cos(t), rho * Math.sin(t), rr * Math.sin(p)]); } }
    return base; };
  const O = ring(ro); const I = ring(ri);
  const id = (b, j, k) => b + j * nRing + (k % nRing);
  for (let j = 0; j < nSweep; j++) for (let k = 0; k < nRing; k++) {
    faces.push(id(O, j, k), id(O, j + 1, k), id(O, j + 1, k + 1), id(O, j, k), id(O, j + 1, k + 1), id(O, j, k + 1));
    faces.push(id(I, j, k), id(I, j + 1, k + 1), id(I, j + 1, k), id(I, j, k), id(I, j, k + 1), id(I, j + 1, k + 1));
  }
  for (let k = 0; k < nRing; k++) {
    faces.push(id(O, 0, k), id(O, 0, k + 1), id(I, 0, k + 1), id(O, 0, k), id(I, 0, k + 1), id(I, 0, k));
    faces.push(id(O, nSweep, k), id(I, nSweep, k + 1), id(O, nSweep, k + 1), id(O, nSweep, k), id(I, nSweep, k), id(I, nSweep, k + 1));
  }
  return { points, faces };
}
export function usdMesh(m) { return { faceVertexIndices: m.faces, points: m.points.map((p) => p.map(r6)) }; }
// Signed volume and bounding box of a stored usd mesh: a check that the bake matches the parameters.
export function stats(mesh) {
  const P = mesh.points; const F = mesh.faceVertexIndices; let v = 0;
  for (let i = 0; i < F.length; i += 3) { const [a, b, c] = [P[F[i]], P[F[i + 1]], P[F[i + 2]]];
    v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6; }
  const lo = [0, 1, 2].map((i) => Math.min(...P.map((p) => p[i]))); const hi = [0, 1, 2].map((i) => Math.max(...P.map((p) => p[i])));
  return { vertices: P.length, triangles: F.length / 3, volume: v, bbox: [lo, hi] };
}
