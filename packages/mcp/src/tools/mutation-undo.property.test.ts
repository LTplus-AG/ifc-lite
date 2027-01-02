/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** MCP undo of a property delete restores the row with its types (#10810). */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModel } from '../loader.js';
import { mutationTools } from './mutate.js';
import { undoPendingMutations } from './mutation-undo.js';

describe('undoPendingMutations of a property delete (#10810)', () => {
  it('restores the value type and measure dataType the delete recorded', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(1, 'Pset_Test', 'Width', 0.2, PropertyValueType.Real, undefined, true, 'IFCLENGTHMEASURE');
    view.deleteProperty(1, 'Pset_Test', 'Width');
    expect(undoPendingMutations(view, 1)).toBe(1);
    const row = view.getForEntity(1).find(set => set.name === 'Pset_Test')?.properties.find(p => p.name === 'Width');
    expect([row?.value, row?.type, row?.dataType]).toEqual([0.2, PropertyValueType.Real, 'IFCLENGTHMEASURE']);
  });

  it('restores the types of a property that only the second of two same-named sets holds', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: 'Pset_Test', globalId: 'a', properties: [{ name: 'Depth', type: PropertyValueType.String, value: 'x' }] },
      { name: 'Pset_Test', globalId: 'b', properties: [{ name: 'Width', type: PropertyValueType.Real, value: 0.2, dataType: 'IFCLENGTHMEASURE' }] },
    ]);
    view.deleteProperty(1, 'Pset_Test', 'Width');
    expect(undoPendingMutations(view, 1)).toBe(1);
    const row = view.getForEntity(1).flatMap(set => set.name === 'Pset_Test' ? set.properties : []).find(p => p.name === 'Width');
    expect([row?.value, row?.type, row?.dataType]).toEqual([0.2, PropertyValueType.Real, 'IFCLENGTHMEASURE']);
  });

  it('restores the dataType an undone update replaced, not the dataType of the update (#12585)', () => {
    const view = new MutablePropertyView(null, 'm');
    const dataType = () => view.getPropertyMutation(1, 'Pset_Test', 'Status')?.dataType;
    view.setProperty(1, 'Pset_Test', 'Status', 'EXISTING', PropertyValueType.String, undefined, true, 'IfcText');
    view.setProperty(1, 'Pset_Test', 'Status', 'NEW', PropertyValueType.String, undefined, false, 'IfcLabel');
    expect(undoPendingMutations(view, 1)).toBe(1);
    expect([view.getPropertyValue(1, 'Pset_Test', 'Status'), dataType()]).toEqual(['EXISTING', 'IfcText']);
    view.setProperty(1, 'Pset_Test', 'Status', 'PLAIN', PropertyValueType.String, undefined, true);
    view.setProperty(1, 'Pset_Test', 'Status', 'NEW', PropertyValueType.String, undefined, false, 'IfcLabel');
    expect(undoPendingMutations(view, 1)).toBe(1);
    expect([view.getPropertyValue(1, 'Pset_Test', 'Status'), dataType()]).toEqual(['PLAIN', undefined]);
  });

  it('restores the unit the delete recorded', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(1, 'Pset_Test', 'Width', 200, PropertyValueType.Real, 'mm', true, 'IFCLENGTHMEASURE');
    view.deleteProperty(1, 'Pset_Test', 'Width');
    expect(undoPendingMutations(view, 1)).toBe(1);
    const row = view.getForEntity(1).find(set => set.name === 'Pset_Test')?.properties.find(p => p.name === 'Width');
    expect([row?.value, row?.unit]).toEqual([200, 'mm']);
  });
});

describe('undoPendingMutations of an unrecorded entity delete (#14532)', () => {
  it('refuses for an added entity, whose record it cannot restore, and keeps earlier work', () => {
    const view = new MutablePropertyView(null, 'm');
    const slab = view.createEntity('IfcSlab', ['slab']).expressId;
    const wall = view.createEntity('IfcWall', ['wall']).expressId;
    view.deleteEntity(wall);
    const before = view.getMutations();
    expect(() => undoPendingMutations(view, 1)).toThrow(/record was not restored/);
    expect(view.getMutations()).toEqual(before);
    expect(view.getNewEntity(slab)).not.toBeNull();
  });

  it('still restores a deleted source entity', () => {
    const view = new MutablePropertyView(null, 'm');
    view.deleteEntity(500);
    expect(undoPendingMutations(view, 1)).toBe(1);
    expect(view.isDeleted(500)).toBe(false);
  });
});

describe('MCP mutation_undo of a file attribute whose value is literal "$" (#14996 R2-3)', () => {
  it('restores literal "$" in view and STEP export instead of clearing to STEP unset', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-mcp-undo-dollar-'));
    try {
      const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('dollar.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'P',$,$,$,$,$,$);
#2=IFCBUILDING('0Bldg00000000000000001',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDINGSTOREY('0Stry00000000000000001',$,'S',$,$,$,$,$,.ELEMENT.,0.);
#4=IFCRELAGGREGATES('0RelA00000000000000001',$,$,$,#1,(#2));
#5=IFCRELAGGREGATES('0RelA00000000000000002',$,$,$,#2,(#3));
#6=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelC00000000000000001',$,$,$,(#10),#3);
#10=IFCWALL('0Wall00000000000000001',$,'Wall A','$',$,$,$,'T1',.STANDARD.);
ENDSEC;
END-ISO-10303-21;`;
      const path = join(dir, 'm.ifc');
      await writeFile(path, ifc, 'utf-8');
      const ctx: ToolContext = {
        registry: new InMemoryModelRegistry(),
        scope: fullScope(),
        progress: NOOP_PROGRESS,
        log: SILENT_LOGGER,
        signal: new AbortController().signal,
        config: { ...DEFAULT_CONFIG, allowedPaths: [dir] },
      };
      const loaded = await loadIfcModel(path, { modelId: 'm' });
      ctx.registry.add(loaded);

      const setAttr = mutationTools.find((t) => t.name === 'entity_set_attribute')!;
      const undoTool = mutationTools.find((t) => t.name === 'mutation_undo')!;

      const setRes = await setAttr.handler({ model_id: 'm', express_id: 10, attribute: 'Description', value: 'Text' }, ctx);
      expect(setRes.isError).toBeUndefined();
      const undoRes = await undoTool.handler({ model_id: 'm', n: 1 }, ctx);
      expect(undoRes.isError).toBeUndefined();

      const view = loaded.backend.getMutationView()!;
      expect(view.getAttributeMutationsForEntity(10)).toEqual([]);
      const step = new TextDecoder().decode(new StepExporter(loaded.store, view).export({ schema: 'IFC4', applyMutations: true }).content);
      expect(step).toMatch(/#10=IFCWALL\('0Wall00000000000000001',\$,'Wall A','\$'/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
