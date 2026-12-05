/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Recomputes every digest, path and hash in an example IFCX file from the file alone, using the
// preimages in ../../spec-sketch.md, and re-evaluates the scalar parts it can (flex cases, ports,
// properties, envelopes) with the small evaluator in evaluate.mjs. Scope: one layer, composition over
// one `*Type` edge. Usage: node verify.mjs <file.ifcx>; exits 1 on any failure.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  jcs, sha, digestOf, uuidv5, ID_NS, evaluationDigest, packageEvaluationProjection, inputsHash, si, definitionKey,
  globalId, effectiveProfile, evaluator, checkValues, runFlex, evalPorts, evalIfc, envelopeMesh, lookupPins, outputPreimage, ROLE_FIELD, sourcePreimage, own,
  lower, propExpr, releaseAllows, PARAM, CORE_KEYS, INPUT_KEY_PREFIXES, CATALOG_MEMBERS,
} from './lib.mjs';

// Duplicate member names in a JSON text: the first duplicate's member name, or null. Different
// parsers keep different copies, so a file with one is rejected before anything is read. Text that
// is not JSON throws the parse error first, so the scan below only sees terminated strings.
export function duplicateKey(text) {
  JSON.parse(text);
  const stack = []; let i = 0; let expectKey = false;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1; while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      if (expectKey) {
        const k = JSON.parse(text.slice(i, j + 1)); const keys = stack[stack.length - 1];
        if (keys.has(k)) return k; keys.add(k); expectKey = false;
      }
      i = j + 1; continue;
    }
    if (c === '{') { stack.push(new Set()); expectKey = true; } else if (c === '[') stack.push(null);
    else if (c === '}' || c === ']') stack.pop();
    else if (c === ',') expectKey = stack[stack.length - 1] instanceof Set;
    i++;
  }
  return null;
}
const KEY = /^[A-Za-z0-9_.-]{1,64}$/;
const isInputKey = (k) => INPUT_KEY_PREFIXES.some((p) => k.startsWith(p));
// A value, slot or bind key split into its kind and id; `named` says whether it names a declared
// input of `doc`, or with `allowBind` a declared context for a bind key.
function inputKey(k, doc, allowBind) {
  const [kind, ...rest] = k.slice(PARAM.length).split('::'); const id = rest.pop();
  const declared = kind === 'bind' ? allowBind && Object.hasOwn(doc.context || {}, id) : Object.hasOwn(doc.inputs, id);
  return { kind, id, named: rest.join('::') === definitionKey(doc.id) && declared };
}
// Input values as written on a node (`values`) and the scalar ones the evaluator gets (`given`):
// material and slot values do not reach it.
const nodeValues = (doc, A) => {
  const key = definitionKey(doc.id); const values = {}; const given = {};
  for (const [id, inp] of Object.entries(doc.inputs)) {
    const v = A[`ifcxparam::value::${key}::${id}`] ?? A[`ifcxparam::slot::${key}::${id}`];
    if (v === undefined) continue;
    values[id] = v;
    if (inp.type !== 'material' && !inp.type.slot) given[id] = v;
  }
  return { values, given };
};
const INSTANCE_REQUIRED = ['inputsHash', 'sourceHash', 'dependencies', 'outputDigest', 'evaluator', 'language', 'tolerance'];
const INSTANCE_OPTIONAL = ['context', 'outputs', 'ports'];
// Record members of a release after 1.0 (the role table of the sketch's IFCX carrier).
const RECORD_SINCE = { outputs: '1.1', cuts: '1.1', baseKnown: '1.1' };

