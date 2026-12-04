/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Builds the ifcx-param example files: canonical documents, digests, baked meshes and the two
// IFCX carriers. Usage: node build.mjs <examples dir> <stock schema dir> [log file]
// The stock schema dir holds ifc@v5a.ifcx, prop@v5a.ifcx and usd@v1.ifcx (see README.md).
import { readFileSync, writeFileSync } from 'node:fs';
import {
  jcs, sha, digestOf, uuidv5, URL_NS, ID_NS, lower, evaluationDigest, packageEvaluationProjection, inputsHash,
  bakedNode, definitionKey, si, box, merge, translate, cylinderZ, hollowBend, usdMesh, stats, globalId,
  effectiveProfile, evaluator, runFlex, evalPorts, evalIfc, envelopeMesh, ROLE_FIELD, sourcePreimage, propExpr, VALUE_TYPES,
} from './lib.mjs';

const [EX, STOCK, LOG] = process.argv.slice(2);
if (!EX || !STOCK) { console.error('usage: node build.mjs <examples dir> <stock schema dir> [log file]'); process.exit(2); }
const read = (f) => readFileSync(`${EX}/${f}`, 'utf8');
const log = [];
const say = (...a) => { const s = a.join(' '); log.push(s); console.log(s); };

say('identity namespace', ID_NS);

// ---------- canonical documents ----------
function canonical(name, sourceDoc) {
  const { doc, count } = lower(sourceDoc);
  const bytes = jcs(doc);
  const digest = sha(bytes);
  const evalDigest = evaluationDigest(doc);
  say(`${name}: ${count} expressions lowered; document digest ${digest}; evaluation digest ${evalDigest}`);
  return { doc, bytes, digest, evalDigest };
}
function pkgCanonical(name) {
  const doc = { ...JSON.parse(read(`${name}.json`)), form: 'canonical' };
  const bytes = jcs(doc);
  const digest = sha(bytes);
  say(`${name}: document digest ${digest}; evaluation digest ${digestOf(packageEvaluationProjection(doc))}`);
  writeFileSync(`${EX}/${name}.json`, bytes);
  return { doc, bytes, digest };
}

// The lever handle is stored canonical; lowering is idempotent on canonical input.
const handle = canonical('lever-handle', JSON.parse(read('lever-handle.json')));
writeFileSync(`${EX}/lever-handle.json`, handle.bytes);
// Patch the pin of a document in source documents, keeping their formatting. Each file must hold it.
function patchPin(files, field, { doc, digest }) {
  const ref = `${doc.id}@${doc.version}`;
  const re = new RegExp(`("${field}": "${ref.replace(/[./]/g, '\\$&')}",\\s*"digest": ")sha256-[0-9a-f]{64}`, 'g');
  for (const f of files) {
    const text = read(f);
    if (!text.match(re)) throw new Error(`no ${field} pin of ${ref} in ${f}`);
    writeFileSync(`${EX}/${f}`, text.replace(re, `$1${digest}`));
  }
}
patchPin(['casement-window.json', 'interior-door.json'], 'definition', handle);
pkgCanonical('interior-door-catalog');
const basinPkg = pkgCanonical('wall-basin-catalog');
// The elbow reads its dimensions from a pinned lookup package.
const elbowDims = pkgCanonical('pipe-elbow-dims');
patchPin(['pipe-elbow.json'], 'package', elbowDims);
const elbowPackages = { dims: elbowDims.doc };

const window_ = canonical('casement-window', JSON.parse(read('casement-window.json')));
const door = canonical('interior-door', JSON.parse(read('interior-door.json')));
const basin = canonical('wall-basin', JSON.parse(read('wall-basin.json')));
const elbow = canonical('pipe-elbow', JSON.parse(read('pipe-elbow.json')));
for (const f of ['wall.json', 'railing.json', 'stair.json']) canonical(f, JSON.parse(read(f)));

// Flex cases of the v1.0 and v1.1 definitions, scalar part, compared bit-exact.
for (const [c, packages] of [[basin, {}], [elbow, elbowPackages], [window_, {}], [door, {}]]) {
  for (const r of runFlex(c.doc, packages)) {
    say(`  flex ${c.doc.id} #${r.index}: ${r.problems.length ? 'FAIL ' + r.problems.join('; ') : 'pass'} derived values read ${JSON.stringify(r.derived)} checks ${JSON.stringify(r.checks)}`);
    if (r.problems.length) process.exitCode = 1;
  }
}

