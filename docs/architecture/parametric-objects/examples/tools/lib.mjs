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
const UNITS = new Map(Object.entries({
  m: [1n, 1n, { m: 1 }], mm: [1n, 1000n, { m: 1 }], cm: [1n, 100n, { m: 1 }],
  in: [254n, 10000n, { m: 1 }], ft: [3048n, 10000n, { m: 1 }],
  m2: [1n, 1n, { m: 2 }], m3: [1n, 1n, { m: 3 }], l: [1n, 1000n, { m: 3 }],
  kg: [1n, 1n, { kg: 1 }], s: [1n, 1n, { s: 1 }], Pa: [1n, 1n, { kg: 1, m: -1, s: -2 }],
  W: [1n, 1n, { kg: 1, m: 2, s: -3 }], rad: [1n, 1n, { rad: 1 }], deg: [null, null, { rad: 1 }],
}));
// The fixed double used for degree literals: the binary64 nearest to pi/180.
const DEG = 0.017453292519943295;

// An exact decimal string: optional minus, digits, optional fraction. No exponent, no plus sign.
const DECIMAL = /^-?[0-9]+(\.[0-9]+)?$/;
function decimalToDouble(q, num = 1n, den = 1n) {
  if (typeof q !== 'string' || !DECIMAL.test(q)) throw new Error(`not an exact decimal string: ${JSON.stringify(q)}`);
  const neg = q.startsWith('-');
  const [ip, fp = ''] = q.replace('-', '').split('.');
  const n = BigInt(ip + fp) * num; const d = 10n ** BigInt(fp.length) * den;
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
  const u = UNITS.get(lit.u);
  if (!u) throw new Error('unknown unit ' + lit.u);
  if (lit.u === 'deg') return { value: norm(decimalToDouble(lit.q) * DEG), dim: u[2] };
  return { value: norm(decimalToDouble(lit.q, u[0], u[1])), dim: u[2] };
}
const norm = (v) => (v === 0 ? 0 : v);
// A member of a user-keyed object, never one inherited from Object.prototype.
export const own = (o, k) => (o !== null && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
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
// Every AST op name the sketch defines (operators, leaves, builtins); any other name is a load error.
const KNOWN_OPS = new Set(['lit', 'ref', 'list', 'neg', 'get', 'lambda', '!', ...Object.keys(PRIO).filter((o) => o !== '=>'),
  'if', 'switch', 'min', 'max', 'abs', 'floor', 'ceil', 'round', 'roundTo', 'sqrt', 'pow', 'div', 'mod', 'sin', 'cos', 'tan', 'atan2',
  'approx', 'concat', 'format', 'len', 'at', 'range', 'map', 'sum', 'flatten', 'isBound', 'isSet', 'lookup',
  'length', 'pointAt', 'tangentAt', 'frameAt', 'offsetPath']);
const known = (name) => { if (!KNOWN_OPS.has(name)) throw new Error('unknown function ' + name); return name; };
// Names callable in expression text: the builtins. Operators and the AST-only nodes are not.
const BUILTINS = new Set([...KNOWN_OPS].filter((o) => /^[a-z]/i.test(o) && !['lit', 'ref', 'list', 'neg', 'get', 'lambda'].includes(o)));
const builtin = (name) => { if (!BUILTINS.has(name)) throw new Error('not a builtin: ' + name); return name; };
// Arity [min, max] of every operator and of the builtins whose signature the sketch gives; the
// rest (signature pending) are not checked.
const ARITY = {};
for (const [range, names] of [
  [[1, 1], ['neg', '!', 'abs', 'floor', 'ceil', 'round', 'sqrt', 'sin', 'cos', 'tan', 'isSet', 'isBound']],
  [[2, 2], ['roundTo', 'pow', 'div', 'mod', 'atan2', 'format', 'get', 'lambda', ...Object.keys(PRIO).filter((o) => o !== '=>')]],
  [[3, 3], ['if', 'approx']],
  [[4, 4], ['lookup']],
  [[2, Infinity], ['min', 'max', 'concat']],
]) for (const name of names) ARITY[name] = range;
const CMP = { '<': (x, y) => x < y, '<=': (x, y) => x <= y, '>': (x, y) => x > y, '>=': (x, y) => x >= y };
const ORDERING = new Set(Object.keys(CMP));
const isLitOf = (n, test) => n && n.op === 'lit' && n.args.length === 1 && test(n.args[0]);
const isName = (n) => n && n.op === 'ref' && n.args.length === 1;
// Builtins whose arguments must be literals or names: [test over the arguments, error].
const ARG_RULES = {
  pow: [(a) => isLitOf(a[1], (v) => Number.isSafeInteger(v) && v >= 0), 'pow takes a non-negative integer literal exponent'],
  lookup: [(a) => isName(a[0]) && a[1].op === 'list' && isLitOf(a[2], (v) => typeof v === 'string')
    && isLitOf(a[3], (v) => ['exact', 'nearest', 'range'].includes(v)), 'lookup takes a table name, a list, a column literal and a mode literal'],
  format: [(a) => isLitOf(a[1], (v) => typeof v === 'string' && /^0+(\.0+)?$/.test(v)), 'format takes a pattern literal'],
  isSet: [(a) => isName(a[0]), 'isSet takes a name'],
  isBound: [(a) => isName(a[0]), 'isBound takes a name'],
  get: [(a) => typeof a[1] === 'string', 'get takes a value and a field name'],
};
// Load-time call rules: arity, literal-only arguments, no ordering of enum members. Checked on
// every node, so untaken branches too.
function checkCall(n) {
  const [lo, hi] = ARITY[n.op] || [0, Infinity];
  if (n.args.length < lo || n.args.length > hi) throw new Error(`${n.op} takes ${lo === hi ? lo : `${lo} or more`} arguments, got ${n.args.length}`);
  const a = n.args;
  const rule = ARG_RULES[n.op];
  if (rule && !rule[0](a)) throw new Error(rule[1]);
  if (ORDERING.has(n.op) && a.some((x) => isLitOf(x, (v) => v !== null && typeof v === 'object' && 'enum' in v))) throw new Error('enum members are unordered');
  return n;
}
// A name, field or lambda variable is an identifier. Unit names are not reserved; true and false are.
const identifier = (t, what) => {
  if (!/^[A-Za-z_]\w*$/.test(t || '') || t === 'true' || t === 'false') throw new Error(`expected ${what}, got ${t}`);
  return t;
};
// Writers normalise strings to NFC; a lone surrogate is an error.
const nfc = (s) => { if (!s.isWellFormed()) throw new Error('lone surrogate in a string'); return s.normalize('NFC'); };
// Every string at any depth of a JSON value in NFC; object keys are left as written.
const nfcDeep = (x) => {
  if (typeof x === 'string') return nfc(x);
  if (Array.isArray(x)) return x.map(nfcDeep);
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, nfcDeep(v)]));
  return x;
};
// One token after optional whitespace (space, tab, LF, CR); any other character is an error.
const TOKEN = /[ \t\n\r]*(?:("(?:[^"\\]|\\.)*"|[0-9]+(?:\.[0-9]+)?|[A-Za-z_]\w*|=>|&&|\|\||[!=<>]=|[-+*\/<>!()[\],.])|$)/y;
function tokenize(text) {
  const out = [];
  for (TOKEN.lastIndex = 0; TOKEN.lastIndex < text.length;) {
    const at = TOKEN.lastIndex; const m = TOKEN.exec(text);
    if (!m) throw new Error('unexpected character ' + JSON.stringify(text.slice(at).replace(/^[ \t\n\r]*/, '')[0]));
    if (m[1] === undefined) break;
    out.push(m[1]);
  }
  return out;
}
class Parser {
  constructor(text, enums) {
    this.t = tokenize(text.slice(1));
    this.i = 0; this.enums = enums;
  }
  enumOf(n) { return isName(n) && Object.hasOwn(this.enums, n.args[0]) ? this.enums[n.args[0]] : undefined; }
  peek() { return this.t[this.i]; }
  pop() { if (this.i >= this.t.length) throw new Error('unexpected end'); return this.t[this.i++]; }
  expect(x) { const g = this.pop(); if (g !== x) throw new Error(`expected ${x}, got ${g}`); }
  items(end) { const a = []; if (this.peek() !== end) { for (;;) { a.push(this.expr()); if (this.peek() !== ',') break; this.pop(); } } this.expect(end); return a; }
  number(t, sign) {
    // A numeric literal, with an optional unit; unary minus folds into it. Without a unit, the
    // lexeme decides: a decimal point gives a dimensionless quantity, none an integer.
    if (/^0[0-9]/.test(t)) throw new Error('leading zero in numeral ' + t);
    const q = (sign < 0 ? '-' : '') + t;
    // A unit name directly after a numeral is a unit; anywhere else it is a name.
    if (UNITS.has(this.peek())) return litQuantity({ q, u: this.pop() });
    if (t.includes('.')) return ast('lit', norm(decimalToDouble(q)), {});
    const v = Number(q);
    if (!Number.isSafeInteger(v)) throw new Error('integer literal out of range: ' + q);
    return ast('lit', norm(v));
  }
  expr(min = 1) {
    let n; const t = this.pop(); let paren = false;
    // Unary minus whose next token is a numeral folds into it, whitespace or not.
    if (t === '-' && /^[0-9]/.test(this.peek() || '')) n = this.number(this.pop(), -1);
    else if (t === '-' || t === '!') n = ast(t === '-' ? 'neg' : '!', this.expr(8));
    else if (t === '(') { n = this.expr(); this.expect(')'); paren = true; }
    else if (t === '[') n = ast('list', ...this.items(']'));
    else if (t.startsWith('"')) n = ast('lit', nfc(JSON.parse(t)));
    else if (t === 'true' || t === 'false') n = ast('lit', t === 'true');
    else if (/^[0-9]/.test(t)) n = this.number(t, 1);
    else if (this.peek() === '(') { this.pop(); n = ast(builtin(t), ...this.items(')')); }
    else n = ast('ref', identifier(t, 'a name'));
    // A field after a name extends the ref path; after any other expression, a parenthesised one
    // included, it is get(value, "field").
    while (this.peek() === '.') {
      this.pop(); const f = identifier(this.pop(), 'a field');
      if (!paren && this.enumOf(n)) {
        if (!memberIds(this.enumOf(n)).includes(f)) throw new Error('enum member ' + f);
        n = ast('lit', { enum: n.args[0], member: f });
      } else if (!paren && n.op === 'ref') n = ast('ref', ...n.args, f);
      else n = ast('get', n, f);
      paren = false;
    }
    if (this.enumOf(n)) throw new Error('a bare enum name is not a value: ' + n.args[0]);
    for (;;) {
      const p = Object.hasOwn(PRIO, this.peek() ?? '') ? PRIO[this.peek()] : 0; if (p < min) break;
      // `=>` is right-associative and its left side is one variable.
      const op = this.pop();
      if (op === '=>' && !isName(n)) throw new Error('a lambda variable must be a name');
      const rhs = this.expr(op === '=>' ? p : p + 1);
      n = op === '=>' ? ast('lambda', n.args[0], rhs) : ast(op, n, rhs);
    }
    return n;
  }
  parse() { const n = this.expr(); if (this.i !== this.t.length) throw new Error('trailing ' + this.t.slice(this.i)); checkTree(n); return n; }
}

