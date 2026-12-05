/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Mutation tests for verify.mjs and the small evaluator. Each case edits a copy of
// catalog-products.ifcx (or a definition) and states whether the change must be caught
// (verification fails) or correctly ignored (verification passes). Exits 1 if any case
// disagrees. Usage: node selftest.mjs <examples dir>
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { jcs, sha, digestOf, uuidv5, ID_NS, evaluator, evalPort, evalPorts, lower, runFlex, bakedNode, si, evaluationDigest, checkValues, RELEASES } from './lib.mjs';
import { verify, duplicateKey } from './verify.mjs';

const EX = process.argv[2] || '.';
// The source examples by declared release: v1.0, and later.
const V10_SOURCES = ['wall-basin.json', 'pipe-elbow.json', 'lever-handle.json'];
const LATER_SOURCES = ['casement-window.json', 'interior-door.json', 'wall.json', 'railing.json', 'stair.json'];
const original = JSON.parse(readFileSync(`${EX}/catalog-products.ifcx`, 'utf8'));
const P = 'ifcxparam::';
const docNode = (f, id) => f.data.find((n) => n.attributes?.[P + 'definition'] && JSON.parse(n.attributes[P + 'definition']).id === id);
const getDoc = (n) => JSON.parse(n.attributes[P + 'definition']);
const typeRow = (f, row) => f.data.find((n) => n.attributes?.[P + 'row'] === row);
const occurrence = (f, name) => f.data.find((n) => n.attributes?.['bsi::ifc::class']?.code === 'IfcBuildingStorey').children[name];
const node = (f, path) => f.data.find((n) => n.path === path);
const casement = JSON.parse(readFileSync(`${EX}/casement-in-wall.ifcx`, 'utf8'));
const windowOcc = (f) => f.data.find((n) => n.inherits?.windowType);
// Remove generated handle children of the window occurrence: edge, dependency pin and node.
const dropHandles = (f, ...names) => {
  const w = windowOcc(f); const gone = names.map((k) => w.children[k]);
  for (const k of names) { delete w.children[k]; delete w.attributes[P + 'derived'].dependencies.uses[k]; }
  f.data = f.data.filter((n) => !gone.includes(n.path));
};
const plainHost = (f) => f.data.find((n) => n.attributes?.[P + 'derived']?.baseKnown);
// Replace a baked node's attributes and rewrite its digest and path wherever they appear.
function rebake(f, n, attributes) {
  const { node: next, outputDigest } = bakedNode(attributes, n.inherits);
  const before = n.attributes[P + 'baked'].outputDigest; n.attributes = next.attributes;
  const text = JSON.stringify(f).split(before).join(outputDigest).split(n.path).join(next.path);
  Object.assign(f, JSON.parse(text));
}
// Edit a copy of the shared B600 Body mesh and rebake it.
function editMesh(f, fn) {
  const n = f.data.find((x) => x.attributes?.[P + 'baked'] && x.inherits?.material); const mesh = structuredClone(n.attributes['usd::usdgeom::mesh']);
  fn(mesh); rebake(f, n, { 'usd::usdgeom::mesh': mesh });
}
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
// Rewrite one embedded document in place and repin it.
const editDoc = (f, id, fn) => { const n = docNode(f, id); const d = getDoc(n); fn(d); repin(f, n, d); };
// Edit the wall-basin definition, repin it and restamp both hashes.
const narrowExpr = { op: '<', args: [{ op: 'ref', args: ['width'] }, { op: 'lit', args: [0.6, { length: 1 }] }] };
const editBasin = (f, fn) => { editDoc(f, 'example.org/sanitary/wall-basin', fn); restamp(f, { source: true }); };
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
// A load error whose message matches re, so a case tests the rule it names.
const rejects = (d, re) => { try { lower(d); return false; } catch (e) { return re.test(e.message); } };
// Remove the occurrences of one type row and the baked nodes only they listed.
function dropRowOccurrences(f, row) {
  const t = typeRow(f, row).path;
  const gone = new Set(f.data.filter((n) => Object.entries(n.inherits || {}).some(([k, p]) => k.endsWith('Type') && p === t)).map((n) => n.path));
  f.data = f.data.filter((n) => !gone.has(n.path));
  for (const n of f.data) for (const [k, p] of Object.entries(n.children || {})) if (gone.has(p)) delete n.children[k];
  const kept = new Set(f.data.flatMap((n) => (n.attributes?.[P + 'derived'] ? Object.values(n.children || {}) : [])));
  f.data = f.data.filter((n) => !n.attributes?.[P + 'baked'] || kept.has(n.path));
  return f;
}

const cases = [
  ['parameter: B600 width 0.60 to 0.61 m on the type node', 'caught', (f) => { typeRow(f, 'B600').attributes[P + 'value::org.example::sanitary.wall-basin::width'] = 0.61; }],
  ['vertex: shared B600 Body moved 1 mm', 'caught', (f) => {
    const n = f.data.find((x) => x.attributes?.[P + 'baked'] && x.inherits?.material); n.attributes['usd::usdgeom::mesh'].points[0][0] += 0.001; }],
  ['article cell edited in the embedded package, no repin', 'caught', (f) => {
    const n = docNode(f, 'example.org/sanitary/wall-basin-catalog'); const d = getDoc(n); d.rows.B600.articleNumber = 'WB-600-451';
    n.attributes[P + 'definition'] = jcs(d); }],
  ['article change released as a new package version, repinned, field copied', 'ignored', (f) => {
    editDoc(f, 'example.org/sanitary/wall-basin-catalog', (d) => { d.rows.B600.articleNumber = 'WB-600-451'; d.version = '2026.1.1'; });
    typeRow(f, 'B600').attributes[P + 'catalog'].articleNumber = 'WB-600-451'; }],
  ['article change repinned but the copied field left stale', 'caught', (f) => {
    editDoc(f, 'example.org/sanitary/wall-basin-catalog', (d) => { d.rows.B600.articleNumber = 'WB-600-451'; d.version = '2026.1.1'; }); }],
  ['label edited in the embedded definition, no repin', 'caught', (f) => {
    const n = docNode(f, 'example.org/sanitary/wall-basin'); const d = getDoc(n); d.inputs.width.label.en = 'Overall width';
    n.attributes[P + 'definition'] = jcs(d); }],
  ['label change repinned, inputsHash refreshed, sourceHash untouched', 'ignored', (f) => {
    editDoc(f, 'example.org/sanitary/wall-basin', (d) => { d.inputs.width.label.en = 'Overall width'; }); restamp(f); }],
  ['lookup cell edited in the embedded package, no repin', 'caught', (f) => {
    const n = docNode(f, 'example.org/pipe/copper-elbow-dims'); const d = getDoc(n); d.rows.dn25.od.q = '29';
    n.attributes[P + 'definition'] = jcs(d); }],
  ['lookup cell change repinned through the definition, sourceHash untouched', 'caught', (f) => {
    editDoc(f, 'example.org/pipe/copper-elbow-dims', (d) => { d.rows.dn25.od.q = '29'; d.version = '1.0.1'; }); restamp(f); }],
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
  ['manufacturer set to null in the basin definition and on its type nodes, repinned', 'caught', (f) => {
    editBasin(f, (d) => { d.manufacturer = null; });
    for (const n of f.data) if (n.attributes?.[P + 'catalog']?.manufacturer === 'Example Sanitary Ltd') n.attributes[P + 'catalog'].manufacturer = null; }],
  ['classification removed from the B600 type', 'caught', (f) => { delete typeRow(f, 'B600').attributes[P + 'classification']; }],
  ['property column value changed on the B600 type', 'caught', (f) => { typeRow(f, 'B600').attributes['bsi::ifc::prop::Description'] = 'other'; }],
  ['package width cell differs from the type value, mustMatchRow true', 'caught', (f) => {
    editDoc(f, 'example.org/sanitary/wall-basin-catalog', (d) => { d.rows.B600.width.q = '610'; d.version = '2026.1.1'; }); }],
  ['package width cell differs from the type value, mustMatchRow false', 'ignored', (f) => {
    editBasin(f, (d) => { d.tables.sizes.mustMatchRow = false; });
    editDoc(f, 'example.org/sanitary/wall-basin-catalog', (d) => { d.rows.B600.width.q = '610'; d.version = '2026.1.1'; }); }],
  ['bake profile without Clearance while envelopes stay baked', 'caught', (f) => {
    f.data.find((n) => n.attributes?.[P + 'bakeProfile']).attributes[P + 'bakeProfile'] = { representations: ['Body'] }; }],
  ['derived record removed from Basin_2, baked children kept', 'caught', (f) => { delete node(f, occurrence(f, 'Basin_2')).attributes[P + 'derived']; }],
  ['every derived record removed', 'caught', (f) => { for (const n of f.data) delete n.attributes?.[P + 'derived']; }],
  ['baked node that no record lists added to the file: a note, not a failure', 'ignored', (f) => {
    const mesh = structuredClone(f.data.find((n) => n.attributes?.[P + 'baked']).attributes['usd::usdgeom::mesh']); mesh.points[0][0] += 1;
    f.data.push(bakedNode({ 'usd::usdgeom::mesh': mesh }, {}).node); }, /^note: baked node .* is listed by no derived record$/],
  ['Basin_3 as a failed first evaluation: no record, no baked children', 'ignored', (f) => {
    const b3 = node(f, occurrence(f, 'Basin_3')); delete b3.attributes[P + 'derived']; delete b3.children;
    const kept = new Set(f.data.flatMap((n) => (n.attributes?.[P + 'derived'] ? Object.values(n.children || {}) : [])));
    f.data = f.data.filter((n) => !n.attributes?.[P + 'baked'] || kept.has(n.path)); }],
  ['bake profile removed from the project node', 'caught', (f) => {
    for (const n of f.data) delete n.attributes?.[P + 'bakeProfile']; }],
  ['project node removed', 'caught', (f) => { f.data = f.data.filter((n) => n.attributes?.['bsi::ifc::class']?.code !== 'IfcProject'); }],
  ['embedded definition replaced by text that is not JSON', 'caught', (f) => {
    docNode(f, 'example.org/sanitary/wall-basin').attributes[P + 'definition'] = '{not json'; }],
  ['data list missing', 'caught', (f) => { delete f.data; }],
  ['an occurrence carrying its own row is not exempt: record removed', 'caught', (f) => {
    const n = node(f, occurrence(f, 'Basin_2')); n.attributes[P + 'row'] = 'B600'; delete n.attributes[P + 'derived']; }],
  ['B500 occurrences removed: the type node is still a type node', 'ignored', (f) => { dropRowOccurrences(f, 'B500'); }],
  ['B500 occurrences removed and its classification removed', 'caught', (f) => {
    dropRowOccurrences(f, 'B500'); delete typeRow(f, 'B500').attributes[P + 'classification']; }],
  ['TypeName B700 on the B600 type node', 'caught', (f) => { typeRow(f, 'B600').attributes['bsi::ifc::prop::TypeName'] = 'B700'; }],
  ['a catalog field outside the list (certifiedBy)', 'caught', (f) => { typeRow(f, 'B600').attributes[P + 'catalog'].certifiedBy = 'x'; }],
  ['an unknown ifcx-param key (ifcxparam::verified)', 'caught', (f) => { typeRow(f, 'B600').attributes[P + 'verified'] = true; }],
  ['an unknown member in a derived record (signedBy)', 'caught', (f) => { node(f, occurrence(f, 'Basin_1')).attributes[P + 'derived'].signedBy = 'x'; }],
  ['an unpinned node whose record has inputsHash and no cuts passes as no plain host', 'caught', (f) => {
    const occ = node(f, occurrence(f, 'Basin_1')); const p = '11111111-2222-4333-8444-555555555555';
    f.data.push({ path: p, children: { Body: occ.children.Body }, attributes: { 'bsi::ifc::class': { code: 'IfcSanitaryTerminal', uri: 'x' },
      [P + 'derived']: { inputsHash: 'sha256-00', sourceHash: 'sha256-' + sha(jcs({ v: 'ifcx-param-source/1' })).slice(7),
        outputDigest: { Body: occ.attributes[P + 'derived'].outputDigest.Body }, evaluator: 'x' } } }); }],
  ['a definition uri that is not https, repinned', 'caught', (f) => {
    editBasin(f, (d) => { d.uri = 'javascript:alert(1)'; });
    for (const r of ['B500', 'B600']) typeRow(f, r).attributes[P + 'catalog'].uri = 'javascript:alert(1)'; }],
  ['a version that is not semantic versioning, repinned', 'caught', (f) => {
    editBasin(f, (d) => { d.version = '../x'; }); }],
  ['ifc.occurrence sets GlobalId and an enumeration value carries STEP syntax, repinned', 'caught', (f) => {
    editBasin(f, (d) => { d.ifc.occurrence = { GlobalId: { op: 'lit', args: ['37dHyDXJ5Q0wnRjmzEAHHu'] } }; }); }],
  ['an enumeration value with STEP syntax in ifc.type, repinned', 'caught', (f) => {
    editBasin(f, (d) => { d.ifc.type.PredefinedType = { op: 'lit', args: ['WASHHANDBASIN.,#999,.X'] }; }); }],
  ['transform and visibility on the material node a baked Body inherits', 'caught', (f) => {
    const m = node(f, f.data.find((n) => n.attributes?.[P + 'baked'] && n.inherits?.material).inherits.material);
    m.attributes['usd::xformop'] = { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [100, 0, 0, 1]] }; }],
  ['a baked mesh with out-of-range, negative and fractional indices, rebaked', 'caught', (f) => {
    editMesh(f, (mesh) => { mesh.faceVertexIndices.splice(-3, 3, 4294967295, -1, 0.5); }); }],
  ['a baked mesh with a two-coordinate point, rebaked', 'caught', (f) => { editMesh(f, (mesh) => { mesh.points[0] = [1, 2]; }); }],
  ['a value key for an undeclared input and one for a foreign definition, restamped', 'caught', (f) => {
    const a = typeRow(f, 'B600').attributes; a[P + 'value::org.example::sanitary.wall-basin::notDeclared'] = 'x'; a[P + 'value::com.evil::x::y'] = 1;
    restamp(f); }],
  ['a pinned record with baseKnown and no cuts', 'caught', (f) => { node(f, occurrence(f, 'Basin_1')).attributes[P + 'derived'].baseKnown = true; }],
  ['B600 width 600 mm outside a width range narrowed to 550 mm, default kept inside at 500 mm, repinned and restamped', 'caught', (f) => {
    editBasin(f, (d) => { d.inputs.width.range[1].q = '550'; d.inputs.width.default.q = '500'; }); }, /pass the range check/],
  ['ifc PredefinedType on the B600 type differs from the evaluated ifc.type', 'caught', (f) => {
    typeRow(f, 'B600').attributes[P + 'ifc'].type.PredefinedType = 'PEDESTAL'; }],
  ['a null ifc key on Basin_1, which declares no ifc.occurrence, is not absence', 'caught', (f) => { node(f, occurrence(f, 'Basin_1')).attributes[P + 'ifc'] = null; }],
  ['an error check width < 600 mm that the B600 occurrence fails, repinned and restamped', 'caught', (f) => {
    editBasin(f, (d) => { d.checks = { ...d.checks, narrow: { expr: narrowExpr, severity: 'error', message: { en: 'too wide' } } }; }); }, /error checks of .* allow geometry/],
  ['a warning check width < 600 mm that the B600 occurrence fails, repinned and restamped', 'ignored', (f) => {
    editBasin(f, (d) => { d.checks = { ...d.checks, narrow: { expr: narrowExpr, severity: 'warning', message: { en: 'wide' } } }; }); }],
  ['manufacturer and uri removed from the basin definition and from both type nodes, repinned', 'caught', (f) => {
    editBasin(f, (d) => { delete d.manufacturer; delete d.uri; });
    for (const r of ['B500', 'B600']) { const c = typeRow(f, r).attributes[P + 'catalog']; delete c.manufacturer; delete c.uri; } }, /catalog manufacturer and uri/],
  ['ifc key removed from the elbow type', 'caught', (f) => { delete elbowType(f).attributes[P + 'ifc']; }],
  ['the B600 type ifc key copied onto Basin_1, which declares no ifc.occurrence', 'caught', (f) => {
    node(f, occurrence(f, 'Basin_1')).attributes[P + 'ifc'] = structuredClone(typeRow(f, 'B600').attributes[P + 'ifc']); }],
].map(([name, want, edit, note]) => [name, want, edit, note, original]).concat([
  ['casement: generated child key with / and .., restamped', 'caught', (f) => {
    const w = windowOcc(f); const key = 'sash1/../x'; const old = w.children['handle:sash1']; const p = uuidv5(ID_NS, [w.path, 'handle', key].join('/'));
    delete w.children['handle:sash1']; w.children['handle:' + key] = p; node(f, old).path = p;
    const u = w.attributes[P + 'derived'].dependencies.uses; u['handle:' + key] = u['handle:sash1']; delete u['handle:sash1']; restamp(f, { source: true }); }],
  ['casement: a third handle the two-sash window does not produce, restamped', 'caught', (f) => {
    const w = windowOcc(f); const src = node(f, w.children['handle:sash1']); const p = uuidv5(ID_NS, [w.path, 'handle', 'sash3'].join('/'));
    f.data.push({ ...structuredClone(src), path: p }); w.children['handle:sash3'] = p;
    w.attributes[P + 'derived'].dependencies.uses['handle:sash3'] = src.attributes[P + 'ref'].digest; restamp(f, { source: true }); }],
  ['casement: a handle pinned to the window definition, restamped', 'caught', (f) => {
    const w = windowOcc(f); const t = node(f, w.inherits.windowType); const h = node(f, w.children['handle:sash1']);
    h.attributes[P + 'ref'] = { ...t.attributes[P + 'ref'] }; h.attributes[P + 'derived'].dependencies.definition = t.attributes[P + 'ref'].digest;
    w.attributes[P + 'derived'].dependencies.uses['handle:sash1'] = t.attributes[P + 'ref'].digest; restamp(f, { source: true }); }],
  ['casement: a plain host cut that names no opening, sourceHash refreshed', 'caught', (f) => {
    const r = plainHost(f).attributes[P + 'derived']; r.cuts.push({ child: 'missing', void: 'Void' });
    r.sourceHash = digestOf({ v: 'ifcx-param-source/1', base: r.outputDigest.BodyBase, cuts: r.cuts }); }, /resolves to an opening/],
  ['casement: a window occurrence with baseKnown and a cut that names no opening, restamped', 'caught', (f) => {
    const r = windowOcc(f).attributes[P + 'derived']; r.baseKnown = false; r.cuts = [{ child: 'missing', void: 'Void', digest: 'sha256-' + '0'.repeat(64), transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] }];
    restamp(f, { source: true }); }, /resolves to an opening/],
  ['casement: a window occurrence with baseKnown true and no BodyBase edge, restamped', 'caught', (f) => {
    const r = windowOcc(f).attributes[P + 'derived']; r.baseKnown = true; r.cuts = []; restamp(f, { source: true }); }, /BodyBase/],
  ['casement: an unconditional element child, which has no pin, repinned and restamped', 'ignored', (f) => {
    const w = windowOcc(f); const p = uuidv5(ID_NS, [w.path, 'e'].join('/'));
    editDoc(f, 'example.org/windows/casement', (d) => { d.representations[0].ops.push({ id: 'e', op: 'element', class: 'IfcMember' }); });
    f.data.push({ path: p, attributes: { 'bsi::ifc::class': { code: 'IfcMember', uri: 'x' } } }); w.children.e = p; restamp(f, { source: true }); }],
  ['casement: a repeat whose key repeats, with one stored child, repinned and restamped', 'caught', (f) => {
    editDoc(f, 'example.org/windows/casement', (d) => { d.representations[0].ops.find((o) => o.id === 'sash').key = { op: 'lit', args: ['sash1'] }; });
    dropHandles(f, 'handle:sash2'); restamp(f, { source: true }); }, /emits the generated child name .* twice/],
  ['casement: a repeat whose when is false has no children, repinned and restamped', 'ignored', (f) => {
    editDoc(f, 'example.org/windows/casement', (d) => { d.representations[0].ops.find((o) => o.id === 'sash').when = { op: 'lit', args: [false] }; });
    dropHandles(f, 'handle:sash1', 'handle:sash2'); restamp(f, { source: true }); }],
  ['casement: the sash repeat inside a second repeat is reported as unchecked, not checked against the inner repeat', 'caught', (f) => {
    editDoc(f, 'example.org/windows/casement', (d) => { const ops = d.representations[0].ops; const i = ops.findIndex((o) => o.id === 'sash');
      ops[i] = { id: 'outer', op: 'repeat', index: 'j', count: { op: 'lit', args: [1] }, max: 1, key: { op: 'lit', args: ['o'] }, when: { op: 'lit', args: [false] }, body: ops[i] }; });
    dropHandles(f, 'handle:sash1', 'handle:sash2'); restamp(f, { source: true }); }, /under a nested repeat or a conditional ancestor/],
  ['casement: an unconditional element child whose node is missing, repinned and restamped', 'caught', (f) => {
    const w = windowOcc(f);
    editDoc(f, 'example.org/windows/casement', (d) => { d.representations[0].ops.push({ id: 'e', op: 'element', class: 'IfcMember' }); });
    w.children.e = uuidv5(ID_NS, [w.path, 'e'].join('/')); restamp(f, { source: true }); }, /generated child e of .* resolves to a node/],
  ['casement: a type node edge named after an element under a conditional group, repinned and restamped', 'caught', (f) => {
    editDoc(f, 'example.org/windows/casement', (d) => {
      d.representations[0].ops.push({ id: 'g', op: 'group', when: { op: 'lit', args: [true] }, ops: [{ id: 'e', op: 'element', class: 'IfcMember' }] }); });
    const t = typeRow(f, 'W15H12'); t.children = { ...t.children, e: 'missing' }; restamp(f, { source: true }); }, /cannot check generated child e of .* under a nested repeat/],
  ['casement: a null classification on a type node whose definition has none is not absence', 'caught', (f) => { typeRow(f, 'W15H12').attributes[P + 'classification'] = null; }, /classification present exactly/],
  ['casement: the plain host record without cuts', 'caught', (f) => { delete plainHost(f).attributes[P + 'derived'].cuts; }],
  ['casement: a child named through a nested non-shared use (frame~handle:sash1)', 'caught', (f) => {
    const w = windowOcc(f); w.children['frame~handle:sash1'] = uuidv5(ID_NS, [w.path, 'frame', 'handle', 'sash1'].join('/')); }],
  ['casement: a non-shared use of a definition the file does not embed, repinned and restamped', 'caught', (f) => {
    editDoc(f, 'example.org/windows/casement', (d) => { d.representations[0].ops.push({ id: 'kit', op: 'use',
      ref: { definition: 'example.org/windows/kit@1.0.0', digest: 'sha256-' + '0'.repeat(64) } }); });
    restamp(f, { source: true }); }],
  ['casement: a non-shared use of a definition whose element sits under a conditional group, repinned and restamped', 'caught', (f) => {
    editDoc(f, 'example.org/hardware/lever-handle', (d) => { d.language = 'ifcx-param/1.1';
      d.representations[0].ops.push({ id: 'g', op: 'group', when: { op: 'lit', args: [true] }, ops: [{ id: 'e', op: 'element', class: 'IfcMember' }] }); });
    const h = docNode(f, 'example.org/hardware/lever-handle');
    editDoc(f, 'example.org/windows/casement', (d) => { d.representations[0].ops.push({ id: 'kit', op: 'use',
      ref: { definition: 'example.org/hardware/lever-handle@1.0.0', digest: sha(h.attributes[P + 'definition']) } }); });
    restamp(f, { source: true }); }, /under the non-shared use kit/],
  ['casement: OverallWidth in the occurrence ifc key differs from the evaluated width', 'caught', (f) => {
    windowOcc(f).attributes[P + 'ifc'].occurrence.OverallWidth = 1.6; }],
  ['casement: an ifc key on the plain host wall', 'caught', (f) => {
    plainHost(f).attributes[P + 'ifc'] = { occurrence: { PredefinedType: 'BOGUS' } }; }],
  ['casement: the window repinned as ifcx-param/1.0, restamped', 'caught', (f) => {
    editDoc(f, 'example.org/windows/casement', (d) => { d.language = 'ifcx-param/1.0'; }); restamp(f, { source: true }); }],
  ['casement: a handle record whose language differs from its definition', 'caught', (f) => {
    node(f, windowOcc(f).children['handle:sash1']).attributes[P + 'derived'].language = 'ifcx-param/1.1'; }],
  ['casement: empty ports in a handle record, whose definition declares none', 'caught', (f) => {
    node(f, windowOcc(f).children['handle:sash1']).attributes[P + 'derived'].ports = {}; }],
  ['casement: outputs in the record of the v1.0 handle', 'caught', (f) => {
    node(f, windowOcc(f).children['handle:sash1']).attributes[P + 'derived'].outputs = {}; }],
  ['casement: cuts and baseKnown in the record of the v1.0 handle', 'caught', (f) => {
    Object.assign(node(f, windowOcc(f).children['handle:sash1']).attributes[P + 'derived'], { cuts: [], baseKnown: false }); }],
  ['casement: unchanged', 'ignored', () => {}],
].map(([name, want, edit, note]) => [name, want, edit, note, casement]));

