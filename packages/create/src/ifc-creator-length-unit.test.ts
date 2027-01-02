/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, resolveLengthUnit } from '@ifc-lite/parser';
import { describe, expect, it, vi } from 'vitest';
import { IfcCreator, addWallToStore, placedBodyExtent, resolveSpatialAnchor } from './index.js';

// #16138 found a ten-foot wall reopening at ten metres. IfcCreator takes
// project units, whereas editing an existing store takes metres.
describe.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('%s project length unit', Schema => {
  it.each([
    { LengthUnit: 'METRE', factor: 1, length: 3.048 },
    { LengthUnit: 'MILLIMETRE', factor: 0.001, length: 3048 },
    { LengthUnit: 'FOOT', factor: 0.3048, length: 10 },
  ])('reads a 3.048 m wall written in $LengthUnit', async ({ LengthUnit, factor, length }) => {
    const creator = new IfcCreator({ Schema, LengthUnit });
    const floor = creator.addIfcBuildingStorey({ Name: 'Ground', Elevation: 0 });
    const wall = creator.addIfcWall(floor, {
      Start: [0, 0, 0], End: [length, 0, 0], Thickness: length / 20, Height: length / 2,
    });
    const { content } = creator.toIfc();
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(content).buffer, { disableWorkerScan: true });
    const { scale } = resolveLengthUnit(store.source, store.entityIndex);
    const bounds = placedBodyExtent(store, wall)!;
    const span = bounds.max[0] - bounds.min[0];
    expect(span).toBeCloseTo(length, 8);
    expect.soft(span * scale).toBeCloseTo(3.048, 8);
    expect.soft(scale).toBeCloseTo(factor, 10);
    expect.soft(store.lengthUnitScale).toBeCloseTo(factor, 10);

    // Follow the assigned unit. The unprefixed SI base alone proves nothing.
    const assigned = /IFCUNITASSIGNMENT\(\(([^)]+)\)\)/.exec(content)![1].split(',');
    const records = new Map(content.split(/\r?\n/).filter(line => line.startsWith('#')).map(line => {
      const index = line.indexOf('=');
      return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
    }));
    const lengths = assigned.map(id => records.get(id.trim())).filter(row => row?.includes('.LENGTHUNIT.'));
    expect(lengths).toHaveLength(1);
    if (LengthUnit === 'FOOT') {
      const unit = /^IFCCONVERSIONBASEDUNIT\((#\d+),\.LENGTHUNIT\.,'FOOT',(#\d+)\);$/.exec(lengths[0]!);
      expect(unit).toBeTruthy();
      expect(records.get(unit![1])).toBe('IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);');
      const conversion = /^IFCMEASUREWITHUNIT\(IFCLENGTHMEASURE\(0\.3048\),(#\d+)\);$/.exec(records.get(unit![2])!);
      expect(conversion).toBeTruthy();
      expect(records.get(conversion![1])).toBe('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);');
    } else {
      const prefix = LengthUnit === 'METRE' ? '$' : '.MILLI.';
      expect(lengths[0]).toBe(`IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);`);
    }

    const view = new MutablePropertyView(null, 'edit');
    const editor = new StoreEditor(store, view);
    const added = addWallToStore(editor, resolveSpatialAnchor(store, floor, view), {
      Start: [0, 0, 0], End: [3.048, 0, 0], Thickness: 0.1524, Height: 1.524,
    });
    const other = placedBodyExtent(store, added.wallId, view)!;
    expect(other.max[0] - other.min[0]).toBeCloseTo(span, 8);
  });
});

it.each([undefined, 'm', 'metre', 'Meter', ' metres ', 'METERS'])('accepts a metre spelling (%s)', LengthUnit => {
  const { content } = new IfcCreator({ LengthUnit }).toIfc();
  expect(content).toContain('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);');
  expect(content).not.toContain('.MILLI.');
  expect(content).not.toContain('IFCCONVERSIONBASEDUNIT');
});

it.each(['YARD', '', 'metre-ish'])('keeps metres and warns once for an unknown unit (%s)', async LengthUnit => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const creator = new IfcCreator({ LengthUnit });
    const { content } = creator.toIfc();
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(expect.stringMatching(/LengthUnit.*METRE.*MILLIMETRE.*FOOT/));
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(content).buffer, { disableWorkerScan: true });
    expect(resolveLengthUnit(store.source, store.entityIndex).scale).toBe(1);
  } finally {
    warning.mockRestore();
  }
});
