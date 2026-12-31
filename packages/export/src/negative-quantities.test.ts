/* SPDX-License-Identifier: MPL-2.0 */
import { expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, replayQuantityMutation, type Mutation } from '@ifc-lite/mutations';
import { extractQuantitiesOnDemand, IfcParser } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

// #14820. Same model and operations as step_log_negative_quantities.rs.
const kinds = ['Length', 'Area', 'Volume', 'Count', 'Weight', 'Time'] as const;
async function fixture(schema: 'IFC2X3' | 'IFC4' | 'IFC4X3', kind: typeof kinds[number] = 'Length') {
  const formula = schema === 'IFC2X3' ? '' : ',$';
  const original = kind === 'Count' && schema === 'IFC4X3' ? '12' : '12.';
  const source = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$${formula});
#10=IFCQUANTITY${kind.toUpperCase()}('Original',$,$,${original}${formula});
#11=IFCQUANTITYAREA('Legacy',$,$,-9.${formula});
#12=IFCELEMENTQUANTITY('1ownSetGlobalId0000001',$,'Base',$,$,(#10,#11));
#13=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#12);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const view = new MutablePropertyView(null, 'wall');
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
  const write = () => {
    const result = new StepExporter(store, view).export({ schema });
    return { text: new TextDecoder().decode(result.content), warnings: result.stats.warnings };
  };
  return { store, view, write };
}

// #15502 resolves these two spellings to the same slot before #14820 validates it.
it('#14820 saves the latest CountValue without warning about a superseded edit', async () => {
  for (const first of [-0.25, 8]) {
    for (const namedFirst of [true, false]) {
      const { store, view, write } = await fixture('IFC4X3', 'Count');
      view.setAttributeSource(store);
      if (namedFirst) {
        view.setAttribute(10, 'CountValue', String(first));
        view.setPositionalAttribute(10, 3, 0);
      } else {
        view.setPositionalAttribute(10, 3, first);
        view.setAttribute(10, 'CountValue', '0');
      }
      const { text, warnings } = write();
      expect(text).toContain("#10=IFCQUANTITYCOUNT('Original',$,$,0,$);");
      expect(warnings).toEqual([]);
    }
  }
});

it('#14820 a refused CountValue leaves the source, even after a valid edit', async () => {
  for (const first of ['named', 'slot']) {
    for (const last of ['named', 'slot']) {
      const { store, view, write } = await fixture('IFC4X3', 'Count');
      view.setAttributeSource(store);
      const edit = (path: string, value: number) => {
        if (path === 'named') view.setAttribute(10, 'CountValue', String(value));
        else view.setPositionalAttribute(10, 3, value);
      };
      edit(first, 8);
      edit(last, -0.25);
      const { text, warnings } = write();
      expect(text, `${first} then ${last}`).toContain("#10=IFCQUANTITYCOUNT('Original',$,$,12,$);");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('CountValue');
      expect(warnings[0]).toContain('-0.25 is negative');
    }
  }
});

// -0.25 would round to zero for an IFC4X3 CountValue. Only a supplied zero is valid.
for (const schema of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
  it.each(kinds)(`#14820 ${schema} distinguishes a negative %s value from zero in direct edits`, async kind => {
    for (const path of ['named', 'positional']) {
      const { view, write } = await fixture(schema, kind);
      const attribute = `${kind}Value`;
      for (const value of [-0.25, 0]) {
        if (path === 'named') view.setAttribute(10, attribute, String(value));
        else view.setPositionalAttribute(10, 3, value);
        const { text, warnings } = write();
        const saved = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer);
        const rows = saved.getQuantities(8).flatMap(set => set.quantities).filter(q => q.name === 'Original');
        expect(rows.map(q => [q.type, q.value]), path).toEqual([[QuantityType[kind], value < 0 ? 12 : 0]]);
        expect(warnings, path).toHaveLength(value < 0 ? 1 : 0);
        if (value < 0) {
          expect(warnings[0]).toContain('#10');
          expect(warnings[0]).toContain(attribute);
          expect(warnings[0]).toContain(`-0.25 is negative, and IfcQuantity${kind} must be at least 0`);
        }
      }
    }
  });
}