// Lowering by position, after the Member kinds table in the sketch. Each member of a known shape
// is an expression (E), structural (S: kept as written; expression text or an AST node at any
// depth is an error) or literal only (L: kept as written, an AST node is an error). In every
// shape `label` and `description` are literal only and other unlisted members are expressions;
// the sketch has no closed member list to reject against. A plain object is accepted only where
// a shape says so: a frame, a mirror plane, an id map, or an op. Anywhere else in an expression
// position it is an error. User-chosen ids (derived values, checks, datums, ports, switch cases,
// `use` value bindings) are map keys, so they never decide how their value lowers: in an id map
// (`values`, `properties`) a key named `op` does not make the map an op. `ifc.type`,
// `ifc.occurrence` and an op's `ifc` are shapes with no listed members. A JSON array in
// an expression position is a `list` node. A body or switch case is one op or a list; a profile
// and an envelope are one op.
const TEXT = { label: 'L', description: 'L' };
const ENTRY = { type: 'S' }; // a derived value or an interface output
const CHECK = { severity: 'S', message: 'L' };
// A frame (`at`, port `frame`, frame datum) or a mirror plane: an object of that shape, or an expression.
const objectOr = (shape) => ({ object: shape });
const FRAME = objectOr({ origin: 'E', axis: 'E', refDirection: 'E', rotate: objectOr({ axis: 'E', angle: 'E' }) });
const MIRROR_PLANE = objectOr({ x: 'E', y: 'E', z: 'E' });
const DATUM = { plane: 'S', offset: 'S', midpoint: 'S', mirror: 'S', about: 'S', in: 'S', frame: FRAME };
const PORT = { frame: FRAME, domain: 'S', flow: 'S', system: 'S', code: 'S', connectionTypes: 'S' };
const OP = { id: 'S', op: 'S', class: 'S', style: 'S', emit: 'S', of: 'S', kind: 'S', shared: 'S', slot: 'S', ref: 'S',
  index: 'S', closed: 'S', keyKind: 'S', part: 'S', identifier: 'S', targetView: 'S', max: 'L',
  at: FRAME, plane: MIRROR_PLANE, values: 'ids', properties: 'ids', ifc: {},
  body: 'op', cases: 'opMap', ops: 'ops', representations: 'reps' };
