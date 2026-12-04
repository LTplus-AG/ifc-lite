/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// A small evaluator over canonical ASTs for the scalar parts of the examples, flex cases and ports.
import { jcs, own } from './canon.mjs';
import { VALUE_TYPES, norm, rangeStepError, si } from './units.mjs';
import { CMP, checkAst, isName, isPlainObject, propExpr } from './lower.mjs';

// Unset rule: a missing value key or null cell leaves an input unset. Reading it gives its declared
// default; without a default every read is an error except inside isSet().
// packages maps a table name to the resolved data package of a lookup table pinned by
// {package, digest}; inline tables are read from the definition. context maps a declared context
// name to its bound fields in SI ({host: {thickness: 0.3}}); an unbound name is absent or null.
// An error the sketch's error model names. run() turns it into a failed check; anything else (a
// load error, a builtin or mode this evaluator lacks, a bug in it) propagates, or goes to run's
// optional handler with the check id.
export class EvaluationError extends Error {}
const fail = (message) => { throw new EvaluationError(message); };
const finite = (v) => { if (typeof v === 'number') { if (!Number.isFinite(v)) fail('non-finite result'); return norm(v); } return v; };
// Round half to even; a double of magnitude 2^52 or more is already an integer.
const roundHalfEven = (x) => { const f = Math.floor(x); const d = x - f; return d > 0.5 || (d === 0.5 && f % 2 !== 0) ? f + 1 : f; };
const DECLARED_DIM = { ...Object.fromEntries(Object.entries(VALUE_TYPES).filter(([, t]) => t.dim).map(([k, t]) => [k, t.dim])), integer: {} };
// The exact value of a finite double as numerator and power-of-two denominator.
function exactRational(x) {
  const v = new DataView(new ArrayBuffer(8)); v.setFloat64(0, Math.abs(x));
  const bits = v.getBigUint64(0); const e = Number((bits >> 52n) & 0x7ffn); let m = bits & ((1n << 52n) - 1n);
  if (e) m |= 1n << 52n;
  const shift = (e || 1) - 1075;
  return shift >= 0 ? [m << BigInt(shift), 1n] : [m, 1n << BigInt(-shift)];
}
// format(x, pattern): the exact decimal expansion rounded half to even at the last pattern digit.
function formatNumber(x, pattern) {
  const [ip, fp = ''] = pattern.split('.');
  const [n, d] = exactRational(x); const scaled = n * 10n ** BigInt(fp.length);
  let q = scaled / d; const r = scaled - q * d;
  if (2n * r > d || (2n * r === d && (q & 1n))) q += 1n;
  const digits = q.toString().padStart(ip.length + fp.length, '0');
  const text = fp.length ? `${digits.slice(0, -fp.length)}.${digits.slice(-fp.length)}` : digits;
  return (x < 0 && q !== 0n ? '-' : '') + text;
}
// Floor division of two safe integers, exact.
const floorDiv = (a, b) => { const q = BigInt(a) / BigInt(b); return Number(BigInt(a) % BigInt(b) !== 0n && (a < 0) !== (b < 0) ? q - 1n : q); };
const STRING_CAP = 4096;
export function evaluator(doc, given, packages = {}, context = {}) {
  const values = {};
  for (const [id, inp] of Object.entries(doc.inputs)) {
    if (inp.type === 'material') continue;
    const v = own(given, id);
    values[id] = v !== undefined && v !== null ? v : (inp.default !== undefined ? si(inp.default) : null);
  }
  const derived = {}; const datums = {};
  const has = Object.hasOwn;
  // Names bound by an enclosing op, such as a repeat index.
  const locals = new Map();
  // A derived value or datum is evaluated once, at definition scope: a repeat index read there is
  // an unbound name, never a value that would then be cached for every iteration.
  const outside = (fn) => {
    const saved = new Map(locals); locals.clear();
    try { return fn(); } finally { for (const [k, v] of saved) locals.set(k, v); }
  };
  const get = (name) => {
    if (locals.has(name)) return locals.get(name);
    if (has(values, name)) { if (values[name] === null) fail('unset input ' + name); return values[name]; }
    if (has(derived, name)) return derived[name];
    if (has(doc.derived || {}, name)) { derived[name] = outside(() => ev(doc.derived[name].expr)); return derived[name]; }
    if (has(doc.datums || {}, name)) { if (!has(datums, name)) datums[name] = outside(() => datum(doc.datums[name], name)); return datums[name]; }
    if (has(doc.context || {}, name)) return field([name]);
    // The reserved handedness context reads as a bare name, normal unless a mirroring use set it.
    if (name === 'handedness') return own(context, 'handedness') ?? 'normal';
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
    if (n.op === 'atan2') return { rad: 1 };
    if (n.op === 'sqrt' || n.op === 'pow') {
      const x = dim(a[0]); if (!x) return null;
      return Object.fromEntries(Object.entries(x).map(([k, e]) => [k, n.op === 'sqrt' ? e / 2 : e * a[1].args[0]]).filter(([, e]) => e));
    }
    if (n.op === 'roundTo') return dim(a[0]);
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
      case 'div': case 'mod': {
        const x = ev(a[0]); const y = ev(a[1]);
        if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) throw new Error(`${n.op} takes two integers`);
        if (y === 0) fail(`${n.op} by zero`);
        const q = floorDiv(x, y); return int(n, n.op === 'div' ? q : x - y * q);
      }
      case 'roundTo': { const x = ev(a[0]); const st = ev(a[1]); if (!(st > 0)) fail('roundTo step must be positive'); return finite(roundHalfEven(x / st) * st); }
      case 'approx': return Math.abs(ev(a[0]) - ev(a[1])) <= ev(a[2]);
      case 'sqrt': { const x = ev(a[0]); if (x < 0) fail('sqrt of a negative'); return finite(Math.sqrt(x)); }
      case 'pow': { const x = ev(a[0]); let r = 1; for (let i = 0; i < a[1].args[0]; i++) r *= x; return finite(r); }
      case 'atan2': return finite(Math.atan2(ev(a[0]), ev(a[1])));
      case 'concat': {
        const parts = a.map(ev);
        if (!parts.every((x) => typeof x === 'string')) throw new Error('concat takes strings');
        const out = parts.join(''); if ([...out].length > STRING_CAP) fail('string over its cap'); return out;
      }
      case 'format': {
        const x = ev(a[0]); if (typeof x !== 'number') throw new Error('format takes a number');
        return formatNumber(x, a[1].args[0]);
      }
      default: throw new Error('evaluator does not implement ' + n.op);
    }
  };
  const lookup = ([tableRef, keysNode, colNode, modeNode]) => {
    const name = tableRef.args[0]; const decl = own(doc.tables, name);
    // A lookup on a catalog table is a load error.
    if (!decl) throw new Error(`${name} is not a lookup table`);
    const t = decl.package ? own(packages, name) : decl;
    if (!t) throw new Error(`lookup package for table ${name} is not resolved`);
    if (!Array.isArray(t.keys) || !t.keys.length) throw new Error(`table ${name} has no keys`);
    const col = colNode.args[0]; const mode = modeNode.args[0];
    for (const c of [col, ...t.keys]) if (own(t.columns, c)?.role !== 'lookup') throw new Error(`lookup reads column ${c} whose role is not lookup`);
    const keys = ev(keysNode);
    // A row with a null key cell is skipped by every mode.
    const rows = Object.values(t.rows).filter((row) => t.keys.every((k) => own(row, k) != null));
    if (mode === 'exact') {
      for (const row of rows) if (t.keys.every((k, i) => si(own(row, k)) === keys[i])) return si(own(row, col));
      fail('exact lookup miss');
    }
    // nearest and range take one numeric key column.
    if (t.keys.length !== 1) throw new Error(`${mode} lookup takes one key column`);
    const k = keys[0]; const keyOf = (row) => si(own(row, t.keys[0]));
    let best;
    for (const row of rows) {
      const v = keyOf(row);
      if (mode === 'nearest') {
        if (!best || Math.abs(v - k) < Math.abs(keyOf(best) - k) || (Math.abs(v - k) === Math.abs(keyOf(best) - k) && v < keyOf(best))) best = row;
      } else if (v <= k && (!best || v > keyOf(best))) best = row;
    }
    if (!best) fail('range lookup below the first key');
    return si(own(best, col));
  };
  const checks = {}; const errors = {};
  // Derived values are evaluated on demand: one that nothing reads cannot fail the run. An error in
  // a check's expression fails that check with severity error; the other checks are still evaluated.
  const run = (onToolError) => {
    let geometry = true;
    for (const [id, c] of Object.entries(doc.checks || {})) {
      let severity = c.severity;
      try { checks[id] = ev(c.expr) ? 'pass' : 'fail'; } catch (e) {
        if (!(e instanceof EvaluationError)) { if (!onToolError) throw e; onToolError(id, e); continue; }
        checks[id] = 'fail'; errors[id] = e.message; severity = 'error';
      }
      if (checks[id] === 'fail' && severity === 'error') geometry = false;
    }
    return { values, derived, checks, errors, geometry, read: get };
  };
  // Evaluate with names bound locally, such as a repeat index.
  const evWith = (bindings, n) => {
    const saved = new Map(locals);
    for (const [k, v] of Object.entries(bindings)) locals.set(k, v);
    try { return ev(n); } finally { locals.clear(); for (const [k, v] of saved) locals.set(k, v); }
  };
  // Warm the derived memo in dependency order, so a long chain does not recurse through get(). A
  // failure is not cached and is swallowed here: it surfaces when something reads the value.
  const deps = (n, out = []) => { if (n && typeof n === 'object') { if (n.op === 'ref' && n.args?.length === 1 && has(doc.derived, n.args[0])) out.push(n.args[0]); else for (const a of Array.isArray(n) ? n : n.args || []) deps(a, out); } return out; };
  const seen = new Set();
  for (const root of Object.keys(doc.derived || {})) {
    const stack = [[root, false]];
    while (stack.length) {
      const [name, ready] = stack.pop();
      if (ready) { try { get(name); } catch { /* raised again on read */ } continue; }
      if (seen.has(name)) continue;
      seen.add(name); stack.push([name, true]); for (const d of deps(doc.derived[name]?.expr)) stack.push([d, false]);
    }
  }
  return { ev, evWith, run };
}
// A flex case's context in SI: each binding's fields through si().
const flexContext = (ctx = {}) => Object.fromEntries(Object.entries(ctx).map(([k, b]) => [k,
  b && typeof b === 'object' && !Array.isArray(b) ? Object.fromEntries(Object.entries(b).map(([f, v]) => [f, si(v)])) : b]));