for (const schema of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
  for (const kind of kinds) {
    it(`#14820 ${schema} refuses negative ${kind} edits and additions without changing siblings`, async () => {
      const { view, write } = await fixture(schema);
      const quantityType = QuantityType[kind];
      view.setQuantity(8, 'Base', 'Original', -2, quantityType);
      view.setQuantity(8, 'Base', 'Extra', -2, quantityType);
      view.setQuantity(8, 'Base', 'Valid', 7, QuantityType.Time);
      view.createQuantitySet(8, 'Mixed', [
        { name: 'Bad', value: -2, quantityType },
        { name: 'Zero', value: 0, quantityType },
      ]);
      view.createQuantitySet(8, 'Invalid', [{ name: 'Only', value: -2, quantityType }]);
      const { text, warnings } = write();
      expect(text).not.toContain(',-2.');
      expect(text).not.toMatch(/IFCQUANTITY[A-Z]+\('(?:Extra|Bad|Only)'/);
      expect(text).not.toContain("'Invalid'");
      expect(text).toContain("IFCQUANTITYLENGTH('Original',$,$,12.");
      expect(text).toContain("IFCQUANTITYAREA('Legacy',$,$,-9.");
      expect(text).toContain("IFCQUANTITYTIME('Valid',$,$,7.");
      expect(text).toContain(`IFCQUANTITY${kind.toUpperCase()}('Zero',$,$,0`);
      expect(warnings).toHaveLength(4);
      for (const [set, name] of [['Base', 'Original'], ['Base', 'Extra'], ['Mixed', 'Bad'], ['Invalid', 'Only']]) {
        expect(warnings).toContain(`Element #8, set '${set}': Quantity '${name}': -2 is negative, and IfcQuantity${kind} must be at least 0`);
      }
      expect(view.getQuantityMutation(8, 'Base', 'Original')?.value).toBe(-2);
    });
  }
}

it('#14820 IFC4X3 permits signed IfcQuantityNumber', async () => {
  const { view, write } = await fixture('IFC4X3');
  view.setQuantity(8, 'Base', 'Original', -2, QuantityType.Number);
  const { text, warnings } = write();
  expect(warnings).toEqual([]);
  expect(text).toContain("IFCQUANTITYNUMBER('Original',$,$,-2.");
});

it('#14820 export follows the current edit across a seeded sequence of edits, undo and redo', async () => {
  const { view, write } = await fixture('IFC4');
  const undo: Mutation[] = [], redo: Mutation[] = [];
  let seed = 14820;
  for (let step = 0; step < 64; step++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const action = seed >>> 30;
    if (action === 0 && undo.length) {
      const edit = undo.pop()!;
      replayQuantityMutation(view, edit, 'undo');
      redo.push(edit);
    } else if (action === 1 && redo.length) {
      const edit = redo.pop()!;
      replayQuantityMutation(view, edit, 'redo');
      undo.push(edit);
    } else {
      undo.push(view.setQuantity(8, 'Base', 'Original', seed % 17 - 8, QuantityType.Length));
      redo.length = 0;
    }
    const value = Number(undo.at(-1)?.newValue ?? 12);
    const { text, warnings } = write();
    expect(text).toContain(`IFCQUANTITYLENGTH('Original',$,$,${value < 0 ? 12 : value}.`);
    expect(warnings).toHaveLength(value < 0 ? 1 : 0);
  }
});

it('#14820 preserves a sibling type change even when the number stays the same', async () => {
  const { view, write } = await fixture('IFC4');
  view.setQuantity(8, 'Base', 'Original', 12, QuantityType.Area);
  view.setQuantity(8, 'Base', 'Extra', -2, QuantityType.Time);
  const { text, warnings } = write();
  expect(text).toContain("IFCQUANTITYAREA('Original',$,$,12.");
  expect(text).not.toContain("'Extra'");
  expect(warnings).toHaveLength(1);
});

it('#14820 does not refuse an edit that repeats a negative of the file', async () => {
  const { view, write } = await fixture('IFC4');
  view.setQuantity(8, 'Base', 'Legacy', -9, QuantityType.Area);
  const { text, warnings } = write();
  expect(warnings).toEqual([]);
  expect(text).toContain("IFCQUANTITYAREA('Legacy',$,$,-9.");
});

const STATED_UNIT_SOURCE = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#3=IFCUNITASSIGNMENT((#2));
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);
#10=IFCQUANTITYAREA('Original',$,$,12.,$);
#11=IFCQUANTITYAREA('Legacy',$,#30,-9.,$);
#12=IFCELEMENTQUANTITY('1ownSetGlobalId0000001',$,'Base',$,$,(#10,#11));
#13=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#12);
#30=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#31=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);
ENDSEC;
END-ISO-10303-21;`;

async function statedUnits() {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(STATED_UNIT_SOURCE).buffer);
  const view = new MutablePropertyView(null, 'wall');
  view.setAttributeSource(store);
  view.setQuantityExtractor((id, live) => extractQuantitiesOnDemand(store, id, live));
  const write = async () => {
    const result = new StepExporter(store, view).export({ schema: 'IFC4' });
    const text = new TextDecoder().decode(result.content);
    const saved = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer);
    const rows = extractQuantitiesOnDemand(saved, 8).flatMap(set => set.quantities)
      .map(({ name, value, explicitUnit }) => [name, value, explicitUnit]);
    return { text, rows, warnings: result.stats.warnings };
  };
  return { view, write };
}

for (const [what, edited, saved] of [['changed', 'cm²', 'cm²'], ['removed', null, undefined]] as const) {
  it.each([false, true])(`#14820 a repeated negative of the file takes a ${what} unit (refused sibling: %s)`, async refusedSibling => {
    const { view, write } = await statedUnits();
    view.setQuantity(8, 'Base', 'Legacy', -9, QuantityType.Area, edited);
    if (refusedSibling) view.setQuantity(8, 'Base', 'Extra', -2, QuantityType.Area);
    const { rows, warnings } = await write();
    expect(warnings).toHaveLength(refusedSibling ? 1 : 0);
    expect(rows).toEqual([['Original', 12, undefined], ['Legacy', -9, saved]]);
  });
}

