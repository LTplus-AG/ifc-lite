/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Recomputes every digest, path and hash in an example IFCX file from the file alone, using the
// preimages in ../../spec-sketch.md, and re-evaluates the scalar parts it can (flex cases, ports,
// properties, envelopes) with the small evaluator in lib.mjs. Usage: node verify.mjs <file.ifcx>
import { readFileSync } from 'node:fs';
import {
  jcs, sha, digestOf, uuidv5, ID_NS, evaluationDigest, inputsHash, si, definitionKey, globalId,
  effectiveProfile, evaluator, runFlex, usdMesh, box,
} from './lib.mjs';

const file = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const nodes = new Map(file.data.map((n) => [n.path, n]));
let checks = 0; let fails = 0;
const ok = (cond, what) => { checks++; if (!cond) { fails++; console.log('FAIL', what); } };
const same = (a, b) => jcs(a) === jcs(b);

// Embedded documents: path from digest, digest over the string's UTF-8 bytes, identity fields present.
const docs = new Map();
for (const n of file.data) {
  const s = n.attributes?.['ifclite::param::definition'];
  if (!s) continue;
  const d = sha(s); const doc = JSON.parse(s); docs.set(d, doc);
  ok(n.path === uuidv5(ID_NS, 'definition/' + d), `embedded document path ${n.path}`);
  ok(jcs(doc) === s, `embedded document ${n.path} is in canonical (RFC 8785) form`);
  ok(['definition', 'package'].includes(doc.kind) && doc.id && doc.version && doc.form === 'canonical', `identity fields of ${doc.id}`);
  // The small evaluator covers definitions without host context; others are listed as skipped.
  if (doc.kind === 'definition' && doc.context) console.log(`  flex ${doc.id}: skipped, reads host context`);
  else if (doc.kind === 'definition') for (const r of runFlex(doc)) ok(!r.problems.length, `flex ${doc.id} #${r.index} ${r.problems.join('; ')}`);
}
// Baked nodes: outputDigest over own attributes without the marker and own inherits ({} when absent).
const baked = new Map();
for (const n of file.data) {
  const m = n.attributes?.['ifclite::param::baked'];
  if (!m) continue;
  const { 'ifclite::param::baked': _, ...attributes } = n.attributes;
  const d = digestOf({ attributes, inherits: n.inherits || {} });
  ok(m.outputDigest === d, `baked marker digest ${n.path}`);
  ok(n.path === uuidv5(ID_NS, 'baked/' + d), `baked path ${n.path}`);
  const mesh = attributes['usd::usdgeom::mesh'];
  ok(mesh && mesh.points.length > 0 && mesh.faceVertexIndices.length > 0, `non-empty mesh ${n.path}`);
  baked.set(n.path, d);
}
// Composition used here: own attributes over those inherited through a "...Type" edge.
const composed = (n) => {
  const typeEdge = Object.entries(n.inherits || {}).find(([k]) => k.endsWith('Type'));
  return { ...(typeEdge ? nodes.get(typeEdge[1]).attributes : {}), ...n.attributes };
};
// Use sites generated inside another definition carry no catalog block of their own.
const useSites = new Set(file.data.flatMap((n) => Object.entries(n.children || {}).filter(([k]) => k.includes(':')).map(([, p]) => p)));
const project = file.data.find((n) => n.attributes?.['bsi::ifc::class']?.code === 'IfcProject');
const profile = project.attributes['ifclite::param::bakeProfile'];
for (const n of file.data) {
  const rec = n.attributes?.['ifclite::param::derived'];
  if (!rec) continue;
  const A = composed(n);
  for (const [child, d] of Object.entries(rec.outputDigest)) ok(baked.get(n.children?.[child]) === d, `${n.path} outputDigest.${child}`);
  if (!A['ifclite::param::ref']) {
    // Plain host: {v, base, cuts}; each cut matches the composed opening's Void and transform.
    for (const c of rec.cuts || []) {
      const occ = nodes.get(c.child);
      ok(baked.get(occ.children[c.void]) === c.digest, `cut digest ${c.child}`);
      ok(same(occ.attributes['usd::xformop'].transform, c.transform), `cut transform ${c.child}`);
    }
    ok(rec.sourceHash === digestOf({ v: 'ifcx-param-source/1', base: rec.outputDigest.BodyBase, cuts: rec.cuts }), `plain host sourceHash ${n.path}`);
    continue;
  }
  ok(rec.inputsHash === inputsHash(A), `inputsHash ${n.path}`);
  const pin = A['ifclite::param::ref'];
  const doc = docs.get(pin.digest);
  ok(doc?.kind === 'definition', `pinned definition embedded for ${n.path}`);
  if (!doc) continue;
  ok(`${doc.id}@${doc.version}` === pin.definition, `pinned id and version match the document ${n.path}`);
  ok(rec.dependencies?.definition === pin.digest, `dependencies.definition ${n.path}`);
  const key = definitionKey(doc.id);
  const values = {}; const given = {};
  for (const [id, inp] of Object.entries(doc.inputs)) {
    const v = A[`ifclite::param::value::${key}::${id}`] ?? A[`ifclite::param::slot::${key}::${id}`];
    if (inp.type === 'material') values[id] = v.ref;
    else if (inp.type.slot) { const s = v || inp.default; values[id] = { definition: s.definition.split('@')[0], values: s.values || {} }; }
    else { values[id] = v !== undefined ? v : (inp.default !== undefined ? si(inp.default) : null); if (v !== undefined) given[id] = v; }
  }
  // Use sites: generated children that carry their own pin.
  const uses = {}; const usePins = {};
  for (const [name, p] of Object.entries(n.children || {})) {
    const c = nodes.get(p); const cref = c?.attributes?.['ifclite::param::ref'];
    if (cref && name.includes(':')) { uses[name] = evaluationDigest(docs.get(cref.digest)); usePins[name] = cref.digest; }
  }
  ok(same(rec.dependencies.uses, usePins), `dependencies.uses ${n.path}`);
  const pre = { v: 'ifcx-param-source/1', language: doc.language, definition: evaluationDigest(doc), uses, packages: {},
    bakeProfile: effectiveProfile(doc, profile), values, context: rec.context || {}, cuts: rec.cuts || [] };
  ok(rec.sourceHash === digestOf(pre), `sourceHash ${n.path}`);
  // Children named after the effective bake profile's identifiers only.
  const reps = effectiveProfile(doc, profile).representations;
  ok(Object.keys(rec.outputDigest).every((c) => reps.includes(c.split(/[.@]/)[0]) || c === 'Void'), `representations within the bake profile ${n.path}`);
  // Re-evaluate what the small evaluator covers (v1.0 definitions without host context).
  if (!doc.context) {
    const ev = evaluator(doc, given).ev;
    for (const [k, node] of Object.entries(doc.properties || {})) ok(Object.is(A[k], ev(node)), `property ${k} ${n.path}`);
    for (const [id, p] of Object.entries(doc.interface?.ports || {})) {
      const want = { frame: { origin: p.frame.origin.map(ev), axis: p.frame.axis.map(ev), refDirection: p.frame.refDirection.map(ev) },
        domain: p.domain, flow: p.flow, system: p.system, code: p.code, connectionTypes: p.connectionTypes,
        nominalSize: ev(p.nominalSize), size: ev(p.size) };
      ok(same(rec.ports?.[id], want), `port ${id} ${n.path}`);
    }
    for (const [id, e] of Object.entries(doc.interface?.envelopes || {})) {
      const [x0, x1] = e.x.map(ev); const [y0, y1] = e.y.map(ev); const [z0, z1] = e.z.map(ev);
      const stored = nodes.get(n.children?.[`Clearance.${id}`])?.attributes?.['usd::usdgeom::mesh'];
      ok(same(stored, usdMesh(box(x0, x1, y0, y1, z0, z1))), `envelope Clearance.${id} ${n.path}`);
    }
  }
  // Classification on the type node equals the definition's.
  if (doc.classification) ok(same(A['ifclite::param::classification'], doc.classification), `classification ${n.path}`);
  // Catalog package pinned by the type node is embedded and matches its row.
  const cat = A['ifclite::param::catalog'];
  if (!useSites.has(n.path)) ok(cat?.manufacturer === doc.manufacturer && cat?.uri === doc.uri, `catalog manufacturer and uri ${n.path}`);
  if (cat?.digest) {
    const pkg = docs.get(cat.digest);
    ok(pkg?.kind === 'package' && `${pkg.id}@${pkg.version}` === cat.package && pkg.for === doc.id, `catalog package identity ${n.path}`);
    const row = pkg?.rows[A['ifclite::param::row']];
    ok(!!row, `catalog row ${n.path}`);
    const roleField = { article: 'articleNumber', gtin: 'gtin', gln: 'gln', status: 'status', successor: 'successor', validFrom: 'validFrom', validTo: 'validTo', text: 'text' };
    for (const [col, spec] of Object.entries(pkg?.columns || {})) {
      if (spec.role === 'input') ok(same(si(row[col]) ?? undefined, A[`ifclite::param::value::${key}::${col}`]), `row value ${col} ${n.path}`);
      else if (roleField[spec.role]) ok(same(row[col] ?? undefined, cat[roleField[spec.role]]), `catalog ${roleField[spec.role]} ${n.path}`);
    }
  }
}
// Generated children: path = UUIDv5(<parent>/<op id>/<key>), GlobalId shown.
for (const n of file.data) for (const [name, p] of Object.entries(n.children || {})) {
  if (!name.includes(':') || name.startsWith('definition:')) continue;
  const [op, ...keys] = name.split(':');
  ok(p === uuidv5(ID_NS, [n.path, op, ...keys].join('/')), `generated child path ${name}`);
  console.log(`  generated child ${name} -> ${p}, GlobalId ${globalId(p)}`);
}
console.log(`${checks} checks, ${fails} failures`);
process.exitCode = fails ? 1 : 0;