let bad = 0;
for (const [name, want, edit, note, base] of cases) {
  const f = structuredClone(base); edit(f);
  let r;
  try { r = verify(f); } catch (e) { bad++; console.log(`FAIL ${name}: verify crashed: ${e.message}`); continue; }
  const got = r.fails ? 'caught' : 'ignored';
  // A pinned node reported as a failed first evaluation must be one: never a type node.
  const typeReadAsFailed = name.startsWith('B500') && r.lines.some((l) => l.includes('failed first evaluation'));
  const noteMissing = note && !r.lines.some((l) => note.test(l));
  const pass = got === want && !typeReadAsFailed && !noteMissing;
  if (!pass) bad++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}: expected ${want}, ${r.checks} checks, ${r.fails} failures`);
}

// Evaluator rules, checked directly.
const basin = getDoc(docNode(original, 'example.org/sanitary/wall-basin'));
const handle = JSON.parse(readFileSync(`${EX}/lever-handle.json`, 'utf8'));
const ref = (name) => ({ op: 'ref', args: [name] });
const rose = handle.representations[0].ops.find((o) => o.id === 'rose');
const supply = structuredClone(basin.interface.ports.supply); delete supply.nominalSize;
const source = (f) => lower(JSON.parse(readFileSync(`${EX}/${f}`, 'utf8'))).doc;
const lowered = (doc) => lower({ inputs: {}, ...doc }).doc;
// Whether a document that declares release r loads.
const loads = (r, d) => !throws(() => lowered({ language: `ifcx-param/${r}`, ...d }));
const lit = (v) => ({ op: 'lit', args: [v] });
// The lowered AST of one expression, given as text (or any expression value), with optional enums.
const exprOf = (t, enums) => lowered({ ...(enums && { enums }), derived: { a: { type: 'string', expr: t } } }).derived.a.expr;
const window = JSON.parse(readFileSync(`${EX}/casement-in-wall.ifcx`, 'utf8'));
const isLit = (n, dim) => n.op === 'lit' && (dim ? n.args.length === 2 : n.args.length === 1);
const len = (q) => ({ q, u: 'm' });
const direct = [
  ['the handle rose extent evaluates from its canonical references', () => evaluator(handle, {}).ev(rose.x.args[1]) === 0.026],
  ['an unset optional input without a default cannot be read', () => throws(() => evaluator(basin, {}).ev(ref('tapHoleOffset')))],
  ['arithmetic on an unset input is an error', () => throws(() => evaluator(basin, {}).ev({ op: '+', args: [ref('tapHoleOffset'), { op: 'lit', args: [1] }] }))],
  ['isSet is false for an unset input', () => evaluator(basin, {}).ev({ op: 'isSet', args: [ref('tapHoleOffset')] }) === false],
  ['a null value reads the declared default', () => evaluator(basin, { width: null }).ev(ref('width')) === 0.6],
  ['a port without nominalSize evaluates and omits the field', () => !('nominalSize' in evalPort(supply, evaluator(basin, {}).ev))],
  ['lowering rejects a ref whose argument is not a name', () => throws(() => lowered({ derived: { a: { type: 'length', expr: { op: 'ref', args: [{ op: 'lit', args: ['x'] }] } } } }))],
  ['derived values and checks named step, max, label lower by position, not by name', () => {
    const d = lowered({ derived: { step: { type: 'length', expr: '= 1 m' }, max: { type: 'length', expr: 2 } }, checks: { label: { severity: 'error', expr: '= 1 < 2' } } });
    return isLit(d.derived.step.expr, true) && isLit(d.derived.max.expr) && d.checks.label.expr.op === '<'; }],
  ['use bindings named offset and code, a datum named index and a switch case named default lower by position', () => {
    const d = lowered({ datums: { index: { offset: 'left', by: '= 1 m' } }, representations: [{ identifier: 'Body', ops: [
      { op: 'use', id: 'h', slot: 's', values: { offset: 2, code: [1, '= 2 mm'] } },
      { op: 'switch', id: 'w', on: '= x', cases: { default: { op: 'place', of: ['h'], at: '= y' } } }] }] });
    const [use, sw] = d.representations[0].ops;
    return d.datums.index.offset === 'left' && isLit(d.datums.index.by, true) && isLit(use.values.offset) && isLit(use.values.code.args[1], true)
      && sw.cases.default.of[0] === 'h' && sw.cases.default.at.op === 'ref'; }],
  ['an AST node in an input default, range or step, a repeat max or a table cell is rejected', () => [
    { inputs: { w: { type: 'length', default: ref('x') } } }, { inputs: { w: { type: 'length', range: [len('1'), ref('x')] } } },
    { inputs: { w: { type: 'length', step: ref('x') } } },
    { inputs: {}, representations: [{ identifier: 'Body', ops: [{ op: 'repeat', id: 'r', count: 2, max: ref('x'), index: 'i', body: [] }] }] },
    { inputs: {}, tables: { t: { columns: { a: { role: 'lookup', type: 'length' } }, rows: { r: { a: ref('x') } } } } },
  ].every((d) => throws(() => lower(d)))],
  ['a use binding or property named op does not turn its map into an op', () => {
    const d = lowered({ properties: { op: '= 2' }, representations: [{ identifier: 'Body', ops: [
      { op: 'use', id: 'u', slot: 's', values: { op: 'left', name: 'x', max: '= 3' } }] }] });
    const v = d.representations[0].ops[0].values;
    return isLit(v.op) && isLit(v.name) && isLit(v.max) && isLit(d.properties.op); }],
  ['use values and properties keyed q and u, or enum and member, are id maps', () => {
    const d = lowered({ properties: { q: '= 1', u: '= 2' }, representations: [{ identifier: 'Body', ops: [
      { op: 'use', id: 'u', slot: 's', values: { q: '= 1', u: 'x' } }, { op: 'use', id: 'v', slot: 's', values: { enum: 'a', member: 'b' }, properties: { enum: '= 3', member: '= 4' } }] }] });
    const [u, v] = d.representations[0].ops;
    const is = (n, x) => isLit(n) && n.args[0] === x;
    return is(u.values.q, 1) && is(u.values.u, 'x') && is(v.values.enum, 'a') && is(v.properties.member, 4) && is(d.properties.u, 2); }],
  ['a string beginning with = in an input default or a table cell stays a string', () => {
    const d = lower({ inputs: { n: { type: 'string', default: '=x' } }, tables: { t: { rows: { r: { a: '=y' } } } } }).doc;
    return d.inputs.n.default === '=x' && d.tables.t.rows.r.a === '=y'; }],
  ['label, description and message stay as written on a representation, the interface, an anchor, ifc and an op', () => {
    const d = lowered({ checks: { c: { severity: 'error', expr: '= 1 < 2', message: 'm' } },
      representations: [{ identifier: 'Body', label: 'r', ops: [{ op: 'block', id: 'b', description: 'o' }] }],
      interface: { label: 'i', anchors: { a: { label: 'a', point: '= p' } } }, ifc: { type: { label: 't', PredefinedType: 'X' } } });
    return d.checks.c.message === 'm' && d.representations[0].label === 'r' && d.representations[0].ops[0].description === 'o'
      && d.interface.label === 'i' && d.interface.anchors.a.label === 'a' && d.interface.anchors.a.point.op === 'ref'
      && d.ifc.type.label === 't' && isLit(d.ifc.type.PredefinedType); }],
  ['a nested op and a port keep their structural members; type, name, function, domain, severity and message on an op are expressions', () => {
    const d = lowered({ representations: [{ identifier: 'Body', ops: [{ op: 'repeat', id: 's', body: { op: 'block', id: 't', kind: 'k',
      targetView: 'v', identifier: 'i', x: '= 1 m', type: '= 1 m', name: 'n', function: 'f', domain: 'd', severity: 's', message: '= 2' } }] }],
    interface: { ports: { p: { code: '1', domain: 'PIPE', flow: 'SINK', frame: '= f', size: '= 1 m' } } } });
    const t = d.representations[0].ops[0].body; const port = d.interface.ports.p;
    return ['op', 'id', 'kind', 'targetView', 'identifier'].every((k) => typeof t[k] === 'string')
      && ['name', 'function', 'domain', 'severity', 'message'].every((k) => isLit(t[k])) && isLit(t.type, true)
      && isLit(t.x, true) && isLit(port.code) && port.domain === 'PIPE' && isLit(port.size, true); }],
  ['a switch case and a void may be one op or a list of ops; an envelope is one op', () => {
    const ops = (id) => [{ op: 'block', id, x: '= 1 m' }];
    const d = lowered({ representations: [{ identifier: 'Body', ops: [{ op: 'switch', id: 'w', on: '= x', cases: { a: ops('a'), b: ops('b')[0] } }] }],
      interface: { voids: { v: ops('v') }, envelopes: { e: { ...ops('e')[0], kind: 'installation' } } } });
    const sw = d.representations[0].ops[0];
    return isLit(sw.cases.a[0].x, true) && isLit(sw.cases.b.x, true) && isLit(d.interface.voids.v[0].x, true) && isLit(d.interface.envelopes.e.x, true)
      && throws(() => lowered({ interface: { envelopes: { e: ops('e') } } })); }],
  ['a JSON array and the text [a, b] in an expression position lower to the same list node', () => {
    const d = lowered({ derived: { a: { type: 'length', expr: [0, { q: '1', u: 'm' }] }, b: { type: 'length', expr: '= [0, 1 m]' } } }).derived;
    return d.a.expr.op === 'list' && jcs(d.a.expr) === jcs(d.b.expr) && jcs(lowered({ derived: { a: d.a } }).derived.a.expr) === jcs(d.a.expr); }],
  ['expression text or an AST node in a structural member is rejected', () => [
    { representations: [{ identifier: 'Body', ops: [{ op: 'block', id: '= x' }] }] },
    { representations: [{ identifier: '= x', ops: [] }] },
    { interface: { ports: { p: { domain: ref('x'), size: '= 1 m' } } } },
    { derived: { a: { type: '= x', expr: 1 } } },
  ].every((d) => throws(() => lowered(d)))],
  ['expression text or an AST node nested in a structural member is rejected', () => [
    { representations: [{ identifier: 'Body', ops: [{ op: 'place', of: ['= x'] }] }] },
    { representations: [{ identifier: 'Body', ops: [{ op: 'place', of: [ref('x')] }] }] },
    { representations: [{ identifier: 'Body', ops: [{ op: 'use', id: 'u', ref: { definition: 'a/b', digest: '= x' } }] }] },
    { interface: { ports: { p: { domain: 'PIPE', size: '= 1 m', connectionTypes: ['= x'] } } } },
    { datums: { m: { mirror: 'a', about: ['= x'] } } },
  ].every((d) => throws(() => lowered(d)))],
  ['a default, range or step literal of another type than its input, or deg mixed with rad, is a load error', () => [
    { type: 'length', step: 0.1 }, { type: 'length', default: 0.6 }, { type: 'length', step: { q: '1', u: 'mm', x: 1 } }, { type: 'length', step: { q: '5', u: 'deg' } }, { type: 'integer', step: { q: '1', u: 'mm' } },
    { type: 'length', range: [0, { q: '1', u: 'm' }] }, { type: 'length', range: { q: '1', u: 'm' } }, { type: 'length', range: [{ q: '1', u: 'm' }] },
    { type: 'boolean', default: 5 }, { type: 'string', default: 3 }, { type: 'boolean', default: true, range: [1, 2] }, { type: 'boolean', default: true, step: 1 },
    { type: { enum: 'A' }, default: { enum: 'B', member: 'x' } }, { type: { enum: 'A' }, default: { enum: 'A', member: 'z' } },
    { type: 'angle', range: [{ q: '0', u: 'rad' }, { q: '2', u: 'rad' }], step: { q: '15', u: 'deg' } },
  ].every((w) => throws(() => lower({ enums: { A: ['x'], B: ['x'] }, inputs: { w: { optional: true, ...w } } })))
    && !throws(() => lower({ enums: { A: ['x'] }, inputs: { e: { type: { enum: 'A' }, default: { enum: 'A', member: 'x' } }, b: { type: 'boolean', default: false }, w: { type: 'length', optional: true, range: [{ q: '0.4', u: 'm' }, { q: '900', u: 'mm' }], step: { q: '10', u: 'mm' } }, n: { type: 'integer', optional: true, range: [1, 8], step: 1 } } }))],
  ['structural members of inputs and tables are checked; structural plain values pass', () => [
    { type: '= x' }, { type: 'length', optional: ref('b') }, { type: 'length', scope: '= s' }, { type: 'length', schedulable: ref('b') },
    { type: 'length', uri: '= u' }, { type: 'length', portCode: '= c' }, { type: 'length', displayUnit: ref('mm') },
    { type: 'length', ui: { group: ref('g') } },
  ].every((w) => throws(() => lower({ inputs: { w } })))
    && ['catalog', 'package', 'digest', 'mustMatchRow', 'keys', 'columns'].every((k) => throws(() => lower({ inputs: {}, tables: { t: { [k]: ['= x'] } } })))
    && lower({ inputs: { w: { type: { slot: 'IfcDoor' }, optional: true, displayUnit: 'mm', ui: { group: 'g', visible: '= true' } } },
      tables: { t: { keys: ['a'], columns: { a: { role: 'lookup', type: 'length' } }, mustMatchRow: true, rows: {} } } }).doc.inputs.w.ui.visible.op === 'lit'],
  ['an object in an expression position is rejected except a frame, a frame rotation and a mirror plane', () => {
    const block = (extra) => ({ representations: [{ identifier: 'Body', ops: [{ op: 'block', id: 'b', ...extra }] }] });
    const d = lowered({ ...block({ at: { origin: [0, 0, '= 1 m'], rotate: { axis: [1, 0, 0], angle: '= 1 rad' } } }),
      datums: { f: { frame: { origin: [0, 0, 0], rotate: { axis: [1, 0, 0], angle: '= 1 rad' } } } },
      interface: { ports: { p: { domain: 'PIPE', flow: 'SINK', size: '= 1 m', frame: { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 0] } } } } });
    const m = lowered({ representations: [{ identifier: 'Body', ops: [{ op: 'mirror', id: 'm', of: ['b'], plane: { x: '= 1 m' } }] }] });
    const b = d.representations[0].ops[0];
    return b.at.origin.op === 'list' && isLit(b.at.rotate.angle, true) && d.datums.f.frame.rotate.axis.op === 'list'
      && d.interface.ports.p.frame.axis.op === 'list' && isLit(m.representations[0].ops[0].plane.x, true)
      && [block({ x: { op: 'block', id: 'c' } }), block({ x: { foo: '= 1 m' } }), block({ material: { uri: 'https://example.org/m' } }),
        block({ at: { origin: { foo: 1 } } }), { properties: { P: { a: '= 1' } } }, { derived: { a: { type: 'length', expr: [{ op: 'block' }] } } },
      ].every((x) => throws(() => lowered(x))); }],
  ['a profile is one op, not a list', () => {
    const extrude = (profile) => ({ representations: [{ identifier: 'Body', ops: [{ op: 'extrude', id: 'e', depth: '= 1 m', profile }] }] });
    const p = { op: 'circle', radius: '= 1 m' };
    return isLit(lowered(extrude(p)).representations[0].ops[0].profile.radius, true) && throws(() => lowered(extrude([p]))); }],
  ['names, fields and lambda variables are identifiers; => is right-associative', () => {
    const l = exprOf('= map(b, x => y => x)').args[1];
    return ['= ;', '= a + *', '= a.1', '= a.true', '= 1 => 2', '= a + b => c', '= a.'].every((t) => throws(() => exprOf(t)))
      && l.op === 'lambda' && l.args[0] === 'x' && l.args[1].op === 'lambda' && l.args[1].args[0] === 'y' && l.args[1].args[1].args[0] === 'x'
      && jcs(exprOf('= host.thickness')) === jcs({ op: 'ref', args: ['host', 'thickness'] }); }],
  ['an unknown function name is a load error, in text and in canonical form', () =>
    throws(() => exprOf('= frobnicate(1, 2)'))
    && throws(() => exprOf({ op: 'frobnicate', args: [] }))
    && exprOf('= max(1, 2)').op === 'max'],
  ['a derived value is evaluated on demand: an error nothing reads does not fail a flex case', () => {
    const bad = { type: 'integer', expr: { op: '/', args: [lit(1), lit(0)] } };
    const flex = [{ values: {}, expect: { checks: { c: 'pass' } } }];
    const quiet = { inputs: {}, derived: { bad }, checks: { c: { expr: lit(true), severity: 'error' } }, flex };
    const read = { ...quiet, checks: { c: { expr: { op: '==', args: [ref('bad'), lit(1)] }, severity: 'error' } } };
    const r = evaluator(read, {}).run();
    return !runFlex(quiet)[0].problems.length && runFlex(read)[0].problems.length > 0
      && r.checks.c === 'fail' && /division by zero/.test(r.errors.c) && r.geometry === false; }],
  ['max and min take two or more arguments', () => {
    const ev = evaluator({ inputs: {} }, {}).ev;
    return ev({ op: 'max', args: [lit(1), lit(3), lit(2)] }) === 3 && ev({ op: 'min', args: [lit(2), lit(1), lit(3)] }) === 1
      && throws(() => ev({ op: 'max', args: [lit(1)] })) && throws(() => ev({ op: 'min', args: [] })); }],
  ['a context bound to null is unbound; a bare name reads a scalar context', () => {
    const doc = { inputs: {}, context: { host: {}, hand: {} } };
    const ev = (ctx, n) => evaluator(doc, {}, {}, ctx).ev(n);
    return ev({ host: null }, { op: 'isBound', args: [ref('host')] }) === false && throws(() => ev({ host: null }, { op: 'ref', args: ['host', 'thickness'] }))
      && ev({ hand: 'normal' }, ref('hand')) === 'normal' && throws(() => ev({}, ref('hand'))); }],
  ['a generated child edge that is not a path fails verification without a crash', () => [42, 'zz'].every((p) => {
    const f = structuredClone(window); f.data.find((n) => n.children?.['handle:sash1']).children['handle:sash1'] = p; return verify(f).fails > 0; })],
  ['a second entry for a node path fails verification, even when the later entry is valid', () => {
    const f = structuredClone(original); const t = typeRow(f, 'B600'); const bad = structuredClone(t);
    bad.attributes[P + 'ifc'] = { wrong: true }; f.data.splice(f.data.indexOf(t), 0, bad);
    return verify(f).lines.includes('FAIL each node path appears once'); }],
  ['a type node property the definition computes is checked on the type node itself', () => {
    const f = structuredClone(original); const t = typeRow(f, 'B600'); t.attributes['bsi::ifc::prop::Width'] += 1;
    return verify(f).lines.includes(`FAIL property bsi::ifc::prop::Width of type node ${t.path}`); }],
  ['mod is exact for safe integers whose product with the quotient passes 2^53', () => {
    const v = (t) => evaluator({ inputs: {} }, {}).ev(exprOf(t));
    return v('= mod(-9007199254740991, 3)') === 2 && v('= mod(9007199254740991, -3)') === -2 && v('= div(-9007199254740991, 3)') === -3002399751580331; }],
  ['importing verify.mjs from stdin (node -) does not run or crash it', () => spawnSync(process.execPath, ['-'],
    { input: `import(${JSON.stringify(new URL('./verify.mjs', import.meta.url).href)}).then(() => console.log('imported'))`, encoding: 'utf8' }).stdout.trim() === 'imported'],
  ['quantity literals take only exact decimals and known units', () =>
    ['0x10', '', ' 5', '1.2.3', '+1', '1e3', '.5', 5].every((q) => throws(() => si({ q, u: 'm' })))
    && ['constructor', 'toString', '__proto__'].every((u) => throws(() => si({ q: '1', u }))) && si({ q: '-0.5', u: 'mm' }) === -0.0005],
  ['a JSON number is an integer literal only when it is a safe integer; in text the lexeme decides', () => {
    const d = lowered({ derived: { a: { type: 'integer', expr: 1.0 }, b: { type: 'integer', expr: 2 ** 60 }, c: { type: 'integer', expr: 0.5 }, t: { type: 'integer', expr: '= 1.0' }, u: { type: 'integer', expr: '= 1' } } }).derived;
    return isLit(d.a.expr) && isLit(d.b.expr, true) && isLit(d.c.expr, true) && isLit(d.t.expr, true) && isLit(d.u.expr)
      && throws(() => lowered({ derived: { x: { type: 'integer', expr: '= 9007199254740993' } } })); }],
  ['a field path reads bound context; an unbound or undeclared path is an error', () => {
    const doc = { inputs: {}, context: { host: {} } };
    const host = (ctx, path) => evaluator(doc, {}, {}, ctx).ev({ op: 'ref', args: path });
    return host({ host: { thickness: 0.3 } }, ['host', 'thickness']) === 0.3 && throws(() => host({}, ['host', 'thickness']))
      && throws(() => host({ host: { thickness: 0.3 } }, ['host', 'width'])) && throws(() => host({}, ['other', 'thickness'])); }],
  ['a flex case expecting geometry while an error check fails disagrees', () => {
    const b = structuredClone(basin); delete b.flex[1].expect.geometry; return runFlex(b)[1].problems.length === 1; }],
  ['numerals have no leading zero, exponent, bare fraction or trailing point; unary minus folds with or without whitespace', () => {
    return ['= 01', '= 00.5', '= 1e3', '= .5', '= 1.', '= 0x10', '= [1, 2,]', '= min(1, 2,)'].every((t) => throws(() => exprOf(t)))
      && jcs(exprOf('= - 2 m')) === jcs(exprOf('= -2 m')) && jcs(exprOf('= - -2')) === jcs({ op: 'neg', args: [{ op: 'lit', args: [-2] }] })
      && jcs(exprOf('= 0.5')) === jcs({ op: 'lit', args: [0.5, {}] }); }],
  ['a unit name is a unit only after a numeral and builtin names are names outside a call', () => {
    return jcs(exprOf('= mm')) === jcs(ref('mm')) && jcs(exprOf('= host.mm')) === jcs({ op: 'ref', args: ['host', 'mm'] })
      && exprOf('= floor - 1 m').args[0].op === 'ref' && exprOf('= len / 2').args[0].op === 'ref' && isLit(exprOf('= 2 mm'), true); }],
  ['arity, literal-only arguments and list keys are checked at load, in untaken branches too', () => {
    return ['= if(true, 1)', '= if(false, sqrt(1, 2), 1)', '= min(1 m)', '= pow(x, -1)', '= pow(x, 2.0)', '= pow(x, a)',
      '= lookup(T, 1 m, "v", "exact")', '= lookup(T, [1 m], "v", "closest")', '= lookup(T, [k], v, "exact")', '= format(1.5, "#")',
      '= isSet(1)'].every((t) => throws(() => exprOf(t)))
      && throws(() => exprOf({ op: 'if', args: [lit(true), lit(1)] }))
      && exprOf('= pow(x, 2)').op === 'pow' && exprOf('= format(1.5, "0.0")').op === 'format'
      && lowered({ tables: { T: { keys: ['k'], columns: { k: { role: 'lookup', type: 'length' }, v: { role: 'lookup', type: 'length' } }, rows: {} } },
        derived: { a: { type: 'length', expr: '= lookup(T, [k], "v", "nearest")' } } }).derived.a.expr.op === 'lookup'; }],
  ['enum members are unordered and a bare or unknown enum name is an error; ordering takes numbers', () => {
    const e = (t) => exprOf(t, { DN: ['dn25', 'dn32'] });
    return ['= DN.dn25 < DN.dn32', '= DN.dn25 >= d', '= DN', '= DN.dn99'].every((t) => throws(() => e(t)))
      && e('= d != DN.dn25').op === '!=' && throws(() => evaluator({ inputs: {} }, {}).ev({ op: '<', args: [lit('a'), lit('b')] })); }],
  ['integer overflow is an error; a dimensionless quantity is not range-checked', () => {
    const v = (t) => evaluator({ inputs: {} }, {}).ev(exprOf(t));
    return throws(() => v('= 9007199254740991 + 1')) && throws(() => v('= 4294967296 * 4294967296')) && throws(() => v('= -9007199254740991 - 1'))
      && v('= 9007199254740991.0 + 1') === 9007199254740992 && v('= 2 * 3') === 6; }],
  ['an error in a check fails it with severity error and the other checks still run; severity is error or warning', () => {
    const doc = lowered({ inputs: { u: { type: 'length', optional: true } },
      checks: { w: { expr: '= u > 0 m', severity: 'warning' }, c: { expr: '= 1 < 2', severity: 'error' } } });
    const r = evaluator(doc, {}).run();
    return r.checks.w === 'fail' && r.checks.c === 'pass' && r.geometry === false
      && throws(() => lowered({ checks: { c: { expr: '= 1 < 2', severity: 'info' } } })); }],
  ['strings lower to NFC, a lone surrogate and a non-finite JSON number are errors, a field after parentheses is get', () => {
    return exprOf('= "e\u0301"').args[0] === '\u00e9' && lowered({ properties: { P: 'e\u0301' } }).properties.P.args[0] === '\u00e9'
      && throws(() => exprOf('= "\\ud800"')) && throws(() => exprOf(Infinity))
      && jcs(exprOf('= (x).y')) === jcs({ op: 'get', args: [ref('x'), 'y'] }) && jcs(exprOf('= x.y')) === jcs({ op: 'ref', args: ['x', 'y'] }); }],
  ['names of Object.prototype members are ordinary names, inputs, tables, context keys and rows', () => {
    const e = (t) => exprOf(t, { DN: ['dn25'] });
    const ev = (doc, n, ctx) => evaluator({ inputs: {}, ...doc }, {}, {}, ctx).ev(n);
    const f = structuredClone(original); typeRow(f, 'B600').attributes[P + 'row'] = 'constructor';
    return ['constructor', 'toString', 'valueOf', '__proto__'].every((x) => jcs(e(`= ${x}`)) === jcs(ref(x)))
      && jcs(e('= valueOf.x')) === jcs({ op: 'ref', args: ['valueOf', 'x'] }) && throws(() => e('= a constructor b'))
      && ev({ inputs: { toString: { type: 'length', optional: true } } }, { op: 'isSet', args: [ref('toString')] }) === false
      && ev({ context: { constructor: {} } }, { op: 'isBound', args: [ref('constructor')] }, {}) === false
      && throws(() => ev({ tables: {} }, { op: 'lookup', args: [ref('constructor'), { op: 'list', args: [] }, lit('v'), lit('exact')] }))
      && verify(f).lines.includes(`FAIL row constructor exists ${typeRow(f, 'constructor').path}`); }],
  ['only a spec evaluation error fails a check; a tool limitation propagates; a check failed by an error compares as failed in a flex case', () => {
    const check = (expr) => ({ inputs: { u: { type: 'length', optional: true } }, checks: { c: { severity: 'warning', expr } } });
    const unset = check({ op: '>', args: [ref('u'), { op: 'lit', args: [0, { m: 1 }] }] });
    return throws(() => evaluator(check({ op: 'len', args: [lit(1)] }), {}).run())
      && throws(() => evaluator(check({ op: 'lookup', args: [ref('t'), { op: 'list', args: [] }, lit('v'), lit('nearest')] }), {}).run())
      && evaluator(unset, {}).run().errors.c === 'unset input u'
      && runFlex({ ...unset, flex: [{ values: {}, expect: { checks: { c: 'fail' }, geometry: 'none' } }] })[0].problems.join() === ''
      && runFlex({ ...unset, flex: [{ values: {}, expect: { checks: { c: 'pass' }, geometry: 'none' } }] })[0].problems.join() === 'check c: expected pass, computed fail (unset input u)'
      && runFlex({ ...unset, flex: [{ values: {}, expect: {} }] })[0].problems.join() === 'evaluation ended in an error, but geometry is expected (check c: unset input u)'; }],
  ['a flex values key that names no input fails the case', () => {
    const doc = { inputs: { w: { type: 'length', default: len('1') } }, flex: [{ values: { v: len('2') }, expect: {} }, { values: { w: len('2') }, expect: {} }] };
    const [bad, good] = runFlex(lowered(doc));
    return bad.problems.join() === 'value v: not an input' && !good.problems.length; }],
  ['min, max, abs, if of integers and floor, ceil, round of a dimensionless value are range-checked integers', () => {
    const doc = { inputs: { n: { type: 'integer', default: 9007199254740991 }, w: { type: 'length', default: len('1') } } };
    const v = (t) => evaluator(lowered(doc), {}).ev(exprOf(t));
    return ['= max(n, 1) + 1', '= min(n, n) + 1', '= abs(n) + 1', '= if(true, n, 1) + 1', '= floor(n * 2.0)', '= ceil(9007199254740993.0)',
      '= round(n / 0.5)'].every((t) => throws(() => v(t)))
      && v('= floor(n * 2.0 * 1 m)') === 18014398509481982 && v('= if(true, 1.5, 1) + n') === 9007199254740992
      && v('= round(2.5)') === 2 && v('= round(3.5)') === 4 && v('= round(-2.5)') === -2 && v('= ceil(w / 0.3 m)') === 4; }],
  ['literal-only, structural and canonical string members lower to NFC; a lone surrogate there is an error', () => {
    const e = 'é';
    const d = lower({ inputs: { n: { type: 'string', default: e, label: { en: e } } }, tables: { t: { rows: { r: { a: e } } } }, label: { en: e },
      checks: { c: { expr: true, severity: 'error', message: { en: e } } }, context: { host: { from: 'parent', class: [e] } },
      representations: [{ identifier: 'Body', label: e, ops: [{ op: 'block', id: 'b', label: e }] }], derived: { x: { type: 'string', expr: lit(e) } } }).doc;
    return !jcs(d).includes('́') && jcs(d).includes('é')
      && [{ inputs: { n: { type: 'string', label: { en: '\ud800' } } } }, { inputs: {}, tables: { t: { rows: { r: { a: '\ud800' } } } } },
        { inputs: {}, derived: { x: { type: 'string', expr: lit('\ud800') } } }, { inputs: {}, label: '\ud800' }].every((x) => throws(() => lower(x))); }],
  ['a context declaration is structural', () =>
    [{ host: { from: '= x' } }, { host: { from: 'parent', provides: { t: { type: ref('x') } } } }].every((context) => throws(() => lowered({ context })))
    && lowered({ context: { cut: { kind: 'viewCut', required: false } } }).context.cut.kind === 'viewCut'],
  ['a canonical lit holds a safe integer or a finite double with a dimension, never {q, u}', () =>
    [{ op: 'lit', args: [{ q: '1', u: 'm' }, { m: 1 }] }, lit(0.5), lit(2 ** 60), { op: 'lit', args: [1, 'm'] }]
      .every((n) => throws(() => exprOf(n)))
    && isLit(exprOf(lit(-3))) && isLit(exprOf({ op: 'lit', args: [0.5, {}] }), true) && isLit(exprOf(lit({ q: '1', u: 'm' })), true)],
  ['only builtins are callable in text; operators and AST-only names in call position are load errors', () =>
    ['= +(1, 2)', '= neg(3)', '= lit(5)', '= lambda(x, y)', '= ref(x)', '= list(1)', '= get(x, "y")', '= ==(1, 1)', '= !(true)(1)']
      .every((t) => throws(() => exprOf(t)))
    && exprOf('= floor(1.5)').op === 'floor' && exprOf('= !(true)').op === '!' && exprOf('= -(1)').op === 'neg'],
  ['whitespace is space, tab, LF and CR; any other character is a load error', () =>
    ['= 1 + 2', '= 1 + 2', '= 1\f+ 2', '= 1\v+ 2', '= 1 % 2', '= "a', '= 1 + 2 '].every((t) => throws(() => exprOf(t)))
    && jcs(exprOf('= 1\t+\r\n2 ')) === jcs(exprOf('= 1 + 2'))],
  ['mod and div floor with the sign of the divisor; roundTo, approx, sqrt, pow, atan2, concat and format evaluate', () => {
    const v = (t) => evaluator({ inputs: {} }, {}).ev(exprOf(t));
    return v('= mod(-7, 2)') === 1 && v('= mod(7, -2)') === -1 && v('= div(-7, 2)') === -4 && throws(() => v('= mod(1, 0)'))
      && v('= roundTo(1.37 m, 200 mm)') === 1.4000000000000001 && v('= approx(1 m, 1.0005 m, 1 mm)') === true && v('= sqrt(4 m2)') === 2
      && throws(() => v('= sqrt(-1 m2)')) && v('= pow(2 m, 3)') === 8 && v('= atan2(1 m, 1 m)') === Math.atan2(1, 1)
      && v('= concat("a", "b", "c")') === 'abc' && v('= format(2.5, "0")') === '2' && v('= format(0.125, "0.00")') === '0.12'
      && v('= format(7, "000")') === '007' && v('= format(-0.004, "0.00")') === '0.00' && v('= format(1234.5, "00.0")') === '1234.5'; }],
  ['a step is tested exactly through integers: mod(round(length / 1 mm), 200) == 0 holds at 1400 mm', () => {
    const doc = lowered({ inputs: { length: { type: 'length', default: { q: '1400', u: 'mm' } } } });
    const v = (t) => evaluator(doc, {}).ev(exprOf(t));
    return v('= round(length / 200 mm) * 200 mm == length') === false && v('= mod(round(length / 1 mm), 200) == 0') === true; }],
  ['nearest and range lookups; a lookup on a catalog table or an unknown table is a load error', () => {
    const t = { keys: ['k'], columns: { k: { role: 'lookup', type: 'length' }, v: { role: 'lookup', type: 'integer' } }, rows: { a: { k: len('1'), v: 10 }, b: { k: len('2'), v: 20 }, c: { k: len('3'), v: 30 } } };
    const doc = (mode) => lowered({ tables: { t }, derived: { x: { type: 'integer', expr: `= lookup(t, [k], "v", "${mode}")` } }, inputs: { k: { type: 'length', default: len('2.5') } } });
    const at = (mode, k) => evaluator(doc(mode), { k }).ev(ref('x'));
    return at('nearest', 2.5) === 20 && at('nearest', 2.6) === 30 && at('range', 2.9) === 20 && at('range', 3) === 30 && throws(() => at('range', 0.5))
      && throws(() => at('exact', 2.5)) && throws(() => lowered({ tables: { t: { catalog: 'example.org/x' } }, derived: { x: { type: 'length', expr: '= lookup(t, [1], "v", "exact")' } } }))
      && throws(() => lowered({ derived: { x: { type: 'length', expr: '= lookup(u, [1], "v", "exact")' } } })); }],
  ['load errors: an extrude envelope, an unknown input type or member, a field of an input, a schedulable input without uri, an enum id "11", pow beyond 16', () => [
    { interface: { envelopes: { e: { kind: 'installation', op: 'extrude', profile: { op: 'circle', radius: '= 1 m' }, depth: '= 1 m' } } } },
    { interface: { envelopes: { e: { kind: 'clearance', op: 'block', x: '= [0 m, 1 m]' } } } },
    { inputs: {}, enums: { T: ['11'] } }, { inputs: {}, derived: { x: { type: 'integer', expr: '= pow(2, 17)' } } },
  ].every((d) => throws(() => lower(d))) && [
    [{ inputs: { w: { type: 'colour', optional: true } } }, /unknown input type/],
    [{ inputs: { w: { type: 'length', optional: true, allowed: [] } } }, /unknown member allowed/],
    [{ inputs: { t: { type: { enum: 'T' }, optional: true } }, enums: { T: ['a'] }, derived: { x: { type: 'string', expr: '= t.code' } } }, /t has no field code/],
    [{ inputs: { w: { type: 'length', optional: true, schedulable: true } } }, /schedulable input needs a uri/],
    [{ inputs: { w: { type: 'length', optional: true, uri: 'http://example.org/p' } } }, /not an absolute https URI/],
  ].every(([d, re]) => rejects(d, re)) && lowered({ inputs: { p: { type: 'power', default: { q: '1.2', u: 'kW' } } } }).inputs.p.type === 'power'],
  ['a document nested beyond the depth cap is a load error, not a crash', () => {
    let op = { op: 'block', id: 'b' }; for (let i = 0; i < 5000; i++) op = { op: 'group', id: `g${i}`, ops: [op] };
    let x = 1; for (let i = 0; i < 20000; i++) x = [x];
    return throws(() => lowered({ representations: [{ identifier: 'Body', ops: [op] }] })) && throws(() => lowered({ flex: x })); }],
  ['units kW, K, bar and l/s convert to SI', () => {
    const q = (u, v) => evaluator({ inputs: {} }, {}).ev(exprOf(lit({ q: v, u })));
    return q('kW', '1.5') === 1500 && q('K', '20') === 20 && q('bar', '3') === 300000 && q('l/s', '0.25') === 0.00025
      && jcs(exprOf(lit({ q: '1', u: 'l/s' })).args[1]) === jcs({ m: 3, s: -1 }); }],
  ['a port with when is absent when it is false; code and connectionTypes are expressions; a cable port may omit size', () => {
    const d = lowered({ inputs: { hood: { type: 'length', optional: true } }, interface: { ports: {
      a: { when: '= isSet(hood)', frame: '= f', domain: 'PIPE', flow: 'SINK', size: '= 1 m' },
      b: { frame: { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 0] }, domain: 'CABLE', flow: 'SINK', code: '= if(isSet(hood), "2", "1")',
        connectionTypes: ['https://example.org/ct'] } } } });
    const ports = evalPorts(d, evaluator(d, {}).ev);
    return jcs(Object.keys(ports)) === '["b"]' && ports.b.code === '1' && jcs(ports.b.connectionTypes) === '["https://example.org/ct"]' && !('size' in ports.b)
      && throws(() => lowered({ interface: { ports: { c: { frame: '= f', domain: 'PIPE', flow: 'SINK' } } } }))
      && throws(() => lowered({ interface: { ports: { c: { frame: '= f', domain: 'PIPE', flow: 'SINK', size: '= 1 m', bogus: 'x' } } } })); }],
  ['handedness reads as a bare name, normal by default', () => {
    const d = lowered({ derived: { m: { type: 'boolean', expr: '= handedness == "mirrored"' } } });
    return evaluator(d, {}).ev(ref('m')) === false && evaluator(d, {}, {}, { handedness: 'mirrored' }).ev(ref('m')) === true; }],
  ['a property may state a display unit; bare, mm and cm forms share one evaluation digest, at the top level and on an element op', () => {
    const d = lowered({ properties: { 'x::P': { expr: '= 1 m', displayUnit: 'mm' } } });
    const forms = ['= 1 m', { expr: '= 1 m', displayUnit: 'mm' }, { expr: '= 1 m', displayUnit: 'cm' }];
    const one = (make) => new Set(forms.map((p) => evaluationDigest(lowered(make({ 'x::P': p }))))).size === 1;
    return isLit(d.properties['x::P'].expr, true) && d.properties['x::P'].displayUnit === 'mm'
      && one((properties) => ({ properties }))
      && one((properties) => ({ representations: [{ identifier: 'Body', ops: [{ op: 'element', id: 'e', class: 'IfcMember', properties }] }] }))
      && throws(() => lowered({ properties: { 'x::P': { expr: '= 1 m', unit: 'mm' } } })); }],
  ['flex cases check ranges, steps, ports, properties and expected errors', () => {
    const base = { inputs: { w: { type: 'length', default: len('1'), range: [len('0.4'), len('3')], step: { q: '100', u: 'mm' } } },
      properties: { 'x::W': '= w' }, interface: { ports: { p: { frame: { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 0] }, domain: 'PIPE', flow: 'SINK', size: '= w' } } } };
    const run = (c) => runFlex(lowered({ ...base, flex: [c] }))[0].problems.length === 0;
    return run({ values: { w: len('3.25') }, expect: { error: 'range', geometry: 'none' } }) && run({ values: { w: len('1.45') }, expect: { error: 'step', geometry: 'none' } })
      && run({ values: { w: len('1.4') }, expect: { properties: { 'x::W': len('1.4') } } }) && !run({ values: { w: len('3.25') }, expect: {} })
      && !run({ values: { w: len('1.4') }, expect: { properties: { 'x::W': len('1.5') } } }) && !run({ values: { w: len('1.4') }, expect: { properties: { 'x::Q': len('1.4') } } })
      && run({ values: { w: len('1') }, expect: { ports: { p: { frame: { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 0] }, domain: 'PIPE', flow: 'SINK', size: 1 } } } })
      && !run({ values: { w: len('1') }, expect: { ports: {} } }); }],
  ['a rejected value or an error reaching a port or property means no geometry, whatever the case expects', () => {
    const base = { inputs: { w: { type: 'length', default: len('1'), range: [len('0.4'), len('3')] } },
      properties: { 'x::W': '= 1 / (w - 1 m)' }, interface: { ports: { p: { frame: { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 0] }, domain: 'PIPE', flow: 'SINK', size: '= 1 / (w - 2 m)' } } } };
    const run = (c) => runFlex(lowered({ ...base, flex: [c] }))[0].problems.length === 0;
    return run({ values: { w: len('3.25') }, expect: { error: 'range', geometry: 'none' } }) && !run({ values: { w: len('3.25') }, expect: { error: 'range' } })
      && run({ values: { w: len('1') }, expect: { error: 'evaluation', geometry: 'none' } }) && !run({ values: { w: len('1') }, expect: { error: 'evaluation' } })
      && run({ values: { w: len('2') }, expect: { error: 'evaluation', geometry: 'none' } }) && !run({ values: { w: len('2') }, expect: { error: 'evaluation' } })
      && run({ values: { w: len('1.5') }, expect: {} }) && !run({ values: { w: len('1.5') }, expect: { geometry: 'none' } }); }],
  ['after any evaluation error no port or property is written or compared; a case with a tool error reports only its tool errors, in any order', () => {
    const w = { w: { type: 'length', default: len('1'), range: [len('0'), len('3')] } };
    const n = { n: { type: 'string', default: 'ab' } };
    const problems = (d) => runFlex(lowered(d))[0].problems.sort().join('; ');
    const written = 'evaluation ended in an error, so no ports or properties are written, but the case expects some';
    const nonZero = { checks: { nonZero: { expr: '= w > 0 m', severity: 'error' } }, properties: { 'x::R': '= 1 m / w' } };
    const port = (size) => ({ frame: { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 0] }, domain: 'PIPE', flow: 'SINK', size });
    const ports = (order) => problems({ inputs: { ...w, ...n }, interface: { ports: Object.fromEntries(order.map((k) => [k, port({ u: '= len(n)', v: '= 1 m / (w - 1 m)' }[k])])) },
      flex: [{ values: {}, expect: { error: 'evaluation', geometry: 'none' } }] });
    return problems({ inputs: w, ...nonZero, flex: [{ values: { w: len('0') }, expect: { checks: { nonZero: 'fail' }, geometry: 'none' } }] }) === ''
      && problems({ inputs: w, ...nonZero, flex: [{ values: { w: len('0') }, expect: { checks: { nonZero: 'fail' }, geometry: 'none', properties: { 'x::R': len('1') } } }] }) === written
      && problems({ inputs: w, ...nonZero, flex: [{ values: { w: len('5') }, expect: { error: 'range', geometry: 'none', properties: { 'x::R': len('1') } } }] }) === written
      && problems({ inputs: { ...w, ...n }, derived: { d: { type: 'length', expr: '= w' } }, properties: { 'x::L': '= len(n)' },
        flex: [{ values: {}, expect: { derived: { d: len('1') } } }] }) === 'property x::L: evaluator does not implement len'
      && problems({ inputs: w, properties: { 'x::A': '= 1 m / (w - 1 m)', 'x::B': '= w' },
        flex: [{ values: { w: len('1') }, expect: { error: 'evaluation', geometry: 'none', properties: { 'x::B': len('7') } } }] }) === written
      && ports(['u', 'v']) === 'port u: evaluator does not implement len' && ports(['v', 'u']) === ports(['u', 'v'])
      && problems({ inputs: { ...w, ...n }, derived: { d: { type: 'length', expr: '= w' } }, checks: { c: { expr: '= len(n) > 0', severity: 'error' }, k: { expr: '= w > 0 m', severity: 'warning' } },
        flex: [{ values: {}, expect: { derived: { d: len('2') }, checks: { k: 'fail' } } }] }) === 'check c: evaluator does not implement len'
      && problems({ inputs: { ...w, ...n }, checks: { c: { expr: '= len(n) > 0', severity: 'error' } }, flex: [{ values: {}, expect: { checks: { c: 'pass' } } }] }) === 'check c: evaluator does not implement len'
      && problems({ inputs: { ...w, ...n }, checks: { c: { expr: '= len(n) > 0', severity: 'error' } }, flex: [{ values: {}, expect: { geometry: 'none' } }] }) === 'check c: evaluator does not implement len'
      && [true, 5, []].every((m) => problems({ inputs: w, ...nonZero, flex: [{ values: { w: len('0') }, expect: { checks: { nonZero: 'fail' }, geometry: 'none', ports: m } }] }) === written); }],
  ['a fault in one flex case stays in that case; a property that evaluates to undefined is compared', () => {
    const [bad, good] = runFlex({ inputs: {}, flex: [{ values: null, expect: {} }, { values: {}, expect: {} }] });
    return runFlex({ inputs: {}, checks: { c: null }, flex: [{ values: {}, expect: {} }] })[0].problems.join().startsWith('case: ')
      && bad.problems.length === 1 && bad.problems[0].startsWith('case: ') && good.problems.length === 0
      && runFlex({ inputs: {}, properties: { 'x::U': { op: 'lit', args: [undefined] } }, flex: [{ values: {}, expect: { properties: { 'x::U': 1 } } }] })[0].problems.join() === 'property x::U: expected 1, computed undefined'; }],
  ['a malformed expected literal, a __proto__ key, an unevaluable port and empty expectations are each reported once or not at all', () => {
    const w = { w: { type: 'length', default: len('1') } };
    const port = (size) => ({ frame: { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 0] }, domain: 'PIPE', flow: 'SINK', size });
    const proto = (v) => JSON.parse(`{"__proto__": ${JSON.stringify(v)}}`);
    const flex = (d, ...cases) => runFlex(lowered({ inputs: w, ...d, flex: cases })).map((r) => r.problems.join('; '));
    const [furlong, next] = flex({ properties: { 'x::W': '= w' } }, { values: {}, expect: { properties: { 'x::W': { q: '1', u: 'furlong' } } } }, { values: {}, expect: { properties: { 'x::W': len('2') } } });
    return furlong === 'property x::W: unknown unit furlong' && next === 'property x::W: expected 2, computed 1'
      && flex({ properties: proto('= w') }, { values: {}, expect: { properties: proto(len('2')) } })[0] === 'property __proto__: expected 2, computed 1'
      && flex({ interface: { ports: proto(port('= w')) } }, { values: {}, expect: { ports: proto({ ...port(1), size: 1 }) } })[0] === ''
      && flex({ inputs: { ...w, n: { type: 'string', default: 'ab' } }, interface: { ports: { u: port('= len(n)') } } }, { values: {}, expect: { ports: { u: {} } } })[0] === 'port u: evaluator does not implement len'
      && flex({ checks: { c: { expr: '= w > 1 m', severity: 'error' } } }, { values: {}, expect: { checks: { c: 'fail' }, geometry: 'none', ports: {}, properties: {} } })[0] === ''
      && [[], null, 5, true, [{ 'x::W': len('1') }], 'ab'].every((m) => flex({ properties: { 'x::W': '= w' } }, { values: {}, expect: { properties: m } })[0] === 'properties: expected a map')
      // Also once when the case ends in an error.
      && [[], null, 5].every((m) => flex({ checks: { c: { expr: '= w > 1 m', severity: 'error' } } }, { values: {}, expect: { checks: { c: 'fail' }, geometry: 'none', properties: m } })[0] === 'properties: expected a map')
      && flex({ properties: { q: '= w', u: '= w' } }, { values: {}, expect: { properties: { q: len('1'), u: len('1') } } })[0] === ''
      && flex({ derived: { d: { type: 'length', expr: '= w' } } }, { values: {}, expect: { derived: { q: len('1'), d: len('2') } } })[0] === 'd: expected 2, computed 1; derived q: not declared'
      && flex({ inputs: { w: { ...w.w, range: [len('0'), len('3')] } } }, { values: { w: len('5') }, expect: { error: 'range', geometry: 'none', derived: { q: len('1') } } })[0]
        === 'value rejected (range), so no derived values or checks are computed, but the case expects some; derived q: not declared'
      && flex({ inputs: { w: { ...w.w, range: [len('0'), len('3')] } }, properties: { 'x::W': '= w' }, interface: { ports: { p: port('= w') } } },
        { values: { w: len('1') }, expect: { error: 'range', ports: { p: {} }, properties: { 'x::W': len('7') } } })[0] === 'expected error range, got none'; }],
  ['identity load rules: id grammar, https classification uri, classification needs system and code', () => [
    { inputs: {}, id: 'Example.org/x' }, { inputs: {}, classification: [{ system: 'ETIM', code: 'EC1', uri: 'file:///etc/passwd' }] },
    { inputs: {}, classification: [{ system: 'ETIM' }] }, { inputs: {}, uri: 'https://user@example.org/x' },
  ].every((d) => throws(() => lower(d))) && lower({ inputs: {}, id: 'example.org/a/b', version: '1.0.0-rc.1' }).doc.version === '1.0.0-rc.1'],
  ['a JSON text with a duplicate member name is found; the example files have none', () =>
    duplicateKey('{"a": {"b": 1, "c": [{"d": 1}, {"d": 2}], "b": 2}}') === 'b' && duplicateKey('{"a": [{"x": 1}, {"x": 1}]}') === null
    && ['catalog-products.ifcx', 'casement-in-wall.ifcx'].every((f) => duplicateKey(readFileSync(`${EX}/${f}`, 'utf8')) === null)],
  ['truncated JSON is a parse error, not a hang: duplicateKey throws and verify.mjs exits 1 within its timeout', () => {
    const text = readFileSync(`${EX}/catalog-products.ifcx`, 'utf8').slice(0, 5000);
    const dir = mkdtempSync(join(tmpdir(), 'ifcx-param-')); const file = join(dir, 'truncated.ifcx'); writeFileSync(file, text);
    try {
      const r = spawnSync(process.execPath, [new URL('./verify.mjs', import.meta.url).pathname, file], { timeout: 5000 });
      return throws(() => duplicateKey(text)) && throws(() => duplicateKey('{"a": "abc')) && r.status === 1;
    } finally { rmSync(dir, { recursive: true, force: true }); } }],
  ['the step check covers every stepped type: angle, length with a base in another unit, integer', () => {
    const at = (inp, v) => checkValues(lowered({ inputs: { x: inp } }), { x: v });
    const deg = (q) => ({ q, u: 'deg' }); const elbow = { type: 'angle', default: deg('90'), range: [deg('15'), deg('90')], step: deg('15') };
    const mm = { type: 'length', default: len('1'), range: [len('0.4'), len('3')], step: { q: '5', u: 'mm' } };
    const n = { type: 'integer', default: 3, range: [1, 9], step: 2 };
    return at(elbow, si(deg('45'))) === null && at(elbow, si(deg('90'))) === null && at(elbow, si(deg('50'))) === 'step'
      && at(mm, 1.405) === null && at(mm, 1.4049) === 'step' && at(n, 5) === null && at(n, 4) === 'step'; }],
  ['a step of zero or below is a load error', () =>
    [{ q: '0', u: 'mm' }, { q: '-10', u: 'mm' }, 0].every((step) => throws(() => lowered({ inputs: { w: { type: 'length', default: len('1'), step } } })))
    && lowered({ inputs: { w: { type: 'length', default: len('1'), step: { q: '10', u: 'mm' } } } }).inputs.w.step.q === '10'],
  ['a derived value read inside a repeat does not see the repeat index', () => {
    const e = evaluator(lowered({ derived: { d: { type: 'length', expr: '= i * 1 m' } } }), {});
    return throws(() => e.evWith({ i: 2 }, ref('d'))) && throws(() => e.ev(ref('d'))); }],
  ['a row with a null key cell is skipped by nearest, range and exact lookups', () => {
    const t = { keys: ['k'], columns: { k: { role: 'lookup', type: 'length' }, v: { role: 'lookup', type: 'integer' } },
      rows: { z: { k: null, v: 0 }, a: { k: len('1'), v: 10 }, b: { k: len('2'), v: 20 } } };
    const at = (mode, k) => evaluator(lowered({ tables: { t }, inputs: { k: { type: 'length', default: len('1') } },
      derived: { x: { type: 'integer', expr: `= lookup(t, [k], "v", "${mode}")` } } }), { k }).ev(ref('x'));
    return at('nearest', 0.1) === 10 && throws(() => at('range', 0.5)) && at('exact', 2) === 20; }],
  ['a derived value, an interface output and a lookup or property column need a value type', () => [
    { derived: { a: { type: 'colour', expr: 1 } } }, { derived: { a: { expr: 1 } } }, { derived: { a: { type: { enum: 'Nope' }, expr: 1 } } },
    { interface: { outputs: { o: { type: 'colour', expr: 1 } } } },
    { tables: { t: { keys: ['k'], columns: { k: { role: 'lookup', type: 'colour' } }, rows: {} } } },
    { tables: { t: { columns: { p: { role: 'property', property: 'x::P' } }, rows: {} } } },
    { kind: 'package', for: 'example.org/a', columns: { k: { role: 'lookup', type: 'colour' } }, rows: {} },
  ].every((d) => rejects({ inputs: {}, ...d }, /is not a value type/))
    && lowered({ kind: 'package', for: 'example.org/a', columns: { k: { role: 'lookup', type: { enum: 'DN' } } }, rows: {} }).columns.k.type.enum === 'DN'],
  ['the window and door flex cases, which read host context, pass bit-exact', () =>
    ['casement-window.json', 'interior-door.json'].every((f) => runFlex(source(f)).every((r) => !r.problems.length))],
  ['a language other than the four release strings is a load error; each release string loads', () =>
    ['ifcx-param/1.4', 'ifcx-param/2.0', 'ifcx-param/1', 1].every((language) => throws(() => lowered({ language })))
    && RELEASES.every((r) => lowered({ language: `ifcx-param/${r}` }).language === `ifcx-param/${r}`)],
  ['in a v1.0 document a context member, on the definition or on a use op, and a field path are load errors; in v1.1 they load', () => {
    const v10 = { language: 'ifcx-param/1.0' }; const v11 = { language: 'ifcx-param/1.1' };
    const ctx = { context: { host: { from: 'parent' } } };
    const use = { representations: [{ identifier: 'Body', ops: [{ op: 'use', id: 'u', slot: 's', context: ['host'] }] }] };
    const field = { derived: { t: { type: 'length', expr: '= host.thickness' } } };
    return [ctx, use, field].every((d) => throws(() => lowered({ ...v10, ...d })) && !throws(() => lowered({ ...v11, ...d })))
      && lowered({ ...v10, derived: { m: { type: 'boolean', expr: '= handedness == "mirrored"' } } }).derived.m.expr.op === '=='; }],
  ['a shared use in a repeat body, at any depth, needs v1.1; an element there, nested or not, needs v1.3', () => {
    const rep = (body) => ({ representations: [{ identifier: 'Body', ops: [{ op: 'repeat', id: 'r', count: 2, max: 2, index: 'i', key: '= "k"', body }] }] });
    const shared = [{ op: 'use', id: 'u', slot: 's', shared: true }, { op: 'group', id: 'g', ops: [{ op: 'use', id: 'u', slot: 's', shared: true }] }];
    const element = [{ op: 'element', id: 'e', class: 'IfcMember' }, { op: 'group', id: 'g', ops: [{ op: 'element', id: 'e', class: 'IfcMember' }] },
      { op: 'repeat', id: 'q', count: 2, max: 2, index: 'j', key: '= "k"', body: { op: 'element', id: 'e', class: 'IfcMember' } }];
    return shared.every((b) => !loads('1.0', rep(b)) && loads('1.1', rep(b)))
      && element.every((b) => ['1.1', '1.2'].every((r) => rejects({ language: `ifcx-param/${r}`, inputs: {}, ...rep(b) }, /form elementInRepeat needs ifcx-param\/1\.3/)) && loads('1.3', rep(b)))
      && loads('1.0', rep({ op: 'use', id: 'u', slot: 's' })); }],
  ['each construct loads from its release and is a load error one release earlier', () => {
    const body = (...ops) => ({ representations: [{ identifier: 'Body', ops }] });
    const b = { op: 'block', id: 'b', x: '= [0 m, 1 m]', y: '= [0 m, 1 m]', z: '= [0 m, 1 m]' };
    const o = '= [0 m, 0 m, 0 m]';
    const cases = [
      ['1.1', { context: { cut: { kind: 'viewCut', provides: { height: { type: 'length' } } } } }],
      ['1.1', { datums: { a: { plane: 'x', at: '= 0 m' } } }],
      ['1.1', { interface: { outputs: { t: { type: 'length', expr: '= 1 m' } } } }],
      ['1.1', { interface: { voids: { v: b } } }],
      ['1.1', body({ op: 'line', id: 'l', from: '= [0 m, 0 m]', to: '= [1 m, 0 m]', class: 'cut' })],
      ['1.1', body({ op: 'use', id: 'u', slot: 's', context: '= [1]' })],
      ['1.1', { derived: { n: { type: 'boolean', expr: { op: 'isBound', args: [ref('cut')] } } } }],
      ['1.2', { inputs: { p: { type: 'path', optional: true } } }],
      ['1.2', { derived: { n: { type: 'length', expr: '= length(1)' } } }],
      ['1.2', body({ ...b, clips: '= []' })],
      ['1.2', body({ op: 'polyline3', id: 'a', path: '= 1' })],
      ['1.2', { context: { base: { kind: 'level', provides: { elevation: { type: 'length' } } } } }],
      ['1.2', { context: { cut: { kind: 'viewCut', max: 8 } } }],
      ['1.2', { context: { j: { kind: 'joins' } } }],
      ['1.3', body({ ...b, at: { origin: o, rotate: { axis: '= [0, 0, 1]', angle: '= 10 deg' } } })],
      ['1.3', { datums: { f: { frame: { origin: o, axis: '= [0, 0, 1]', refDirection: '= [1, 0, 0]' } }, a: { plane: 'x', at: '= 0 m', in: 'f' } } }],
    ];
    return cases.every(([r, d]) => loads(r, d) && !loads(RELEASES[RELEASES.indexOf(r) - 1], d));
  }],
  ['member lists are closed in every release; a document with no language gets no release check', () => {
    const body = (...ops) => ({ representations: [{ identifier: 'Body', ops }] });
    const docs = [{ bogus: 1 }, body({ op: 'block', id: 'b', bogus: '= 1' }), body({ op: 'fill', id: 'f' }), { interface: { bogus: {} } },
      { datums: { a: { plane: 'x', at: '= 0 m', bogus: 'x' } } }, { context: { c: { kind: 'viewCut', bogus: true } } },
      { context: { c: { kind: 'storey' } } }, { context: { c: { from: 'level' } } }, { context: { c: { kind: 'parent' } } },
      { flex: [{ values: {}, context: { host: {} }, expect: {} }] }, { flex: [{ values: {}, context: { declared: {} }, expect: {} }] }];
    const ast = { op: 'ref', args: ['x'] };
    // Shape rules that hold with or without a declared release.
    if (![{ context: { c: {} } }, { context: { c: null } }, { context: { c: 'parent' } }, { context: { c: { from: null } } }, { context: { c: { kind: 5 } } },
      { context: { c: { kind: ['viewCut'] } } }, { context: { c: { from: 'parent', kind: 'viewCut' } } }, { context: { handedness: { kind: 'viewCut' } } },
      { context: [{ kind: 'viewCut' }] }, { context: 5 }, { flex: { a: {} } }, { flex: [5] }, { flex: [{}] }, { flex: [null] },
      { flex: [{ values: {}, expect: {}, context: [] }] }, { tables: [] }, { tables: { t: [] } }, { tables: { t: { label: ast } } },
      { tables: { t: { description: ast } } }, { kind: 'package', keys: [ast] }, { kind: 'package', for: ast }, { label: ast }, { description: { en: ast } },
      { enums: { E: [{ id: 'a', label: ast }] } }, { enums: { E: [{ id: 'a', code: ast }] } }, { kind: ast }, { kind: '= package' }, { class: '= x' }, { licence: '= x' },
      { classification: [{ system: 's', code: 'c', version: ast }] }, { classification: '= s' }, { classification: [null] }, { frameConvention: '= x' }, { manufacturer: ast }, { kind: 'package', for: '= x' }, { kind: 'package', keys: ['= x'] }, { flex: [{ values: { a: ast }, expect: {} }] }, { migrations: [{ from: '1.0.0', steps: [ast] }] },
      { tables: { t: { note: 1 } } }, { kind: 'package', rows: { r: { a: ast } } }, { kind: 'package', columns: { c: { note: ast } } },
    ].every((d) => throws(() => lowered(d)) && !loads('1.3', d))) return false;
    // Free text may begin with `=`; a path names a list item with brackets.
    const text = { classification: [{ system: 'IEC 81346-12', code: '=J1' }], disclaimer: { en: '= approx.' }, label: { en: '= x' }, manufacturer: '= Co' };
    const kept = lowered({ language: 'ifcx-param/1.0', ...text });
    if (!Object.keys(text).every((k) => jcs(kept[k]) === jcs(text[k]))) return false;
    try { lowered({ language: 'ifcx-param/1.0', ...body({ op: 'block', id: 'b', x: '= a.b' }) }); return false; } catch (e) { if (!e.message.startsWith('representations[0].ops[0].x: ')) return false; }
    try { lowered({ language: 'ifcx-param/1.3', ...body({ op: ['block'], id: 'b' }) }); return false; } catch (e) { if (!e.message.includes('representations[0].ops[0]: op ["block"] is in no release')) return false; }
    return docs.every((d) => RELEASES.every((r) => !loads(r, d)))
      && docs.slice(1, 3).every((d) => !throws(() => lowered(d)))
      && !throws(() => lowered({ language: 'ifcx-param/1.0', flex: [{ values: {}, context: { handedness: 'mirrored' }, expect: {} }] })); }],
  ['a document that declares a later release than its constructs need gets a lint warning and loads', () => {
    const w = (d) => lower({ inputs: {}, ...d }).warnings;
    return w({ language: 'ifcx-param/1.2', datums: { a: { plane: 'x', at: '= 0 m' } } }).length === 1
      && w({ language: 'ifcx-param/1.1', datums: { a: { plane: 'x', at: '= 0 m' } } }).length === 0 && w({}).length === 0
      && [...V10_SOURCES, ...LATER_SOURCES]
        .every((f) => lower(JSON.parse(readFileSync(`${EX}/${f}`, 'utf8'))).warnings.length === 0); }],
  ['a frame or mirror plane of the wrong shape is a load error in every release, `rotate` before v1.3, and an enum member needs an id', () => {
    const b = { op: 'block', id: 'b', x: '= [0 m, 1 m]', y: '= [0 m, 1 m]', z: '= [0 m, 1 m]' };
    const o = '= [0 m, 0 m, 0 m]'; const rot = { origin: o, rotate: { axis: '= [0, 0, 1]', angle: '= 10 deg' } };
    const body = (...ops) => ({ representations: [{ identifier: 'Body', ops }] });
    const port = (frame) => ({ interface: { ports: { p: { frame, domain: 'PIPE', flow: 'SINK', size: '= 1 m' } } } });
    return [body({ ...b, at: { origin: o, bogus: '= 1' } }), body(b, { op: 'mirror', id: 'm', of: ['b'], plane: { x: '= 0 m', q: '= 0 m' } }),
      body(b, { op: 'mirror', id: 'm', of: ['b'], plane: {} }), port({ origin: o, bogus: '= 1' })]
      .every((d) => ['ifcx-param/1.0', 'ifcx-param/1.3'].every((language) => throws(() => lower({ language, ...d }))))
      && ['ifcx-param/1.0', 'ifcx-param/1.1', 'ifcx-param/1.2'].every((language) => throws(() => lower({ language, ...body({ ...b, at: rot }) })) && throws(() => lower({ language, ...port(rot) })))
      && !throws(() => lower({ language: 'ifcx-param/1.3', ...body({ ...b, at: rot }) })) && !throws(() => lower({ language: 'ifcx-param/1.3', ...port(rot) }))
      && throws(() => lower({ language: 'ifcx-param/1.3', ...body({ ...b, at: { origin: o, rotate: { axis: '= [0, 0, 1]', angle: '= 10 deg', bogus: '= 1' } } }) }))
      && ['ifcx-param/1.1', 'ifcx-param/1.3'].every((language) => throws(() => lower({ language, interface: { voids: { v: { ...b, at: { origin: o, bogus: '= 1' } } } } }))
        && throws(() => lower({ language, datums: { f: { frame: { origin: o, bogus: '= 1' } } } })))
      && throws(() => lower({ language: 'ifcx-param/1.0', interface: { envelopes: { e: { ...b, kind: 'installation', at: rot } } } }))
      && [[{ label: { en: 'x' } }], [1], [{ id: 5 }], { a: 1 }].every((E) => throws(() => lower({ enums: { E } }))) && throws(() => lower({ enums: null }));
  }],
  ['in a v1.0 document a member, op, op member, input type or builtin outside the v1.0 lists is a load error', () => [
    { datums: { a: { plane: 'x', at: '= 0 m' } } }, { interface: { voids: { v: { op: 'block', id: 'b' } } } },
    { interface: { outputs: { t: { type: 'length', expr: '= 1 m' } } } },
    { representations: [{ identifier: 'Body', ops: [{ op: 'line', id: 'l', from: '= [0 m, 0 m]', to: '= [1 m, 0 m]' }] }] },
    { representations: [{ identifier: 'Body', ops: [{ op: 'block', id: 'b', x: '= [0 m, 1 m]', clips: '= []' }] }] },
    { inputs: { p: { type: 'path', optional: true } } }, { derived: { n: { type: 'length', expr: '= length(1)' } } },
  ].every((d) => throws(() => lowered({ language: 'ifcx-param/1.0', ...d })))],
  ['the v1.0 examples load as v1.0; each later-release example fails to load when it declares ifcx-param/1.0', () =>
    V10_SOURCES.every((f) => source(f).language === 'ifcx-param/1.0')
    && LATER_SOURCES.every((f) => {
      const d = JSON.parse(readFileSync(`${EX}/${f}`, 'utf8')); return d.language !== 'ifcx-param/1.0' && throws(() => lower({ ...d, language: 'ifcx-param/1.0' })); })],
  ['a reversed range, or a default outside its range or off its step, is a load error; bounds are inclusive', () => {
    const w = (extra) => ({ inputs: { w: { type: 'length', ...extra } } });
    const deg = (q) => ({ q, u: 'deg' });
    return [w({ default: len('1'), range: [len('2'), len('0.5')] }), w({ default: len('3'), range: [len('0.5'), len('2')] }),
      w({ default: len('1.05'), range: [len('0.5'), len('2')], step: { q: '100', u: 'mm' } }), w({ default: len('1.05'), step: { q: '100', u: 'mm' } }),
      { inputs: { a: { type: 'angle', default: deg('50'), range: [deg('15'), deg('90')], step: deg('15') } } },
      { inputs: { n: { type: 'integer', default: 4, range: [1, 9], step: 2 } } }].every((d) => throws(() => lowered(d)))
      && !throws(() => lowered(w({ default: len('2'), range: [len('0.5'), len('2')], step: { q: '100', u: 'mm' } })))
      && !throws(() => lowered(w({ default: len('0.5'), range: [len('0.5'), len('0.5')] }))); }],
  ['a window type takes PartitioningType but not Sizeable, ConstructionType or OperationType, which IfcWindowType lacks', () =>
    ['Sizeable', 'ConstructionType', 'OperationType'].every((k) => throws(() => lowered({ class: 'IfcWindow', ifc: { type: { [k]: '= "X"' } } })))
    && !throws(() => lowered({ class: 'IfcWindow', ifc: { type: { PartitioningType: '= "SINGLE_PANEL"' } } }))],
  ['lowering writes every enum member as an object; a string member and {id} give one canonical document', () => {
    const a = lowered({ enums: { E: ['x', { id: 'y', label: { en: 'Y' } }] } }); const b = lowered({ enums: { E: [{ id: 'x' }, { id: 'y', label: { en: 'Y' } }] } });
    return jcs(a) === jcs(b) && jcs(a.enums.E[0]) === '{"id":"x"}' && jcs(lowered(a)) === jcs(a); }],
  ['a representation identifier loads from its release; any other identifier is in no release', () => {
    const rep = (identifier) => ({ representations: [{ identifier, ops: [] }] });
    return ['Body', 'Clearance'].every((i) => loads('1.0', rep(i)))
      && ['FootPrint', 'Annotation'].every((i) => !loads('1.0', rep(i)) && loads('1.1', rep(i)))
      && !loads('1.1', rep('Axis')) && loads('1.2', rep('Axis'))
      && ['Plan', 'body', 5].every((i) => RELEASES.every((r) => !loads(r, rep(i))))
      && rejects({ language: 'ifcx-param/1.1', inputs: {}, representations: [{ identifier: 'Body', ops: [{ op: 'element', id: 'e', class: 'IfcMember', representations: [{ identifier: 'Axis', ops: [] }] }] }] },
        /identifier Axis needs ifcx-param\/1\.2/); }],
  ['the members of an anchor and of an interface output are closed lists', () =>
    [{ interface: { anchors: { a: { point: '= [0 m, 0 m, 0 m]', foo: 1 } } } }, { interface: { anchors: { a: { point: '= [0 m, 0 m, 0 m]', expr: '= 1' } } } },
      { interface: { outputs: { t: { type: 'length', expr: '= 1 m', foo: 1 } } } }, { interface: { outputs: { t: { type: 'length', expr: '= 1 m', point: '= 1' } } } }]
      .every((d) => throws(() => lowered({ language: 'ifcx-param/1.1', ...d })) && throws(() => lowered(d)))],
  ['label and description are literal-only members of every part that lists members, a datum, a context, a port, an enum member, an anchor and an output included', () => {
    const t = { label: { en: '= x' }, description: '= y' };
    const f = '= [0 m, 0 m, 0 m]';
    const d = lowered({ language: 'ifcx-param/1.1', enums: { E: [{ id: 'a', ...t }] },
      context: { host: { from: 'parent', ...t } }, datums: { a: { plane: 'x', at: '= 0 m', ...t } },
      interface: { anchors: { p: { point: f, ...t } }, outputs: { o: { type: 'length', expr: '= 1 m', ...t } },
        ports: { w: { frame: { origin: f }, domain: 'PIPE', flow: 'SINK', size: '= 1 m', ...t } } } });
    const parts = [d.enums.E[0], d.context.host, d.datums.a, d.interface.anchors.p, d.interface.outputs.o, d.interface.ports.w];
    return parts.every((x) => jcs({ label: x.label, description: x.description }) === jcs(t))
      && throws(() => lowered({ language: 'ifcx-param/1.1', context: { host: { from: 'parent', label: { op: 'ref', args: ['x'] } } } })); }],
  ['a use op\'s values and properties are id maps; one expression for the whole map is a load error', () => {
    const use = (values) => ({ representations: [{ identifier: 'Body', ops: [{ op: 'use', id: 'u', slot: 's', values }] }] });
    const el = (properties) => ({ representations: [{ identifier: 'Body', ops: [{ op: 'element', id: 'e', class: 'IfcMember', properties }] }] });
    return [use('= w'), use(['= w']), { properties: '= w' }, { properties: ['= w'] }, el('= w'), { properties: { op: 'ref', args: ['w'] } }]
      .every((d) => throws(() => lowered(d)))
      && !throws(() => lowered({ ...use({ a: '= 1' }), properties: { 'x::P': '= 1' } })); }],
  ['inputs, each input and an input\'s ui that are not objects are load errors, not rewritten into maps', () =>
    [{ inputs: [{ type: 'length', default: len('1') }] }, { inputs: null }, { inputs: 'ab' }, { inputs: { w: 5 } }, { inputs: { w: null } },
      { inputs: { w: { type: 'length', default: len('1'), ui: '= ab' } } }, { inputs: { w: { type: 'length', default: len('1'), ui: ['= x'] } } },
      { inputs: { w: { type: 'length', default: len('1'), ui: 5 } } }]
      .every((d) => { try { lower(d); return false; } catch (e) { return e.message.startsWith('inputs'); } })],
  ['a field path on an input of any type, a derived value, a table, an enum or a datum is a load error; on a context it loads', () => {
    const v = (expr, extra) => ({ language: 'ifcx-param/1.2', ...extra, derived: { ...extra?.derived, r: { type: 'length', expr } } });
    const ctx = { context: { host: { from: 'parent', provides: { thickness: { type: 'length' } } } } };
    return [
      v('= m.ref', { inputs: { m: { type: 'material', default: { uri: 'https://example.org/m' } } } }),
      v('= s.definition', { inputs: { s: { type: { slot: { class: 'IfcMember' } }, optional: true } } }),
      v('= p.start', { inputs: { p: { type: 'path', optional: true } } }),
      v('= w.x', { inputs: { w: { type: 'length', default: len('1') } } }),
      v('= a.x', { datums: { a: { plane: 'x', at: '= 0 m' } } }),
      v('= q.x', { derived: { q: { type: 'length', expr: '= 1 m' } } }),
    ].every((d) => throws(() => lower(d))) && !throws(() => lower(v('= host.thickness', ctx))); }],
  ['a field path on handedness, or on a repeat index in its key or body, is a load error; in its count and after the repeat the index name is free', () => {
    const rep = (index, x, y = '= 1 m') => ({ language: 'ifcx-param/1.1', representations: [{ identifier: 'Body',
      ops: [{ op: 'repeat', id: 'r', index, count: 2, max: 2, body: { op: 'block', id: 'b', x, y, z: '= 1 m' } }, { op: 'block', id: 'c', x: '= 1 m', y, z: '= 1 m' }] }] });
    const ctx = { context: { i: { from: 'parent', provides: { x: { type: 'length' } } } } };
    // Repeat i with members replaced, then a sibling block whose y is given.
    const at = (members, y = '= 1 m') => ({ language: 'ifcx-param/1.1', inputs: {}, representations: [{ identifier: 'Body', ops: [
      { op: 'repeat', id: 'r', index: 'i', count: 2, max: 2, body: { op: 'block', id: 'b', x: '= 1 m', y: '= 1 m', z: '= 1 m' }, ...members },
      { op: 'block', id: 'c', x: '= 1 m', y, z: '= 1 m' }] }] });
    return throws(() => lower({ language: 'ifcx-param/1.1', inputs: {}, properties: { 'x::P': '= handedness.x' } }))
      && throws(() => lower({ inputs: {}, ...rep('i', '= i.x') })) && !throws(() => lower({ inputs: {}, ...rep('i', '= 1 m') }))
      && !throws(() => lower({ inputs: {}, ...ctx, ...rep('j', '= 1 m', '= i.x') }))
      && throws(() => lower(at({ key: '= i.x' })))
      // These two load only because the tools do not check undeclared names; revisit when they do.
      && !throws(() => lower(at({ count: '= i.x' }))) && !throws(() => lower(at({}, '= i.x'))); }],
  ['a lambda is a variable name and a body that is a node, a typed literal, a list, a number or a boolean', () => {
    const lambda = (args) => () => lowered({ language: 'ifcx-param/1.2', derived: { r: { type: 'length', expr: { op: 'map', args: [{ op: 'list', args: [] }, { op: 'lambda', args }] } } } });
    const malformed = (args) => { try { lambda(args)(); return false; } catch (e) { return e.message.startsWith('malformed lambda'); } };
    return ['y', null, { a: 1 }].every((body) => malformed(['x', body])) && malformed([5, { op: 'lit', args: [1] }])
      && [5, true, [], [1, 2], { q: '1', u: 'm' }, { op: 'lit', args: [1] }].every((body) => !throws(lambda(['x', body])))
      && lambda(['x', [1, 2]])().derived.r.expr.args[1].args[1].op === 'list'; }],
  ['a field path on a lambda variable is pending and loads, whatever input it shadows; outside the lambda it is checked', () => {
    const d = (expr) => ({ language: 'ifcx-param/1.2', inputs: { w: { type: 'length', default: len('1') } }, derived: { r: { type: 'length', expr } } });
    return !throws(() => lower(d('= sum(map(range(3), w => w.x))'))) && !throws(() => lower(d('= sum(map(range(3), v => v.x))')))
      && throws(() => lower(d('= w.x'))) && throws(() => lower(d('= sum(map(range(3), v => w.x))'))); }],
  ['in a document that declares a release, an unknown top-level member is reported by name first; expression text in outputGrant or form is a load error', () => {
    const named = (d, k) => { try { lower(d); return false; } catch (e) { return e.message === `document: member ${k} is in no release`; } };
    return named({ language: 'ifcx-param/1.0', inputs: {}, foo: '= x' }, 'foo') && named({ language: 'ifcx-param/1.3', kind: 'package', bogus: { op: 'ref', args: ['x'] } }, 'bogus')
      && named({ language: 'ifcx-param/1.0', kind: 'package', inputs: {} }, 'inputs')
      && [{ outputGrant: '= x' }, { form: '= source' }].every((d) => throws(() => lowered(d)) && throws(() => lowered({ language: 'ifcx-param/1.0', ...d }))); }],
  ['a typed enum literal {enum, member} names a member the enum declares, in a scalar position and in a lit node, as Name.member text must', () => {
    const d = (expr) => ({ inputs: {}, enums: { DN: ['dn25'] }, derived: { a: { type: { enum: 'DN' }, expr } } });
    return rejects(d('= DN.dn99'), /enum member dn99/)
      && rejects(d({ enum: 'DN', member: 'dn99' }), /not declared by enum DN/) && rejects(d({ op: 'lit', args: [{ enum: 'DN', member: 'dn99' }] }), /not declared by enum DN/)
      && rejects(d({ op: 'lit', args: [{ enum: 'DN', member: 'dn25', extra: true }] }), /malformed enum literal/)
      && rejects(d({ enum: 'Nope', member: 'dn25' }), /not declared by enum Nope/)
      && rejects(d({ op: 'list', args: [{ enum: 'DN', member: 'dn99' }] }), /not declared by enum DN/) && rejects(d({ op: 'if', args: [true, { enum: 'DN', member: 'dn99' }, { enum: 'DN', member: 'dn25' }] }), /not declared by enum DN/)
      && rejects({ inputs: {}, enums: { DN: null }, derived: { a: { type: 'length', expr: { enum: 'DN', member: 'a' } } } }, /not declared by enum DN/)
      && !throws(() => lower(d({ enum: 'DN', member: 'dn25' }))) && !throws(() => lower(d({ op: 'lit', args: [{ enum: 'DN', member: 'dn25' }] }))); }],
  ['a uri is an https URI with a host and, when it has one, an all-digit port', () => {
    const uri = (u) => rejects({ inputs: {}, uri: u }, /absolute https URI/);
    return ['https://example.org:bogus/x', 'https://[::1/x', 'https://example.org:80:80/x', 'https://:80/x', 'http://example.org', 'https://[.]/x', 'https://[1:2]/x',
      'https://a\\b/x', 'https://exa"mple/x', 'https://exa\u0000mple/x', 'https://example.org:99999/x', 'https://example.org/a\\b'].every(uri)
      && ['https://example.org:8080/x', 'https://example.org/x', 'https://[::1]:80/x', 'https://[2001:db8::1]/x', 'https://example.org?q=1'].every((u) => !throws(() => lower({ inputs: {}, uri: u }))); }],
  ['ifc.type reads no instance-scoped input through a datum, by its expression or through a datum its members name', () => {
    const d = (datums) => ({ language: 'ifcx-param/1.3', inputs: { width: { type: 'length', scope: 'instance', default: len('1') } }, datums, ifc: { type: { ElementType: '= format(edge, "0.0")' } } });
    return rejects(d({ edge: { plane: 'x', at: '= width' } }), /ifc.type reads width/)
      && rejects(d({ base: { plane: 'x', at: '= width' }, edge: { offset: 'base', by: len('0') } }), /ifc.type reads width/)
      && rejects(d({ a: { plane: 'x', at: '= width' }, b: { plane: 'x', at: len('0') }, edge: { midpoint: ['a', 'b'] } }), /ifc.type reads width/)
      && rejects(d({ f: { frame: { origin: '= [width, 0 m, 0 m]' } }, edge: { plane: 'x', at: len('0'), in: 'f' } }), /ifc.type reads width/)
      && rejects(d({ a: { plane: 'x', at: '= width' }, p: { plane: 'x', at: len('0') }, edge: { mirror: 'a', about: 'p' } }), /ifc.type reads width/)
      && rejects(d({ root: { plane: 'x', at: '= width' }, base: { offset: 'root', by: len('0') }, edge: { offset: 'base', by: len('0') } }), /ifc.type reads width/)
      && rejects({ ...d({ edge: { plane: 'x', at: '= width' } }), derived: { t: { type: 'length', expr: '= edge' } }, ifc: { type: { ElementType: '= format(t, "0.0")' } } }, /ifc.type reads width/)
      && !throws(() => lower(d({ edge: { plane: 'x', at: len('0') } })))
      && !throws(() => lower(d({ x: { plane: 'x', at: '= width' }, edge: { plane: 'x', at: len('0'), label: { en: 'x' } } }))); }],
  ['a cycle among datums, or through a derived value, is a load error', () => {
    const w = { width: { type: 'length', default: len('1') } };
    return rejects({ language: 'ifcx-param/1.3', inputs: w, datums: { a: { offset: 'b', by: len('0') }, b: { offset: 'a', by: len('0') } } }, /datum cycle/)
      && rejects({ language: 'ifcx-param/1.3', inputs: w, derived: { d: { type: 'length', expr: '= e' } }, datums: { e: { offset: 'e0', by: '= d' }, e0: { plane: 'x', at: len('0') } } }, /datum cycle/)
      && !throws(() => lower({ language: 'ifcx-param/1.3', inputs: w, datums: { a: { plane: 'x', at: len('0') }, b: { offset: 'a', by: len('0') } } })); }],
  ['an unsupported language is reported before an unknown member', () => {
    try { lower({ language: 'ifcx-param/9.9', foo: 1 }); return false; } catch (e) { return e.message === 'language "ifcx-param/9.9" is not a release this loader implements'; } }],
  ['input and op ids follow the id grammar, op ids are unique, the shared namespace has no duplicate and reserves handedness, true and false, and a repeat index is no shared name', () => {
    const w = { w: { type: 'length', default: len('1') } };
    const block = (id) => ({ op: 'block', id, x: '= [0 m, 1 m]', y: '= [0 m, 1 m]', z: '= [0 m, 1 m]' });
    const body = (...ops) => ({ representations: [{ identifier: 'Body', ops }] });
    const rep = (index, id = 'r') => ({ op: 'repeat', id, count: 2, max: 2, index, body: block(id + 'b') });
    return rejects({ inputs: { Width: w.w } }, /id grammar/) && rejects({ inputs: { true: { type: 'boolean', default: true } } }, /shared namespace/)
      && rejects(body(block('1wall')), /op id/) && rejects(body(block('b'), block('b')), /op id/)
      && rejects({ inputs: w, derived: { w: { type: 'length', expr: '= 1 m' } } }, /shared namespace/)
      && rejects({ inputs: {}, enums: { DN: ['a'] }, tables: { DN: { rows: {} } } }, /shared namespace/)
      && rejects({ inputs: {}, derived: { handedness: { type: 'length', expr: '= 1 m' } } }, /shared namespace/)
      && rejects({ inputs: w, ...body(rep('w')) }, /repeat index/) && rejects(body(rep('handedness')), /repeat index/)
      && !throws(() => lowered({ inputs: w, ...body(rep('i', 'r'), rep('i', 's')) })); }],
  ['an input without a default is optional', () =>
    rejects({ inputs: { w: { type: 'length' } } }, /no default/) && !throws(() => lowered({ inputs: { w: { type: 'length', optional: true } } }))],
  ['on an inline table, lookup reads a lookup column with one key per key column, nearest and range need one numeric key, and key tuples are unique but for null key cells', () => {
    const columns = { k: { role: 'lookup', type: 'length' }, s: { role: 'lookup', type: 'string' }, x: { role: 'text' } };
    const rows = { a: { k: len('1'), s: 'a' }, b: { k: { q: '2000', u: 'mm' }, s: 'b' } };
    const doc = (expr, t = {}) => ({ tables: { t: { keys: ['k'], columns, rows, ...t } }, derived: { v: { type: 'string', expr } } });
    return rejects(doc('= lookup(t, [1 m], "x", "exact")'), /not a lookup column/) && rejects(doc('= lookup(t, [1 m, 2 m], "s", "exact")'), /one key value/)
      && rejects(doc('= lookup(t, ["a"], "s", "nearest")', { keys: ['s'] }), /numeric key/)
      && rejects(doc('= lookup(t, [1 m], "s", "exact")', { rows: { ...rows, c: { k: { q: '1000', u: 'mm' }, s: 'c' } } }), /key tuple/)
      && !throws(() => lowered(doc('= lookup(t, [1 m], "s", "nearest")', { rows: { ...rows, y: { k: null, s: 'y' }, z: { k: null, s: 'z' } } }))); }],
  ['a lambda is allowed only as an argument of map, and one as a lambda body is pending and loads; its variable is one name, not a parenthesised one', () => {
    const d = (expr) => ({ language: 'ifcx-param/1.2', derived: { r: { type: 'integer', expr } } });
    return rejects(d('= x => x'), /only as an argument of map/) && rejects(d('= map([1], (x) => x)'), /parenthesised/)
      && !throws(() => lowered(d('= map([1], x => y => x)'))); }],
  ['a use or element needs an id, a use one of ref and slot, and a repeat whose body holds a use or element a key', () => {
    const body = (...ops) => ({ representations: [{ identifier: 'Body', ops }] });
    const pin = { definition: 'example.org/a@1.0.0', digest: 'sha256-00' };
    const rep = (extra) => ({ op: 'repeat', id: 'r', count: 2, max: 2, index: 'i', body: { op: 'group', id: 'g', ops: [{ op: 'use', id: 'u', slot: 's' }] }, ...extra });
    return rejects(body({ op: 'use', slot: 's' }), /needs an id/) && rejects(body({ op: 'element', class: 'IfcMember' }), /needs an id/)
      && rejects(body({ op: 'use', id: 'u', slot: 's', ref: pin }), /exactly one/) && rejects(body({ op: 'use', id: 'u' }), /exactly one/)
      && rejects(body(rep({})), /needs a key/) && !throws(() => lowered(body(rep({ key: '= "k"' })))); }],
  ['a cycle among derived values or among op references is a load error', () => {
    const block = (id) => ({ op: 'block', id, x: '= [0 m, 1 m]', y: '= [0 m, 1 m]', z: '= [0 m, 1 m]' });
    const body = (...ops) => ({ representations: [{ identifier: 'Body', ops }] });
    return rejects({ derived: { a: { type: 'length', expr: '= b' }, b: { type: 'length', expr: '= a + 1 m' } } }, /derived cycle/)
      && rejects(body({ op: 'place', id: 'a', of: ['b'] }, { op: 'mirror', id: 'b', of: ['a'], plane: { x: '= 0 m' } }), /op cycle/)
      && !throws(() => lowered(body(block('p'), block('q'), { op: 'difference', id: 'd', of: ['p', 'q'] }))); }],
  ['ifc.type reads no instance-scoped input and no context, directly or through a derived value', () => {
    const inputs = { size: { type: 'integer', default: 1, scope: 'instance' }, n: { type: 'integer', default: 1 } };
    const d = (ifc, derived = {}) => ({ inputs, derived, ifc });
    return rejects(d({ type: { PredefinedType: '= a' } }, { a: { type: 'integer', expr: '= size' } }), /ifc.type reads size/)
      && rejects(d({ type: { PredefinedType: '= if(handedness == "mirrored", "A", "B")' } }), /ifc.type reads handedness/)
      && !throws(() => lowered(d({ type: { PredefinedType: '= if(n > 1, "A", "B")' }, occurrence: { PredefinedType: '= if(size > 1, "A", "B")' } }))); }],
  ['an object key that is not NFC and an expression deeper than 256 nodes are load errors', () =>
    rejects({ inputs: {}, properties: { 'é': '= 1' } }, /not NFC/)
    && rejects({ inputs: {}, derived: { b: { type: 'boolean', expr: '= ' + '!'.repeat(300) + 'true' } } }, /deeper than 256/)
    && !throws(() => lowered({ derived: { b: { type: 'boolean', expr: '= ' + '!'.repeat(250) + 'true' } } }))],
  ['a canonical document holds only AST nodes in expression positions', () =>
    ['= 1', 1, [1]].every((expr) => rejects({ form: 'canonical', inputs: {}, derived: { a: { type: 'integer', expr } } }, /canonical document/))
    && !throws(() => lowered({ form: 'canonical', derived: { a: { type: 'integer', expr: lit(1) } } }))],
  ['a lambda variable shadows a derived value or an instance-scoped input of the same name in its body', () => {
    const inputs = { n: { type: 'integer', default: 2 }, size: { type: 'integer', default: 1, scope: 'instance' } };
    return loads('1.2', { inputs, derived: { a: { type: 'integer', expr: '= sum(map(range(n), b => b * 2))' }, b: { type: 'integer', expr: '= a + 1' } } })
      && loads('1.2', { inputs, ifc: { type: { PredefinedType: '= if(sum(map(range(n), size => size)) > 1, "A", "B")' } } })
      && rejects({ language: 'ifcx-param/1.2', inputs, ifc: { type: { PredefinedType: '= if(sum(map(range(n), x => size)) > 1, "A", "B")' } } }, /ifc.type reads size/); }],
  ['a chain of 6000 derived values declared last-first loads without overflowing the stack', () => {
    const derived = {};
    for (let i = 5999; i >= 0; i--) derived[`d${i}`] = { type: 'integer', expr: i ? `= d${i - 1} + 1` : '= 1' };
    return !throws(() => lowered({ derived })); }],
  ['a null default is not a literal of the input\'s type', () =>
    rejects({ inputs: { w: { type: 'length', default: null } } }, /default is not a literal/)
    && rejects({ inputs: { w: { type: 'length', optional: true, default: null } } }, /default is not a literal/)],
  ['a flex case with a rejected value may expect no derived values or checks, and geometry only as "none"', () => {
    const d = { inputs: { w: { type: 'length', default: len('1'), range: [len('0'), len('3')] } },
      derived: { q: { type: 'length', expr: '= w' } }, checks: { c: { expr: '= w > 0 m', severity: 'warning' } } };
    const problems = (expect, w = '5') => runFlex(lowered({ ...d, flex: [{ values: { w: len(w) }, expect }] }))[0].problems.join('; ');
    const rejected = 'value rejected (range), so no derived values or checks are computed, but the case expects some';
    return problems({ error: 'range', geometry: 'none', derived: { q: len('5') } }) === rejected
      && problems({ error: 'range', geometry: 'none', checks: { c: 'pass' } }) === rejected
      && problems({ error: 'range', geometry: 'none', derived: {}, checks: {} }) === ''
      && problems({ geometry: 'some' }, '1') === 'geometry: expected "none" or absent, got "some"'; }],
  ['a flex expect.derived or expect.checks that is not a map is reported once, whether or not the value is rejected', () => {
    const d = { inputs: { w: { type: 'length', default: len('1'), range: [len('0'), len('3')] } } };
    const problems = (expect, w = '1') => runFlex(lowered({ ...d, flex: [{ values: { w: len(w) }, expect }] }))[0].problems.join('; ');
    return problems({ derived: [] }) === 'derived: expected a map' && problems({ checks: null }) === 'checks: expected a map'
      && problems({ error: 'range', geometry: 'none', derived: [] }, '5') === 'derived: expected a map'
      && problems({ derived: 'ab', checks: [] }) === 'derived: expected a map; checks: expected a map'; }],
  ['form and kind take their listed values, a package is canonical and has for, and licence and outputGrant are not null', () =>
    rejects({ form: 'raw' }, /form is/) && rejects({ kind: 'catalog' }, /kind is/)
    && rejects({ form: 'source', kind: 'package', for: 'example.org/a' }, /package is canonical/) && rejects({ kind: 'package' }, /has for/)
    && rejects({ licence: null }, /licence is null/) && rejects({ kind: 'package', for: 'example.org/a', outputGrant: null }, /outputGrant is null/)
    && !throws(() => lowered({ form: 'source', kind: 'definition', licence: 'CC0-1.0' }))
    && !throws(() => lowered({ form: 'canonical', kind: 'package', for: 'example.org/a', outputGrant: 'ifcx-param-output-1.0' }))],
  ['a lookup reads key columns only when they are lookup columns', () => {
    const doc = (role) => ({ inputs: { k: { type: 'integer', default: 1 } }, derived: { n: { type: 'integer', expr: '= lookup(t, [1], "v", "exact")' } },
      tables: { t: { keys: ['k'], columns: { k: { role, ...(role === 'lookup' ? { type: 'integer' } : {}) }, v: { role: 'lookup', type: 'integer' } }, rows: { r: { k: 1, v: 2 } } } } });
    return rejects(doc('input'), /key column/) && !throws(() => lowered(doc('lookup'))); }],
  ['a canonical lit holds no null, no zero exponent and no {q, u}', () => {
    const d = (expr) => ({ form: 'canonical', derived: { n: { type: 'length', expr } } });
    return rejects(d({ op: 'lit', args: [null] }), /malformed lit/) && rejects(d({ op: 'lit', args: [1, { m: 1, s: 0 }] }), /malformed lit/)
      && rejects(d({ op: 'lit', args: [{ q: '5', u: 'm' }] }), /holds \{q, u\}/) && !throws(() => lowered(d({ op: 'lit', args: [5, { m: 1 }] }))); }],
  ['a repeat index is a name, never true or false, and never a list', () => {
    const body = (index) => ({ representations: [{ identifier: 'Body', ops: [{ op: 'repeat', id: 'r', count: 1, max: 1, index, body: { op: 'block', id: 'b', x: '= [0 m, 1 m]', y: '= [0 m, 1 m]', z: '= [0 m, 1 m]' } }] }] });
    return rejects(body('true'), /repeat index/) && rejects(body('1i'), /repeat index/) && rejects(body(['i']), /expected a repeat index name, got \["i"\]/)
      && !throws(() => lowered(body('i'))); }],
  ['the ops place, mirror and element and the builtins switch, len, at, sum and flatten are 1.1: in a v1.0 document each is a load error', () => {
    const b = { op: 'block', id: 'b', x: '= [0 m, 1 m]', y: '= [0 m, 1 m]', z: '= [0 m, 1 m]', emit: false };
    const body = (...ops) => ({ representations: [{ identifier: 'Body', ops }] });
    const w = { w: { type: 'integer', default: 1 } };
    const docs = [body(b, { op: 'place', id: 'p', of: ['b'] }), body(b, { op: 'mirror', id: 'm', of: ['b'], plane: { x: '= 0 m' } }), body({ op: 'element', id: 'e', class: 'IfcMember' }),
      ...['switch(w)', 'len([w])', 'at([w], 0)', 'sum([w])', 'flatten([[w]])'].map((x) => ({ inputs: w, derived: { n: { type: 'integer', expr: '= ' + x } } }))];
    return docs.every((d) => rejects({ language: 'ifcx-param/1.0', inputs: {}, ...d }, /(op|builtin) \w+ needs ifcx-param\/1\.1/) && loads('1.1', d)); }],
  ['a lambda variable shadows an enum name in its body; outside it a bare enum name is still a load error', () => {
    const d = (expr) => ({ enums: { DN: ['a'] }, derived: { r: { type: 'integer', expr } } });
    return loads('1.2', d('= sum(map([1], DN => DN))')) && !loads('1.2', d('= sum(map([1], x => DN))')); }],
];
for (const [name, fn] of direct) {
  let pass = false; try { pass = fn(); } catch { pass = false; }
  if (!pass) bad++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}`);
}
console.log(`${cases.length + direct.length} cases, ${bad} disagreements`);
process.exitCode = bad ? 1 : 0;
