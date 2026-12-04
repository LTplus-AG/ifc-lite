/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Evaluation projections, digests, hash preimages, the baked node and the ifcx-param key table.
import { digestOf, uuidv5, ID_NS, own } from './canon.mjs';
import { si } from './units.mjs';
import { propExpr } from './lower.mjs';

// The ifcx-param key table: the core keys, the value, slot and bind prefixes (each followed by
// <definition key>::<id>), and the members of ifclite::param::catalog.
const PARAM = 'ifclite::param::';
export const CORE_KEYS = ['ref', 'row', 'catalog', 'classification', 'ifc', 'derived', 'baked', 'bakeProfile', 'definition', 'stale'].map((k) => PARAM + k);
export const INPUT_KEY_PREFIXES = ['value', 'slot', 'bind'].map((k) => `${PARAM}${k}::`);
// Catalog column role to its field in ifclite::param::catalog.
export const ROLE_FIELD = { article: 'articleNumber', gtin: 'gtin', gln: 'gln', status: 'status', successor: 'successor', validFrom: 'validFrom', validTo: 'validTo', text: 'text' };
export const CATALOG_MEMBERS = ['manufacturer', 'uri', 'disclaimer', ...Object.values(ROLE_FIELD), 'package', 'digest'];

const stripPin = (p) => p.split('@')[0];
// Column roles that never affect evaluation.
const NON_EVALUATION_ROLES = new Set(['property', ...Object.keys(ROLE_FIELD)]);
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
  // A property's displayUnit is metadata: {expr, displayUnit} projects to its bare expression,
  // at the top level and in an op's properties.
  const bareProperties = (props) => { for (const k of Object.keys(props)) props[k] = propExpr(props[k]); };
  if (d.properties) bareProperties(d.properties);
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
    // Only an op has a string `op` and a `properties` member; an AST node has neither of the latter.
    if (typeof x.op === 'string' && x.properties && typeof x.properties === 'object') bareProperties(x.properties);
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

export function inputsHash(attrs) {
  const A = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (k === PARAM + 'ref' || k === PARAM + 'row' || INPUT_KEY_PREFIXES.some((p) => k.startsWith(p))) A[k] = v;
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
// Lookup tables a definition pins as data packages: table name to {package, digest}.
export const lookupPins = (doc) => Object.fromEntries(Object.entries(doc.tables || {}).filter(([, t]) => t.package));
