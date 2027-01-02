/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities } from '@ifc-lite/parser';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, replayQuantityMutation } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

function buildModel(measureLiteral: string): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('missing-qty-export.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCWALL('0Wall000000000000000010',$,'Wall 1',$,$,$,$,'W1',$);
#20=IFCQUANTITYLENGTH('Length',$,$,${measureLiteral},$);
#21=IFCELEMENTQUANTITY('0Qset000000000000000021',$,'Qto_WallBaseQuantities',$,$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000022',$,$,$,(#10),#21);
ENDSEC;
END-ISO-10303-21;
`;
}

function buildModelWithSibling(measureLiteral: string): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('missing-qty-sibling-export.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCWALL('0Wall000000000000000010',$,'Wall 1',$,$,$,$,'W1',$);
#20=IFCQUANTITYLENGTH('Length',$,$,${measureLiteral},$);
#21=IFCQUANTITYLENGTH('Width',$,$,0.2,$);
#22=IFCELEMENTQUANTITY('0Qset000000000000000022',$,'Qto_WallBaseQuantities',$,$,(#20,#21));
#23=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000023',$,$,$,(#10),#22);
ENDSEC;
END-ISO-10303-21;
`;
}

function parseStepRecords(stepText: string): Map<number, string> {
  const records = new Map<number, string>();
  for (const rawLine of stepText.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^#(\d+)\s*=\s*.+;$/.exec(line);
    if (match) records.set(Number(match[1]), line);
  }
  return records;
}

