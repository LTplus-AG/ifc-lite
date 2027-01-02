/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: an export writes no georeferencing edit into a map conversion of a later project whose length unit cannot be
 * read. The Rust twin is `step_log_georef_unreadable_project_14634.rs`.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractGeoreferenceCandidatesOnDemand, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { file, LATER, project } from '../../parser/test/support/georef-projects.js';
import { StepExporter } from './step-exporter.js';
import { isGeorefRefusal } from './step-coordinate-options.js';
import { resolveIfc5Georeference } from './ifc5-georeference.js';

type Edits = NonNullable<Parameters<StepExporter['export']>[0]['georefMutations']>;
const POSITION = { eastings: 2600010, northings: 1200020, orthogonalHeight: 430 };
const WHOLE: Edits = { projectedCRS: { name: 'EPSG:2056', mapUnit: 'METRE' }, mapConversion: { ...POSITION, scale: 1 } };

const parse = (text: string): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });

async function save(text: string, georefMutations: Edits, edit: (view: MutablePropertyView) => void = () => {}): Promise<{ text: string; warnings: readonly string[] }> {
  const store = await parse(text);
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor((id, current = view, occurrenceId = id) => extractPropertiesOnDemand(store, id, current, occurrenceId));
  edit(view);
  const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, georefMutations });
  return { text: new TextDecoder().decode(content), warnings: stats.georeferencingWarnings ?? [] };
}

