/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Mutation tests for verify.mjs and the small evaluator. Each case edits a copy of
// catalog-products.ifcx (or a definition) and states whether the change must be caught
// (verification fails) or correctly ignored (verification passes). Exits 1 if any case
// disagrees. Usage: node selftest.mjs <examples dir>
import { readFileSync } from 'node:fs';
import { jcs, sha, uuidv5, ID_NS, evaluator, evalPort, lower } from './lib.mjs';
import { verify } from './verify.mjs';

const EX = process.argv[2] || '.';
const original = JSON.parse(readFileSync(`${EX}/catalog-products.ifcx`, 'utf8'));
const P = 'ifclite::param::';
const docNode = (f, id) => f.data.find((n) => n.attributes?.[P + 'definition'] && JSON.parse(n.attributes[P + 'definition']).id === id);
const getDoc = (n) => JSON.parse(n.attributes[P + 'definition']);
const typeRow = (f, row) => f.data.find((n) => n.attributes?.[P + 'row'] === row);
const elbowType = (f) => f.data.find((n) => n.attributes?.[P + 'ref']?.definition?.startsWith('example.org/pipe/copper-elbow@') && !n.attributes[P + 'derived']);

// Replace an embedded document and repin every reference to it: type and use pins, catalog pins,
// lookup package pins inside other embedded definitions (which repins those in turn) and stamps.
function repin(f, node, next) {
  const before = sha(node.attributes[P + 'definition']);
  const bytes = jcs(next); const after = sha(bytes); const oldPath = node.path;
  node.attributes[P + 'definition'] = bytes; node.path = uuidv5(ID_NS, 'definition/' + after);
  const pinned = `${next.id}@${next.version}`;
  for (const n of f.data) {
    const name = 'definition:' + before.slice(7);
    if (n.children?.[name] === oldPath) { delete n.children[name]; n.children['definition:' + after.slice(7)] = node.path; }
    const ref = n.attributes?.[P + 'ref']; if (ref?.digest === before) Object.assign(ref, { definition: pinned, digest: after });
    const cat = n.attributes?.[P + 'catalog']; if (cat?.digest === before) Object.assign(cat, { package: pinned, digest: after });
    const deps = n.attributes?.[P + 'derived']?.dependencies;
    if (deps?.definition === before) deps.definition = after;
    for (const k of Object.keys(deps?.packages || {})) if (deps.packages[k] === before) deps.packages[k] = after;
  }
  for (const n of [...f.data]) {
    const s = n.attributes?.[P + 'definition']; if (!s || n === node) continue;
    const d = JSON.parse(s); let changed = false;
    for (const t of Object.values(d.tables || {})) if (t.digest === before) { t.package = pinned; t.digest = after; changed = true; }
    if (changed) repin(f, n, d);
  }
}
// Write the recomputed inputsHash (and, when asked, sourceHash) into every record.
function restamp(f, { source = false } = {}) {
  const { expected } = verify(f);
  for (const n of f.data) {
    const rec = n.attributes?.[P + 'derived']; const e = expected.get(n.path);
    if (!rec || !e) continue;
    rec.inputsHash = e.inputsHash; if (source) rec.sourceHash = e.sourceHash;
  }
}
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