// Range and step of the given values (step 4 of Evaluation and errors): the error code, or null.
// A step is measured from the range's lower bound, or from 0 without a range (rangeStepError in units.mjs).
export function checkValues(doc, given) {
  for (const [id, inp] of Object.entries(doc.inputs || {})) {
    const v = own(given, id);
    if (typeof v !== 'number') continue;
    const why = rangeStepError(inp, v);
    if (why) return why;
  }
  return null;
}
// Flex cases compared bit-exact: an expected quantity is a decimal that round-trips the evaluated double.
// "geometry": "none" holds exactly when evaluation ends in an error: a rejected value, a failed `error`
// check, or an error reaching a port or property. `error` names the error the case must raise: `range`
// or `step` for a rejected value, `evaluation` for an error reaching a port or property.
export function runFlex(doc, packages = {}) {
  return (doc.flex || []).map((c, i) => {
    // A tool error is anything thrown that is not an EvaluationError. A case with one reports only
    // its tool errors, each with where it happened, and nothing else of the case is compared.
    const tool = []; const problems = []; let r = { derived: {}, checks: {} };
    // [value] on success; on an EvaluationError, onEvaluationError runs if given.
    const attempt = (where, fn, onEvaluationError) => {
      try { return [fn()]; } catch (err) {
        if (err instanceof EvaluationError && onEvaluationError) onEvaluationError(err); else tool.push(`${where}: ${err.message}`);
      }
    };
    attempt('case', () => {
      const given = Object.fromEntries(Object.entries(c.values).map(([k, v]) => [k, si(v)]));
      let raised = checkValues(doc, given); let geometry = !raised; let ports = {}; let properties = {}; let evaluated = false;
      // An expected `derived`, `checks` or `properties` that is not a map is reported once and its keys are not read.
      const map = (k) => { const m = c.expect[k]; if (m === undefined || isPlainObject(m)) return m || {}; problems.push(`${k}: expected a map`); return {}; };
      const wantDerived = map('derived'); const wantChecks = map('checks');
      if (!raised && c.expect.error !== 'range' && c.expect.error !== 'step') {
        const e = evaluator(doc, given, packages, flexContext(c.context)); evaluated = true;
        r = e.run((id, err) => tool.push(`check ${id}: ${err.message}`));
        for (const [id, want] of Object.entries(wantDerived)) {
          if (!Object.hasOwn(doc.derived || {}, id)) continue;
          const w = attempt(`derived ${id}`, () => si(want));
          const got = attempt(`derived ${id}`, () => r.read(id), (err) => problems.push(`${id}: ${err.message}`));
          if (w && got && !Object.is(w[0], got[0])) problems.push(`${id}: expected ${w[0]}, computed ${got[0]}`);
        }
        for (const [id, want] of Object.entries(wantChecks)) if (own(r.checks, id) !== want) problems.push(`check ${id}: expected ${want}, computed ${own(r.checks, id)}`);
        // A check that failed through an error fails the case: the expected result was not computed.
        for (const [id, message] of Object.entries(r.errors)) problems.push(`check ${id}: ${message}`);
        // After a failed `error` check evaluation has ended. Otherwise each port and property is
        // evaluated on its own; an evaluation error there is what `error: "evaluation"` expects.
        geometry = r.geometry;
        if (geometry) {
          const evaluation = () => { raised = 'evaluation'; };
          ports = evalPorts(doc, e.ev, (id, fn) => attempt(`port ${id}`, fn, evaluation)?.[0]);
          properties = Object.fromEntries(Object.entries(doc.properties || {}).flatMap(([k, p]) => {
            const got = attempt(`property ${k}`, () => e.ev(propExpr(p)), evaluation);
            return got ? [[k, got[0]]] : [];
          }));
        }
      }
      // A rejected value ends evaluation before checks and derived values: only an absent or empty map may be expected.
      const empty = (m) => m === undefined || (isPlainObject(m) && !Object.keys(m).length);
      if (!evaluated && raised && (!empty(wantDerived) || !empty(wantChecks))) problems.push(`value rejected (${raised}), so no derived values or checks are computed, but the case expects some`);
      for (const id of Object.keys(wantDerived)) if (!Object.hasOwn(doc.derived || {}, id)) problems.push(`derived ${id}: not declared`);
      const expected = map('properties');
      for (const k of Object.keys(expected)) if (!Object.hasOwn(doc.properties || {}, k)) problems.push(`property ${k}: not declared`);
      geometry &&= !raised;
      // After an evaluation error no port or property is written: only an absent or empty map may be expected.
      if (!geometry) {
        if (!empty(c.expect.ports) || !empty(expected)) problems.push('evaluation ended in an error, so no ports or properties are written, but the case expects some');
      } else if (evaluated) {
        if (c.expect.ports !== undefined && jcs(ports) !== jcs(c.expect.ports)) problems.push(`ports: expected ${jcs(c.expect.ports)}, computed ${jcs(ports)}`);
        for (const [k, want] of Object.entries(expected)) {
          const w = attempt(`property ${k}`, () => si(want));
          if (w && Object.hasOwn(properties, k) && !Object.is(w[0], own(properties, k))) problems.push(`property ${k}: expected ${w[0]}, computed ${own(properties, k)}`);
        }
      }
      if ((c.expect.error ?? null) !== (raised ?? null)) problems.push(`expected error ${c.expect.error ?? 'none'}, got ${raised ?? 'none'}`);
      if (c.expect.geometry !== undefined && c.expect.geometry !== 'none') problems.push(`geometry: expected "none" or absent, got ${JSON.stringify(c.expect.geometry)}`);
      else if ((c.expect.geometry === 'none') === geometry) problems.push(geometry ? 'expected no geometry' : 'evaluation ended in an error, but geometry is expected');
    });
    return { index: i + 1, problems: tool.length ? tool : problems, derived: r.derived, checks: r.checks };
  });
}
// Evaluated port record: optional fields (system, code, connectionTypes, nominalSize, size) are
// written only when the definition declares them; `code` and `connectionTypes` are expressions.
export function evalPort(p, ev) {
  const r = { frame: { origin: ev(p.frame.origin), axis: ev(p.frame.axis), refDirection: ev(p.frame.refDirection) },
    domain: p.domain, flow: p.flow };
  if (p.system !== undefined) r.system = p.system;
  for (const k of ['code', 'connectionTypes', 'nominalSize', 'size']) if (p[k] !== undefined) r[k] = ev(p[k]);
  return r;
}
// A port whose `when` is false is absent. `each` runs each port's evaluation; a port it returns
// nothing for is left out.
export const evalPorts = (doc, ev, each = (id, fn) => fn()) => Object.fromEntries(Object.entries(doc.interface?.ports || {})
  .map(([id, p]) => [id, each(id, () => (p.when === undefined || ev(p.when) ? evalPort(p, ev) : undefined))]).filter(([, r]) => r !== undefined));
// The value of ifclite::param::ifc for `member` (`type` on a type node, `occurrence` on an
// instance): the evaluated attributes without the `label` and `description` metadata. Undefined
// when the definition declares no such member.
export const evalIfc = (doc, member, ev) => (doc.ifc?.[member] === undefined ? undefined
  : { [member]: Object.fromEntries(Object.entries(doc.ifc[member]).filter(([k]) => k !== 'label' && k !== 'description').map(([k, x]) => [k, ev(x)])) });