// ---------- shared carrier pieces ----------
const stock = {};
for (const f of ['ifc@v5a.ifcx', 'prop@v5a.ifcx', 'usd@v1.ifcx']) Object.assign(stock, JSON.parse(readFileSync(`${STOCK}/${f}`, 'utf8')).schemas);
const S = (dataType, extra = {}) => ({ value: { dataType, ...extra } });
// A property the stock schemas lack goes under the publisher's own key, declared inline.
const PUBLISHER_SCHEMAS = { 'org.example::prop::NominalDiameter': S('Real', { quantityKind: 'Length' }) };
const stockSchemas = (keys) => Object.fromEntries(keys.map((k) => {
  const s = stock[k]; if (!s) throw new Error('no stock schema for ' + k); return [k, s];
}));
const obj = (values, extra = {}) => ({ dataType: 'Object', objectRestrictions: { values }, ...extra });
const str = { dataType: 'String' }; const real = { dataType: 'Real' };
const opt = (d) => ({ ...d, optional: true });
const arr = (value, extra = {}) => ({ dataType: 'Array', arrayRestrictions: { value, ...extra } });
const enumOf = (options) => ({ dataType: 'Enum', enumRestrictions: { options } });
const cutsSchema = opt(arr(obj({ child: str, void: str, digest: str, transform: arr(arr(real, { min: 4, max: 4 }), { min: 4, max: 4 }) })));
const coreSchemas = {
  'ifclite::param::ref': { value: obj({ definition: str, digest: str }) },
  'ifclite::param::row': S('String'),
  'ifclite::param::catalog': { value: obj({
    manufacturer: str, uri: str, articleNumber: opt(str), gtin: opt(str), gln: opt(str),
    status: opt(enumOf(['active', 'discontinued'])), successor: opt(str), validFrom: opt(str), validTo: opt(str),
    text: opt({ dataType: 'Object' }), disclaimer: opt({ dataType: 'Object' }), package: opt(str), digest: opt(str),
  }) },
  'ifclite::param::classification': { value: arr(obj({ system: str, code: str, version: opt(str), uri: opt(str) })) },
  // Evaluated IFC attributes: `type` on a type node, `occurrence` on an occurrence. The allowlist is an ifcx-param check.
  'ifclite::param::ifc': { value: obj({ type: opt({ dataType: 'Object' }), occurrence: opt({ dataType: 'Object' }) }) },
  // One record schema for every role; which members a role requires is an ifcx-param check.
  'ifclite::param::derived': { value: obj({
    inputsHash: opt(str), sourceHash: str, dependencies: opt({ dataType: 'Object' }), outputDigest: { dataType: 'Object' },
    context: opt({ dataType: 'Object' }), outputs: opt({ dataType: 'Object' }), ports: opt({ dataType: 'Object' }),
    cuts: cutsSchema, baseKnown: opt({ dataType: 'Boolean' }), evaluator: str, language: opt(str), tolerance: opt(real),
  }) },
  'ifclite::param::baked': { value: obj({ outputDigest: str }) },
  'ifclite::param::bakeProfile': { value: obj({ representations: arr(str), cutHeight: opt({ dataType: 'Real', quantityKind: 'Length' }) }) },
  'ifclite::param::definition': S('String'),
  'ifclite::param::stale': { value: obj({ status: enumOf(['stale', 'failed']), reason: str }) },
};
// Generated schema: one entry per input, from the canonical definition, after the value-type table.
function generatedSchemas(c) {
  const key = definitionKey(c.doc.id); const out = {};
  for (const [id, inp] of Object.entries(c.doc.inputs)) {
    const t = inp.type;
    if (Object.hasOwn(VALUE_TYPES, t)) { const { dataType, quantityKind } = VALUE_TYPES[t]; out[`ifclite::param::value::${key}::${id}`] = S(dataType, quantityKind ? { quantityKind } : {}); }
    else if (t === 'material') out[`ifclite::param::value::${key}::${id}`] = { value: obj({ ref: str }) };
    // Enum values are member ids typed String; membership is checked against the pinned definition,
    // so appending a member leaves this schema unchanged.
    else if (t.enum) out[`ifclite::param::value::${key}::${id}`] = S('String');
    else if (t.slot) out[`ifclite::param::slot::${key}::${id}`] = { value: obj({ definition: str, digest: str, values: opt({ dataType: 'Object' }) }) };
    else throw new Error('no encoding for ' + JSON.stringify(t));
  }
  return out;
}
function sourceHash(c, opts, tag) {
  for (const [id, inp] of Object.entries(c.doc.inputs)) if (inp.type === 'material' && !opts.values[id]) throw new Error('material must resolve to a node: ' + id);
  const pre = sourcePreimage(c.doc, opts);
  const h = digestOf(pre);
  say(`  sourceHash ${tag}: ${h}`); say(`    preimage ${jcs(pre)}`);
  return h;
}
const docNode = (c) => ({ name: `definition:${c.digest.slice(7)}`, node: { path: uuidv5(ID_NS, 'definition/' + c.digest), attributes: { 'ifclite::param::definition': c.bytes } } });
const authored = (name) => uuidv5(URL_NS, `urn:ifcx-param:example:${name}`);
const cls = (code) => ({ code, uri: `https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/${code}` });
const mat = (code) => ({ 'bsi::ifc::material': { code, uri: `https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/${code}` } });
// Reads a named input or derived value through an evaluator.
const refReader = (ev) => (n) => ev({ op: 'ref', args: [n] });
// Evaluator, language and tolerance written into every derived record; the language is the definition's.
const EVALUATOR = 'ifcx-param-example-build/1';
const stamp = (c) => ({ evaluator: EVALUATOR, language: c.doc.language, tolerance: 1e-6 });
const T = (x, y, z) => [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [x, y, z, 1]];
const meshReport = (label, m) => { const s = stats(m); say(`  mesh ${label}: ${s.vertices} vertices, ${s.triangles} triangles, volume ${s.volume.toFixed(9)} m3, bbox ${JSON.stringify(s.bbox)}`); };
const header = (id) => ({ id, ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'ifcx-param example', timestamp: '2026-12-04T00:00:00Z' });
// No imports: every schema is inline, so no loader has a URL to follow.
function usedKeys(data) { const k = new Set(); for (const n of data) for (const a of Object.keys(n.attributes || {})) k.add(a); return k; }
function finishFile(id, data, genSchemas) {
  const used = usedKeys(data);
  const stockUsed = [...used].filter((k) => k.startsWith('bsi::') || k.startsWith('usd::')).sort();
  const core = Object.fromEntries(Object.entries(coreSchemas).filter(([k]) => used.has(k)));
  const publisher = Object.fromEntries(Object.entries(PUBLISHER_SCHEMAS).filter(([k]) => used.has(k)));
  const schemas = { ...stockSchemas(stockUsed), ...publisher, ...core, ...genSchemas };
  for (const k of used) if (!schemas[k]) throw new Error('missing schema for ' + k);
  return { header: header(id), imports: [], schemas, data };
}
const inline = (x) => (x === null || typeof x !== 'object') ? JSON.stringify(x)
  : Array.isArray(x) ? '[' + x.map(inline).join(', ') + ']'
  : '{' + Object.entries(x).map(([k, v]) => JSON.stringify(k) + ': ' + inline(v)).join(', ') + '}';
