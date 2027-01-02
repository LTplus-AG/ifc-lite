/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: the checks read one length unit for the whole file. The georeference of a later project in another unit,
 * or of one whose units cannot be read, is not judged, and the report says why.
 */

import { describe, expect, it, vi } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { file, project } from '../../parser/test/support/georef-projects.js';
import { collectGeorefFacts } from './facts-from-store.js';
import { crsRequirements, diagnoseGeoreference } from './diagnose.js';

const parse = (text: string): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });

describe('a georeference the checks cannot judge (#14634)', () => {
  it('is a later project in another length unit', async () => {
    const facts = collectGeorefFacts(await parse(file(project(0, 'm'), project(1, 'mm', 'conversion'))))!;
    expect(facts.georeferenceLengthUnitScale).toBe(0.001);
    const report = diagnoseGeoreference(facts);
    expect(report.notJudged).toMatch(/another length unit \(0\.001 m per unit\) than the file \(1 m per unit\)/);
    expect(report.findings).toEqual([]);
    expect(report.skipped).toEqual([]);
    expect(crsRequirements(facts)).toEqual([]);
  });

  it('is a later project whose units cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const facts = collectGeorefFacts(await parse(file(project(0, 'm'), project(1, 'unreadable', 'conversion'))))!;
      expect(facts.georeferenceLengthUnitScale).toBeNull();
      expect(diagnoseGeoreference(facts).notJudged).toMatch(/cannot be read/);
    } finally {
      warn.mockRestore();
    }
  });

  it('is not a single project, nor a later one in the unit of the file', async () => {
    for (const projects of [[project(0, 'mm', 'conversion')], [project(0, 'mm'), project(1, 'mm', 'conversion')]]) {
      const facts = collectGeorefFacts(await parse(file(...projects)))!;
      expect('georeferenceLengthUnitScale' in facts).toBe(false);
      expect(diagnoseGeoreference(facts).notJudged).toBeUndefined();
    }
  });
});
