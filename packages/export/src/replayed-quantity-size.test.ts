/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14755: an edit recorded in one file and replayed on another, which does not
 * state that unit, is saved with the same physical size or refused.
 */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { extractQuantitiesOnDemand, IfcParser } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

const WALL = 20, VALUE = 12.5;

/** `power`: how often a prefix counts, 1 if left out. `base`: the size of `si` in the file's SI units, 1 if left out. */
interface Kind { type: QuantityType; entity: string; unitType: string; si: string; measure: string; power?: number; base?: number; others: Record<string, number> }
const KINDS: Record<string, Kind> = {
  Length: { type: QuantityType.Length, entity: 'IFCQUANTITYLENGTH', unitType: 'LENGTHUNIT', si: 'METRE', measure: 'IFCLENGTHMEASURE',
    others: { INCH: 0.0254, FOOT: 0.3048, YARD: 0.9144, MILE: 1609.344, 'US SURVEY FOOT': 0.3048006 } },
  Area: { type: QuantityType.Area, entity: 'IFCQUANTITYAREA', unitType: 'AREAUNIT', si: 'SQUARE_METRE', measure: 'IFCAREAMEASURE', power: 2,
    others: { 'SQUARE INCH': 0.00064516, 'square foot': 0.09290304, SQUARE_YARD: 0.83612736, ACRE: 4046.8564224 } },
  Volume: { type: QuantityType.Volume, entity: 'IFCQUANTITYVOLUME', unitType: 'VOLUMEUNIT', si: 'CUBIC_METRE', measure: 'IFCVOLUMEMEASURE', power: 3,
    others: { 'CUBIC INCH': 0.000016387064, 'CUBIC FOOT': 0.028316846592, 'CUBIC YARD': 0.764554857984, LITRE: 0.001 } },
  // Mass and time factors are stated in grams and seconds.
  Weight: { type: QuantityType.Weight, entity: 'IFCQUANTITYWEIGHT', unitType: 'MASSUNIT', si: 'GRAM', measure: 'IFCMASSMEASURE', base: 1e-3,
    others: { POUND: 453.59237, OUNCE: 28.349523125, TONNE: 1e6 } },
  Time: { type: QuantityType.Time, entity: 'IFCQUANTITYTIME', unitType: 'TIMEUNIT', si: 'SECOND', measure: 'IFCTIMEMEASURE',
    others: { MIN: 60, HOUR: 3600, DAY: 86400 } },
};

/** The size of each prefix, stated here so that a wrong size in the parser cannot confirm itself. */
const PREFIXES = { $: 1, '.MILLI.': 1e-3, '.CENTI.': 1e-2, '.DECI.': 0.1, '.DECA.': 10, '.KILO.': 1e3, '.MICRO.': 1e-6, '.MEGA.': 1e6 };

const siUnit = ({ unitType, si }: Kind, prefix = '$') => `IFCSIUNIT(*,.${unitType}.,${prefix},.${si}.)`;
const named = (kind: Kind, name: string, factor: number) =>
  `IFCCONVERSIONBASEDUNIT(#12,.${kind.unitType}.,'${name}',#13);\n#12=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n#13=IFCMEASUREWITHUNIT(${kind.measure}(${factor.toFixed(12)}),#14);\n#14=${siUnit(kind)}`;

/** A wall with one quantity, in `unit` (record #11) or, without one, in the project's unit. */
const file = (kind: Kind, unit?: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
${unit ? `#11=${unit};` : ''}
#${WALL}=IFCWALL('0WallGlobalId000000020',$,'Wall',$,$,$,$,$,$);
#40=IFCELEMENTQUANTITY('0QuantitySetGlobalId40',$,'Qto_Own',$,$,(#41));
#41=${kind.entity}('Size',$,${unit ? '#11' : '$'},3.,$);
#43=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000043',$,$,$,(#${WALL}),#40);
ENDSEC;
END-ISO-10303-21;
`;

async function open(text: string | Uint8Array) {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
  return { store, view, size: () => extractQuantitiesOnDemand(store, WALL)[0].quantities[0] };
}

/** Edits the quantity in a file that states `unit`, and replays the journal on one that states none. */
async function replayed(kind: Kind, unit: string) {
  const source = await open(file(kind, unit)), target = await open(file(kind));
  source.view.setQuantity(WALL, 'Qto_Own', 'Size', VALUE, kind.type);
  const save = async () => {
    target.view.importMutations(source.view.exportMutations());
    const { content } = new StepExporter(target.store, target.view).export({ schema: 'IFC4', applyMutations: true });
    return (await open(content)).size();
  };
  return { sourceSize: source.size().explicitUnitSiScale!, save };
}

describe.each(Object.entries(KINDS))('%s', (_, kind) => {
  it.each(Object.entries(PREFIXES))('keeps its size in the SI unit with the prefix %s', async (prefix, factor) => {
    const { sourceSize, save } = await replayed(kind, siUnit(kind, prefix));
    const expected = factor ** (kind.power ?? 1) * (kind.base ?? 1), saved = await save();
    expect(sourceSize / expected).toBeCloseTo(1, 6);
    expect(saved.value).toBe(VALUE);
    expect(saved.explicitUnitSiScale! / expected).toBeCloseTo(1, 6);
  });

  it.each(Object.entries(kind.others))('keeps its size in %s, and is refused if the file gives that name another size', async (name, factor) => {
    const { sourceSize, save } = await replayed(kind, named(kind, name, factor));
    const expected = factor * (kind.base ?? 1), saved = await save();
    expect(sourceSize / expected).toBeCloseTo(1, 6);
    expect(saved.value).toBe(VALUE);
    expect(saved.explicitUnitSiScale! / expected).toBeCloseTo(1, 6);
    await expect((await replayed(kind, named(kind, name, factor * 1.01))).save()).rejects.toThrow('it would have another size in this file');
  });

  it('is refused in a unit that only the first file defines', async () => {
    await expect((await replayed(kind, named(kind, 'SPAN', 0.2286))).save()).rejects.toThrow('it would have another size in this file');
  });
});

it('#15109: StepExporter refuses a bare view loaded before connecting an incompatible file, and keeps the view usable for the matching file', async () => {
  const source = await open(file(KINDS.Length, named(KINDS.Length, 'FOOT', 0.3)));
  const target = await open(file(KINDS.Length, siUnit(KINDS.Length, '.CENTI.')));
  source.view.setQuantity(WALL, 'Qto_Own', 'Size', VALUE, QuantityType.Length);

  const bare = new MutablePropertyView(null, 'm');
  bare.importMutations(source.view.exportMutations());

  expect(() => new StepExporter(target.store, bare).export({ schema: 'IFC4', applyMutations: true }))
    .toThrow('the recorded "ft" is 0.3 in SI units');
  expect(bare.hasQuantityBase()).toBe(false);

  // After the failed export on file B, exporting the same bare view against the matching file A still succeeds.
  const { content } = new StepExporter(source.store, bare).export({ schema: 'IFC4', applyMutations: true });
  const saved = (await open(content)).size();
  expect(saved.value).toBe(VALUE);
  expect(saved.explicitUnitSiScale).toBeCloseTo(0.3, 6);
});
