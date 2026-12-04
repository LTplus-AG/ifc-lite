/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Expression text to canonical AST, lowering by position, and the load rules on a lowered document.
import { jcs, own } from './canon.mjs';
import { UNITS, VALUE_TYPES, decimalToDouble, norm, quantity, rangeStepError, si } from './units.mjs';

const PRIO = {}; ['=>', '||', '&&', '== !=', '< > <= >=', '+ -', '* /'].forEach((ops, i) => ops.split(' ').forEach((o) => { PRIO[o] = i + 1; }));
const ast = (op, ...args) => ({ op, args });
const litQuantity = (lit) => { const { value, dim } = quantity(lit); return ast('lit', value, dim); };
const memberIds = (members) => members.map((m) => (typeof m === 'string' ? m : m.id));
// Name -> release for a list of names: one block of rows of a Release column.
const rows = (release, names) => Object.fromEntries(names.map((n) => [n, release]));
// Every AST op name the sketch defines (operators, leaves, builtins), with the release that first
// allows it (the Builtins table); any other name is a load error.
const BUILTIN_SINCE = {
  ...rows('1.0', ['lit', 'ref', 'list', 'neg', '!', ...Object.keys(PRIO).filter((o) => o !== '=>'),
    'if', 'min', 'max', 'abs', 'floor', 'ceil', 'round', 'roundTo', 'sqrt', 'pow', 'div', 'mod', 'sin', 'cos', 'tan', 'atan2',
    'approx', 'concat', 'format', 'isSet', 'lookup']),
  ...rows('1.1', ['isBound', 'switch', 'len', 'at', 'sum', 'flatten']),
  ...rows('1.2', ['get', 'lambda', 'range', 'map', 'length', 'pointAt', 'tangentAt', 'frameAt', 'offsetPath']),
};
const KNOWN_OPS = new Set(Object.keys(BUILTIN_SINCE));
const known = (name) => { if (!KNOWN_OPS.has(name)) throw new Error('unknown function ' + name); return name; };
// Names callable in expression text: the builtins. Operators and the AST-only nodes are not.
const BUILTINS = new Set([...KNOWN_OPS].filter((o) => /^[a-z]/i.test(o) && !['lit', 'ref', 'list', 'neg', 'get', 'lambda'].includes(o)));
const builtin = (name) => { if (!BUILTINS.has(name)) throw new Error('not a builtin: ' + name); return name; };
// Arity [min, max] of every operator and of the builtins whose signature the sketch gives; the
// rest (signature pending, all of a later release than 1.0) are not checked.
const ARITY = {};
for (const [range, names] of [
  [[1, 1], ['neg', '!', 'abs', 'floor', 'ceil', 'round', 'sqrt', 'sin', 'cos', 'tan', 'isSet', 'isBound']],
  [[2, 2], ['roundTo', 'pow', 'div', 'mod', 'atan2', 'format', 'get', 'lambda', ...Object.keys(PRIO).filter((o) => o !== '=>')]],
  [[3, 3], ['if', 'approx']],
  [[4, 4], ['lookup']],
  [[2, Infinity], ['min', 'max', 'concat']],
]) for (const name of names) ARITY[name] = range;
export const CMP = { '<': (x, y) => x < y, '<=': (x, y) => x <= y, '>': (x, y) => x > y, '>=': (x, y) => x >= y };
const ORDERING = new Set(Object.keys(CMP));
const isLitOf = (n, test) => n && n.op === 'lit' && n.args.length === 1 && test(n.args[0]);
export const isName = (n) => n && n.op === 'ref' && n.args.length === 1;
// Resource limit placeholders the lowering enforces: the pow exponent and the JSON nesting depth of a document.
const POW_MAX = 16;
const DOCUMENT_DEPTH = 600;
// Builtins whose arguments must be literals or names: [test over the arguments, error].
const ARG_RULES = {
  pow: [(a) => isLitOf(a[1], (v) => Number.isSafeInteger(v) && v >= 0 && v <= POW_MAX), `pow takes an integer literal exponent from 0 to ${POW_MAX}`],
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
    this.i = 0; this.enums = enums; this.bound = [];
  }
  // A lambda variable shadows an enum name in the lambda's body.
  enumOf(n) { return isName(n) && !this.bound.includes(n.args[0]) && Object.hasOwn(this.enums, n.args[0]) ? this.enums[n.args[0]] : undefined; }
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
    if (this.enumOf(n) && this.peek() !== '=>') throw new Error('a bare enum name is not a value: ' + n.args[0]);
    for (;;) {
      const p = Object.hasOwn(PRIO, this.peek() ?? '') ? PRIO[this.peek()] : 0; if (p < min) break;
      // `=>` is right-associative and its left side is one variable.
      const op = this.pop();
      if (op === '=>' && !isName(n)) throw new Error('a lambda variable must be a name');
      if (op === '=>' && paren) throw new Error('a lambda variable is one name, not a parenthesised one');
      if (op === '=>') this.bound.push(n.args[0]);
      const rhs = this.expr(op === '=>' ? p : p + 1);
      if (op === '=>') this.bound.pop();
      n = op === '=>' ? ast('lambda', n.args[0], rhs) : ast(op, n, rhs);
    }
    return n;
  }
  parse() { const n = this.expr(); if (this.i !== this.t.length) throw new Error('trailing ' + this.t.slice(this.i)); checkTree(n); return n; }
}

// Lowering by position, after the Member kinds table in the sketch. Each member of a known shape
// is an expression (E), structural (S: kept as written; expression text or an AST node at any
// depth is an error) or literal only (L: kept as written, an AST node is an error). In every
// shape that is not an id map `label` and `description` are literal only, and other unlisted members
// are expressions; the release check and loadChecks below close the member lists. A plain
// object is accepted only where a shape says so: a frame, a mirror plane, an id map, or an op.
// Anywhere else in an expression position it is an error. User-chosen ids (derived values, checks,
// datums, ports, switch cases, `use` value bindings) are map keys, so they never decide how their
// value lowers: in an id map
// (`values`, `properties`) a key named `op` does not make the map an op. `ifc.type`,
// `ifc.occurrence` and an op's `ifc` are shapes with no listed members. A JSON array in
// an expression position is a `list` node. A body or switch case is one op or a list; a profile
// and an envelope are one op.
const TEXT = { label: 'L', description: 'L' };
const TEXT_MEMBERS = Object.keys(TEXT);
const ENTRY = { type: 'S' }; // a derived value or an interface output
const CHECK = { severity: 'S', message: 'L' };
// A frame (`at`, port `frame`, frame datum) or a mirror plane: an object of that shape, or an expression.
const objectOr = (shape) => ({ object: shape });
const FRAME = objectOr({ origin: 'E', axis: 'E', refDirection: 'E', rotate: objectOr({ axis: 'E', angle: 'E' }) });
const MIRROR_PLANE = objectOr({ x: 'E', y: 'E', z: 'E' });
const DATUM = { plane: 'S', offset: 'S', midpoint: 'S', mirror: 'S', about: 'S', in: 'S', frame: FRAME };
const PORT = { frame: FRAME, domain: 'S', flow: 'S', system: 'S' };
const OP = { id: 'S', op: 'S', class: 'S', style: 'S', emit: 'S', of: 'S', kind: 'S', shared: 'S', slot: 'S', ref: 'S',
  index: 'S', closed: 'S', keyKind: 'S', part: 'S', identifier: 'S', targetView: 'S', max: 'L',
  at: FRAME, plane: MIRROR_PLANE, values: 'ids', properties: 'props', ifc: {},
  body: 'op', cases: 'opMap', ops: 'ops', representations: 'reps' };
