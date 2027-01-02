// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Both the performance guide and landing page render the same verified artifact.
export function viewerFacts(snapshot) {
  const { run, attempt, commit, environment: env, models, artifact, digest } = snapshot;
  const positive = (n) => Number.isSafeInteger(n) && n > 0;
  if (![run, attempt, artifact].every(positive)
      || typeof commit !== 'string' || !/^[a-f0-9]{40}$/.test(commit)
      || typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(digest)
      || env?.runtime !== 'browser-wasm'
      || env.buildMode !== 'production' || env.cacheMode !== 'default' || env.uploadMode !== 'timed'
      || Object.keys(models ?? {}).length !== 2) throw new Error('Invalid viewer CI source');
  const house = models['AC20-FZK-Haus.ifc'];
  const tower = models['01_Snowdon_Towers_Sample_Structural(1).ifc'];
  for (const row of [house, tower]) {
    const m = row?.metrics;
    if (!m || typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256)
        || !Number.isFinite(Date.parse(row.timestamp))
        || new Date(row.timestamp).toISOString() !== row.timestamp
        || !Number.isFinite(m.fileSizeMB) || m.fileSizeMB <= 0 || !positive(m.totalMeshes)
        || (m.entityCount !== null && !positive(m.entityCount))
        || !Number.isFinite(m.firstVisibleGeometryMs) || m.firstVisibleGeometryMs <= 0
        || !Number.isFinite(m.totalWallClockMs) || m.totalWallClockMs < m.firstVisibleGeometryMs) {
      throw new Error('Invalid viewer CI measurement');
    }
  }
  const times = [house, tower].map((r) => Date.parse(r.timestamp));
  if (house.sha256 === tower.sha256 || Math.abs(times[1] - times[0]) > 3600000) {
    throw new Error('Mismatched viewer CI fixtures');
  }
  const scale = Math.max(house.metrics.totalWallClockMs, tower.metrics.totalWallClockMs);
  const model = (key, { metrics: m }) => ({
    [key + '.first']: String(m.firstVisibleGeometryMs),
    [key + '.load']: (m.totalWallClockMs / 1000).toFixed(3),
    [key + '.share']: ((m.totalWallClockMs / scale) * 100).toFixed(1) + '%',
    [key + '.size']: m.fileSizeMB.toFixed(2),
    [key + '.entities']: m.entityCount?.toLocaleString('en-US') ?? '',
    [key + '.meshes']: m.totalMeshes.toLocaleString('en-US'),
  });
  return {
    'viewer.recorded': new Date(Math.max(...times)).toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
    'viewer.source': `https://github.com/LTplus-AG/ifc-lite/actions/runs/${run}/attempts/${attempt}`,
    'viewer.commit': commit.slice(0, 12),
    ...model('house', house), ...model('tower', tower),
  };
}
