// SPDX-License-Identifier: MPL-2.0
export function tsv(text) {
  const [header, ...lines] = text.split(/\r?\n/).filter(line => line && !line.startsWith('#'));
  if (!header) throw new Error('Empty comparison manifest');
  const keys = header.split('\t');
  return lines.map(line => Object.fromEntries(line.split('\t').map((value, i) => [keys[i], value])));
}
const key = p => `${p.model}#${p.id}`;
// The runtime's conservative curved bit also marks planar Boolean results.
// Only the independently decoded clip source can qualify this scoped gate.
function volumeTolerance(row, base, clippedCurved) {
  if (clippedCurved === undefined || !row.src_oracle) return base;
  const checks = JSON.parse(row.src_oracle);
  if (!Array.isArray(checks)) throw new Error('Expected source-oracle result array');
  // Product volumes cannot attribute a gap to one part. Every part must
  // independently be curved and have an executed host clip (not a bounds skip).
  const parts = checks.filter(r => r.family === 'clipPart');
  const qualified = parts.length > 0 && parts.every(r =>
    r.sourceCurved === true && r.clipExecuted === true && r.pass === true) &&
    checks.some(r => r.family === 'clipSectionVolumeRelative' && r.gated && r.pass) &&
    checks.every(r => !r.gated || (r.pass === true && Number.isFinite(r.value) &&
      Number.isFinite(r.limit) && r.value <= r.limit));
  return qualified ? clippedCurved : base;
}
export function compare(native, actual, blessed, tolerance, clippedCurvedTolerance) {
  if (clippedCurvedTolerance !== undefined && (!Number.isFinite(clippedCurvedTolerance) ||
      clippedCurvedTolerance < tolerance || clippedCurvedTolerance > 1e-7)) {
    throw new Error('Invalid clipped-curved native/wasm tolerance');
  }
  const scopedVolumeRows = [];
  const violations = [];
  const index = rows => {
    const map = new Map();
    for (const row of rows) {
      if (map.has(key(row))) violations.push(`duplicate ${key(row)}`);
      map.set(key(row), row);
    }
    return map;
  };
  const expected = index(native.filter(p => p.status !== 'exact_only_type_product'));
  const observed = index(actual), manifest = index(blessed);
  let maxVolumeRelative = 0;
  for (const id of new Set([...expected.keys(), ...observed.keys(), ...manifest.keys()])) {
    const n = expected.get(id), a = observed.get(id), b = manifest.get(id);
    if (!n || !a || !b) { violations.push(`${id}: product universe mismatch`); continue; }
    if (a.status !== n.status || a.status !== b.status || (a.code ?? '') !== n.code || n.code !== b.code) {
      violations.push(`${id}: status/code mismatch`);
    }
    if (a.code === 'contract_breach') violations.push(`${id}: contract_breach`);
    if (a.status === 'published') {
      const av = a.volumeM3;
      if (typeof n.volume_m3 !== 'string') {
        violations.push(`${id}: native volume_m3 field missing`);
        continue;
      }
      const trimmed = n.volume_m3.trim();
      const hasNative = trimmed !== '';
      const nativeOpen = n.closed === 'false';
      if (n.closed === 'true' && !hasNative) {
        violations.push(`${id}: closed native row missing volume_m3`);
        continue;
      }
      const nv = hasNative ? Number(trimmed) : NaN;
      if (hasNative && !Number.isFinite(nv)) {
        violations.push(`${id}: native volume nonfinite ${n.volume_m3}`);
        continue;
      }
      if (av === null) {
        if (hasNative && !nativeOpen) violations.push(`${id}: volume null (native ${n.volume_m3})`);
        continue;
      }
      if (typeof av !== 'number' || !Number.isFinite(av)) {
        violations.push(`${id}: volume nonfinite ${av}`);
        continue;
      }
      if (!hasNative || nativeOpen) {
        violations.push(`${id}: volume ${av} (${nativeOpen ? 'native unclosed' : 'native empty'})`);
        continue;
      }
      const relative = nv === 0 ? (av === 0 ? 0 : Infinity) : Math.abs(av - nv) / Math.abs(nv);
      const limit = volumeTolerance(n, tolerance, clippedCurvedTolerance);
      if (limit !== tolerance) scopedVolumeRows.push({ product: id, limit, relative });
      if (!Number.isFinite(relative) || relative > limit) violations.push(`${id}: volume relative ${relative}`);
      maxVolumeRelative = Math.max(maxVolumeRelative, relative);
    }
  }
  return { products: observed.size, maxVolumeRelative, scopedVolumeRows, violations };
}
