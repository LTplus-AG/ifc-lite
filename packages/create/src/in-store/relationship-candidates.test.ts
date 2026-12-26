// SPDX-License-Identifier: MPL-2.0
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { effectiveReferencers, sourceReferencers } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { AnchorEntityReader } from './resolve-anchor.js';
import { orderedWallJoinCandidates } from './wall-join-order.js';
import { parse } from './wall-join-mesh.oracle.js';

const FILL = 'IFCRELFILLSELEMENT', VOID = 'IFCRELVOIDSELEMENT', PATH = 'IFCRELCONNECTSPATHELEMENTS';

// Independent full-scan oracle for #15259. The first matching relation wins,
// so compare arrays, including source order and authored insertion order.
function compare(store: IfcDataStore, view: MutablePropertyView | null, type: string, targets: number[]) {
  const reader = new AnchorEntityReader(store, view);
  const all = view ? effectiveReferencers(store, view) : sourceReferencers(store);
  const referenced = new Set(targets.flatMap(id => all(id)));
  const expected = [...reader.ids(type)].filter(id => referenced.has(id));
  const actual = [...orderedWallJoinCandidates(store, view, new Set(targets), reader, type)];
  expect(actual).toEqual(expected);
  return actual;
}

for (const [schema, path] of [
  ['IFC2X3', 'ara3d/duplex.ifc'],
  ['IFC4', 'ara3d/AC20-FZK-Haus.ifc'],
  ['IFC4X3', 'issues/832_opening_representations.ifc'],
]) {
  const url = new URL('../../../../tests/models/' + path, import.meta.url);
  const absent = !existsSync(url);
  it.skipIf(absent)(`#15259 ${schema} relationship order on ${path}${absent ? ' (run pnpm fixtures)' : ''}`, async () => {
    const store = await parse(await readFile(url, 'utf8'));
    expect(store.schemaVersion).toBe(schema);
    const reader = new AnchorEntityReader(store, null);
    const view = new MutablePropertyView(null, 'm');
    let checked = 0;
    for (const type of [FILL, VOID, PATH]) {
      const ids = [...reader.ids(type)];
      const targets = new Set<number>();
      for (const id of ids) {
        const start = type === PATH ? 5 : 4;
        for (const value of reader.entity(id)!.attributes.slice(start, start + 2)) {
          const target = Number(String(value).replace(/^#/, ''));
          if (Number.isInteger(target) && target > 0) targets.add(target);
        }
      }
      const reversed = [...targets].reverse();
      for (const overlay of [null, view]) {
        expect(compare(store, overlay, type, reversed)).toEqual(ids);
        for (const target of reversed) compare(store, overlay, type, [target]);
      }
      checked += ids.length;
    }
    expect(checked).toBeGreaterThan(0);
  });
}

const step = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0proj00000000000000001',$,'Project',$,$,$,$,$,$);
#2=IFCOPENINGELEMENT('open',$,$,$,$,$,$,$,.OPENING.);
#3=IFCDOOR('door',$,$,$,$,$,$,$,$,$,$,$,$);
#4=IFCDOOR('other',$,$,$,$,$,$,$,$,$,$,$,$);
#30=ifcRelFillsElement('first',$,'text #4',$,#2,#3);
#10=IFCRELFILLSELEMENT('second',$,$,$,#2,#4);
#20=ifcrelfillselement('third',$,$,$,#2,#3);
#40=IFCRELVOIDSELEMENT('void',$,$,$,#2,#3);
#50=IFCRELCONNECTSELEMENTS('base',$,$,$,$,#3,#4);
#51=IFCRELCONNECTSPATHELEMENTS('sub',$,$,$,$,#3,#4,(),(),.ATSTART.,.ATEND.);
ENDSEC;
END-ISO-10303-21;`;

it('#15259 source-only mixed-case fills, exact classes, duplicates of a target, edits and undo', async () => {
  const store = await parse(step);
  Reflect.deleteProperty(store, 'relationships');
  const view = new MutablePropertyView(null, 'm');
  const check = () => compare(store, view, FILL, [3, 3]);
  const initial = check();
  expect(initial).toHaveLength(2);
  expect(initial).toContain(20);
  expect(initial).toContain(30);
  expect(compare(store, null, FILL, [4])).toEqual([10]);
  expect(compare(store, null, 'IFCRELCONNECTSELEMENTS', [3])).toEqual([50]);
  expect(compare(store, null, PATH, [3])).toEqual([51]);
  expect(compare(store, null, VOID, [])).toEqual([]);
  const added = recordCompoundMutation(view, draft => {
    draft.setPositionalAttribute(10, 5, '#3');
    draft.deleteEntity(20);
    const editor = new StoreEditor(store, draft);
    return [1, 2].map(n => editor.addEntity('IfcRelFillsElement', ['f' + n, null, null, null, '#2', '#3']).expressId);
  });
  const edited = check();
  expect(edited.slice(-2)).toEqual(added);
  expect(edited).toContain(10);
  expect(edited).not.toContain(20);
  recordCompoundMutation(view, draft => {
    draft.setEntityType(30, 'IfcRelVoidsElement');
    draft.setEntityType(50, 'IfcRelConnectsPathElements');
  });
  expect(check()).toEqual([10, ...added]);
  // Retyping a base connection into a path connection preserves both
  // endpoint slots by name. It now follows the original path class.
  expect(compare(store, view, PATH, [3])).toEqual([51, 50]);
  const undo = () => undoRecordedMutationOperations(view, 1, () => { throw new Error('Expected a compound edit'); });
  undo();
  expect(check()).toEqual(edited);
  expect(compare(store, view, PATH, [3])).toEqual([51]);
  undo();
  expect(check()).toEqual(initial);
});

it('#15259 an earlier duplicate still contributes its refs, even across classes', async () => {
  const store = await parse(step.replace('#30=ifcRelFillsElement', `#30=IFCRELVOIDSELEMENT('earlier',$,$,$,#2,#4);
#30=ifcRelFillsElement`));
  const complete = sourceReferencers(store);
  expect(complete(4)).toContain(30);
  for (const view of [null, new MutablePropertyView(null, 'm')]) {
    expect(compare(store, view, FILL, [4])).toContain(30);
  }
});