const cases = [
  ['parameter: B600 width 0.60 to 0.61 m on the type node', 'caught', (f) => { typeRow(f, 'B600').attributes[P + 'value::org.example::sanitary.wall-basin::width'] = 0.61; }],
  ['vertex: shared B600 Body moved 1 mm', 'caught', (f) => {
    const n = f.data.find((x) => x.attributes?.[P + 'baked'] && x.inherits?.material); n.attributes['usd::usdgeom::mesh'].points[0][0] += 0.001; }],
  ['article cell edited in the embedded package, no repin', 'caught', (f) => {
    const n = docNode(f, 'example.org/sanitary/wall-basin-catalog'); const d = getDoc(n); d.rows.B600.articleNumber = 'WB-600-451';
    n.attributes[P + 'definition'] = jcs(d); }],
  ['article change released as a new package version, repinned, field copied', 'ignored', (f) => {
    const n = docNode(f, 'example.org/sanitary/wall-basin-catalog'); const d = getDoc(n);
    d.rows.B600.articleNumber = 'WB-600-451'; d.version = '2026.1.1'; repin(f, n, d);
    typeRow(f, 'B600').attributes[P + 'catalog'].articleNumber = 'WB-600-451'; }],
  ['article change repinned but the copied field left stale', 'caught', (f) => {
    const n = docNode(f, 'example.org/sanitary/wall-basin-catalog'); const d = getDoc(n);
    d.rows.B600.articleNumber = 'WB-600-451'; d.version = '2026.1.1'; repin(f, n, d); }],
  ['label edited in the embedded definition, no repin', 'caught', (f) => {
    const n = docNode(f, 'example.org/sanitary/wall-basin'); const d = getDoc(n); d.inputs.width.label.en = 'Overall width';
    n.attributes[P + 'definition'] = jcs(d); }],
  ['label change repinned, inputsHash refreshed, sourceHash untouched', 'ignored', (f) => {
    const n = docNode(f, 'example.org/sanitary/wall-basin'); const d = getDoc(n); d.inputs.width.label.en = 'Overall width';
    repin(f, n, d); restamp(f); }],
  ['lookup cell edited in the embedded package, no repin', 'caught', (f) => {
    const n = docNode(f, 'example.org/pipe/copper-elbow-dims'); const d = getDoc(n); d.rows.dn25.od.q = '29';
    n.attributes[P + 'definition'] = jcs(d); }],
  ['lookup cell change repinned through the definition, sourceHash untouched', 'caught', (f) => {
    const n = docNode(f, 'example.org/pipe/copper-elbow-dims'); const d = getDoc(n); d.rows.dn25.od.q = '29'; d.version = '1.0.1';
    repin(f, n, d); restamp(f); }],
  ['bogus digest in dependencies.packages', 'caught', (f) => {
    for (const n of f.data) { const r = n.attributes?.[P + 'derived']; if (r?.dependencies) r.dependencies.packages.dims = 'sha256-' + '0'.repeat(64); } }],
  ['lookup package removed from the file', 'caught', (f) => {
    const n = docNode(f, 'example.org/pipe/copper-elbow-dims'); f.data.splice(f.data.indexOf(n), 1); }],
  ['every outputDigest.Body entry removed, Body edges kept', 'caught', (f) => {
    for (const n of f.data) delete n.attributes?.[P + 'derived']?.outputDigest?.Body; }],
  ['project child definition:<digest> renamed to zeros', 'caught', (f) => {
    const p = f.data.find((n) => n.attributes?.['bsi::ifc::class']?.code === 'IfcProject');
    const k = Object.keys(p.children).find((x) => x.startsWith('definition:'));
    p.children['definition:' + '0'.repeat(64)] = p.children[k]; delete p.children[k]; }],
  ['classification invented on the unclassified elbow type', 'caught', (f) => {
    elbowType(f).attributes[P + 'classification'] = typeRow(f, 'B600').attributes[P + 'classification']; }],
  ['classification removed from the B600 type', 'caught', (f) => { delete typeRow(f, 'B600').attributes[P + 'classification']; }],
  ['property column value changed on the B600 type', 'caught', (f) => { typeRow(f, 'B600').attributes['bsi::ifc::prop::Description'] = 'other'; }],
  ['package width cell differs from the type value, mustMatchRow true', 'caught', (f) => {
    const n = docNode(f, 'example.org/sanitary/wall-basin-catalog'); const d = getDoc(n);
    d.rows.B600.width.q = '610'; d.version = '2026.1.1'; repin(f, n, d); }],
  ['package width cell differs from the type value, mustMatchRow false', 'ignored', (f) => {
    const b = docNode(f, 'example.org/sanitary/wall-basin'); const bd = getDoc(b); bd.tables.sizes.mustMatchRow = false;
    repin(f, b, bd); restamp(f, { source: true });
    const n = docNode(f, 'example.org/sanitary/wall-basin-catalog'); const d = getDoc(n);
    d.rows.B600.width.q = '610'; d.version = '2026.1.1'; repin(f, n, d); }],
  ['bake profile without Clearance while envelopes stay baked', 'caught', (f) => {
    f.data.find((n) => n.attributes?.[P + 'bakeProfile']).attributes[P + 'bakeProfile'] = { representations: ['Body'] }; }],
];

let bad = 0;
for (const [name, want, edit] of cases) {
  const f = structuredClone(original); edit(f);
  const r = verify(f); const got = r.fails ? 'caught' : 'ignored';
  if (got !== want) bad++;
  console.log(`${got === want ? 'ok  ' : 'FAIL'} ${name}: expected ${want}, ${r.checks} checks, ${r.fails} failures`);
}

// Evaluator rules, checked directly.
const basin = getDoc(docNode(original, 'example.org/sanitary/wall-basin'));
const handle = JSON.parse(readFileSync(`${EX}/lever-handle.json`, 'utf8'));
const ref = (name) => ({ op: 'ref', args: [name] });
const rose = handle.representations[0].ops.find((o) => o.id === 'rose');
const supply = structuredClone(basin.interface.ports.supply); delete supply.nominalSize;
const direct = [
  ['the handle rose extent evaluates from its canonical references', () => evaluator(handle, {}).ev(rose.x[1]) === 0.026],
  ['an unset optional input without a default cannot be read', () => throws(() => evaluator(basin, {}).ev(ref('tapHoleOffset')))],
  ['arithmetic on an unset input is an error', () => throws(() => evaluator(basin, {}).ev({ op: '+', args: [ref('tapHoleOffset'), { op: 'lit', args: [1] }] }))],
  ['isSet is false for an unset input', () => evaluator(basin, {}).ev({ op: 'isSet', args: [ref('tapHoleOffset')] }) === false],
  ['a null value reads the declared default', () => evaluator(basin, { width: null }).ev(ref('width')) === 0.6],
  ['a port without nominalSize evaluates and omits the field', () => !('nominalSize' in evalPort(supply, evaluator(basin, {}).ev))],
  ['lowering rejects a ref whose argument is not a name', () => throws(() => lower({ representations: [{ op: 'ref', args: [{ op: 'lit', args: ['x'] }] }] }))],
];
for (const [name, fn] of direct) {
  let pass = false; try { pass = fn(); } catch { pass = false; }
  if (!pass) bad++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}`);
}
console.log(`${cases.length + direct.length} cases, ${bad} disagreements`);
process.exitCode = bad ? 1 : 0;