// Readable layout: short values and numeric arrays on one line, everything else expanded.
function fmt(x, ind = '') {
  const flat = JSON.stringify(x);
  const numeric = Array.isArray(x) && x.every((v) => typeof v === 'number' || (Array.isArray(v) && v.every((w) => typeof w === 'number')));
  if (x === null || typeof x !== 'object' || flat.length + ind.length <= 100 || numeric) return inline(x);
  const next = ind + '  ';
  if (Array.isArray(x)) return '[\n' + x.map((v) => next + fmt(v, next)).join(',\n') + '\n' + ind + ']';
  return '{\n' + Object.entries(x).map(([k, v]) => next + JSON.stringify(k) + ': ' + fmt(v, next)).join(',\n') + '\n' + ind + '}';
}
const write = (f, j) => { const s = fmt(j) + '\n'; if (JSON.stringify(JSON.parse(s)) !== JSON.stringify(j)) throw new Error('layout changed data'); writeFileSync(`${EX}/${f}`, s); };

// Envelope boxes, baked only when the effective bake profile includes Clearance.
const invisible = { 'usd::usdgeom::visibility': { visibility: 'invisible' } };
function bakeEnvelopes(c, ev, label, profile) {
  const out = {};
  if (!effectiveProfile(c.doc, profile).representations.includes('Clearance')) return out;
  for (const [id, e] of Object.entries(c.doc.interface.envelopes || {})) {
    const mesh = envelopeMesh(e, ev);
    meshReport(`${label} Clearance.${id}`, mesh);
    out[`Clearance.${id}`] = bakedNode({ 'usd::usdgeom::mesh': mesh, ...invisible }, {});
  }
  return out;
}
const evalProperties = (c, ev) => Object.fromEntries(Object.entries(c.doc.properties || {}).map(([k, n]) => [k, ev(propExpr(n))]));
// ifclite::param::ifc for a type node (`type`) or an occurrence (`occurrence`): absent when the
// definition declares no such member.
const ifcKey = (c, member, ev) => { const v = evalIfc(c.doc, member, ev); return v ? { 'ifclite::param::ifc': v } : {}; };
const dependencies = (c, uses = {}, packages = {}) => ({ definition: c.digest, uses, packages });
// A lookup package's stamp entries: document digest in dependencies, evaluation digest in sourceHash.
const pkgDeps = (p) => ({ dependencies: { dims: p.digest }, source: { dims: digestOf(packageEvaluationProjection(p.doc)) } });