OP.profile = OP;
const REPRESENTATION = { identifier: 'S', targetView: 'S', ops: 'ops' };
const mapOf = (kind) => ({ map: kind });
const ROOT = {
  representations: 'reps', derived: mapOf(ENTRY), checks: mapOf(CHECK), datums: mapOf(DATUM), properties: 'ids',
  ifc: { type: {}, occurrence: {} },
  interface: { envelopes: mapOf(OP), voids: 'opMap', anchors: mapOf({}), ports: mapOf(PORT), outputs: mapOf(ENTRY) },
};
const INPUT_STRUCTURAL = ['type', 'optional', 'scope', 'schedulable', 'uri', 'portCode', 'displayUnit'];
const INPUT_LITERAL = ['default', 'range', 'step', 'label', 'description'];
const TABLE_STRUCTURAL = ['catalog', 'package', 'digest', 'mustMatchRow', 'keys', 'columns'];
const isAstNode = (x) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).sort().join() === 'args,op';
const isTypedLiteral = (x) => x && typeof x === 'object' && !Array.isArray(x)
  && (Object.keys(x).sort().join() === 'q,u' || Object.keys(x).sort().join() === 'enum,member');
const isPlainObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isMap = (x) => isPlainObject(x) && !isAstNode(x) && !isTypedLiteral(x);
const isExpressionText = (x) => typeof x === 'string' && x.startsWith('=');

