/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Recomputes every digest, path and hash in an example IFCX file from the file alone, using the
// preimages in ../../spec-sketch.md, and re-evaluates the scalar parts it can (flex cases, ports,
// properties, envelopes) with the small evaluator in lib.mjs. Scope: one layer, composition over
// one `*Type` edge. Usage: node verify.mjs <file.ifcx>; exits 1 on any failure.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  jcs, sha, digestOf, uuidv5, ID_NS, evaluationDigest, packageEvaluationProjection, inputsHash, si, definitionKey,
  globalId, effectiveProfile, evaluator, runFlex, evalPorts, envelopeMesh, lookupPins,
} from './lib.mjs';

const ROLE_FIELD = { article: 'articleNumber', gtin: 'gtin', gln: 'gln', status: 'status', successor: 'successor', validFrom: 'validFrom', validTo: 'validTo', text: 'text' };

export function verify(file) {
  const lines = []; let checks = 0; let fails = 0;
  const expected = new Map(); // recomputed inputsHash and sourceHash per record, for the selftest
  const ok = (cond, what) => { checks++; if (!cond) { fails++; lines.push('FAIL ' + what); } return cond; };
  const same = (a, b) => jcs(a ?? null) === jcs(b ?? null);
  // An evaluation error is a failed check, never a crash of the verifier.
  const attempt = (what, fn) => { try { fn(); } catch (e) { ok(false, `${what}: ${e.message}`); } };
  const nodes = new Map(file.data.map((n) => [n.path, n]));
  const project = file.data.find((n) => n.attributes?.['bsi::ifc::class']?.code === 'IfcProject');
  const profile = project?.attributes?.['ifclite::param::bakeProfile'];
  ok(project && profile, 'project node with a bake profile');

  // Embedded documents: path from digest, digest over the string's UTF-8 bytes, canonical form, identity
  // fields, and listed under the project as definition:<hex digest>, in both directions.
  const docs = new Map();
  const listed = Object.entries(project?.children || {}).filter(([k]) => k.startsWith('definition:'));
  for (const n of file.data) {
    const s = n.attributes?.['ifclite::param::definition'];
    if (!s) continue;
    const d = sha(s); const doc = JSON.parse(s); docs.set(d, doc);
    ok(n.path === uuidv5(ID_NS, 'definition/' + d), `embedded document path ${n.path}`);
    ok(jcs(doc) === s, `embedded document ${n.path} is in canonical (RFC 8785) form`);
    ok(['definition', 'package'].includes(doc.kind) && doc.id && doc.version && doc.form === 'canonical', `identity fields of ${doc.id}`);
    ok(project?.children?.[`definition:${d.slice(7)}`] === n.path, `embedded document ${doc.id} listed under the project by its digest`);
  }
  for (const [name, p] of listed) ok(docs.get('sha256-' + name.slice(11)) && nodes.get(p)?.attributes?.['ifclite::param::definition'], `project child ${name} names an embedded document with that digest`);

  // Lookup packages a definition pins, resolved from the embedded documents.
  const resolvePackages = (doc, where) => {
    const packages = {}; const deps = {}; const source = {};
    for (const [name, pin] of Object.entries(lookupPins(doc))) {
      const pkg = docs.get(pin.digest);
      if (!ok(pkg?.kind === 'package' && `${pkg.id}@${pkg.version}` === pin.package && pkg.for === doc.id, `lookup package ${name} of ${doc.id} embedded and matching its pin${where}`)) continue;
      packages[name] = pkg; deps[name] = pin.digest; source[name] = digestOf(packageEvaluationProjection(pkg));
    }
    return { packages, deps, source };
  };
  for (const doc of docs.values()) {
    if (doc.kind !== 'definition') continue;
    // The small evaluator covers definitions without host context; others are listed as skipped.
    if (doc.context) { lines.push(`  flex ${doc.id}: skipped, reads host context`); continue; }
    const { packages } = resolvePackages(doc, '');
    attempt(`flex ${doc.id}`, () => { for (const r of runFlex(doc, packages)) ok(!r.problems.length, `flex ${doc.id} #${r.index} ${r.problems.join('; ')}`); });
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

  // Composition used here: own attributes over those inherited through one "...Type" edge.
  const typeEdge = (n) => Object.entries(n.inherits || {}).find(([k]) => k.endsWith('Type'));
  const composed = (n) => { const e = typeEdge(n); return { ...(e ? nodes.get(e[1])?.attributes : {}), ...n.attributes }; };
  const pinned = (attrs) => docs.get(attrs?.['ifclite::param::ref']?.digest);
  // Generated children are named after a `use` or `element` op of the parent's pinned definition.
  const generatedOps = (doc) => {
    const ids = new Set();
    const walk = (x) => { if (Array.isArray(x)) return x.forEach(walk); if (!x || typeof x !== 'object') return;
      if ((x.op === 'use' && x.shared) || x.op === 'element') ids.add(x.id); Object.values(x).forEach(walk); };
    walk(doc?.representations);
    return ids;
  };
  const generated = []; // [parent, child name, child path]
  for (const n of file.data) {
    const ids = generatedOps(pinned(composed(n)));
    for (const [name, p] of Object.entries(n.children || {})) if (ids.has(name.split(':')[0])) generated.push([n, name, p]);
  }
  const generatedPaths = new Set(generated.map(([, , p]) => p));

  // Derived records on occurrences and generated children.
  for (const n of file.data) {
    const rec = n.attributes?.['ifclite::param::derived'];
    if (!rec) continue;
    const A = composed(n);
    // Every baked child edge has an outputDigest entry and every entry names a baked child edge.
    const bakedEdges = Object.entries(n.children || {}).filter(([, p]) => baked.has(p)).map(([k]) => k).sort();
    ok(same(bakedEdges, Object.keys(rec.outputDigest || {}).sort()), `${n.path} outputDigest lists exactly its baked children`);
    for (const [child, d] of Object.entries(rec.outputDigest || {})) ok(baked.get(n.children?.[child]) === d, `${n.path} outputDigest.${child}`);
    if (!A['ifclite::param::ref']) {
      // Plain host: {v, base, cuts}; each cut matches the composed opening's Void and transform.
      for (const c of rec.cuts || []) {
        const occ = nodes.get(c.child);
        ok(baked.get(occ?.children?.[c.void]) === c.digest, `cut digest ${c.child}`);
        ok(same(occ?.attributes?.['usd::xformop']?.transform, c.transform), `cut transform ${c.child}`);
      }
      ok(rec.sourceHash === digestOf({ v: 'ifcx-param-source/1', base: rec.outputDigest?.BodyBase, cuts: rec.cuts }), `plain host sourceHash ${n.path}`);
      continue;
    }
    ok(rec.inputsHash === inputsHash(A), `inputsHash ${n.path}`);
    const pin = A['ifclite::param::ref'];
    const doc = docs.get(pin.digest);
    if (!ok(doc?.kind === 'definition', `pinned definition embedded for ${n.path}`)) continue;
    ok(`${doc.id}@${doc.version}` === pin.definition, `pinned id and version match the document ${n.path}`);
    ok(rec.dependencies?.definition === pin.digest, `dependencies.definition ${n.path}`);
    const key = definitionKey(doc.id);
    const values = {}; const given = {};
    for (const [id, inp] of Object.entries(doc.inputs)) {
      const v = A[`ifclite::param::value::${key}::${id}`] ?? A[`ifclite::param::slot::${key}::${id}`];
      if (inp.type === 'material') values[id] = v?.ref;
      else if (inp.type.slot) { const s = v || inp.default; values[id] = { definition: s.definition.split('@')[0], values: s.values || {} }; }
      else { values[id] = v !== undefined && v !== null ? v : (inp.default !== undefined ? si(inp.default) : null); if (v !== undefined) given[id] = v; }
    }
    // Use sites: generated children that carry their own pin.
    const uses = {}; const usePins = {};
    for (const [parent, name, p] of generated) {
      if (parent !== n) continue;
      const cref = nodes.get(p)?.attributes?.['ifclite::param::ref'];
      const cdoc = docs.get(cref?.digest);
      if (ok(cdoc, `use site ${name} of ${n.path} pins an embedded definition`)) { uses[name] = evaluationDigest(cdoc); usePins[name] = cref.digest; }
    }
    ok(same(rec.dependencies?.uses, usePins), `dependencies.uses ${n.path}`);
    const pk = resolvePackages(doc, ` for ${n.path}`);
    ok(same(rec.dependencies?.packages, pk.deps), `dependencies.packages ${n.path}`);
    const eff = effectiveProfile(doc, profile);
    const pre = { v: 'ifcx-param-source/1', language: doc.language, definition: evaluationDigest(doc), uses, packages: pk.source,
      bakeProfile: eff, values, context: rec.context || {}, cuts: rec.cuts || [] };
    expected.set(n.path, { inputsHash: inputsHash(A), sourceHash: digestOf(pre) });
    ok(rec.sourceHash === digestOf(pre), `sourceHash ${n.path}`);
    // Children named after the effective bake profile's identifiers only (Void is v1.1).
    ok(Object.keys(rec.outputDigest || {}).every((c) => eff.representations.includes(c.split(/[.@]/)[0]) || c === 'Void'), `representations within the bake profile ${n.path}`);
    // Re-evaluate what the small evaluator covers (definitions without host context).
    if (!doc.context) attempt(`re-evaluation of ${n.path}`, () => {
      const ev = evaluator(doc, given, pk.packages).ev;
      for (const [k, node] of Object.entries(doc.properties || {})) ok(Object.is(A[k], ev(node)), `property ${k} ${n.path}`);
      ok(same(rec.ports || {}, evalPorts(doc, ev)), `ports ${n.path}`);
      if (eff.representations.includes('Clearance')) {
        for (const [id, e] of Object.entries(doc.interface?.envelopes || {})) {
          const stored = nodes.get(n.children?.[`Clearance.${id}`])?.attributes?.['usd::usdgeom::mesh'];
          ok(same(stored, envelopeMesh(e, ev)), `envelope Clearance.${id} ${n.path}`);
        }
      }
    });
  }

  // Type nodes: catalog fields, classification and rows. A field is present exactly when its source is.
  const typeNodes = new Set(file.data.map(typeEdge).filter(Boolean).map(([, p]) => p));
  for (const p of typeNodes) {
    const T = nodes.get(p); const A = T?.attributes || {};
    const doc = pinned(A);
    if (!ok(doc?.kind === 'definition', `type node ${p} pins an embedded definition`)) continue;
    const key = definitionKey(doc.id);
    const cat = A['ifclite::param::catalog'] || {};
    ok(cat.manufacturer === doc.manufacturer && cat.uri === doc.uri, `catalog manufacturer and uri ${p}`);
    ok(same(cat.disclaimer, doc.disclaimer), `catalog disclaimer present exactly when the definition has one ${p}`);
    ok(same(A['ifclite::param::classification'], doc.classification), `classification present exactly when the definition has one ${p}`);
    // The row table: a catalog package, or an inline table with input columns.
    const [, table] = Object.entries(doc.tables || {}).find(([, t]) => t.catalog || Object.values(t.columns || {}).some((c) => c.role === 'input')) || [];
    let columns = {}; let row;
    if (table?.catalog) {
      const pkg = docs.get(cat.digest);
      if (!ok(pkg?.kind === 'package' && `${pkg.id}@${pkg.version}` === cat.package && pkg.id === table.catalog && pkg.for === doc.id, `catalog package identity ${p}`)) continue;
      columns = pkg.columns; row = pkg.rows[A['ifclite::param::row']];
    } else {
      ok(cat.package === undefined && cat.digest === undefined, `no catalog package pin without a catalog table ${p}`);
      if (table) { columns = table.columns; row = table.rows?.[A['ifclite::param::row']]; }
    }
    if (A['ifclite::param::row'] === undefined) row = {};
    if (!ok(row, `row ${A['ifclite::param::row']} exists ${p}`)) continue;
    const present = (v) => (v === null || v === undefined ? undefined : v);
    for (const f of Object.values(ROLE_FIELD)) {
      const col = Object.entries(columns).find(([, s]) => ROLE_FIELD[s.role] === f)?.[0];
      ok(same(present(col && row[col]), cat[f]), `catalog ${f} ${p}`);
    }
    for (const [col, spec] of Object.entries(columns)) {
      if (spec.role === 'property') ok(same(present(si(row[col])), A[spec.property]), `row property ${spec.property} ${p}`);
      // Input cells bind the type node's values only when the table asks for it.
      if (spec.role === 'input' && table.mustMatchRow) ok(same(present(si(row[col])), A[`ifclite::param::value::${key}::${col}`]), `row value ${col} ${p}`);
    }
  }

  // Generated children: path = UUIDv5(<parent>/<op id>/<key>...), GlobalId shown.
  for (const [n, name, p] of generated) {
    const [op, ...keys] = name.split(':');
    ok(p === uuidv5(ID_NS, [n.path, op, ...keys].join('/')), `generated child path ${name}`);
    lines.push(`  generated child ${name} -> ${p}, GlobalId ${globalId(p)}`);
  }
  ok(generatedPaths.size === generated.length, 'each generated child path is used once');
  return { checks, fails, lines, expected };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const r = verify(JSON.parse(readFileSync(process.argv[2], 'utf8')));
  for (const l of r.lines) console.log(l);
  console.log(`${r.checks} checks, ${r.fails} failures`);
  process.exitCode = r.fails ? 1 : 0;
}