describe('georeferencing edits and a later project with an unreadable length unit (#14634)', () => {
  const unreadable = file(project(0, 'm'), project(1, 'unreadable', 'conversion'));

  it('refuses every edit of its map conversion', async () => {
    for (const edits of [WHOLE, { mapConversion: { eastings: 2600010 } }, { projectedCRS: { name: 'EPSG:2056' } }]) {
      const error: unknown = await save(unreadable, edits).then(() => undefined, (reason: unknown) => reason);
      expect(isGeorefRefusal(error)).toBe(true);
      expect(String(error)).toContain('belongs to an IfcProject whose length unit cannot be read');
    }
  });

  it('refuses it where the unit list, or a member of it, cannot be read: the readers take none of them for a project without a unit', async () => {
    for (const list of [`(#${LATER + 999})`, '()', '$', '($)', `(#${LATER + 4})`]) {
      const text = file(project(0, 'm'), `#${LATER + 4}=IFCCONTEXTDEPENDENTUNIT(#9,$,'PIECE');`, project(1, 'm', 'conversion').replace(`IFCUNITASSIGNMENT((#${LATER + 3}))`, `IFCUNITASSIGNMENT(${list})`));
      await expect(save(text, WHOLE), list).rejects.toThrow('belongs to an IfcProject whose length unit cannot be read');
    }
  });

  it('exports the file when nothing is asked for', async () => {
    for (const edits of [{}, { mapConversion: {} }, { projectedCRS: {}, mapConversion: {} }]) {
      expect((await save(unreadable, edits)).text).toContain(`#${LATER + 32}=IFCMAPCONVERSION(#${LATER + 11},#${LATER + 30},2600000.,`);
    }
  });

  it('writes it once the session repaired the unit, and where the unit is readable, inherited or of the only project', async () => {
    const repaired = await save(unreadable, { mapConversion: { eastings: 2600010 } }, (view) => view.setPositionalAttribute(LATER + 2, 0, ['#3']));
    expect(repaired.text).toMatch(new RegExp(`#${LATER + 32}=IFCMAPCONVERSION\\([^;]*2600010\\.`));
    for (const text of [file(project(0, 'm'), project(1, 'mm', 'conversion')), file(project(0, 'unreadable'), project(1, 'none', 'conversion')), file(project(0, 'unreadable', 'conversion'))]) {
      expect((await save(text, { mapConversion: { eastings: 2600010 } })).text).toContain('2600010.');
    }
  });

  it('puts a new map conversion on no context of such a project', async () => {
    const plan = project(0, 'm').replace("'Model',3,", "'Plan',2,");
    expect((await save(file(plan, project(1, 'unreadable')), WHOLE)).text).toMatch(/=IFCMAPCONVERSION\(#10,/);
    // Nor on one of a project in another unit: the values are in the first project's. One in the same unit takes them.
    expect((await save(file(plan, project(1, 'mm')), WHOLE)).text).toMatch(/=IFCMAPCONVERSION\(#10,/);
    for (const unit of ['m', 'none'] as const) {
      expect((await save(file(plan, project(1, unit)), WHOLE)).text).toMatch(new RegExp(`=IFCMAPCONVERSION\\(#${LATER + 10},`));
    }
  });

  describe('placed by property sets alone', () => {
    const PSET = 'ePSet_MapConversion';
    const sets = file(project(0, 'm'), project(1, 'unreadable', 'epset'));

    it('refuses to write their edit as a new map conversion on the first project', async () => {
      // All that an edit can start from are numbers in the unknown unit.
      for (const text of [sets, sets.replace(`'${PSET}'`, `'${PSET}Scaled'`)]) {
        for (const edits of [WHOLE, { mapConversion: POSITION }, { projectedCRS: { name: 'EPSG:2056' } }]) {
          await expect(save(text, edits)).rejects.toThrow('belongs to an IfcProject whose length unit cannot be read');
        }
      }
      // Also where the session edited the set, which is then written anew.
      await expect(save(sets, WHOLE, (view) => view.setProperty(LATER + 1, PSET, 'Eastings', 5))).rejects.toThrow('whose length unit cannot be read');
    });

    it('writes it where the caller names the context, the session deleted the set, or the set of another project places the file', async () => {
      expect((await save(sets, { ...WHOLE, sourceCrs: [10] })).text).toMatch(/=IFCMAPCONVERSION\(#10,/);
      expect((await save(sets, WHOLE, (view) => view.deletePropertySet(LATER + 1, PSET))).text).toMatch(/=IFCMAPCONVERSION\(#10,/);
      const scaled = project(1, 'unreadable', 'epset').replace(`'${PSET}'`, `'${PSET}Scaled'`);
      expect((await save(file(project(0, 'm', 'epset'), scaled), WHOLE)).text).toMatch(/=IFCMAPCONVERSION\(#10,/);
    });

    it('writes it on its own project once the session repaired the unit', async () => {
      const { text } = await save(sets, WHOLE, (view) => view.setPositionalAttribute(LATER + 2, 0, ['#3']));
      expect(text).toMatch(new RegExp(`=IFCMAPCONVERSION\\(#${LATER + 10},`));
    });
  });

  it('IFCX: leaves out a position edited in that unit, and says so', async () => {
    const { value, leftOut } = resolveIfc5Georeference({ dataStore: await parse(unreadable), georefMutations: WHOLE });
    expect(value).toBeUndefined();
    expect(leftOut).toEqual([{ reason: 'incomplete', attributes: ['IfcMapConversion'] }]);
  });
});

describe('the project of a property set whose relationship the session edited (#14634)', () => {
  it('is the one the written relationship names', async () => {
    // The relationship names another set in the file; the session points it at the operation set.
    const later = project(1, 'mm', 'epset').replace(`(#${LATER + 1}),#${LATER + 40});`, `(#${LATER + 1}),#${LATER + 45});`)
      .replace("'ePSet_ProjectedCRS'", "'Pset_Other'");
    const conversion = [
      "#30=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#31);", '#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#32=IFCMAPCONVERSION(#10,#30,2600000.,1200000.,400.,$,$,1.);',
    ].join('\n');
    const text = file(project(0, 'm'), conversion, later);
    const saved = await save(text, { mapConversion: POSITION }, (view) => view.setPositionalAttribute(LATER + 47, 5, `#${LATER + 40}`));
    expect(saved.warnings).toEqual([]);
    const set = extractGeoreferenceCandidatesOnDemand(await parse(saved.text))!.ePSetMapConversion!.mapConversion!;
    // Millimetres, the unit of the second project.
    expect([set.eastings, set.northings, set.orthogonalHeight]).toEqual([2600010000, 1200020000, 430000]);
  });
});
