/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import corpus from './fixtures/context-corpus.json' with { type: 'json' };
import manifest from '../../../tests/models/manifest.json' with { type: 'json' };

const modelRoot = new URL('../../../tests/models/', import.meta.url);
const controls = corpus.fixtures.find((row) => row.id === 'bonsai-topo-control-v1')!;
const controlsAvailable = controls.assets.every((asset) =>
  typeof asset.manifestPath === 'string' && existsSync(new URL(asset.manifestPath, modelRoot)));

/** Discussion #13091, W00: evidence admission must not turn research into certification. */
describe('context corpus evidence contract', () => {
  it('identifies each source, accountable submitter and qualified capability', () => {
    const qualities = Object.keys(corpus.qualityVocabulary);
    expect(qualities.sort()).toEqual([
      'approximate', 'preserved-only', 'rendered', 'source-supported', 'unsupported',
    ]);
    expect(new Set(corpus.fixtures.map((row) => row.id)).size).toBe(corpus.fixtures.length);
    for (const row of corpus.fixtures) {
      expect(row.accountableSubmitter.trim()).not.toBe('');
      expect(new URL(row.sourceUrl).protocol).toBe('https:');
      expect(row.rights.evidence.trim()).not.toBe('');
      expect(row.assets.length).toBeGreaterThan(0);
      for (const asset of row.assets) {
        expect(new URL(asset.sourceUrl).protocol).toBe('https:');
        expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/);
      }
      for (const capability of row.capabilities) {
        expect(qualities).toContain(capability.quality);
        expect(capability.evidence.trim()).not.toBe('');
      }
      expect(row.limitations.length).toBeGreaterThan(0);
      // This inventory carries no new run receipts or inferred hardware qualification.
      expect(row.execution.runtime).toBeNull();
      expect(row.execution.outputs).toEqual([]);
    }
  });

  it('reuses the four independently authored CC0 triplet assets without digest drift', () => {
    const triplets = corpus.fixtures.filter((row) => row.kind === 'independent-synthetic');
    expect(triplets).toHaveLength(1);
    const triplet = triplets[0]!;
    expect(triplet.id).toBe('bonsai-topo-control-v1');
    expect(triplet.assets.map((asset) => asset.manifestPath?.split('/').at(-1)).sort())
      .toEqual(['control.json', 'survey.xyz', 'terrain.ifc', 'terrain.xml']);
    for (const asset of triplet.assets) {
      const admitted = manifest.files.find((file) => file.path === asset.manifestPath);
      expect(admitted, asset.manifestPath ?? 'missing manifest path').toBeDefined();
      expect(admitted?.sha256).toBe(asset.sha256);
      expect(admitted?.provenance?.source?.blob_url).toBe(asset.sourceUrl);
      expect(admitted?.provenance?.source?.commit).toBe(asset.version);
      expect(admitted?.provenance?.license?.spdx).toBe('CC0-1.0');
    }
    expect(triplet.rights.status).toBe('admitted');
    expect(triplet.crs.horizontal).toBe('EPSG:3006');
    expect(triplet.crs.vertical).toBe('EPSG:5613');
    expect(triplet.controls.count).toBe(5);
    expect(triplet.controls.status).toBe('independent-synthetic');
    expect(triplet.controls.tolerance?.valueMetres).toBeGreaterThan(0);
    expect(triplet.controls.tolerance?.source).toBe(`${triplet.controls.declaration}#toleranceMetres`);
    expect(triplet.controls.evidence.length).toBeGreaterThan(0);
    expect(triplet.execution.status).toBe('not-run');
  });

  it.skipIf(!controlsAvailable)('checks downloaded controls against their pins and declared tolerance (pnpm fixtures if absent)', () => {
    for (const asset of controls.assets) {
      if (!asset.manifestPath) throw new Error('Control asset needs a manifest path');
      const bytes = readFileSync(new URL(asset.manifestPath, modelRoot));
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(asset.sha256);
    }
    const declaration: { toleranceMetres: number; points: unknown[]; horizontalCrs: string; verticalDatum: string } =
      JSON.parse(readFileSync(new URL(controls.controls.declaration!, modelRoot), 'utf8'));
    expect(declaration.toleranceMetres).toBe(controls.controls.tolerance?.valueMetres);
    expect(declaration.points).toHaveLength(controls.controls.count);
    expect(declaration.horizontalCrs).toBe(controls.crs.horizontal);
    expect(declaration.verticalDatum).toBe(controls.crs.vertical);
  });

  it('quarantines research inputs with unreviewed rights and missing controls', () => {
    const research = corpus.fixtures.filter((row) => row.kind === 'research-only');
    expect(research.length).toBeGreaterThan(0);
    for (const row of research) {
      expect(row.rights.status).toBe('unreviewed');
      expect(row.rights.license).toBeNull();
      expect(row.controls.status).toBe('missing');
      expect(row.controls.count).toBe(0);
      expect(row.controls.tolerance).toBeNull();
      expect(row.assets.every((asset) => asset.manifestPath === null)).toBe(true);
      expect(row.execution.status).toBe('research-only');
      expect(row.capabilities.every((capability) => capability.quality !== 'rendered')).toBe(true);
    }
    const provider = research.find((row) => row.id === 'basemap-de-cologne-witness');
    expect(provider?.observation?.meshDecoded).toBe(false);
    expect(provider?.crs.vertical).toBeNull();
    const unlocated = research.filter((row) => row.id.startsWith('citygml4j-'));
    expect(unlocated).toHaveLength(2);
    expect(unlocated.every((row) => row.crs.horizontal === null && row.crs.vertical === null)).toBe(true);
  });

  it('keeps every acceptance-matrix case open until its independent evidence exists', () => {
    expect(corpus.gaps.map((gap) => gap.case).sort()).toEqual([
      'damaged-adversarial', 'dateline-polar-ocean', 'dense-city-sparse-rural',
      'germany', 'japan', 'long-rail-road-corridor', 'netherlands',
      'northern-america', 'southern-hemisphere', 'switzerland',
    ]);
    for (const gap of corpus.gaps) {
      expect(gap.status).toBe('open');
      expect(gap.reason.trim()).not.toBe('');
      expect(gap.accountableSubmitter.trim()).not.toBe('');
    }
  });
});
