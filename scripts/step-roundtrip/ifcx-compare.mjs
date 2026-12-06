// SPDX-License-Identifier: MPL-2.0

/**
 * Semantic IFCX (IFC5 JSON) round-trip comparator: checks `header` (ignoring
 * `id`/`timestamp`), `imports`, `schemas`, extra top-level fields, per-path
 * ordered `data[]` layer sequences (all own fields including `null` tombstones),
 * and optional `composeIfcx` graph.
 */

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const STANDARD_TOP_KEYS = new Set(['header', 'imports', 'schemas', 'data']);

function deepEqual(a, b, path, diffs, maxDiffs) {
  if (diffs.length >= maxDiffs || a === b) return;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) { diffs.push(`${path}: array length ${a.length} !== ${b.length}`); return; }
    for (let i = 0; i < a.length && diffs.length < maxDiffs; i++) deepEqual(a[i], b[i], `${path}[${i}]`, diffs, maxDiffs);
    return;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a).sort();
    const keysB = Object.keys(b).sort();
    if (keysA.length !== keysB.length || keysA.some((k, i) => k !== keysB[i])) {
      const missing = keysA.filter((k) => !Object.hasOwn(b, k)).slice(0, 5);
      const extra = keysB.filter((k) => !Object.hasOwn(a, k)).slice(0, 5);
      diffs.push(`${path}: keys differ (missing=[${missing}], extra=[${extra}])`);
      return;
    }
    for (const k of keysA) {
      deepEqual(a[k], b[k], `${path}.${k}`, diffs, maxDiffs);
      if (diffs.length >= maxDiffs) return;
    }
    return;
  }
  diffs.push(`${path}: ${JSON.stringify(a)?.slice(0, 80)} !== ${JSON.stringify(b)?.slice(0, 80)}`);
}

function parseDoc(input, label) {
  let doc;
  if (typeof input === 'string') {
    doc = JSON.parse(input.charCodeAt(0) === 0xfeff ? input.slice(1) : input);
  } else if (input instanceof Uint8Array) {
    const view = typeof SharedArrayBuffer !== 'undefined' && input.buffer instanceof SharedArrayBuffer ? new Uint8Array(input) : input;
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(view));
  } else if (isPlainObject(input)) {
    doc = input;
  } else {
    throw new Error(`${label}: unsupported IFCX input type`);
  }
  if (!isPlainObject(doc)) throw new Error(`${label}: top-level value must be an object`);
  if (!isPlainObject(doc.header) || typeof doc.header.ifcxVersion !== 'string' || !doc.header.ifcxVersion.toLowerCase().includes('ifcx')) {
    throw new Error(`${label}: missing or invalid header.ifcxVersion`);
  }
  if (!Array.isArray(doc.data)) throw new Error(`${label}: missing data array`);
  for (let i = 0; i < doc.data.length; i++) {
    if (!isPlainObject(doc.data[i]) || typeof doc.data[i].path !== 'string') {
      throw new Error(`${label}: data[${i}] must be an object with string path`);
    }
  }
  return doc;
}

function groupByPath(nodes) {
  const map = new Map();
  for (const node of nodes) {
    const norm = {};
    for (const [k, v] of Object.entries(node)) if (v !== undefined) norm[k] = v;
    let arr = map.get(node.path);
    if (!arr) map.set(node.path, arr = []);
    arr.push(norm);
  }
  return map;
}

export function compareIfcx(beforeInput, afterInput, { composeIfcx } = {}) {
  let before;
  let after;
  try { before = parseDoc(beforeInput, 'before'); } catch (error) {
    return { status: 'fail', cause: 'invalid before IFCX', detail: error.message };
  }
  try { after = parseDoc(afterInput, 'after'); } catch (error) {
    return { status: 'fail', cause: 'invalid after IFCX', detail: error.message };
  }

  const diffs = [];
  const MAX_DIFFS = 10;
  const stripHdr = (h) => Object.fromEntries(Object.entries(h).filter(([k]) => k !== 'id' && k !== 'timestamp'));
  const extraTop = (d) => Object.fromEntries(Object.entries(d).filter(([k, v]) => !STANDARD_TOP_KEYS.has(k) && v !== undefined));

  deepEqual(stripHdr(before.header), stripHdr(after.header), 'header', diffs, MAX_DIFFS);
  const headerEqual = diffs.length === 0;
  deepEqual(before.imports ?? [], after.imports ?? [], 'imports', diffs, MAX_DIFFS);
  deepEqual(before.schemas ?? {}, after.schemas ?? {}, 'schemas', diffs, MAX_DIFFS);
  deepEqual(extraTop(before), extraTop(after), 'extraTopLevel', diffs, MAX_DIFFS);

  const beforeMap = groupByPath(before.data);
  const afterMap = groupByPath(after.data);
  const beforePaths = [...beforeMap.keys()].sort();
  const afterPaths = [...afterMap.keys()].sort();
  if (beforePaths.length !== afterPaths.length || beforePaths.some((p, i) => p !== afterPaths[i])) {
    const missing = beforePaths.filter((p) => !afterMap.has(p));
    const extra = afterPaths.filter((p) => !beforeMap.has(p));
    diffs.push(`data paths differ (missing=${missing.length} [${missing.slice(0, 3)}], extra=${extra.length} [${extra.slice(0, 3)}])`);
  } else {
    for (const p of beforePaths) {
      deepEqual(beforeMap.get(p), afterMap.get(p), `data["${p}"]`, diffs, MAX_DIFFS);
      if (diffs.length >= MAX_DIFFS) break;
    }
  }

  if (diffs.length === 0 && typeof composeIfcx === 'function') {
    const compA = composeIfcx(before);
    const compB = composeIfcx(after);
    if (compA.size !== compB.size) {
      diffs.push(`composed size ${compA.size} !== ${compB.size}`);
    } else {
      const cmpTuple = ([k1], [k2]) => (k1 < k2 ? -1 : k1 > k2 ? 1 : 0);
      for (const [p, nodeA] of compA) {
        const nodeB = compB.get(p);
        if (!nodeB) { diffs.push(`composed missing path "${p}"`); break; }
        deepEqual(Object.fromEntries(nodeA.attributes), Object.fromEntries(nodeB.attributes), `composed["${p}"].attributes`, diffs, MAX_DIFFS);
        deepEqual([...nodeA.children.entries()].map(([k, v]) => [k, v.path]).sort(cmpTuple), [...nodeB.children.entries()].map(([k, v]) => [k, v.path]).sort(cmpTuple), `composed["${p}"].children`, diffs, MAX_DIFFS);
        deepEqual(nodeA.inherits ?? {}, nodeB.inherits ?? {}, `composed["${p}"].inherits`, diffs, MAX_DIFFS);
        if (diffs.length >= MAX_DIFFS) break;
      }
    }
  }

  const nodes = { before: before.data.length, after: after.data.length };
  return diffs.length > 0
    ? { status: 'fail', cause: 'IFCX semantic mismatch', headerEqual, nodes, diffs }
    : { status: 'pass', headerEqual, nodes };
}