OP.profile = OP;
const REPRESENTATION = { identifier: 'S', targetView: 'S', ops: 'ops' };
const mapOf = (kind) => ({ map: kind });
const ROOT = {
  representations: 'reps', derived: mapOf(ENTRY), checks: mapOf(CHECK), datums: mapOf(DATUM), properties: 'props',
  ifc: { type: {}, occurrence: {} },
  interface: { envelopes: mapOf(OP), voids: 'opMap', anchors: mapOf({}), ports: mapOf(PORT), outputs: mapOf(ENTRY) },
};
const INPUT_STRUCTURAL = ['type', 'optional', 'scope', 'schedulable', 'uri', 'portCode', 'displayUnit'];
const INPUT_LITERAL = ['default', 'range', 'step', ...TEXT_MEMBERS];
const TABLE_STRUCTURAL = ['catalog', 'package', 'digest', 'mustMatchRow', 'keys', 'columns'];
const TABLE_LITERAL = TEXT_MEMBERS;
const TABLE_MEMBERS = [...TABLE_STRUCTURAL, ...TABLE_LITERAL, 'rows'];
// Document members that are literal-only: test data, rows and free text, where a string beginning
// with `=` is a string. Every other document member with no rule of its own is structural.
const ROOT_LITERAL = ['flex', 'migrations', 'rows', ...TEXT_MEMBERS, 'disclaimer', 'manufacturer', 'classification'];
// Document members that can hold an expression: the expression walks visit these only.
const WALKED = [...Object.keys(ROOT), 'inputs'];
const isAstNode = (x) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).sort().join() === 'args,op';
const isTypedLiteral = (x) => x && typeof x === 'object' && !Array.isArray(x)
  && (Object.keys(x).sort().join() === 'q,u' || Object.keys(x).sort().join() === 'enum,member');
export const isPlainObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
export const isMap = (x) => isPlainObject(x) && !isAstNode(x) && !isTypedLiteral(x);
// A property's expression: the value itself, or the expr of {expr, displayUnit}.
export const propExpr = (p) => (isMap(p) ? p.expr : p);
const isExpressionText = (x) => typeof x === 'string' && x.startsWith('=');