export function verify(file) {
  const lines = []; let checks = 0; let fails = 0;
  const expected = new Map(); // recomputed inputsHash and sourceHash per record, for the selftest
  const ok = (cond, what) => { checks++; if (!cond) { fails++; lines.push('FAIL ' + what); } return cond; };
  // Absence is not null: a stored null never stands for a member the definition does not produce.
  const same = (a, b) => (a === undefined) === (b === undefined) && (a === undefined || jcs(a) === jcs(b));
  // An evaluation error or a malformed node is a failed check, never a crash of the verifier.
  const attempt = (what, fn) => { try { fn(); } catch (e) { ok(false, `${what}: ${e.message}`); } };
  // Every property the definition computes, as stored on a node's attributes A.
  const checkProps = (doc, A, ev, where) => { for (const [k, node] of Object.entries(doc.properties || {})) ok(Object.is(own(A, k), ev(propExpr(node))), `property ${k} ${where}`); };
  ok(Array.isArray(file?.data) && file.data.every((n) => n && typeof n === 'object'), 'data is a list of nodes');
  const data = Array.isArray(file?.data) ? file.data.filter((n) => n && typeof n === 'object') : [];
  const nodes = new Map(data.map((n) => [n.path, n]));
  // One entry per path: the verifier reads one layer and checks each path once, so a second entry would go unchecked.
  ok(nodes.size === data.length, 'each node path appears once');
  const project = data.find((n) => n.attributes?.['bsi::ifc::class']?.code === 'IfcProject');
  const profile = project?.attributes?.['ifcxparam::bakeProfile'];
  ok(project && Array.isArray(profile?.representations), 'project node with a bake profile');

  // Embedded documents: path from digest, digest over the string's UTF-8 bytes, canonical form, identity
  // fields, and listed under the project as definition:<hex digest>, in both directions.
  const docs = new Map();
  const listed = Object.entries(project?.children || {}).filter(([k]) => k.startsWith('definition:'));
  for (const n of data) {
    const s = n.attributes?.['ifcxparam::definition'];
    if (s === undefined) continue;
    if (!ok(typeof s === 'string', `embedded document ${n.path} is a string`)) continue;
    let doc;
    try { doc = JSON.parse(s); } catch (e) { ok(false, `embedded document ${n.path} parses: ${e.message}`); continue; }
    const d = sha(s);
    ok(n.path === uuidv5(ID_NS, 'definition/' + d), `embedded document path ${n.path}`);
    ok(jcs(doc) === s, `embedded document ${n.path} is in canonical (RFC 8785) form`);
    if (!ok(doc && ['definition', 'package'].includes(doc.kind) && doc.id && doc.version && doc.form === 'canonical', `identity fields of ${doc?.id ?? n.path}`)) continue;
    // Load rules the lowering applies (id, version and URI grammar, closed members, the IFC attribute
    // allowlist); a canonical document is a fixed point of the lowering.
    attempt(`load rules of ${doc.id}`, () => ok(jcs(lower(doc).doc) === s, `${doc.id} is unchanged by lowering`));
    docs.set(d, doc);
    ok(project?.children?.[`definition:${d.slice(7)}`] === n.path, `embedded document ${doc.id} listed under the project by its digest`);
  }
  for (const [name, p] of listed) ok(docs.get('sha256-' + name.slice(11)) && nodes.get(p)?.attributes?.['ifcxparam::definition'], `project child ${name} names an embedded document with that digest`);

  // Lookup packages a definition pins, resolved from the embedded documents.
  const packageSource = new Map(); // package document -> evaluation digest, hashed once
  const sourceOf = (pkg) => { if (!packageSource.has(pkg)) packageSource.set(pkg, digestOf(packageEvaluationProjection(pkg))); return packageSource.get(pkg); };
  const resolvePackages = (doc, where) => {
    const packages = {}; const deps = {}; const source = {};
    for (const [name, pin] of Object.entries(lookupPins(doc))) {
      const pkg = docs.get(pin.digest);
      if (!ok(pkg?.kind === 'package' && `${pkg.id}@${pkg.version}` === pin.package && pkg.for === doc.id, `lookup package ${name} of ${doc.id} embedded and matching its pin${where}`)) continue;
      packages[name] = pkg; deps[name] = pin.digest; source[name] = sourceOf(pkg);
    }
    return { packages, deps, source };
  };
  for (const doc of docs.values()) {
    if (doc.kind !== 'definition') continue;
    attempt(`flex ${doc.id}`, () => {
      for (const r of runFlex(doc, resolvePackages(doc, '').packages)) ok(!r.problems.length, `flex ${doc.id} #${r.index} ${r.problems.join('; ')}`);
    });
  }

  // ifcx-param keys: only the core keys and the input prefixes; catalog fields a closed list.
  for (const n of data) {
    for (const k of Object.keys(n.attributes || {})) if (k.startsWith('ifcxparam::')) ok(CORE_KEYS.includes(k) || isInputKey(k), `known ifcx-param key ${k} on ${n.path}`);
    const cat = n.attributes?.['ifcxparam::catalog'];
    if (cat) ok(Object.keys(cat).every((k) => CATALOG_MEMBERS.includes(k)), `catalog fields are the listed ones ${n.path}`);
  }

  // Baked nodes: outputDigest over own attributes without the marker and own inherits ({} when absent).
  const baked = new Map();
  for (const n of data) {
    const m = n.attributes?.['ifcxparam::baked'];
    if (!m) continue;
    const { 'ifcxparam::baked': _, ...attributes } = n.attributes;
    const d = digestOf(outputPreimage(attributes, n.inherits));
    ok(m.outputDigest === d, `baked marker digest ${n.path}`);
    ok(n.path === uuidv5(ID_NS, 'baked/' + d), `baked path ${n.path}`);
    // A valid mesh: finite 3D points, triangle indices that are integers within the points.
    const mesh = attributes['usd::usdgeom::mesh']; const P = mesh?.points; const F = mesh?.faceVertexIndices;
    ok(Array.isArray(P) && P.length > 0 && Array.isArray(F) && F.length > 0, `non-empty mesh ${n.path}`);
    if (Array.isArray(P) && Array.isArray(F)) {
      ok(P.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)), `mesh points are finite 3D points ${n.path}`);
      ok(F.length % 3 === 0 && F.every((i) => Number.isInteger(i) && i >= 0 && i < P.length), `mesh indices are triangles within the points ${n.path}`);
    }
    // What a baked node inherits adds no geometry, visibility or transform outside its digest.
    for (const [edge, p] of Object.entries(n.inherits || {})) {
      ok(!Object.keys(nodes.get(p)?.attributes || {}).some((k) => k.startsWith('usd::')), `${edge} inherited by baked node ${n.path} carries no usd attributes`);
    }
    baked.set(n.path, d);
  }

  // Composition used here: own attributes over those inherited through one "...Type" edge.
  const typeEdge = (n) => Object.entries(n.inherits || {}).find(([k]) => k.endsWith('Type'));
  const composed = (n) => { const e = typeEdge(n); return { ...(e ? nodes.get(e[1])?.attributes : {}), ...n.attributes }; };
  const pinned = (attrs) => docs.get(attrs?.['ifcxparam::ref']?.digest);
  // Type nodes: targets of a `*Type` edge, and nodes marked as one by a `*Type` class, a row or
  // catalog fields and having no type edge of its own, so a type no occurrence inherits from is
  // still checked as a type and an occurrence carrying a row is not exempt from the record rule.
  const ownTypeMark = (a) => /Type$/.test(a?.['bsi::ifc::class']?.code || '') || Object.hasOwn(a || {}, 'ifcxparam::row') || Object.hasOwn(a || {}, 'ifcxparam::catalog');
  const typeNodes = new Set([...data.map(typeEdge).filter(Boolean).map(([, p]) => p), ...data.filter((n) => !typeEdge(n) && ownTypeMark(n.attributes)).map((n) => n.path)]);
  // Generated children are named after a shared `use` or an `element` op of the parent's pinned
  // definition: each such op with the repeat that encloses it, if any. Children of a non-shared
  // `use` are named through it (`<use id>~...`); this tool does not expand one, so it lists them
  // and fails such a child or such a use instead of passing it unchecked.
  // An op under a second repeat, or under an ancestor with its own `when` or `cases`, is not modelled, so it is
  // listed in `deep` and failed rather than checked against the innermost repeat alone.
  const generatedOps = (doc) => {
    const ops = new Map(); const nested = []; const deep = [];
    const walk = (x, repeat, outer) => { if (Array.isArray(x)) return x.forEach((v) => walk(v, repeat, outer)); if (!x || typeof x !== 'object') return;
      if ((x.op === 'use' && x.shared) || x.op === 'element') { if (outer) deep.push(x.id); else ops.set(x.id, { op: x, repeat }); }
      else if (x.op === 'use') nested.push(x);
      const isRepeat = x.op === 'repeat';
      const conditional = !isRepeat && typeof x.op === 'string' && (x.when !== undefined || x.cases !== undefined);
      const next = outer || (isRepeat && repeat !== null) || conditional;
      for (const v of Object.values(x)) walk(v, isRepeat ? x : repeat, next); };
    walk(doc?.representations, null, false);
    return { ops, nested, deep };
  };
  const generated = []; // [parent, child name, child path]
  for (const n of data) {
    const doc = pinned(composed(n)); if (!doc) continue;
    const { ops, nested, deep } = generatedOps(doc);
    for (const [name, p] of Object.entries(n.children || {})) {
      const site = name.split(':')[0];
      if (name.includes('~') || nested.some((u) => u.id === site)) ok(false, `cannot resolve nested child name ${name} of ${n.path}`);
      // Here, not only in the instance check, so a node without a record cannot pass such an edge.
      else if (deep.includes(site)) ok(false, `cannot check generated child ${name} of ${n.path} under a nested repeat or a conditional ancestor`);
      else if (ops.has(site)) generated.push([n, name, p]);
    }
  }
  const generatedPaths = new Set(generated.map(([, , p]) => p));

  // Derived record roles: members [required, optional] and the checks particular to the role. An
  // instance is an occurrence or a generated child; a parametric host is an instance whose record
  // has cuts or baseKnown, and then needs both; a plain host is an unpinned node with a record.
  const ROLES = {
    instance: { label: 'instance', members: [INSTANCE_REQUIRED, INSTANCE_OPTIONAL], check: checkInstance },
    parametricHost: { label: 'parametric host', members: [[...INSTANCE_REQUIRED, 'cuts', 'baseKnown'], INSTANCE_OPTIONAL], check: checkInstance },
    plainHost: { label: 'plain host', members: [['sourceHash', 'outputDigest', 'cuts', 'baseKnown', 'evaluator'], []], check: checkPlainHost },
  };

  // ifcxparam::ifc belongs on a type node or on a pinned instance with a record; anywhere
  // else it is an extra key.
  for (const n of data) {
    if (n.attributes?.['ifcxparam::ifc'] === undefined || typeNodes.has(n.path)) continue;
    ok(composed(n)['ifcxparam::ref'] && n.attributes['ifcxparam::derived'], `ifc attributes on ${n.path}, which is neither a type node nor an evaluated instance`);
  }

  // Derived records on occurrences, generated children and cut hosts.
  const listedBaked = new Set();
  for (const n of data) {
    const rec = n.attributes?.['ifcxparam::derived'];
    if (rec) {
      for (const c of Object.keys(rec.outputDigest || {})) listedBaked.add(n.children?.[c]);
      attempt(`derived record ${n.path}`, () => checkRecord(n, rec));
      continue;
    }
    // A pinned node other than a type node has a record. A failed first evaluation writes none
    // and stores no body, so a pinned node without a record has no baked children.
    if (typeNodes.has(n.path) || !composed(n)['ifcxparam::ref']) continue;
    const bakedChildren = Object.values(n.children || {}).filter((p) => baked.has(p));
    if (ok(!bakedChildren.length, `pinned node ${n.path} has baked children but no derived record`)) {
      lines.push(`  ${n.path}: pinned, no record and no baked children (a failed first evaluation)`);
    }
  }
  // A baked node no record lists is not a failure: it may await compaction.
  for (const p of baked.keys()) if (!listedBaked.has(p)) lines.push(`note: baked node ${p} is listed by no derived record`);

  function checkRecord(n, rec) {
    const A = composed(n);
    const role = ROLES[!A['ifcxparam::ref'] ? 'plainHost'
      : Object.hasOwn(rec, 'cuts') || Object.hasOwn(rec, 'baseKnown') ? 'parametricHost' : 'instance'];
    // A member of a later release than the pinned definition's (RECORD_SINCE) is not allowed.
    const [required, optional] = role.members;
    const language = pinned(A)?.language;
    ok(required.every((k) => Object.hasOwn(rec, k))
      && Object.keys(rec).every((k) => (required.includes(k) || optional.includes(k)) && releaseAllows(language, RECORD_SINCE[k] ?? '1.0')),
    `${role.label} record members ${n.path}`);
    // Every baked child edge has an outputDigest entry and every entry names a baked child edge.
    const bakedEdges = Object.entries(n.children || {}).filter(([, p]) => baked.has(p)).map(([k]) => k).sort();
    ok(same(bakedEdges, Object.keys(rec.outputDigest || {}).sort()), `${n.path} outputDigest lists exactly its baked children`);
    for (const [child, d] of Object.entries(rec.outputDigest || {})) ok(baked.get(n.children?.[child]) === d, `${n.path} outputDigest.${child}`);
    role.check(n, rec, A);
  }
  // The cuts of a host record, plain or parametric: baseKnown is a boolean that needs a BodyBase edge
  // when true, and each cut names an opening node with a baked Void and a transform that match it.
  function checkCuts(n, rec) {
    ok(Array.isArray(rec.cuts) && typeof rec.baseKnown === 'boolean' && (!rec.baseKnown || rec.outputDigest?.BodyBase), `host cuts, baseKnown and BodyBase ${n.path}`);
    for (const c of Array.isArray(rec.cuts) ? rec.cuts : []) {
      const occ = nodes.get(c.child); const bakedVoid = baked.get(occ?.children?.[c.void]); const transform = occ?.attributes?.['usd::xformop']?.transform;
      ok(occ && bakedVoid !== undefined && transform !== undefined && bakedVoid === c.digest && same(transform, c.transform), `cut ${c.child} of ${n.path} resolves to an opening with a baked ${c.void} and a transform that match it`);
    }
  }
  // Plain host: {v, base, cuts}.
  function checkPlainHost(n, rec) {
    checkCuts(n, rec);
    ok(rec.sourceHash === digestOf({ v: 'ifcx-param-source/1', base: rec.outputDigest?.BodyBase, cuts: rec.cuts }), `plain host sourceHash ${n.path}`);
  }
  function checkInstance(n, rec, A) {
    ok(rec.inputsHash === inputsHash(A), `inputsHash ${n.path}`);
    const pin = A['ifcxparam::ref'];
    const doc = docs.get(pin.digest);
    if (!ok(doc?.kind === 'definition', `pinned definition embedded for ${n.path}`)) return;
    ok(`${doc.id}@${doc.version}` === pin.definition, `pinned id and version match the document ${n.path}`);
    ok(rec.dependencies?.definition === pin.digest, `dependencies.definition ${n.path}`);
    if (Object.hasOwn(rec, 'cuts') || Object.hasOwn(rec, 'baseKnown')) checkCuts(n, rec);
    ok(rec.language === doc.language, `record language is the definition's ${n.path}`);
    ok(Object.hasOwn(rec, 'ports') === Object.hasOwn(doc.interface || {}, 'ports'), `record ports present exactly when the definition declares ports ${n.path}`);
    const key = definitionKey(doc.id);
    // Value, slot and bind keys name the pinned definition's declared inputs and contexts only; a
    // slot key names a slot input and a value key any other.
    for (const k of Object.keys(A).filter(isInputKey)) {
      const { kind, id, named } = inputKey(k, doc, true);
      ok(named && (kind === 'bind' || (kind === 'slot') === !!doc.inputs[id].type?.slot), `${k} names a declared ${kind === 'bind' ? 'context' : 'input'} of ${doc.id} on ${n.path}`);
    }
    const { values, given } = nodeValues(doc, A);
    // Use sites: generated children that carry their own pin.
    const uses = {}; const usePins = {};
    // An `element` child has no pin of its own; only a `use` child does.
    const { ops, nested, deep } = generatedOps(doc);
    const isUse = (name) => ops.get(name.split(':')[0])?.op.op === 'use';
    for (const [parent, name, p] of generated) {
      if (parent !== n || !isUse(name)) continue;
      const cref = nodes.get(p)?.attributes?.['ifcxparam::ref'];
      const cdoc = docs.get(cref?.digest);
      if (ok(cdoc, `use site ${name} of ${n.path} pins an embedded definition`)) { uses[name] = evaluationDigest(cdoc); usePins[name] = cref.digest; }
    }
    ok(same(rec.dependencies?.uses, usePins), `dependencies.uses ${n.path}`);
    const pk = resolvePackages(doc, ` for ${n.path}`);
    ok(same(rec.dependencies?.packages, pk.deps), `dependencies.packages ${n.path}`);
    const eff = effectiveProfile(doc, profile);
    const pre = sourcePreimage(doc, { values, uses, packages: pk.source, profile, context: rec.context || {}, cuts: rec.cuts || [] });
    expected.set(n.path, { inputsHash: inputsHash(A), sourceHash: digestOf(pre) });
    ok(rec.sourceHash === digestOf(pre), `sourceHash ${n.path}`);
    // Children named after the effective bake profile's identifiers only (Void is v1.1).
    ok(Object.keys(rec.outputDigest || {}).every((c) => eff.representations.includes(c.split(/[.@]/)[0]) || c === 'Void'), `representations within the bake profile ${n.path}`);
    // Re-evaluate the scalar outputs with the context the record states, after the range and step
    // checks of step 4: a rejected value has no outputs to compare.
    const rejected = checkValues(doc, given);
    if (!ok(!rejected, `values of ${n.path} pass the ${rejected} check`)) return;
    attempt(`re-evaluation of ${n.path}`, () => {
      const { ev, evWith, run } = evaluator(doc, given, pk.packages, rec.context || {});
      // A failed `error` check ends evaluation: such an occurrence has no geometry to bake. A warning does not.
      ok(run((id, err) => ok(false, `check ${id} of ${n.path}: ${err.message}`)).geometry, `error checks of ${n.path} allow geometry`);
      checkProps(doc, A, ev, n.path);
      // The node's own key, not the composed one: a type node's `type` member never stands for the occurrence.
      ok(same(n.attributes['ifcxparam::ifc'], evalIfc(doc, 'occurrence', ev)), `ifc attributes ${n.path} are the evaluated ifc.occurrence`);
      // Generated children: exactly the names the definition's use and element ops produce, each
      // pinning the use's ref or the slot value.
      const usePin = (op) => { const sv = op.slot && (A[`ifcxparam::slot::${key}::${op.slot}`] ?? doc.inputs[op.slot]?.default);
        return op.ref ?? (sv && { definition: sv.definition, digest: sv.digest }); };
      // A non-shared use whose definition generates children, or is not embedded, is not expanded here.
      for (const u of nested) {
        const inner = docs.get(usePin(u)?.digest); const g = inner && generatedOps(inner);
        ok(g && !g.ops.size && !g.nested.length && !g.deep.length, `cannot check generated children under the non-shared use ${u.id} of ${doc.id}`);
      }
      for (const id of deep) ok(false, `cannot check generated children of ${id} under a nested repeat or a conditional ancestor in ${doc.id}`);
      const want = new Map();
      for (const [id, { op, repeat }] of ops) {
        const pin = usePin(op);
        if (!repeat) { if (op.when === undefined || ev(op.when)) want.set(id, pin); continue; }
        // A repeat whose own `when` is false emits nothing.
        const count = repeat.when === undefined || ev(repeat.when) ? ev(repeat.count) : 0;
        for (let i = 0; i < count; i++) {
          const b = { [repeat.index]: i };
          if (op.when !== undefined && !evWith(b, op.when)) continue;
          const name = `${id}:${evWith(b, repeat.key)}`;
          ok(!want.has(name), `${id} emits the generated child name ${name} twice in ${doc.id}`);
          want.set(name, pin);
        }
      }
      const have = generated.filter(([parent]) => parent === n);
      ok(same(have.map(([, name]) => name).sort(), [...want.keys()].sort()), `generated children of ${n.path} are the ones the definition produces`);
      for (const [, name, p] of have) ok(nodes.has(p), `generated child ${name} of ${n.path} resolves to a node`);
      for (const [, name, p] of have.filter(([, name]) => isUse(name))) {
        const cref = nodes.get(p)?.attributes?.['ifcxparam::ref']; const pin = want.get(name);
        ok(pin && cref?.digest === pin.digest && cref?.definition === pin.definition, `generated child ${name} pins its use's definition`);
      }
      // Presence is checked above; a stored null is never the empty map.
      if (Object.hasOwn(rec, 'ports')) ok(same(rec.ports, evalPorts(doc, ev)), `ports ${n.path}`);
      if (eff.representations.includes('Clearance')) {
        for (const [id, e] of Object.entries(doc.interface?.envelopes || {})) {
          const stored = nodes.get(n.children?.[`Clearance.${id}`])?.attributes?.['usd::usdgeom::mesh'];
          ok(same(stored, envelopeMesh(e, ev)), `envelope Clearance.${id} ${n.path}`);
        }
      }
    });
  }

  // Type nodes: catalog fields, classification and rows. `manufacturer` and `uri` are required; the other fields
  // are present exactly when their source is.
  for (const p of typeNodes) attempt(`type node ${p}`, () => checkTypeNode(p));
  function checkTypeNode(p) {
    const A = nodes.get(p)?.attributes || {};
    const doc = pinned(A);
    if (!ok(doc?.kind === 'definition', `type node ${p} pins an embedded definition`)) return;
    const key = definitionKey(doc.id);
    if (A['ifcxparam::row'] !== undefined) ok(A['bsi::ifc::prop::TypeName'] === A['ifcxparam::row'], `TypeName is the row id ${p}`);
    for (const k of Object.keys(A).filter(isInputKey)) ok(inputKey(k, doc, false).named, `${k} names a declared input of ${doc.id} on ${p}`);
    attempt(`ifc attributes of type node ${p}`, () => {
      const { ev } = evaluator(doc, nodeValues(doc, A).given, resolvePackages(doc, ` for ${p}`).packages);
      ok(same(A['ifcxparam::ifc'], evalIfc(doc, 'type', ev)), `ifc attributes ${p} are the evaluated ifc.type`);
      checkProps(doc, A, ev, `of type node ${p}`);
    });
    const cat = A['ifcxparam::catalog'] || {};
    ok(typeof doc.manufacturer === 'string' && typeof doc.uri === 'string' && cat.manufacturer === doc.manufacturer && cat.uri === doc.uri, `catalog manufacturer and uri ${p}`);
    ok(same(cat.disclaimer, doc.disclaimer), `catalog disclaimer present exactly when the definition has one ${p}`);
    ok(same(A['ifcxparam::classification'], doc.classification), `classification present exactly when the definition has one ${p}`);
    // The row table: a catalog package, or an inline table with input columns.
    const [, table] = Object.entries(doc.tables || {}).find(([, t]) => t.catalog || Object.values(t.columns || {}).some((c) => c.role === 'input')) || [];
    let columns = {}; let row;
    if (table?.catalog) {
      const pkg = docs.get(cat.digest);
      if (!ok(pkg?.kind === 'package' && `${pkg.id}@${pkg.version}` === cat.package && pkg.id === table.catalog && pkg.for === doc.id, `catalog package identity ${p}`)) return;
      columns = pkg.columns; row = own(pkg.rows, A['ifcxparam::row']);
    } else {
      ok(cat.package === undefined && cat.digest === undefined, `no catalog package pin without a catalog table ${p}`);
      if (table) { columns = table.columns; row = own(table.rows, A['ifcxparam::row']); }
    }
    if (A['ifcxparam::row'] === undefined) row = {};
    if (!ok(row, `row ${A['ifcxparam::row']} exists ${p}`)) return;
    const present = (v) => (v === null || v === undefined ? undefined : v);
    for (const f of Object.values(ROLE_FIELD)) {
      const col = Object.entries(columns).find(([, s]) => ROLE_FIELD[s.role] === f)?.[0];
      ok(same(present(col && row[col]), cat[f]), `catalog ${f} ${p}`);
    }
    for (const [col, spec] of Object.entries(columns)) {
      if (spec.role === 'property') ok(same(present(si(row[col])), own(A, spec.property)), `row property ${spec.property} ${p}`);
      // Input cells bind the type node's values only when the table asks for it.
      if (spec.role === 'input' && table.mustMatchRow) ok(same(present(si(row[col])), A[`ifcxparam::value::${key}::${col}`]), `row value ${col} ${p}`);
    }
  }

  // Generated children: path = UUIDv5(<parent>/<op id>/<key>...), GlobalId shown.
  for (const [n, name, p] of generated) {
    const [op, ...keys] = name.split(':');
    ok(keys.every((k) => KEY.test(k)), `generated child keys of ${name} match the key grammar`);
    if (!ok(p === uuidv5(ID_NS, [n.path, op, ...keys].join('/')), `generated child path ${name}`)) continue;
    lines.push(`  generated child ${name} -> ${p}, GlobalId ${globalId(p)}`);
  }
  ok(generatedPaths.size === generated.length, 'each generated child path is used once');
  return { checks, fails, lines, expected };
}

// Compared as resolved paths, so the guard also holds under a symlinked or spaced path. An
// argv[1] that is not a file (`node -`, an import from elsewhere) means this is not the entry.
const isMain = () => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } };
if (isMain()) {
  const input = process.argv[2];
  if (!input) { console.error('usage: node verify.mjs <file.ifcx>'); process.exit(2); }
  let file;
  try {
    const text = readFileSync(input, 'utf8');
    file = JSON.parse(text);
    const dup = duplicateKey(text);
    if (dup !== null) throw new Error(`duplicate member name ${JSON.stringify(dup)}`);
  } catch (e) {
    console.error(`FAIL cannot read ${input}: ${e.message}`);
    process.exit(1);
  }
  const r = verify(file);
  for (const l of r.lines) console.log(l);
  console.log(`${r.checks} checks, ${r.fails} failures`);
  process.exitCode = r.fails ? 1 : 0;
}