// =====================================================================================
// v1.0: catalog-products.ifcx (wall basin from its catalog, copper elbow)
// =====================================================================================
say('\n== catalog-products.ifcx (v1.0)');
{
  const profile = { representations: ['Body', 'Clearance'] };
  const P = {
    project: authored('catalog:project'), storey: authored('catalog:storey'),
    ceramic: authored('catalog:material:ceramic'), copper: authored('catalog:material:copper'),
    b600: authored('catalog:type:B600'), b500: authored('catalog:type:B500'), elbowType: authored('catalog:type:elbow-dn25-90'),
    basin1: authored('catalog:basin-1'), basin2: authored('catalog:basin-2'), basin3: authored('catalog:basin-3'), elbow1: authored('catalog:elbow-1'),
  };
  const bk = definitionKey(basin.doc.id); const ek = definitionKey(elbow.doc.id);
  const data = [];
  const basinDoc = docNode(basin); const elbowDoc = docNode(elbow); const pkgDoc = docNode(basinPkg); const dimsDoc = docNode(elbowDims);
  data.push({ path: P.project, children: { Level_1: P.storey, [basinDoc.name]: basinDoc.node.path, [elbowDoc.name]: elbowDoc.node.path,
    [pkgDoc.name]: pkgDoc.node.path, [dimsDoc.name]: dimsDoc.node.path },
  attributes: { 'bsi::ifc::class': cls('IfcProject'), 'ifclite::param::bakeProfile': profile } });
  data.push(basinDoc.node, elbowDoc.node, pkgDoc.node, dimsDoc.node);
  data.push({ path: P.ceramic, attributes: mat('CERAMIC') }, { path: P.copper, attributes: mat('COPPER') });

  const records = {};
  function record(c, attrs, vals, baked, ports, tag, pk = { dependencies: {}, source: {} }) {
    const children = Object.fromEntries(Object.entries(baked).map(([k, b]) => [k, b.path]));
    return { children, derived: {
      inputsHash: inputsHash(attrs),
      sourceHash: sourceHash(c, { values: vals, profile, packages: pk.source }, tag),
      dependencies: dependencies(c, {}, pk.dependencies),
      outputDigest: Object.fromEntries(Object.entries(baked).map(([k, b]) => [k, b.outputDigest])),
      ports, ...stamp(c),
    } };
  }

  // Basin types, one per catalog row used. Row cells: inputs become value keys (null cells write nothing),
  // catalog roles go to ifclite::param::catalog.
  function basinType(path, rowId) {
    const row = basinPkg.doc.rows[rowId]; const cols = basinPkg.doc.columns;
    const vals = { material: { ref: P.ceramic } };
    for (const [col, spec] of Object.entries(cols)) if (spec.role === 'input' && row[col] !== null) vals[col] = si(row[col]);
    const ev = evaluator(basin.doc, vals).ev;
    const catalog = { manufacturer: basin.doc.manufacturer, uri: basin.doc.uri };
    for (const [col, spec] of Object.entries(cols)) if (ROLE_FIELD[spec.role] && row[col] !== null) catalog[ROLE_FIELD[spec.role]] = row[col];
    // property columns write their cell to the named property key on the type node.
    const rowProps = Object.fromEntries(Object.entries(cols).filter(([col, spec]) => spec.role === 'property' && row[col] !== null).map(([col, spec]) => [spec.property, si(row[col])]));
    Object.assign(catalog, { disclaimer: basin.doc.disclaimer, package: `${basinPkg.doc.id}@${basinPkg.doc.version}`, digest: basinPkg.digest });
    const attrs = {
      'bsi::ifc::class': cls('IfcSanitaryTerminal'), 'bsi::ifc::prop::TypeName': rowId,
      'ifclite::param::ref': { definition: `${basin.doc.id}@${basin.doc.version}`, digest: basin.digest },
      'ifclite::param::row': rowId,
      'ifclite::param::catalog': catalog,
      'ifclite::param::classification': basin.doc.classification,
      ...ifcKey(basin, 'type', ev),
      ...Object.fromEntries(Object.entries(vals).map(([k, v]) => [`ifclite::param::value::${bk}::${k}`, v])),
      ...evalProperties(basin, ev),
      ...rowProps,
    };
    // Bake: bowl block and waste tail cylinder (sketch, worked example), plus the two envelopes.
    const g = refReader(ev);
    const w = g('width'); const d = g('depth'); const bh = g('bowlHeight'); const wd = g('wasteDiameter');
    const wasteY = g('wasteY'); const tailBottom = g('tailBottom');
    const mesh = usdMesh(merge(box(-w / 2, w / 2, -d, 0, -bh, 0), cylinderZ(0, wasteY, tailBottom, -bh, wd / 2, 16)));
    meshReport(`basin ${rowId} Body`, mesh);
    const baked = { Body: bakedNode({ 'usd::usdgeom::mesh': mesh }, { material: P.ceramic }), ...bakeEnvelopes(basin, ev, `basin ${rowId}`, profile) };
    for (const [k, b] of Object.entries(baked)) say(`  basin ${rowId} ${k} outputDigest ${b.outputDigest} path ${b.path}`);
    // The record sits on each occurrence; with no instance inputs its inputsHash equals the type's.
    records[path] = record(basin, attrs, vals, baked, evalPorts(basin.doc, ev), `basin ${rowId}`);
    say(`  basin ${rowId} inputsHash ${records[path].derived.inputsHash}`);
    data.push({ path, attributes: attrs }, ...Object.values(baked).map((b) => b.node));
  }
  basinType(P.b600, 'B600'); basinType(P.b500, 'B500');

  // Elbow type DN25, 90 degrees. Origin at the intersection of the connector centrelines.
  {
    const vals = { dn: 'dn25', angle: si({ q: '90', u: 'deg' }), material: { ref: P.copper } };
    const ev = evaluator(elbow.doc, vals, elbowPackages).ev;
    const attrs = {
      'bsi::ifc::class': cls('IfcPipeFitting'), 'bsi::ifc::prop::TypeName': 'DN25-90',
      'ifclite::param::ref': { definition: `${elbow.doc.id}@${elbow.doc.version}`, digest: elbow.digest },
      'ifclite::param::catalog': { manufacturer: elbow.doc.manufacturer, uri: elbow.doc.uri },
      ...ifcKey(elbow, 'type', ev),
      [`ifclite::param::value::${ek}::dn`]: vals.dn,
      [`ifclite::param::value::${ek}::angle`]: vals.angle,
      [`ifclite::param::value::${ek}::material`]: vals.material,
      ...evalProperties(elbow, ev),
    };
    const g = refReader(ev);
    const od = g('od'); const wall = g('wall'); const R = g('radius'); const setback = g('setback'); const a = vals.angle;
    const body = usdMesh(translate(hollowBend(R, od / 2, od / 2 - wall, a, 8, 16), -R, -setback, 0));
    meshReport('elbow Body', body);
    say(`  elbow expected volume (Pappus) ${(Math.PI * ((od / 2) ** 2 - (od / 2 - wall) ** 2) * R * a).toFixed(9)}`);
    const baked = { Body: bakedNode({ 'usd::usdgeom::mesh': body }, { material: P.copper }) };
    records[P.elbowType] = record(elbow, attrs, vals, baked, evalPorts(elbow.doc, ev), 'elbow', pkgDeps(elbowDims));
    say(`  elbow inputsHash ${records[P.elbowType].derived.inputsHash}; Body ${baked.Body.outputDigest}`);
    data.push({ path: P.elbowType, attributes: attrs }, baked.Body.node);
  }

  // Occurrences: class, placement, the type edge, the record and the baked children.
  // Neither definition declares ifc.occurrence, so no occurrence carries ifclite::param::ifc
  // (the verifier fails an occurrence whose definition declares one and stores none).
  const occ = (path, typeEdge, type, cl, t) => data.push({ path, inherits: { [typeEdge]: type }, children: records[type].children,
    attributes: { 'bsi::ifc::class': cls(cl), 'usd::xformop': { transform: t }, 'ifclite::param::derived': records[type].derived } });
  occ(P.basin1, 'sanitaryTerminalType', P.b600, 'IfcSanitaryTerminal', T(1, 0, 0.85));
  occ(P.basin2, 'sanitaryTerminalType', P.b600, 'IfcSanitaryTerminal', T(2.2, 0, 0.85));
  occ(P.basin3, 'sanitaryTerminalType', P.b500, 'IfcSanitaryTerminal', T(3.4, 0, 0.8));
  occ(P.elbow1, 'pipeFittingType', P.elbowType, 'IfcPipeFitting', T(4.5, 0.2, 0.3));
  data.splice(1, 0, { path: P.storey, children: { Basin_1: P.basin1, Basin_2: P.basin2, Basin_3: P.basin3, Elbow_1: P.elbow1 },
    attributes: { 'bsi::ifc::class': cls('IfcBuildingStorey') } });
  const file = finishFile('example-catalog-products', data, { ...generatedSchemas(basin), ...generatedSchemas(elbow) });
  write('catalog-products.ifcx', file);
}