// Shape rules for canonical AST nodes that the tools rely on: a ref names an input, derived
// value or context by strings only; a lit holds one value and, for quantities, a dimension.
// A quantity lit holds a finite double (rule 1); a numeric lit without a dimension is a safe
// integer (rule 3).
function checkAst(n) {
  known(n.op);
  if (n.op === 'ref' && !(n.args.length > 0 && n.args.every((a) => typeof a === 'string'))) throw new Error('malformed ref ' + JSON.stringify(n));
  if (n.op === 'lit' && !(n.args.length === 1 ? typeof n.args[0] !== 'number' || Number.isSafeInteger(n.args[0])
    : n.args.length === 2 && Number.isFinite(n.args[0]) && isPlainObject(n.args[1]))) throw new Error('malformed lit ' + JSON.stringify(n));
  checkCall(n);
}
// The same checks on every node of a parsed tree; lit arguments and name strings are not nodes.
const checkTree = (n) => { checkAst(n); if (n.op !== 'lit') for (const a of n.args) if (typeof a !== 'string') checkTree(a); };
// A literal-only value holds no AST node at any depth. A string there is a string, even one
// beginning with `=`: that marks expression text only in fields that accept expressions.
// Both checks return the value with its strings in NFC.
function checkLiteral(x, where) {
  if (isAstNode(x)) throw new Error(`expression in a literal-only field: ${where}`);
  if (x && typeof x === 'object') for (const v of Object.values(x)) checkLiteral(v, where);
  return nfcDeep(x);
}
// A structural value holds no expression text and no AST node at any depth.
function checkStructural(x, where) {
  if (isExpressionText(x) || isAstNode(x)) throw new Error(`expression in a structural member: ${where}`);
  if (x && typeof x === 'object') for (const v of Object.values(x)) checkStructural(v, where);
  return nfcDeep(x);
}
export function lower(doc) {
  const enums = doc.enums || {};
  let count = 0;
  // A JSON number is an integer literal when it is a safe integer, otherwise a dimensionless quantity.
  const scalar = (v) => {
    if (isExpressionText(v)) { count++; return new Parser(v, enums).parse(); }
    if (isTypedLiteral(v)) return 'q' in v ? litQuantity(v) : ast('lit', v);
    if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('a JSON number that is not a finite binary64');
    if (typeof v === 'number') return Number.isSafeInteger(v) ? ast('lit', norm(v)) : ast('lit', norm(v), {});
    return ast('lit', typeof v === 'string' ? nfc(v) : v);
  };
  // An expression position. Canonical input keeps its AST nodes, except a quantity literal still
  // in {q, u} form, which is lowered. A bare string argument of an AST node is a name, never a literal.
  const expr = (x, where) => {
    if (x === null) return x;
    if (isAstNode(x)) {
      checkAst(x);
      if (x.op === 'lit') return x.args.length === 1 && isTypedLiteral(x.args[0]) && 'q' in x.args[0] ? litQuantity(x.args[0]) : nfcDeep(x);
      return { op: x.op, args: x.args.map((a) => (typeof a === 'string' ? a : expr(a, where))) };
    }
    if (Array.isArray(x)) return ast('list', ...x.map((v) => expr(v, where)));
    if (isMap(x)) throw new Error(`an object in an expression position: ${where}`);
    return scalar(x);
  };
  const shaped = (x, shape, where) => {
    if (!isPlainObject(x)) throw new Error(`expected an object at ${where}`);
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, at(v, Object.hasOwn(shape, k) ? shape[k] : Object.hasOwn(TEXT, k) ? TEXT[k] : 'E', `${where}.${k}`)]));
  };
  const at = (x, kind, where) => {
    if (kind === 'L') return checkLiteral(x, where);
    if (kind === 'S') return checkStructural(x, where);
    if (kind === 'E') return expr(x, where);
    if (kind === 'ids') return isMap(x) ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, expr(v, `${where}.${k}`)])) : expr(x, where);
    if (kind.object) return isMap(x) ? shaped(x, kind.object, where) : expr(x, where);
    if (kind === 'op') return Array.isArray(x) ? at(x, 'ops', where) : shaped(x, OP, where);
    if (kind === 'ops' || kind === 'reps') {
      if (!Array.isArray(x)) throw new Error(`expected a list at ${where}`);
      return x.map((v, i) => shaped(v, kind === 'ops' ? OP : REPRESENTATION, `${where}[${i}]`));
    }
    if (kind === 'opMap') return at(x, mapOf('op'), where);
    if (kind.map) {
      if (!isPlainObject(x)) throw new Error(`expected an object at ${where}`);
      return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, at(v, kind.map, `${where}.${k}`)]));
    }
    return shaped(x, kind, where);
  };
  const out = {};
  for (const [k, v] of Object.entries(doc)) {
    if (Object.hasOwn(ROOT, k)) out[k] = at(v, ROOT[k], k);
    else if (k === 'inputs') {
      out[k] = Object.fromEntries(Object.entries(v).map(([id, inp]) => {
        const copy = nfcDeep(inp);
        for (const f of INPUT_STRUCTURAL) if (Object.hasOwn(inp, f)) copy[f] = checkStructural(inp[f], `inputs.${id}.${f}`);
        for (const f of INPUT_LITERAL) if (Object.hasOwn(inp, f)) copy[f] = checkLiteral(inp[f], `inputs.${id}.${f}`);
        if (inp.ui) copy.ui = Object.fromEntries(Object.entries(inp.ui).map(([uk, uv]) => [uk,
          ['enabled', 'visible'].includes(uk) ? expr(uv, `inputs.${id}.ui.${uk}`) : checkLiteral(uv, `inputs.${id}.ui.${uk}`)]));
        return [id, copy];
      }));
    } else if (k === 'tables') {
      for (const [name, t] of Object.entries(v)) {
        for (const f of TABLE_STRUCTURAL) if (Object.hasOwn(t, f)) checkStructural(t[f], `tables.${name}.${f}`);
        for (const [rid, row] of Object.entries(t.rows || {})) checkLiteral(row, `tables.${name}.rows.${rid}`);
      }
      out[k] = nfcDeep(v);
    } else if (k === 'context') out[k] = checkStructural(v, k);
    else out[k] = nfcDeep(v);
  }
  for (const [id, c] of Object.entries(out.checks || {})) if (!['error', 'warning'].includes(c.severity)) throw new Error(`check ${id}: severity must be error or warning`);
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
    const v = own(given, id);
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
// {package, digest}; inline tables are read from the definition. context maps a declared context
// name to its bound fields in SI ({host: {thickness: 0.3}}); an unbound name is absent or null.
// An error the sketch's error model names. run() turns it into a failed check; anything else (a
// load error, a builtin or mode this evaluator lacks, a bug in it) propagates.
export class EvaluationError extends Error {}
const fail = (message) => { throw new EvaluationError(message); };
const finite = (v) => { if (typeof v === 'number') { if (!Number.isFinite(v)) fail('non-finite result'); return norm(v); } return v; };
// Round half to even; a double of magnitude 2^52 or more is already an integer.
const roundHalfEven = (x) => { const f = Math.floor(x); const d = x - f; return d > 0.5 || (d === 0.5 && f % 2 !== 0) ? f + 1 : f; };
const DECLARED_DIM = { length: { m: 1 }, angle: { rad: 1 }, integer: {} };
export function evaluator(doc, given, packages = {}, context = {}) {
  const values = {};
  for (const [id, inp] of Object.entries(doc.inputs)) {
    if (inp.type === 'material') continue;
    const v = own(given, id);
    values[id] = v !== undefined && v !== null ? v : (inp.default !== undefined ? si(inp.default) : null);
  }
  const derived = {}; const datums = {};
  const has = Object.hasOwn;
  const get = (name) => {
    if (has(values, name)) { if (values[name] === null) fail('unset input ' + name); return values[name]; }
    if (has(derived, name)) return derived[name];
    if (has(doc.derived || {}, name)) { derived[name] = ev(doc.derived[name].expr); return derived[name]; }
    if (has(doc.datums || {}, name)) { if (!has(datums, name)) datums[name] = datum(doc.datums[name], name); return datums[name]; }
    if (has(doc.context || {}, name)) return field([name]);
    throw new Error('unbound name ' + name);
  };
  // In an expression a datum is its signed offset. Only `plane` + `at` and `offset` + `by` in the object frame.
  const datum = (d, name) => {
    if (d.plane && d.at !== undefined && d.in === undefined) return ev(d.at);
    if (d.offset !== undefined && d.by !== undefined) return finite(get(d.offset) + ev(d.by));
    throw new Error('evaluator does not implement datum ' + name);
  };
  // A field path reads a bound context: host.thickness; a bare name reads the whole binding.
  // A context bound to null is unbound.
  const field = ([name, ...path]) => {
    if (!has(doc.context || {}, name)) throw new Error(`${name} is not a declared context`);
    if (own(context, name) == null) fail('unbound context ' + name);
    return path.reduce((v, f) => { if (v === null || typeof v !== 'object' || !has(v, f)) fail(`no field ${f} in ${name}`); return v[f]; }, context[name]);
  };
  // The declared type of an input or derived value named by a one-name ref.
  const declared = (n) => (n.args.length === 1 ? (own(doc.inputs, n.args[0]) || own(doc.derived, n.args[0]))?.type : undefined);
  // The static dimension where this tool can tell from literals and declared types; null otherwise.
  const dim = (n) => {
    const a = n.args;
    const combine = (sign) => { const x = dim(a[0]); const y = dim(a[1]); if (!x || !y) return null;
      const r = { ...x }; for (const [k, e] of Object.entries(y)) { r[k] = (r[k] || 0) + sign * e; if (!r[k]) delete r[k]; } return r; };
    if (n.op === 'lit') return a.length === 2 ? a[1] : typeof a[0] === 'number' ? {} : null;
    if (n.op === 'ref') return own(DECLARED_DIM, declared(n)) || null;
    if (n.op === '*') return combine(1);
    if (n.op === '/') return combine(-1);
    if (n.op === 'div' || n.op === 'mod') return {};
    if (n.op === 'if') return dim(a[1]);
    return ['+', '-', 'neg', 'min', 'max', 'abs', 'floor', 'ceil', 'round'].includes(n.op) ? dim(a[0]) : null;
  };
  // Statically an integer (Typing): an integer literal, an integer-typed input or derived value,
  // div, mod; + - * unary minus, min, max and abs of integers; an if whose branches are both
  // integers; floor, ceil and round of a dimensionless value. Their results are range-checked.
  const isInt = (n) => {
    const a = n.args;
    if (n.op === 'lit') return a.length === 1 && typeof a[0] === 'number';
    if (n.op === 'ref') return declared(n) === 'integer';
    if (n.op === 'div' || n.op === 'mod') return true;
    if (n.op === 'if') return isInt(a[1]) && isInt(a[2]);
    if (['floor', 'ceil', 'round'].includes(n.op)) { const d = dim(a[0]); return !!d && !Object.keys(d).length; }
    return ['+', '-', '*', 'neg', 'min', 'max', 'abs'].includes(n.op) && a.every(isInt);
  };
  const int = (n, v) => { if (isInt(n) && !Number.isSafeInteger(v)) fail('integer overflow'); return finite(v); };
  // Ordering takes numbers only: enum members, strings and booleans are unordered.
  const order = (f, x, y) => { if (typeof x !== 'number' || typeof y !== 'number') throw new Error('ordering takes numbers'); return f(x, y); };
  const ev = (n) => {
    checkAst(n);
    const a = n.args;
    switch (n.op) {
      case 'lit': return typeof a[0] === 'object' && a[0] !== null && 'enum' in a[0] ? a[0].member : a[0];
      case 'ref': return a.length === 1 ? get(a[0]) : field(a);
      case '+': return int(n, ev(a[0]) + ev(a[1]));
      case '-': return int(n, ev(a[0]) - ev(a[1]));
      case '*': return int(n, ev(a[0]) * ev(a[1]));
      case '/': { const d = ev(a[1]); if (d === 0) fail('division by zero'); return finite(ev(a[0]) / d); }
      case 'neg': return int(n, -ev(a[0]));
      case '<': case '<=': case '>': case '>=': return order(CMP[n.op], ev(a[0]), ev(a[1]));
      case '==': return ev(a[0]) === ev(a[1]);
      case '!=': return ev(a[0]) !== ev(a[1]);
      case '&&': return ev(a[0]) && ev(a[1]);
      case '||': return ev(a[0]) || ev(a[1]);
      case '!': return !ev(a[0]);
      case 'if': return int(n, ev(a[0]) ? ev(a[1]) : ev(a[2]));
      case 'max': case 'min': {
        if (a.length < 2) throw new Error(`${n.op} takes at least two arguments`);
        return int(n, Math[n.op](...a.map(ev)));
      }
      case 'abs': return int(n, Math.abs(ev(a[0])));
      case 'floor': return int(n, Math.floor(ev(a[0])));
      case 'ceil': return int(n, Math.ceil(ev(a[0])));
      case 'round': return int(n, roundHalfEven(ev(a[0])));
      case 'sin': return finite(Math.sin(ev(a[0])));
      case 'cos': return finite(Math.cos(ev(a[0])));
      case 'tan': return finite(Math.tan(ev(a[0])));
      case 'isSet': {
        const name = a[0].op === 'ref' ? a[0].args[0] : null;
        if (!name || !has(values, name)) throw new Error('isSet takes an input name');
        return values[name] !== null;
      }
      case 'isBound': {
        const name = isName(a[0]) ? a[0].args[0] : null;
        if (!name || !has(doc.context || {}, name)) throw new Error('isBound takes a context name');
        return own(context, name) != null;
      }
      case 'list': return a.map(ev);
      case 'lookup': return lookup(a);
      default: throw new Error('evaluator does not implement ' + n.op);
    }
  };
  const lookup = ([tableRef, keysNode, colNode, modeNode]) => {
    const name = tableRef.args[0]; const decl = own(doc.tables, name);
    if (!decl) throw new Error('no table ' + name);
    const t = decl.package ? own(packages, name) : decl;
    if (!t) throw new Error(`lookup package for table ${name} is not resolved`);
    const col = colNode.args[0]; const mode = modeNode.args[0];
    if (mode !== 'exact') throw new Error('only exact lookup here');
    for (const c of [col, ...t.keys]) if (own(t.columns, c)?.role !== 'lookup') throw new Error(`lookup reads column ${c} whose role is not lookup`);
    const keys = ev(keysNode);
    for (const row of Object.values(t.rows)) if (t.keys.every((k, i) => si(own(row, k)) === keys[i])) return si(own(row, col));
    fail('exact lookup miss');
  };
  const checks = {}; const errors = {};
  // Derived values are evaluated on demand: one that nothing reads cannot fail the run. An error in
  // a check's expression fails that check with severity error; the other checks are still evaluated.
  const run = () => {
    let geometry = true;
    for (const [id, c] of Object.entries(doc.checks || {})) {
      let severity = c.severity;
      try { checks[id] = ev(c.expr) ? 'pass' : 'fail'; } catch (e) {
        if (!(e instanceof EvaluationError)) throw e;
        checks[id] = 'fail'; errors[id] = e.message; severity = 'error';
      }
      if (checks[id] === 'fail' && severity === 'error') geometry = false;
    }
    return { values, derived, checks, errors, geometry, read: get };
  };
  return { ev, run };
}
// A flex case's context in SI: each binding's fields through si().
const flexContext = (ctx = {}) => Object.fromEntries(Object.entries(ctx).map(([k, b]) => [k,
  b && typeof b === 'object' && !Array.isArray(b) ? Object.fromEntries(Object.entries(b).map(([f, v]) => [f, si(v)])) : b]));