function quantityMemberLinesFromSets(records: ReadonlyMap<number, string>, setIds: readonly number[]): string[] {
  const members: string[] = [];
  for (const setId of setIds) {
    const setLine = records.get(setId);
    if (!setLine || !/^#\d+\s*=\s*IFCELEMENTQUANTITY\(/i.test(setLine)) continue;
    const refsMatch = /\(((?:\s*#\d+\s*,?)+)\)\s*\)\s*;\s*$/.exec(setLine);
    if (!refsMatch) continue;
    for (const ref of refsMatch[1].matchAll(/#(\d+)/g)) {
      const memberLine = records.get(Number(ref[1]));
      if (memberLine) members.push(memberLine);
    }
  }
  return members;
}

function typeOwnedQuantityLines(stepText: string, typeId: number): string[] {
  const records = parseStepRecords(stepText);
  const typeLine = records.get(typeId);
  if (!typeLine) return [];
  const setsMatch = /^#\d+\s*=\s*IFCWALLTYPE\((?:[^,]*,){5}\s*\(([^)]*)\)/i.exec(typeLine);
  if (!setsMatch) return [];
  const setIds = [...setsMatch[1].matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
  return quantityMemberLinesFromSets(records, setIds);
}

function occurrenceQuantityLines(stepText: string, entityId: number): string[] {
  const records = parseStepRecords(stepText);
  const setIds: number[] = [];
  const relPattern = new RegExp(`^#\\d+\\s*=\\s*IFCRELDEFINESBYPROPERTIES\\([^;]*\\([^)]*#${entityId}\\b[^)]*\\)\\s*,\\s*#(\\d+)\\s*\\)\\s*;$`, 'i');
  for (const line of records.values()) {
    const match = relPattern.exec(line);
    if (match) setIds.push(Number(match[1]));
  }
  return quantityMemberLinesFromSets(records, setIds);
}

function buildTypeOwnedModel(measureLiteral: string, lengthUnitRef = '$'): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('missing-type-qty-export.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCWALLTYPE('0Type000000000000000010',$,'Wall Type',$,$,(#22),$,$,$,.STANDARD.);
#20=IFCQUANTITYLENGTH('Length',$,${lengthUnitRef},${measureLiteral},$);
#21=IFCQUANTITYLENGTH('Width',$,$,0.2,$);
#22=IFCELEMENTQUANTITY('0Qset000000000000000022',$,'Qto_WallBaseQuantities',$,$,(#20,#21));
ENDSEC;
END-ISO-10303-21;
`;
}

describe('StepExporter preserves missing ($) quantity measurement on regeneration (#16209)', () => {
  it('writes "$" instead of "0." for an omitted measurement when sibling quantity is added, and keeps explicit "0."', async () => {
    const missingStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildModel('$')).buffer as ArrayBuffer);
    const missingView = new MutablePropertyView(null, 'm');
    missingView.setOnDemandExtractor((id) => extractPropertiesOnDemand(missingStore, id));
    missingView.setQuantityExtractor((id) => extractQuantitiesOnDemand(missingStore, id));
    missingView.setQuantity(10, 'Qto_WallBaseQuantities', 'Height', 3, QuantityType.Length);

    const missingOut = new TextDecoder().decode(
      new StepExporter(missingStore, missingView).export({ schema: 'IFC4', applyMutations: true, preserveSource: false }).content,
    );
    expect(missingOut).toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,\$,\$\);/);
    expect(missingOut).not.toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,0\.,\$\);/);

    const zeroStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildModel('0.')).buffer as ArrayBuffer);
    const zeroView = new MutablePropertyView(null, 'z');
    zeroView.setOnDemandExtractor((id) => extractPropertiesOnDemand(zeroStore, id));
    zeroView.setQuantityExtractor((id) => extractQuantitiesOnDemand(zeroStore, id));
    zeroView.setQuantity(10, 'Qto_WallBaseQuantities', 'Height', 3, QuantityType.Length);

    const zeroOut = new TextDecoder().decode(
      new StepExporter(zeroStore, zeroView).export({ schema: 'IFC4', applyMutations: true, preserveSource: false }).content,
    );
    expect(zeroOut).toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,0\.,\$\);/);
  });

  it('keeps untouched type-owned "$" (with and without explicit unit) across sibling edits, deletions, and persists explicit "$" -> "0."', async () => {
    for (const unitRef of ['$', '#4']) {
      const siblingStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildTypeOwnedModel('$', unitRef)).buffer as ArrayBuffer);
      const siblingView = new MutablePropertyView(null, 'type-sib');
      siblingView.setOnDemandExtractor((id) => extractPropertiesOnDemand(siblingStore, id));
      siblingView.setQuantityExtractor((id, current) => (
        id === 10 ? extractTypeEntityOwnQuantities(siblingStore, id, current) : extractQuantitiesOnDemand(siblingStore, id, current)
      ));
      siblingView.setQuantity(10, 'Qto_WallBaseQuantities', 'Width', 0.25, QuantityType.Length);

      const escapedUnit = unitRef === '$' ? '\\$' : '#4';
      for (const preserveSource of [true, false]) {
        const out = new TextDecoder().decode(
          new StepExporter(siblingStore, siblingView).export({ schema: 'IFC4', applyMutations: true, preserveSource }).content,
        );
        expect(out).toMatch(new RegExp(`IFCQUANTITYLENGTH\\('Length',\\$,${escapedUnit},\\$,\\$\\);`));
        expect(out).not.toMatch(new RegExp(`IFCQUANTITYLENGTH\\('Length',\\$,${escapedUnit},0\\.,\\$\\);`));
        expect(out).toMatch(/IFCQUANTITYLENGTH\('Width',\$,\$,0\.25,\$\);/);
      }

      const zeroEditStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildTypeOwnedModel('$', unitRef)).buffer as ArrayBuffer);
      const zeroEditView = new MutablePropertyView(null, 'type-zero');
      zeroEditView.setOnDemandExtractor((id) => extractPropertiesOnDemand(zeroEditStore, id));
      zeroEditView.setQuantityExtractor((id, current) => (
        id === 10 ? extractTypeEntityOwnQuantities(zeroEditStore, id, current) : extractQuantitiesOnDemand(zeroEditStore, id, current)
      ));
      zeroEditView.setQuantity(10, 'Qto_WallBaseQuantities', 'Length', 0, QuantityType.Length);

      for (const preserveSource of [true, false]) {
        const out = new TextDecoder().decode(
          new StepExporter(zeroEditStore, zeroEditView).export({ schema: 'IFC4', applyMutations: true, preserveSource }).content,
        );
        const qtyLines = typeOwnedQuantityLines(out, 10);
        expect(qtyLines.some((line) => new RegExp(`IFCQUANTITYLENGTH\\('Length',\\$,${escapedUnit},0\\.,\\$\\);`).test(line))).toBe(true);
        expect(qtyLines.some((line) => new RegExp(`IFCQUANTITYLENGTH\\('Length',\\$,${escapedUnit},\\$,\\$\\);`).test(line))).toBe(false);
        expect(qtyLines.some((line) => /IFCQUANTITYLENGTH\('Width',\$,\$,0\.2,\$\);/.test(line))).toBe(true);
      }
    }

    // Deleting the missing type-owned quantity removes it cleanly while keeping sibling Width.
    const deleteStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildTypeOwnedModel('$', '#4')).buffer as ArrayBuffer);
    const deleteView = new MutablePropertyView(null, 'type-del');
    deleteView.setOnDemandExtractor((id) => extractPropertiesOnDemand(deleteStore, id));
    deleteView.setQuantityExtractor((id, current) => (
      id === 10 ? extractTypeEntityOwnQuantities(deleteStore, id, current) : extractQuantitiesOnDemand(deleteStore, id, current)
    ));
    deleteView.deleteQuantity(10, 'Qto_WallBaseQuantities', 'Length');
    const deletedOut = new TextDecoder().decode(
      new StepExporter(deleteStore, deleteView).export({ schema: 'IFC4', applyMutations: true, preserveSource: false }).content,
    );
    expect(deletedOut).toMatch(/IFCQUANTITYLENGTH\('Width',\$,\$,0\.2,\$\);/);
    expect(deletedOut).not.toMatch(/IFCELEMENTQUANTITY\([^)]*#20\b/);
  });

  it('restores missing ($) on undo of "$" -> "0." and restores explicit "0." on redo for both occurrence and type-owned quantities', async () => {
    // Occurrence undo/redo
    const occStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildModel('$')).buffer as ArrayBuffer);
    const occView = new MutablePropertyView(null, 'occ-undo');
    occView.setOnDemandExtractor((id) => extractPropertiesOnDemand(occStore, id));
    occView.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(occStore, id, current));
    const occEdit = occView.setQuantity(10, 'Qto_WallBaseQuantities', 'Length', 0, QuantityType.Length);

    expect(Reflect.get(occView.getQuantitiesForEntity(10)[0].quantities[0], MISSING_MEASUREMENT_SYMBOL)).toBeUndefined();
    const occAfterEdit = new TextDecoder().decode(
      new StepExporter(occStore, occView).export({ schema: 'IFC4', applyMutations: true, preserveSource: false }).content,
    );
    expect(occAfterEdit).toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,0\.,\$\);/);

    replayQuantityMutation(occView, occEdit, 'undo', true);
    expect(Reflect.get(occView.getQuantitiesForEntity(10)[0].quantities[0], MISSING_MEASUREMENT_SYMBOL)).toBe(true);
    const occAfterUndo = new TextDecoder().decode(
      new StepExporter(occStore, occView).export({ schema: 'IFC4', applyMutations: true, preserveSource: false }).content,
    );
    expect(occAfterUndo).toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,\$,\$\);/);
    expect(occAfterUndo).not.toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,0\.,\$\);/);

    replayQuantityMutation(occView, occEdit, 'redo', true);
    expect(Reflect.get(occView.getQuantitiesForEntity(10)[0].quantities[0], MISSING_MEASUREMENT_SYMBOL)).toBeUndefined();
    const occAfterRedo = new TextDecoder().decode(
      new StepExporter(occStore, occView).export({ schema: 'IFC4', applyMutations: true, preserveSource: false }).content,
    );
    expect(occAfterRedo).toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,0\.,\$\);/);

    // Type-owned undo/redo (alongside a sibling edit so copy-on-write regeneration still runs)
    const typeStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildTypeOwnedModel('$', '#4')).buffer as ArrayBuffer);
    const typeView = new MutablePropertyView(null, 'type-undo');
    typeView.setOnDemandExtractor((id) => extractPropertiesOnDemand(typeStore, id));
    typeView.setQuantityExtractor((id, current) => (
      id === 10 ? extractTypeEntityOwnQuantities(typeStore, id, current) : extractQuantitiesOnDemand(typeStore, id, current)
    ));
    typeView.setQuantity(10, 'Qto_WallBaseQuantities', 'Width', 0.3, QuantityType.Length);
    const typeEdit = typeView.setQuantity(10, 'Qto_WallBaseQuantities', 'Length', 0, QuantityType.Length);

    const typeAfterEdit = new TextDecoder().decode(
      new StepExporter(typeStore, typeView).export({ schema: 'IFC4', applyMutations: true, preserveSource: false }).content,
    );
    expect(typeAfterEdit).toMatch(/IFCQUANTITYLENGTH\('Length',\$,#4,0\.,\$\);/);

    replayQuantityMutation(typeView, typeEdit, 'undo', true);
    const lengthAfterUndo = typeView.getQuantitiesForEntity(10)[0].quantities.find((q) => q.name === 'Length')!;
    expect(Reflect.get(lengthAfterUndo, MISSING_MEASUREMENT_SYMBOL)).toBe(true);
    const typeAfterUndo = new TextDecoder().decode(
      new StepExporter(typeStore, typeView).export({ schema: 'IFC4', applyMutations: true, preserveSource: false }).content,
    );
    expect(typeAfterUndo).toMatch(/IFCQUANTITYLENGTH\('Length',\$,#4,\$,\$\);/);
    expect(typeAfterUndo).not.toMatch(/IFCQUANTITYLENGTH\('Length',\$,#4,0\.,\$\);/);
    expect(typeAfterUndo).toMatch(/IFCQUANTITYLENGTH\('Width',\$,\$,0\.3,\$\);/);

    replayQuantityMutation(typeView, typeEdit, 'redo', true);
    const lengthAfterRedo = typeView.getQuantitiesForEntity(10)[0].quantities.find((q) => q.name === 'Length')!;
    expect(Reflect.get(lengthAfterRedo, MISSING_MEASUREMENT_SYMBOL)).toBeUndefined();
    const typeAfterRedo = new TextDecoder().decode(
      new StepExporter(typeStore, typeView).export({ schema: 'IFC4', applyMutations: true, preserveSource: false }).content,
    );
    const redoQtyLines = typeOwnedQuantityLines(typeAfterRedo, 10);
    expect(redoQtyLines.some((line) => /IFCQUANTITYLENGTH\('Length',\$,#4,0\.,\$\);/.test(line))).toBe(true);
    expect(redoQtyLines.some((line) => /IFCQUANTITYLENGTH\('Length',\$,#4,\$,\$\);/.test(line))).toBe(false);
  });

  it('keeps a valid "$" -> "0." edit when a sibling negative edit is refused (occurrence and type-owned)', async () => {
    // Occurrence: Length $ -> 0. alongside refused Width = -1.
    const occStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildModelWithSibling('$')).buffer as ArrayBuffer);
    const occView = new MutablePropertyView(null, 'occ-refused');
    occView.setOnDemandExtractor((id) => extractPropertiesOnDemand(occStore, id));
    occView.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(occStore, id, current));
    occView.setQuantity(10, 'Qto_WallBaseQuantities', 'Length', 0, QuantityType.Length);
    occView.setQuantity(10, 'Qto_WallBaseQuantities', 'Width', -1, QuantityType.Length);

    for (const preserveSource of [true, false]) {
      const exported = new StepExporter(occStore, occView).export({ schema: 'IFC4', applyMutations: true, preserveSource });
      const out = new TextDecoder().decode(exported.content);
      expect(exported.stats.warnings.some((w) => w.includes("'Width'") && w.includes('negative'))).toBe(true);
      const qtyLines = occurrenceQuantityLines(out, 10);
      expect(qtyLines.some((line) => /IFCQUANTITYLENGTH\('Length',\$,\$,0\.,\$\);/.test(line))).toBe(true);
      expect(qtyLines.some((line) => /IFCQUANTITYLENGTH\('Length',\$,\$,\$,\$\);/.test(line))).toBe(false);
      expect(qtyLines.some((line) => /IFCQUANTITYLENGTH\('Width',\$,\$,0\.2,\$\);/.test(line))).toBe(true);
      expect(qtyLines.some((line) => /IFCQUANTITYLENGTH\('Width',\$,\$,-1/.test(line))).toBe(false);
    }

    // Type-owned: Length $ -> 0. alongside refused Width = -1 (with and without explicit unit).
    for (const unitRef of ['$', '#4']) {
      const escapedUnit = unitRef === '$' ? '\\$' : '#4';
      const typeStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildTypeOwnedModel('$', unitRef)).buffer as ArrayBuffer);
      const typeView = new MutablePropertyView(null, 'type-refused');
      typeView.setOnDemandExtractor((id) => extractPropertiesOnDemand(typeStore, id));
      typeView.setQuantityExtractor((id, current) => (
        id === 10 ? extractTypeEntityOwnQuantities(typeStore, id, current) : extractQuantitiesOnDemand(typeStore, id, current)
      ));
      typeView.setQuantity(10, 'Qto_WallBaseQuantities', 'Length', 0, QuantityType.Length);
      typeView.setQuantity(10, 'Qto_WallBaseQuantities', 'Width', -1, QuantityType.Length);

      for (const preserveSource of [true, false]) {
        const exported = new StepExporter(typeStore, typeView).export({ schema: 'IFC4', applyMutations: true, preserveSource });
        const out = new TextDecoder().decode(exported.content);
        expect(exported.stats.warnings.some((w) => w.includes("'Width'") && w.includes('negative'))).toBe(true);
        const qtyLines = typeOwnedQuantityLines(out, 10);
        expect(qtyLines.some((line) => new RegExp(`IFCQUANTITYLENGTH\\('Length',\\$,${escapedUnit},0\\.,\\$\\);`).test(line))).toBe(true);
        expect(qtyLines.some((line) => new RegExp(`IFCQUANTITYLENGTH\\('Length',\\$,${escapedUnit},\\$,\\$\\);`).test(line))).toBe(false);
        expect(qtyLines.some((line) => /IFCQUANTITYLENGTH\('Width',\$,\$,0\.2,\$\);/.test(line))).toBe(true);
        expect(qtyLines.some((line) => /IFCQUANTITYLENGTH\('Width',\$,\$,-1/.test(line))).toBe(false);
      }
    }
  });
});