// Shape rules for canonical AST nodes that the tools rely on: a ref names an input, derived
// value or context by strings only; a lit holds one value and, for quantities, a dimension.
// A quantity lit holds a finite double (rule 1); a numeric lit without a dimension is a safe
// integer (rule 3).
export function checkAst(n) {
  known(n.op);
  if (n.op === 'ref' && !(n.args.length > 0 && n.args.every((a) => typeof a === 'string'))) throw new Error('malformed ref ' + JSON.stringify(n));
  // A lit never holds null, and a dimension omits zero exponents (rule 1).
  if (n.op === 'lit' && !(n.args.length === 1 ? n.args[0] !== null && (typeof n.args[0] !== 'number' || Number.isSafeInteger(n.args[0]))
    : n.args.length === 2 && Number.isFinite(n.args[0]) && isPlainObject(n.args[1])
      && Object.values(n.args[1]).every((e) => Number.isInteger(e) && e !== 0))) throw new Error('malformed lit ' + JSON.stringify(n));
  // A lambda is a variable name and a body: a node, a typed literal, a list, a number or a boolean.
  const body = n.args[1];
  if (n.op === 'lambda' && !(n.args.length === 2 && typeof n.args[0] === 'string'
    && (isAstNode(body) || isTypedLiteral(body) || Array.isArray(body) || typeof body === 'number' || typeof body === 'boolean'))) throw new Error('malformed lambda ' + JSON.stringify(n));
  checkCall(n);
}
// The same checks on every node of a parsed tree; lit arguments and name strings are not nodes.
const checkTree = (n) => { checkAst(n); if (n.op !== 'lit') for (const a of n.args) if (typeof a !== 'string') checkTree(a); };
// The path of member or item k of x, in the form the other load errors use.
const under = (x, where, k) => (Array.isArray(x) ? `${where}[${k}]` : `${where}.${k}`);
// A literal-only value holds no AST node at any depth. A string there is a string, even one
// beginning with `=`: that marks expression text only in fields that accept expressions.
// Both checks return the value with its strings in NFC.
function checkLiteral(x, where) {
  if (isAstNode(x)) throw new Error(`expression in a literal-only field: ${where}`);
  if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) checkLiteral(v, under(x, where, k));
  return nfcDeep(x);
}
// A structural value holds no expression text and no AST node at any depth.
function checkStructural(x, where) {
  if (isExpressionText(x) || isAstNode(x)) throw new Error(`expression in a structural member: ${where}`);
  if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) checkStructural(v, under(x, where, k));
  return nfcDeep(x);
}
// A member list the sketch closes: any other member is a load error.
function closed(x, members, where) {
  for (const k of Object.keys(x)) if (!members.includes(k)) throw new Error(`unknown member ${k} at ${where}`);
  return x;
}
// JSON nesting depth, measured without recursion so a hostile document cannot overflow the stack.
// The same walk rejects an object key that is not NFC or holds a lone surrogate.
function jsonDepth(x) {
  let max = 0; const stack = [[x, 1]];
  while (stack.length) {
    const [v, d] = stack.pop();
    if (v === null || typeof v !== 'object') continue;
    if (d > max) max = d;
    if (max > DOCUMENT_DEPTH) return max;
    for (const [k, c] of Object.entries(v)) {
      if (!Array.isArray(v) && (!k.isWellFormed() || k !== k.normalize('NFC'))) throw new Error(`key ${JSON.stringify(k)} is not NFC`);
      stack.push([c, d + 1]);
    }
  }
  return max;
}
// AST depth: the nodes on the longest root-to-leaf path, a lit's arguments adding none; visitAst checks it.
const AST_DEPTH = 256;
// Throws on a cycle in a graph of name -> names it reads. Walked with an explicit stack, like
// jsonDepth, so a long valid chain cannot overflow the call stack.
function acyclic(graph, what) {
  const state = new Map();
  for (const root of Object.keys(graph)) {
    if (state.has(root)) continue;
    state.set(root, 1); const stack = [[root, 0]];
    while (stack.length) {
      const top = stack[stack.length - 1]; const [n, i] = top;
      if (i === graph[n].length) { state.set(n, 2); stack.pop(); continue; }
      top[1]++; const m = graph[n][i];
      if (state.get(m) === 1) throw new Error(`${what} cycle through ${m}`);
      if (state.has(m) || !Object.hasOwn(graph, m)) continue;
      state.set(m, 1); stack.push([m, 0]);
    }
  }
}
// The names an expression reads: the first argument of every ref. A lambda variable shadows any
// name in its body, as in visitAst, so a ref to it there reads nothing outside.
const refsOf = (x, out = new Set(), bound = new Set()) => {
  if (isAstNode(x)) {
    if (x.op === 'ref') { if (!bound.has(x.args[0])) out.add(x.args[0]); }
    else if (x.op === 'lambda') refsOf(x.args[1], out, new Set([...bound, x.args[0]]));
    else if (x.op !== 'lit') x.args.forEach((a) => refsOf(a, out, bound));
  } else if (x !== null && typeof x === 'object') Object.values(x).forEach((v) => refsOf(v, out, bound));
  return out;
};
// A value type that is ordered and stepped: a quantity or an integer.
const ordered = (t) => !!VALUE_TYPES[t]?.dim || t === 'integer';
const ID_GRAMMAR = /^[a-z][A-Za-z0-9]*$/;
const DOC_ID = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[a-z0-9][a-z0-9-]*)+$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-((0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(\.(0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(\+[0-9a-zA-Z-]+(\.[0-9a-zA-Z-]+)*)?$/;
// An absolute https URI without userinfo or backslashes (a URL parser reads `\` as `/`), and one a
// WHATWG URL parser accepts: that settles the host, an IP literal and the port. The path, query and
// fragment are not otherwise restricted.
const HTTPS = /^https:\/\/[^\s/?#@\\"<>^`{|}]+([/?#][^\s\\]*)?$/;
const parsesAsHttps = (u) => { try { return new URL(u).protocol === 'https:'; } catch { return false; } };
const https = (u, where) => { if (typeof u !== 'string' || !HTTPS.test(u) || !parsesAsHttps(u)) throw new Error(`${where} is not an absolute https URI`); };
const INPUT_MEMBERS = [...INPUT_STRUCTURAL, ...INPUT_LITERAL, 'ui'];
const PORT_MEMBERS = ['frame', 'domain', 'flow', 'system', 'code', 'connectionTypes', 'nominalSize', 'size', 'when', ...TEXT_MEMBERS];
const ENVELOPE_KINDS = ['installation', 'operation', 'maintenance', 'functional'];
// IFC attributes a definition may set through `ifc.type`, `ifc.occurrence` and an element op's
// `ifc`, per class ('*' for every class), each with its kind: an illustrative subset of the
// per-class allowlist (M0). Identity, placement, representation and relationship attributes are
// never settable.
const IFC_ATTRIBUTES = {
  type: {
    '*': { PredefinedType: 'enum', ElementType: 'text', Description: 'text' },
    // The attributes IfcWindowType and IfcDoorType have in IFC4 and IFC4.3.
    IfcWindow: { PartitioningType: 'enum', ParameterTakesPrecedence: 'bool', UserDefinedPartitioningType: 'text' },
    IfcDoor: { OperationType: 'enum', ParameterTakesPrecedence: 'bool', UserDefinedOperationType: 'text' },
  },
  occurrence: {
    '*': { PredefinedType: 'enum', ObjectType: 'text', Description: 'text', Tag: 'text' },
    IfcWindow: { OverallWidth: 'length', OverallHeight: 'length' }, IfcDoor: { OverallWidth: 'length', OverallHeight: 'length' },
  },
};
const ENUMERATION_NAME = /^[A-Z][A-Z0-9_]*$/;
function checkIfc(map, kind, cls, where) {
  const allowed = { ...IFC_ATTRIBUTES[kind]['*'], ...own(IFC_ATTRIBUTES[kind], cls) };
  for (const [k, v] of Object.entries(map || {})) {
    if (k === 'label' || k === 'description') continue;
    if (!Object.hasOwn(allowed, k)) throw new Error(`${where}.${k} is not settable on ${cls}`);
    // A string literal outside a text attribute must be an enumeration name. Enumeration membership
    // and the value types of bool and length attributes are checked against the schema at export.
    if (allowed[k] !== 'text' && isLitOf(v, (x) => typeof x === 'string') && !ENUMERATION_NAME.test(v.args[0])) throw new Error(`${where}.${k} is not an enumeration value`);
  }
}
// Releases. SINCE holds the Release columns of the sketch's tables: kind -> name -> the release that
// first allows the construct. A construct with no row is in no release, so every member list is
// closed in every release. A document that declares a release has every construct it uses checked
// against it; a document with no `language` gets no release check.
export const RELEASES = ['1.0', '1.1', '1.2', '1.3'];
const LANGUAGES = RELEASES.map((r) => `ifcx-param/${r}`);
// A table's release as its position in RELEASES; a release the list lacks is a mistake in a table.
function releaseIndex(release) {
  const i = RELEASES.indexOf(release);
  if (i < 0) throw new Error(`release ${release} in a release table is not a release`);
  return i;
}
const COMMON = { ...rows('1.0', ['id', 'op', 'when', 'emit', 'at']), ...rows('1.0', TEXT_MEMBERS) };
const SOLID = { ...rows('1.0', ['material', 'part']), clips: '1.2' };
const PLANAR = rows('1.1', ['class', 'style']);
// An Ops row: the op's release and its members: the common ones, those named (of the op's
// release) and any others.
const opRow = (release, names, extra = {}) => ({ release, members: { ...COMMON, ...rows(release, names), ...extra } });
const OPS = {
  rectangle: opRow('1.0', ['x', 'y', 'origin']), rectangleHollow: opRow('1.0', ['x', 'y', 'wall', 'origin']),
  circle: opRow('1.0', ['radius', 'origin']), circleHollow: opRow('1.0', ['radius', 'wall', 'origin']),
  polygon: opRow('1.0', ['points']), block: opRow('1.0', ['x', 'y', 'z'], SOLID),
  extrude: opRow('1.0', ['profile', 'depth'], SOLID), revolve: opRow('1.0', ['profile', 'angle'], SOLID),
  difference: opRow('1.0', ['of'], SOLID), union: opRow('1.0', ['of'], SOLID),
  group: opRow('1.0', ['ops']), place: opRow('1.1', ['of']), mirror: opRow('1.1', ['of', 'plane']),
  switch: opRow('1.0', ['on', 'cases']), repeat: opRow('1.0', ['count', 'max', 'index', 'key', 'keyKind', 'body']),
  use: opRow('1.0', ['ref', 'slot', 'values', 'shared'], { context: '1.1' }),
  element: opRow('1.1', ['class', 'material', 'ifc', 'representations', 'properties']),
  line: opRow('1.1', ['from', 'to'], PLANAR), arc: opRow('1.1', ['center', 'radius', 'start', 'end'], PLANAR),
  polyline: opRow('1.1', ['points', 'closed'], PLANAR),
  sweep: opRow('1.2', ['profile', 'path'], SOLID),
  sweepLayers: opRow('1.2', ['layers', 'path', 'height', 'offset'], SOLID),
  polyline3: opRow('1.2', ['path', 'style']),
};
const SINCE = {
  member: { ...rows('1.0', ['form', 'kind', 'id', 'version', 'language', 'class', 'manufacturer', 'uri', 'classification', 'frameConvention',
    'licence', 'outputGrant', 'disclaimer', 'enums', 'inputs', 'tables', 'derived', 'checks', 'representations', 'interface',
    'properties', 'ifc', 'migrations', 'flex']), ...rows('1.0', TEXT_MEMBERS), context: '1.1', datums: '1.1' },
  package: { ...rows('1.0', ['form', 'kind', 'id', 'version', 'for', 'language', 'licence', 'outputGrant', 'columns', 'rows', 'keys',
    'migrations']), ...rows('1.0', TEXT_MEMBERS) },
  interface: { ...rows('1.0', ['anchors', 'ports', 'envelopes']), ...rows('1.0', TEXT_MEMBERS), ...rows('1.1', ['outputs', 'voids']) },
  representation: { ...rows('1.0', ['identifier', 'targetView', 'when', 'ops']), ...rows('1.0', TEXT_MEMBERS) },
  // Representation identifiers, the row of the sketch's Representations section.
  identifier: { ...rows('1.0', ['Body', 'Clearance']), ...rows('1.1', ['FootPrint', 'Annotation']), Axis: '1.2' },
  // Input types by name; `{enum}` and `{slot}` stand for the object forms.
  inputType: { ...rows('1.0', [...Object.keys(VALUE_TYPES), 'material', '{enum}', '{slot}']), ...rows('1.2', ['path', 'layerSet', 'profileSet']) },
  op: Object.fromEntries(Object.entries(OPS).map(([name, row]) => [name, row.release])),
  builtin: BUILTIN_SINCE,
  form: { fieldPath: '1.1', sharedUseInRepeat: '1.1', elementInRepeat: '1.3' },
  frame: { ...rows('1.0', ['origin', 'axis', 'refDirection']), rotate: '1.3' },
  datum: { ...rows('1.1', ['plane', 'at', 'offset', 'by', 'midpoint', 'mirror', 'about']), ...rows('1.1', TEXT_MEMBERS), ...rows('1.3', ['frame', 'in']) },
  context: { ...rows('1.1', ['from', 'kind', 'class', 'required', 'provides']), ...rows('1.1', TEXT_MEMBERS), max: '1.2' },
  contextFrom: { parent: '1.1' },
  contextKind: { viewCut: '1.1', ...rows('1.2', ['level', 'joins']) },
  // A flex case's context binds `handedness` or a context the definition declares.
  flexContext: { handedness: '1.0', declared: '1.1' },
};
// An input type's row name. The load checks have already rejected any other type.
// The release table for a document's own members.
const docRows = (d) => (d.kind === 'package' ? 'package' : 'member');
const inputTypeName = (t) => (typeof t === 'string' ? t : `{${Object.keys(t)[0]}}`);
// Calls see(release, kind, name, where) for every construct a lowered document uses; the release
// is undefined when no table lists the construct.
function uses(d, see) {
  // A name that is not a string has no row.
  const use = (kind, name, where) => see(typeof name === 'string' ? own(SINCE[kind], name) : undefined, kind, name, where);
  for (const k of Object.keys(d)) use(docRows(d), k, 'document');
  if (isPlainObject(d.interface)) for (const k of Object.keys(d.interface)) use('interface', k, 'interface');
  for (const [id, inp] of Object.entries(d.inputs || {})) use('inputType', inputTypeName(inp.type), `inputs.${id}`);
  for (const [n, c] of Object.entries(d.context || {})) {
    for (const k of Object.keys(c)) use('context', k, `context.${n}`);
    if (c.from !== undefined) use('contextFrom', c.from, `context.${n}`);
    if (c.kind !== undefined) use('contextKind', c.kind, `context.${n}`);
  }
  const frame = (f, where) => { if (isMap(f)) for (const k of Object.keys(f)) use('frame', k, where); };
  for (const [n, x] of Object.entries(d.datums || {})) { for (const k of Object.keys(x)) use('datum', k, `datums.${n}`); frame(x.frame, `datums.${n}.frame`); }
  for (const [n, p] of Object.entries(d.interface?.ports || {})) frame(p.frame, `interface.ports.${n}.frame`);
  for (const [n, e] of Object.entries(d.interface?.envelopes || {})) frame(e.at, `interface.envelopes.${n}.at`);
  for (const [i, c] of (d.flex || []).entries()) for (const n of Object.keys(c.context || {})) {
    const declared = isPlainObject(d.context) && Object.hasOwn(d.context, n);
    const row = n === 'handedness' ? 'handedness' : declared ? 'declared' : undefined;
    see(row && SINCE.flexContext[row], 'flex context', n, `flex[${i}].context`);
  }
  const ops = (x, inRepeat, where) => {
    if (Array.isArray(x)) return x.forEach((o, i) => ops(o, inRepeat, `${where}[${i}]`));
    if (!isPlainObject(x)) return;
    use('op', x.op, where);
    for (const k of Object.keys(x)) see(own(own(OPS, x.op)?.members, k), `${x.op} member`, k, where);
    frame(x.at, `${where}.at`);
    if (inRepeat && x.op === 'use' && x.shared) use('form', 'sharedUseInRepeat', where);
    if (inRepeat && x.op === 'element') use('form', 'elementInRepeat', where);
    const inner = inRepeat || x.op === 'repeat';
    for (const k of ['profile', 'body', 'ops']) if (x[k] !== undefined) ops(x[k], inner, `${where}.${k}`);
    for (const [c, v] of Object.entries(x.cases || {})) ops(v, inner, `${where}.cases.${c}`);
    if (x.op === 'element') reps(x.representations || [], inner, `${where}.representations`);
  };
  const reps = (list, inRepeat, where) => list.forEach((r, i) => {
    for (const k of Object.keys(r)) use('representation', k, `${where}[${i}]`);
    use('identifier', r.identifier, `${where}[${i}].identifier`);
    ops(r.ops || [], inRepeat, `${where}[${i}].ops`);
  });
  reps(d.representations || [], false, 'representations');
  for (const [n, v] of Object.entries(d.interface?.voids || {})) ops(v, false, `interface.voids.${n}`);
  const visit = (n, where) => {
    use('builtin', n.op, where);
    if (n.op === 'ref' && n.args.length > 1) use('form', 'fieldPath', where);
    if (n.op !== 'lit') for (const a of n.args) if (typeof a !== 'string') visit(a, where);
  };
  const walk = (x, where) => {
    if (isAstNode(x)) return visit(x, where);
    if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) walk(v, under(x, where, k));
  };
  for (const [k, v] of Object.entries(d)) if (WALKED.includes(k)) walk(v, k);
}
// The release check: a construct no table lists, or one of a later release than the document
// declares, is a load error. Returns the lint warning for a document that declares a later release
// than its constructs need.
function releaseCheck(d) {
  if (!Object.hasOwn(d, 'language')) return [];
  const declared = LANGUAGES.indexOf(d.language);
  let needed = 0;
  uses(d, (since, kind, name, where) => {
    if (since === undefined) throw new Error(`${where}: ${kind} ${typeof name === 'string' ? name : JSON.stringify(name)} is in no release`);
    const i = releaseIndex(since);
    if (i > declared) throw new Error(`${where}: ${kind} ${name} needs ifcx-param/${since}`);
    if (i > needed) needed = i;
  });
  return needed < declared ? [`declares ${d.language}; its constructs need only ifcx-param/${RELEASES[needed]}`] : [];
}
// Whether a document that declares this language may use a construct of this release. A language
// this loader does not implement allows everything: that error belongs to the document's own load.
export function releaseAllows(language, release) {
  const declared = LANGUAGES.indexOf(language);
  return declared < 0 || releaseIndex(release) <= declared;
}
// Load rules on a lowered document that the lowering itself does not enforce.
function loadChecks(d) {
  // A context declaration is an object with exactly one of `from` and `kind`, a string;
  // `handedness` is reserved. `flex` is a list.
  if (Object.hasOwn(d, 'context') && !isPlainObject(d.context)) throw new Error('context is a map of context name to a declaration');
  for (const [n, c] of Object.entries(d.context || {})) {
    if (n === 'handedness') throw new Error('context handedness is reserved');
    if (!isPlainObject(c)) throw new Error(`context.${n} is not an object`);
    const source = ['from', 'kind'].filter((k) => Object.hasOwn(c, k));
    if (source.length !== 1 || typeof c[source[0]] !== 'string') throw new Error(`context.${n} needs exactly one of from and kind, a string`);
  }
  if (Object.hasOwn(d, 'flex') && !Array.isArray(d.flex)) throw new Error('flex is a list of cases');
  // `form` and `kind` take their listed values; a package is canonical and names its definition;
  // `licence` and `outputGrant` are never null.
  if (Object.hasOwn(d, 'form') && !['source', 'canonical'].includes(d.form)) throw new Error('form is source or canonical: ' + d.form);
  if (Object.hasOwn(d, 'kind') && !['definition', 'package'].includes(d.kind)) throw new Error('kind is definition or package: ' + d.kind);
  if (d.kind === 'package' && (d.form === 'source' || !Object.hasOwn(d, 'for'))) throw new Error('a package is canonical and has for');
  for (const k of ['licence', 'outputGrant']) if (d[k] === null) throw new Error(`${k} is null`);
  if (Object.hasOwn(d, 'id') && !DOC_ID.test(d.id)) throw new Error('id does not match the id grammar: ' + d.id);
  if (Object.hasOwn(d, 'version') && !SEMVER.test(d.version)) throw new Error('version is not semantic versioning 2.0.0: ' + d.version);
  if (Object.hasOwn(d, 'uri')) https(d.uri, 'uri');
  if (Object.hasOwn(d, 'classification') && !(Array.isArray(d.classification) && d.classification.every(isPlainObject))) throw new Error('classification is a list of entries');
  for (const [i, c] of (d.classification || []).entries()) {
    closed(c, ['system', 'code', 'version', 'uri'], `classification[${i}]`);
    if (typeof c.system !== 'string' || typeof c.code !== 'string') throw new Error(`classification[${i}] needs system and code`);
    if (Object.hasOwn(c, 'uri')) https(c.uri, `classification[${i}].uri`);
  }
  if (Object.hasOwn(d, 'enums') && !isPlainObject(d.enums)) throw new Error('enums is a map of enum name to a member list');
  const enums = d.enums || {};
  for (const [name, members] of Object.entries(enums)) {
    if (!Array.isArray(members)) throw new Error(`enums.${name} is a list of members`);
    for (const m of members) {
      if (!isPlainObject(m) || typeof m.id !== 'string') throw new Error(`a member of enums.${name} has no id`);
      closed(m, ['id', 'code', ...TEXT_MEMBERS], `enums.${name}`);
      if (!ID_GRAMMAR.test(m.id)) throw new Error(`enum member id ${JSON.stringify(m.id)} of ${name} does not match the id grammar`);
    }
  }
  // The shared namespace: one name, one declaration; `handedness` is reserved, `true` and `false` are literals.
  const shared = new Set();
  for (const n of ['inputs', 'derived', 'tables', 'enums', 'datums', 'context'].flatMap((m) => (isPlainObject(d[m]) ? Object.keys(d[m]) : []))) {
    if (shared.has(n) || ['handedness', 'true', 'false'].includes(n)) throw new Error(`${n} is declared twice or reserved in the shared namespace`);
    shared.add(n);
  }
  for (const [id, inp] of Object.entries(d.inputs || {})) {
    if (!ID_GRAMMAR.test(id)) throw new Error(`input id ${JSON.stringify(id)} does not match the id grammar`);
    if (!Object.hasOwn(inp, 'default') && inp.optional !== true) throw new Error(`inputs.${id} has no default and is not optional`);
    closed(inp, INPUT_MEMBERS, `inputs.${id}`);
    const t = inp.type;
    const known = typeof t === 'string' ? !t.startsWith('{') && Object.hasOwn(SINCE.inputType, t)
      : isPlainObject(t) && ((Object.keys(t).join() === 'enum' && Object.hasOwn(enums, t.enum)) || Object.keys(t).join() === 'slot');
    if (!known) throw new Error(`inputs.${id}: unknown input type ${JSON.stringify(t)}`);
    // Default, range and step literals have the input's type. Only quantity and integer inputs
    // take a range (two bounds) or a step; an angle's range and step all use `deg` or none does.
    const dim = typeof t === 'string' ? VALUE_TYPES[t]?.dim : undefined;
    const stepped = ordered(t);
    if (!stepped && (Object.hasOwn(inp, 'range') || Object.hasOwn(inp, 'step'))) throw new Error(`inputs.${id}: range and step need a quantity or integer input`);
    if (Object.hasOwn(inp, 'range') && !(Array.isArray(inp.range) && inp.range.length === 2)) throw new Error(`inputs.${id}: range is a list of two bounds`);
    const bounds = [...(inp.range || []), ...(Object.hasOwn(inp, 'step') ? [inp.step] : [])];
    const fits = (b) => {
      if (dim) return isTypedLiteral(b) && 'q' in b && jcs(quantity(b).dim) === jcs(dim);
      if (t === 'integer') return Number.isSafeInteger(b);
      if (t === 'boolean' || t === 'string') return typeof b === t;
      return !t.enum || (isTypedLiteral(b) && b.enum === t.enum && memberIds(enums[t.enum]).includes(b.member));
    };
    // `null` is a literal of no type, so a null default is a load error like any other mistyped one.
    const literals = { 'range[0]': inp.range?.[0], 'range[1]': inp.range?.[1], step: inp.step, default: inp.default };
    for (const [member, b] of Object.entries(literals)) {
      if (b !== undefined && (b === null || !fits(b))) throw new Error(`inputs.${id}.${member} is not a literal of the input's type`);
    }
    if (Object.hasOwn(inp, 'step') && !(si(inp.step) > 0)) throw new Error(`inputs.${id}: step must be positive`);
    if (new Set(bounds.map((b) => b?.u === 'deg')).size > 1) throw new Error(`inputs.${id}: range and step mix deg with another angle unit`);
    // Range bounds are inclusive. A reversed range, or a default outside the range or off the step, is a load error.
    if (inp.range && si(inp.range[0]) > si(inp.range[1])) throw new Error(`inputs.${id}: range is reversed`);
    const why = stepped && inp.default != null ? rangeStepError(inp, si(inp.default)) : null;
    if (why) throw new Error(`inputs.${id}: default ${why === 'range' ? 'outside its range' : 'off its step'}`);
    if (inp.schedulable && !Object.hasOwn(inp, 'uri')) throw new Error(`inputs.${id}: a schedulable input needs a uri`);
    if (Object.hasOwn(inp, 'uri')) https(inp.uri, `inputs.${id}.uri`);
    if (isPlainObject(inp.default) && Object.hasOwn(inp.default, 'uri')) https(inp.default.uri, `inputs.${id}.default.uri`);
  }
  // A value type: a name in the value-type table, or an enum of this document. A package names
  // its definition's enums, which it does not carry, so there any enum name passes.
  const valueType = (t, where) => {
    const ok = typeof t === 'string' ? Object.hasOwn(VALUE_TYPES, t)
      : isPlainObject(t) && Object.keys(t).join() === 'enum' && (d.kind === 'package' || Object.hasOwn(enums, t.enum));
    if (!ok) throw new Error(`${where}: ${JSON.stringify(t)} is not a value type`);
  };
  for (const [where, m] of [['derived', d.derived], ['interface.outputs', d.interface?.outputs]]) {
    for (const [id, e] of Object.entries(m || {})) { closed(e, ['type', 'expr', ...TEXT_MEMBERS], `${where}.${id}`); valueType(e.type, `${where}.${id}`); }
  }
  for (const [id, a] of Object.entries(d.interface?.anchors || {})) closed(a, ['point', ...TEXT_MEMBERS], `interface.anchors.${id}`);
  // A lookup or property column has a value type; an input column takes its input's type, and any
  // other column states one only optionally.
  const columns = [['columns', d.columns], ...Object.entries(d.tables || {}).map(([t, x]) => [`tables.${t}.columns`, x.columns])];
  for (const [where, cols] of columns) for (const [id, c] of Object.entries(cols || {})) {
    if (Object.hasOwn(c, 'type') || c.role === 'lookup' || c.role === 'property') valueType(c.type, `${where}.${id}`);
  }
  // Lookup key tuples are unique; a row with a null key cell takes no part.
  for (const [where, t] of [['document', d], ...Object.entries(d.tables || {})]) {
    if (!Array.isArray(t?.keys) || !isPlainObject(t.rows)) continue;
    const cell = (v) => (isTypedLiteral(v) && 'q' in v ? si(v) : v ?? null);
    const tuples = Object.values(t.rows).map((r) => t.keys.map((k) => cell(own(r, k)))).filter((k) => !k.includes(null)).map(jcs);
    if (new Set(tuples).size !== tuples.length) throw new Error(`${where}: two rows have one key tuple`);
  }
  for (const [id, c] of Object.entries(d.checks || {})) closed(c, ['expr', 'severity', 'message', ...TEXT_MEMBERS], `checks.${id}`);
  for (const [id, p] of Object.entries(d.interface?.ports || {})) {
    closed(p, PORT_MEMBERS, `interface.ports.${id}`);
    for (const m of ['frame', 'domain', 'flow']) if (!Object.hasOwn(p, m)) throw new Error(`interface.ports.${id} needs ${m}`);
    if (!Object.hasOwn(p, 'size') && p.domain !== 'CABLE') throw new Error(`interface.ports.${id} needs size unless its domain is CABLE`);
    if (p.connectionTypes?.op === 'list') p.connectionTypes.args.forEach((a, i) => { if (isLitOf(a, (v) => typeof v === 'string')) https(a.args[0], `interface.ports.${id}.connectionTypes[${i}]`); });
  }
  for (const [id, e] of Object.entries(d.interface?.envelopes || {})) {
    if (e.op !== 'block') throw new Error(`interface.envelopes.${id}: an envelope is a block op`);
    closed(e, ['kind', 'op', 'id', 'x', 'y', 'z', 'when', 'at', ...TEXT_MEMBERS], `interface.envelopes.${id}`);
    if (!ENVELOPE_KINDS.includes(e.kind)) throw new Error(`interface.envelopes.${id}: unknown kind ${e.kind}`);
  }
  for (const [i, c] of (d.flex || []).entries()) {
    if (!isPlainObject(c) || !isPlainObject(c.values) || !isPlainObject(c.expect) || (Object.hasOwn(c, 'context') && !isPlainObject(c.context))) {
      throw new Error(`flex[${i}] is an object with values and expect, and context when present, as objects`);
    }
    closed(c, ['values', 'context', 'expect', ...TEXT_MEMBERS], `flex[${i}]`);
    closed(c.expect, ['derived', 'checks', 'ports', 'properties', 'error', 'geometry'], `flex[${i}].expect`);
  }
  if (d.ifc) { closed(d.ifc, ['type', 'occurrence'], 'ifc'); checkIfc(d.ifc.type, 'type', d.class, 'ifc.type'); checkIfc(d.ifc.occurrence, 'occurrence', d.class, 'ifc.occurrence'); }
  // Every AST: no field path on an input, a derived value, a table, an enum, a datum, `handedness`
  // or a repeat index in its repeat's key and body (field paths on a layerSet or profileSet input
  // and on a lambda variable are pending); lookup only on a lookup table; element ifc attributes.
  const pending = (t) => t === 'layerSet' || t === 'profileSet';
  const names = new Set([...Object.entries(d.inputs || {}).filter(([, x]) => !pending(x?.type)).map(([k]) => k),
    ...Object.keys(d.derived || {}), ...Object.keys(d.tables || {}), ...Object.keys(enums), ...Object.keys(d.datums || {}), 'handedness']);
  // `fieldless` holds the names in scope that cannot take a field: a repeat index joins it in its
  // repeat's key and body, and a lambda variable, which shadows any name, leaves it in its body.
  // A lambda is allowed only as a direct argument of `map`; one as a lambda's body is pending and loads.
  const visitAst = (n, fieldless, parent, depth = 1) => {
    if (depth > AST_DEPTH) throw new Error(`an expression deeper than ${AST_DEPTH} nodes`);
    if (n.op === 'ref' && n.args.length > 1 && fieldless.has(n.args[0])) throw new Error(`${n.args[0]} has no field ${n.args[1]}; only a context has fields`);
    if (n.op === 'lambda' && parent !== 'map' && parent !== 'lambda') throw new Error('a lambda is allowed only as an argument of map');
    if (n.op === 'lookup') {
      const t = own(d.tables, n.args[0].args[0]);
      if (!t || t.catalog) throw new Error(`lookup on ${n.args[0].args[0]}, which is not a lookup table`);
      // On an inline table: a lookup column, one key per key column, and one numeric key column for nearest and range.
      const col = (c) => own(t.columns, c);
      if (t.columns && col(n.args[2].args[0])?.role !== 'lookup') throw new Error(`lookup reads ${n.args[2].args[0]}, which is not a lookup column`);
      if (t.columns && Array.isArray(t.keys) && t.keys.some((k) => col(k) && col(k).role !== 'lookup')) throw new Error('lookup reads a key column that is not a lookup column');
      if (Array.isArray(t.keys) && n.args[1].args.length !== t.keys.length) throw new Error('lookup takes one key value per key column');
      if (t.columns && n.args[3].args[0] !== 'exact' && !(t.keys?.length === 1 && ordered(col(t.keys[0])?.type))) throw new Error('nearest and range need one numeric key column');
    }
    const inner = n.op === 'lambda' ? new Set([...fieldless].filter((x) => x !== n.args[0])) : fieldless;
    if (n.op !== 'lit') for (const a of n.args) if (typeof a !== 'string') visitAst(a, inner, n.op, depth + 1);
  };
  const opIds = new Set(); const opOf = {};
  // `keyless`: inside the body of a repeat with no key, where a use or element is a load error.
  const walk = (x, fieldless, keyless = false) => {
    if (isAstNode(x)) return visitAst(x, fieldless);
    if (Array.isArray(x)) return x.forEach((v) => walk(v, fieldless, keyless));
    if (!isPlainObject(x)) return;
    if (typeof x.op === 'string' && Object.hasOwn(OPS, x.op)) {
      if ((x.op === 'use' || x.op === 'element') && typeof x.id !== 'string') throw new Error(`a ${x.op} op needs an id`);
      if (x.op === 'use' && Object.hasOwn(x, 'ref') === Object.hasOwn(x, 'slot')) throw new Error(`use ${x.id} takes exactly one of ref and slot`);
      if (keyless && (x.op === 'use' || x.op === 'element')) throw new Error('a repeat whose body holds a use or element needs a key');
      if (x.op === 'repeat' && (x.index === 'handedness' || shared.has(x.index))) throw new Error(`repeat index ${x.index} is a name of the shared namespace`);
      if (x.op === 'repeat' && Object.hasOwn(x, 'index')) {
        if (typeof x.index !== 'string') throw new Error(`expected a repeat index name, got ${JSON.stringify(x.index)}`);
        identifier(x.index, 'a repeat index name');
      }
      if (Object.hasOwn(x, 'id')) {
        if (!ID_GRAMMAR.test(x.id) || opIds.has(x.id)) throw new Error(`op id ${JSON.stringify(x.id)} is outside the id grammar or not unique`);
        opIds.add(x.id); if (Array.isArray(x.of)) opOf[x.id] = x.of;
      }
    }
    if (x.op === 'element' && x.ifc) checkIfc(x.ifc, 'occurrence', x.class, `element ${x.id} ifc`);
    const inner = x.op === 'repeat' && typeof x.index === 'string' ? new Set([...fieldless, x.index]) : fieldless;
    const innerKeyless = keyless || (x.op === 'repeat' && !Object.hasOwn(x, 'key'));
    for (const [k, v] of Object.entries(x)) walk(v, k === 'key' || k === 'body' ? inner : fieldless, k === 'body' ? innerKeyless : keyless);
  };
  for (const [k, v] of Object.entries(d)) if (WALKED.includes(k)) walk(v, names);
  // No cycle among derived values or among op references.
  const derivedReads = Object.fromEntries(Object.entries(d.derived || {}).map(([id, e]) => [id, [...refsOf(e?.expr)]]));
  acyclic(derivedReads, 'derived');
  // A datum reads the names in its expressions and the datums its members name (offset, midpoint,
  // mirror, about, in). No cycle among datums, alone or through derived values.
  const datumNames = (x) => ['offset', 'midpoint', 'mirror', 'about', 'in'].flatMap((m) => [].concat(x?.[m] ?? [])).filter((v) => typeof v === 'string');
  const datumReads = Object.fromEntries(Object.entries(d.datums || {}).map(([id, x]) => [id, [...refsOf(x), ...datumNames(x)]]));
  acyclic({ ...derivedReads, ...datumReads }, 'datum');
  acyclic(opOf, 'op');
  // `ifc.type` reads no instance-scoped input and no context, directly or through derived values and datums.
  const reads = new Set(); const pendingReads = [...refsOf(d.ifc?.type)];
  while (pendingReads.length) {
    const n = pendingReads.pop(); if (reads.has(n)) continue; reads.add(n);
    for (const graph of [derivedReads, datumReads]) if (Object.hasOwn(graph, n)) pendingReads.push(...graph[n]);
  }
  for (const n of reads) {
    if (n === 'handedness' || Object.hasOwn(d.context || {}, n) || own(d.inputs, n)?.scope === 'instance') throw new Error(`ifc.type reads ${n}, which is instance-scoped or a context`);
  }
  return releaseCheck(d);
}
export function lower(doc) {
  if (jsonDepth(doc) > DOCUMENT_DEPTH) throw new Error(`document nesting deeper than ${DOCUMENT_DEPTH}`);
  const enums = doc.enums || {};
  let count = 0;
  // A typed enum literal names a member the document declares, as the expression text `Name.member` must.
  const checkEnumLit = (v, where) => {
    if (isPlainObject(v) && 'enum' in v && !isTypedLiteral(v)) throw new Error(`malformed enum literal: ${where}`);
    if (isTypedLiteral(v) && 'enum' in v && !(Object.hasOwn(enums, v.enum) && Array.isArray(enums[v.enum]) && enums[v.enum].some((m) => (typeof m === 'string' ? m : m?.id) === v.member))) throw new Error(`enum member ${v.member} is not declared by enum ${v.enum}: ${where}`);
  };
  // A JSON number is an integer literal when it is a safe integer, otherwise a dimensionless quantity.
  const scalar = (v, where) => {
    if (isExpressionText(v)) { count++; return new Parser(v, enums).parse(); }
    if (isTypedLiteral(v)) { checkEnumLit(v, where); return 'q' in v ? litQuantity(v) : ast('lit', v); }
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
      const quantityLit = x.op === 'lit' && x.args.length === 1 && isTypedLiteral(x.args[0]) && 'q' in x.args[0];
      if (quantityLit && doc.form === 'canonical') throw new Error(`a canonical lit holds {q, u}: ${where}`);
      if (x.op === 'lit') { if (x.args.length === 1) checkEnumLit(x.args[0], where); return quantityLit ? litQuantity(x.args[0]) : nfcDeep(x); }
      return { op: x.op, args: x.args.map((a) => (typeof a === 'string' ? a : expr(a, where))) };
    }
    if (isMap(x)) throw new Error(`an object in an expression position: ${where}`);
    // A canonical document holds only AST nodes in expression positions.
    if (doc.form === 'canonical') throw new Error(`expression text or a literal in an expression position of a canonical document: ${where}`);
    if (Array.isArray(x)) return ast('list', ...x.map((v) => expr(v, where)));
    return scalar(x, where);
  };
  const shaped = (x, shape, where) => {
    if (!isPlainObject(x)) throw new Error(`expected an object at ${where}`);
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, at(v, Object.hasOwn(shape, k) ? shape[k] : Object.hasOwn(TEXT, k) ? TEXT[k] : 'E', `${where}.${k}`)]));
  };
  const at = (x, kind, where) => {
    if (kind === 'L') return checkLiteral(x, where);
    if (kind === 'S') return checkStructural(x, where);
    if (kind === 'E') return expr(x, where);
    // A use op's `values` and `properties` are id maps, never one expression for the whole map, so
    // keys `q` and `u`, or `enum` and `member`, are ids. A property is an expression, or
    // {expr, displayUnit} when it states a display unit.
    if (kind === 'ids' || kind === 'props') {
      if (!isPlainObject(x) || isAstNode(x)) throw new Error(`${where} is a map`);
      const prop = (v, w) => (isMap(v) ? shaped(closed(v, ['expr', 'displayUnit'], w), { expr: 'E', displayUnit: 'S' }, w) : expr(v, w));
      return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, (kind === 'props' ? prop : expr)(v, `${where}.${k}`)]));
    }
    if (kind.object) {
      if (!isMap(x)) return expr(x, where);
      // A frame, its `rotate` or a mirror plane written as an object, in every release: its listed
      // members only (the release of `rotate` is left to the release check), a plane exactly one of
      // x, y, z.
      closed(x, Object.keys(kind.object), where);
      if (kind === MIRROR_PLANE && Object.keys(x).length !== 1) throw new Error(`${where}: a mirror plane has one of x, y, z`);
      return shaped(x, kind.object, where);
    }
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
  // In a document that declares a release, an unknown member is reported by name before any
  // member-kind error, and an unsupported language before both.
  if (Object.hasOwn(doc, 'language')) {
    if (!LANGUAGES.includes(doc.language)) throw new Error(`language ${JSON.stringify(doc.language)} is not a release this loader implements`);
    const listed = SINCE[docRows(doc)];
    for (const k of Object.keys(doc)) if (!Object.hasOwn(listed, k)) throw new Error(`document: member ${k} is in no release`);
  }
  const out = {};
  for (const [k, v] of Object.entries(doc)) {
    if (Object.hasOwn(ROOT, k)) out[k] = at(v, ROOT[k], k);
    else if (k === 'inputs') {
      if (!isPlainObject(v)) throw new Error('inputs is a map of input id to an input');
      out[k] = Object.fromEntries(Object.entries(v).map(([id, inp]) => {
        if (!isPlainObject(inp)) throw new Error(`inputs.${id} is not an object`);
        if (Object.hasOwn(inp, 'ui') && !isPlainObject(inp.ui)) throw new Error(`inputs.${id}.ui is an object`);
        const copy = nfcDeep(inp);
        for (const f of INPUT_STRUCTURAL) if (Object.hasOwn(inp, f)) copy[f] = checkStructural(inp[f], `inputs.${id}.${f}`);
        for (const f of INPUT_LITERAL) if (Object.hasOwn(inp, f)) copy[f] = checkLiteral(inp[f], `inputs.${id}.${f}`);
        if (inp.ui) copy.ui = Object.fromEntries(Object.entries(inp.ui).map(([uk, uv]) => [uk,
          ['enabled', 'visible'].includes(uk) ? expr(uv, `inputs.${id}.ui.${uk}`) : checkLiteral(uv, `inputs.${id}.ui.${uk}`)]));
        return [id, copy];
      }));
    } else if (k === 'tables') {
      if (!isPlainObject(v)) throw new Error('tables is a map of table name to a table');
      for (const [name, t] of Object.entries(v)) {
        if (!isPlainObject(t)) throw new Error(`tables.${name} is not an object`);
        closed(t, TABLE_MEMBERS, `tables.${name}`);
        for (const f of TABLE_LITERAL) if (Object.hasOwn(t, f)) checkLiteral(t[f], `tables.${name}.${f}`);
        for (const f of TABLE_STRUCTURAL) if (Object.hasOwn(t, f)) checkStructural(t[f], `tables.${name}.${f}`);
        for (const [rid, row] of Object.entries(t.rows || {})) checkLiteral(row, `tables.${name}.rows.${rid}`);
      }
      out[k] = nfcDeep(v);
    } else if (ROOT_LITERAL.includes(k)) out[k] = checkLiteral(v, k);
    // A context declaration is structural, except its literal-only `label` and `description`.
    else if (k === 'context' && isPlainObject(v)) {
      // A declaration that is not an object passes unchanged; the load checks reject it.
      const decl = (n, c) => {
        if (!isPlainObject(c)) return c;
        return Object.fromEntries(Object.entries(c).map(([ck, cv]) => [ck, (Object.hasOwn(TEXT, ck) ? checkLiteral : checkStructural)(cv, `context.${n}.${ck}`)]));
      };
      out[k] = Object.fromEntries(Object.entries(v).map(([n, c]) => [n, decl(n, c)]));
    }
    // Lowering writes every enum member as an object, so a string member and {id} give one document.
    else if (k === 'enums' && isPlainObject(v)) {
      const member = (m) => (typeof m === 'string' ? { id: nfc(m) } : nfcDeep(m));
      out[k] = checkLiteral(Object.fromEntries(Object.entries(v).map(([n, ms]) => [n, Array.isArray(ms) ? ms.map(member) : ms])), k);
    }
    else out[k] = checkStructural(v, k);
  }
  for (const [id, c] of Object.entries(out.checks || {})) if (!['error', 'warning'].includes(c.severity)) throw new Error(`check ${id}: severity must be error or warning`);
  const warnings = loadChecks(out);
  out.form = 'canonical';
  return { doc: out, count, warnings };
}