// =====================================================================================
// v1.1 preview: casement-in-wall.ifcx
// =====================================================================================
say('\n== casement-in-wall.ifcx (v1.1 preview)');
{
  const profile = { representations: ['Body'] };
  const P = {
    project: '5f2d1c0e-8a43-4b7e-9c61-2e0b7d9a4f13', wall: '3e303896-3c3e-4f07-85b2-92b6df02df72', type: '1ba1352c-f6a0-4b51-aebb-467acc43a45b',
    occ: 'aad3cf1a-bd58-4c55-825a-21ebfacaa264', wood: 'c8cf22ad-d60f-443d-b3cd-8d2b8a0db70f', glass: '7cc2a594-811b-4804-b639-212d67d2252c',
    steel: '0e9b6c4d-2f71-4a58-8d3e-6b1f0c7a9e25', concrete: 'b678e2f0-c86a-41ba-83ab-239a3e78b735',
  };
  const wk = definitionKey(window_.doc.id); const hk = definitionKey(handle.doc.id);
  const data = [];
  const wDoc = docNode(window_); const hDoc = docNode(handle);
  data.push({ path: P.project, children: { Wall: P.wall, [wDoc.name]: wDoc.node.path, [hDoc.name]: hDoc.node.path },
    attributes: { 'bsi::ifc::class': cls('IfcProject'), 'ifclite::param::bakeProfile': profile } });
  data.push(wDoc.node, hDoc.node);
  data.push({ path: P.wood, attributes: mat('WOOD') }, { path: P.glass, attributes: mat('GLASS') }, { path: P.steel, attributes: mat('STEEL') }, { path: P.concrete, attributes: mat('CONCRETE') });

  // Type node from row W15H12 of the inline table.
  const slot = { definition: `${handle.doc.id}@${handle.doc.version}`, digest: handle.digest, values: {} };
  const typeAttrs = {
    'bsi::ifc::class': cls('IfcWindow'), 'bsi::ifc::prop::TypeName': 'W15H12',
    'ifclite::param::ref': { definition: `${window_.doc.id}@${window_.doc.version}`, digest: window_.digest },
    'ifclite::param::row': 'W15H12',
    'ifclite::param::catalog': { manufacturer: window_.doc.manufacturer, uri: window_.doc.uri, articleNumber: 'CW-1512' },
    [`ifclite::param::value::${wk}::width`]: 1.5,
    [`ifclite::param::value::${wk}::height`]: 1.2,
    [`ifclite::param::value::${wk}::frameMaterial`]: { ref: P.wood },
    [`ifclite::param::value::${wk}::glazingMaterial`]: { ref: P.glass },
    [`ifclite::param::slot::${wk}::handleModel`]: slot,
  };
  const wGiven = { width: 1.5, height: 1.2 };
  // Height reads only the type-scoped height, so it goes on the type node.
  Object.assign(typeAttrs, ifcKey(window_, 'type', evaluator(window_.doc, wGiven).ev), evalProperties(window_, evaluator(window_.doc, wGiven).ev));
  data.push({ path: P.type, attributes: typeAttrs });

  // Window geometry at W15H12 in a 0.3 m wall (other values are the definition's defaults).
  const W = wGiven.width, H = wGiven.height, fw = 0.06, fd = 0.07, mw = 0.08, sb = 0.05, sd = 0.05, gt = 0.024, th = 0.3;
  const inset = (th - fd) / 2, front = inset, back = inset + fd;
  const sashW = (W - 2 * fw - mw) / 2, sashH = H - 2 * fw, glassMid = 0.01 + sd / 2;
  const hollow = (x0, z0, w, h, t, y0, y1) => [box(x0, x0 + w, y0, y1, z0, z0 + t), box(x0, x0 + w, y0, y1, z0 + h - t, z0 + h),
    box(x0, x0 + t, y0, y1, z0 + t, z0 + h - t), box(x0 + w - t, x0 + w, y0, y1, z0 + t, z0 + h - t)];
  const frameParts = [...hollow(0, 0, W, H, fw, front, back), box(fw + sashW, fw + sashW + mw, front, back, fw, H - fw)];
  const glassParts = [];
  const handleOrigins = [];
  for (let i = 0; i < 2; i++) {
    const gx = fw + i * (sashW + mw), gy = front, gz = fw;
    frameParts.push(...hollow(gx, gz, sashW, sashH, sb, gy + 0.01, gy + 0.01 + sd));
    glassParts.push(box(gx + sb, gx + sashW - sb, gy + glassMid - gt / 2, gy + glassMid + gt / 2, gz + sb, gz + sashH - sb));
    handleOrigins.push([gx + sashW - 0.04, gy + 0.01 + sd, gz + sashH / 2]);
  }
  const frameMesh = usdMesh(merge(...frameParts)); const glassMesh = usdMesh(merge(...glassParts));
  meshReport('window Body.frameMaterial', frameMesh); meshReport('window Body.glazingMaterial', glassMesh);
  const voidMesh = usdMesh(box(0, W, -0.01, th + 0.01, 0, H)); meshReport('window Void', voidMesh);
  const bFrame = bakedNode({ 'usd::usdgeom::mesh': frameMesh }, { material: P.wood });
  const bGlass = bakedNode({ 'usd::usdgeom::mesh': glassMesh }, { material: P.glass });
  const bVoid = bakedNode({ 'usd::usdgeom::mesh': voidMesh, ...invisible }, {});

  // Handles: shared children, one baked Body shared by content path.
  const hVals = { projection: 0.065, roseDiameter: 0.052, leverLength: 0.12, material: { ref: P.steel } };
  const gh = refReader(evaluator(handle.doc, hVals).ev);
  const rose = gh('roseDiameter') / 2; const proj = gh('projection'); const neckTop = proj - 0.02;
  const hMesh = usdMesh(merge(box(-rose, rose, -rose, rose, 0, 0.01), box(-0.008, 0.008, -0.008, 0.008, 0.01, neckTop), box(-0.01, 0.01, -0.008, gh('leverLength'), neckTop, proj)));
  meshReport('handle Body', hMesh);
  const bHandle = bakedNode({ 'usd::usdgeom::mesh': hMesh }, { material: P.steel });
  const handles = {};
  for (let i = 0; i < 2; i++) {
    const keyName = `sash${i + 1}`;
    const path = uuidv5(ID_NS, `${P.occ}/handle/${keyName}`);
    const [x, y, z] = handleOrigins[i];
    const attrs = {
      'bsi::ifc::class': cls('IfcDiscreteAccessory'),
      'ifclite::param::ref': { definition: slot.definition, digest: slot.digest },
      ...Object.fromEntries(Object.entries(hVals).map(([k, v]) => [`ifclite::param::value::${hk}::${k}`, v])),
      'usd::xformop': { transform: [[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [x, y, z, 1]] },
    };
    attrs['ifclite::param::derived'] = {
      inputsHash: inputsHash(attrs),
      sourceHash: sourceHash(handle, { values: hVals, context: { handedness: 'normal' }, profile }, `handle:${keyName}`),
      dependencies: dependencies(handle),
      outputDigest: { Body: bHandle.outputDigest }, context: { handedness: 'normal' },
      ...stamp(handle),
    };
    handles[`handle:${keyName}`] = path;
    say(`  handle:${keyName} path ${path} GlobalId ${globalId(path)} inputsHash ${attrs['ifclite::param::derived'].inputsHash}`);
    data.push({ path, children: { Body: bHandle.path }, attributes: attrs });
  }

  // Occurrence: hosted child of the wall, type edge windowType.
  const occT = T(2.4, 0, 1.0);
  const occAttrs = { 'bsi::ifc::class': cls('IfcWindow'), 'usd::xformop': { transform: occT },
    ...ifcKey(window_, 'occurrence', evaluator(window_.doc, wGiven, {}, { host: { thickness: th } }).ev) };
  const composedOcc = { ...typeAttrs, ...occAttrs };
  const uses = { 'handle:sash1': handle.evalDigest, 'handle:sash2': handle.evalDigest };
  const wVals = { ...wGiven, frameMaterial: { ref: P.wood }, glazingMaterial: { ref: P.glass }, handleModel: slot };
  occAttrs['ifclite::param::derived'] = {
    inputsHash: inputsHash(composedOcc),
    sourceHash: sourceHash(window_, { values: wVals, context: { host: { thickness: th } }, uses, profile }, 'window occurrence'),
    dependencies: dependencies(window_, { 'handle:sash1': handle.digest, 'handle:sash2': handle.digest }),
    outputDigest: { 'Body.frameMaterial': bFrame.outputDigest, 'Body.glazingMaterial': bGlass.outputDigest, Void: bVoid.outputDigest },
    context: { host: { thickness: th } }, outputs: {},
    ...stamp(window_),
  };
  say(`  window occurrence inputsHash ${occAttrs['ifclite::param::derived'].inputsHash}`);
  data.push({ path: P.occ, inherits: { windowType: P.type },
    children: { 'Body.frameMaterial': bFrame.path, 'Body.glazingMaterial': bGlass.path, Void: bVoid.path, ...handles },
    attributes: occAttrs });
  data.push(bFrame.node, bGlass.node, bVoid.node, bHandle.node);

  // Plain host wall: uncut BodyBase, cut Body, cut stamp.
  const baseMesh = usdMesh(box(0, 5, 0, th, 0, 3));
  const x0 = 2.4, x1 = 2.4 + W, z0 = 1.0, z1 = 1.0 + H;
  const cutMesh = usdMesh(merge(box(0, x0, 0, th, 0, 3), box(x1, 5, 0, th, 0, 3), box(x0, x1, 0, th, 0, z0), box(x0, x1, 0, th, z1, 3)));
  meshReport('wall BodyBase', baseMesh); meshReport('wall Body (cut)', cutMesh);
  const bBase = bakedNode({ 'usd::usdgeom::mesh': baseMesh, ...invisible }, {});
  const bCut = bakedNode({ 'usd::usdgeom::mesh': cutMesh }, {});
  const cuts = [{ child: P.occ, void: 'Void', digest: bVoid.outputDigest, transform: occT }];
  const wallPre = { v: 'ifcx-param-source/1', base: bBase.outputDigest, cuts };
  const wallSource = digestOf(wallPre);
  say(`  wall sourceHash ${wallSource}`); say(`    preimage ${jcs(wallPre)}`);
  data.splice(1, 0, { path: P.wall, inherits: { material: P.concrete },
    children: { BodyBase: bBase.path, Body: bCut.path, Window_17: P.occ },
    attributes: { 'bsi::ifc::class': cls('IfcWall'), 'bsi::ifc::prop::Width': th,
      'ifclite::param::derived': { sourceHash: wallSource, outputDigest: { BodyBase: bBase.outputDigest, Body: bCut.outputDigest }, cuts, baseKnown: true, evaluator: EVALUATOR } } });
  data.push(bBase.node, bCut.node);
  const file = finishFile('example-casement-in-wall', data, { ...generatedSchemas(window_), ...generatedSchemas(handle) });
  write('casement-in-wall.ifcx', file);
}
if (LOG) writeFileSync(LOG, log.join('\n') + '\n');