// Flex cases compared bit-exact: an expected quantity is a decimal that round-trips the evaluated double.
// "geometry": "none" holds exactly when an error check fails.
export function runFlex(doc, packages = {}) {
  const results = [];
  (doc.flex || []).forEach((c, i) => {
    const given = Object.fromEntries(Object.entries(c.values).map(([k, v]) => [k, si(v)]));
    const r = evaluator(doc, given, packages, flexContext(c.context)).run();
    const problems = [];
    for (const [id, want] of Object.entries(c.expect.derived || {})) {
      const w = si(want); let got;
      try { got = r.read(id); } catch (e) { problems.push(`${id}: ${e.message}`); continue; }
      if (!Object.is(w, got)) problems.push(`${id}: expected ${w}, computed ${got}`);
    }
    for (const [id, want] of Object.entries(c.expect.checks || {})) if (own(r.checks, id) !== want) problems.push(`check ${id}: expected ${want}, computed ${own(r.checks, id)}`);
    // A check that failed through an error fails the case: the expected result was not computed.
    for (const [id, message] of Object.entries(r.errors)) problems.push(`check ${id}: ${message}`);
    if ((c.expect.geometry === 'none') === r.geometry) problems.push(r.geometry ? 'expected no geometry' : 'an error check failed, but geometry is expected');
    results.push({ index: i + 1, problems, derived: r.derived, checks: r.checks });
  });
  return results;
}
// Evaluated port record: optional fields (system, code, connectionTypes, nominalSize) are written
// only when the definition declares them.
export function evalPort(p, ev) {
  const r = { frame: { origin: ev(p.frame.origin), axis: ev(p.frame.axis), refDirection: ev(p.frame.refDirection) },
    domain: p.domain, flow: p.flow };
  for (const k of ['system', 'code', 'connectionTypes']) if (p[k] !== undefined) r[k] = p[k];
  if (p.nominalSize !== undefined) r.nominalSize = ev(p.nominalSize);
  r.size = ev(p.size);
  return r;
}
export const evalPorts = (doc, ev) => Object.fromEntries(Object.entries(doc.interface?.ports || {}).map(([id, p]) => [id, evalPort(p, ev)]));
// An envelope box as a stored mesh.
export function envelopeMesh(e, ev) {
  const [x0, x1] = ev(e.x); const [y0, y1] = ev(e.y); const [z0, z1] = ev(e.z);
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