it('#14820 a refused edit alone leaves a renamed set in place', async () => {
  const { view, write } = await statedUnits();
  view.setAttribute(12, 'Name', 'Renamed');
  view.setQuantity(8, 'Renamed', 'Original', -2, QuantityType.Area);
  const { text, warnings } = await write();
  expect(warnings).toEqual(["Element #8, set 'Renamed': Quantity 'Original': -2 is negative, and IfcQuantityArea must be at least 0"]);
  expect(text).toContain("#12=IFCELEMENTQUANTITY('1ownSetGlobalId0000001',$,'Renamed',$,$,(#10,#11));");
  expect(text.match(/=IFCELEMENTQUANTITY\(/g)).toHaveLength(1);
});

it('#14820 a renamed set or member keeps a negative of the file without a warning', async () => {
  const { view, write } = await statedUnits();
  view.setAttribute(12, 'Name', 'Renamed');
  view.setAttribute(11, 'Name', 'Old area');
  view.setQuantity(8, 'Renamed', 'Original', 7, QuantityType.Area);
  const { rows, warnings } = await write();
  expect(warnings).toEqual([]);
  expect(rows).toEqual([['Original', 7, undefined], ['Old area', -9, 'mm²']]);
});

it('#14820 restores a renamed member on a refused negative edit beside a valid sibling', async () => {
  const { view, write } = await statedUnits();
  view.setAttribute(11, 'Name', 'Old area');
  view.setQuantity(8, 'Base', 'Old area', -2, QuantityType.Area);
  view.setQuantity(8, 'Base', 'Original', 7, QuantityType.Area);
  const { text, rows, warnings } = await write();
  expect(warnings).toEqual([
    "Element #8, set 'Base': Quantity 'Old area': -2 is negative, and IfcQuantityArea must be at least 0",
  ]);
  expect(rows).toEqual([['Original', 7, undefined], ['Old area', -9, 'mm²']]);
  expect(text).toContain("#11=IFCQUANTITYAREA('Old area',$,#30,-9.,$);");
});

it('#14820 preserves a sibling set renamed onto a deleted set name when a negative edit is refused', async () => {
  const source = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);
#111=IFCQUANTITYLENGTH('L',$,$,5.,$);
#112=IFCQUANTITYLENGTH('KeepQ',$,$,3.,$);
#15=IFCELEMENTQUANTITY('1deletedSetGlobalId001',$,'Q',$,$,(#111,#112));
#113=IFCQUANTITYLENGTH('L',$,$,1.,$);
#114=IFCQUANTITYLENGTH('W',$,$,7.,$);
#17=IFCELEMENTQUANTITY('1renamedSetGlobalId002',$,'Q2',$,$,(#113,#114));
#23=IFCRELDEFINESBYPROPERTIES('1relGlobalId0000000001',$,$,$,(#1),#15);
#24=IFCRELDEFINESBYPROPERTIES('1relGlobalId0000000002',$,$,$,(#1),#17);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const view = new MutablePropertyView(null, 'wall');
  view.setAttributeSource(store);
  view.setQuantityExtractor((id, live) => extractQuantitiesOnDemand(store, id, live));
  view.deleteQuantitySet(1, 'Q');
  view.setAttribute(17, 'Name', 'Q');
  view.setQuantity(1, 'Q', 'L', -2, QuantityType.Length);
  view.setQuantity(1, 'Q', 'Added', 4, QuantityType.Length);
  const result = new StepExporter(store, view).export({ schema: 'IFC4' });
  const text = new TextDecoder().decode(result.content);
  expect(result.stats.warnings).toEqual([
    "Element #1, set 'Q': Quantity 'L': -2 is negative, and IfcQuantityLength must be at least 0",
  ]);
  expect(text).not.toContain('1deletedSetGlobalId001');
  const saved = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer);
  const rows = extractQuantitiesOnDemand(saved, 1)
    .map(set => [set.name, set.quantities.map(q => `${q.name}=${q.value}`).sort()]);
  expect(rows).toEqual([['Q', ['Added=4', 'L=1', 'W=7']]]);
});

it('#14820 refuses a negative IFC4X3 count too large for a double', async () => {
  const value = `-${'9'.repeat(309)}`;
  for (const path of ['named', 'positional']) {
    const { view, write } = await fixture('IFC4X3', 'Count');
    if (path === 'named') view.setAttribute(10, 'CountValue', value);
    else view.setPositionalAttribute(10, 3, value);
    const { text, warnings } = write();
    expect(text, path).toContain("#10=IFCQUANTITYCOUNT('Original',$,$,12,$);");
    expect(warnings, path).toHaveLength(1);
    expect(warnings[0], path).toContain('is negative, and IfcQuantityCount must be at least 0');
  }
});
