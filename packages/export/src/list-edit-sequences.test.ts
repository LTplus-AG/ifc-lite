// SPDX-License-Identifier: MPL-2.0
// #15337. Rust replays the same prefixes, including undone rows.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { MutablePropertyView, StoreEditor, restoreOverlay, snapshotOverlay, type Mutation } from '@ifc-lite/mutations';
import type { IfcAttributeValue } from '@ifc-lite/parser';
import { effectiveCreatedRecord, effectiveSourceRecord } from './effective-source-record.js';

interface Sequence {
  name: string; index: number; original: string[]; token: string;
  edits: Record<string, [string[] | string | null, string | null]>;
  prefixes: string[]; endings: string[];
}
const cases: Sequence[] = JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/list_edit_sequences.json', import.meta.url), 'utf8'));
const options = { sourceContentHash: '1'.repeat(64), schema: 'IFC4' };

// Exercise the same journal operations as the viewer's writeUndo and redo.
function replay(view: MutablePropertyView, row: Mutation, undo: boolean) {
  const { entityId: id, attributeName: name, displacedAttribute: prior } = row;
  view.replayRecord(row, undo ? 'undo' : 'redo', () => {
    if (undo && prior) {
      if ('name' in prior) view.setAttribute(id, prior.name, prior.value, undefined, true);
      else view.setPositionalAttribute(id, prior.index, prior.value, true);
    } else {
      const value = undo ? row.oldValue : row.newValue;
      if (row.type === 'UPDATE_ATTRIBUTE') {
        if (value == null) view.removeAttributeMutation(id, name!);
        else view.setAttribute(id, name!, String(value), undefined, true);
      } else {
        const index = Number(name!.slice(1));
        if (undo && value == null && !row.oldValueCleared) view.removePositionalMutation(id, index);
        else view.setPositionalAttribute(id, index, value ?? null, true);
      }
    }
  });
}

it.each(cases)('saves the last writable $name through Undo, Redo and snapshot restore (#15337)', test => {
  const { name, index, original, token, edits } = test;
  const line = (id: number, value: string) => {
    const args = Array<string>(8).fill('$');
    args[index] = value;
    return `#${id}=IFCPERSON(${args.join(',')});`;
  };
  const fresh = () => {
    const view = new MutablePropertyView(null, 'm');
    new StoreEditor({ schemaVersion: 'IFC4', entityIndex: { byId: new Map([[50,
      { expressId: 50, type: 'IfcPerson', byteOffset: 0, byteLength: line(50, token).length, lineNumber: 1 }]]) } }, view);
    return view;
  };
  const failures: string[] = [];
  for (const prefix of test.prefixes) for (const end of test.endings) for (const source of [true, false]) {
    let view = fresh();
    const args = Array<IfcAttributeValue>(8).fill(null);
    args[index] = original;
    const id = source ? 50 : view.createEntity('IfcPerson', args).expressId;
    const order = prefix + end;
    const rows: Mutation[] = [];
    const check = (count: number, phase: string) => {
      const active = order.slice(0, count);
      const wanted = Array.from(active, op => edits[op][1]).reverse().find(v => v !== null) ?? token;
      const refused = count > 0 && edits[active[count - 1]][1] === null;
      const inspect = (where: string) => {
        const result = source ? effectiveSourceRecord(view, id, line(id, token), 'IfcPerson', 'IFC4')
          : effectiveCreatedRecord(view, id, 'IFC4')!;
        if (result.text !== line(id, wanted) || result.notWritten.length !== Number(refused)) {
          failures.push(`${order} ${phase} ${count} ${where}: expected ${line(id, wanted)}, got ${result.text} ${result.notWritten}`);
        }
      };
      inspect('live');
      const copy = fresh();
      const history = { undo: rows.slice(0, count).map(r => r.id), redo: rows.slice(count).reverse().map(r => r.id), groups: [], parked: [] };
      const opened = restoreOverlay(copy, snapshotOverlay(view, { ...options, history }), options);
      if (!opened.history) throw new Error(opened.historyDroppedReason ?? 'Undo history missing');
      view = copy;
      inspect('restored');
      if (source) {
        const activeLog = view.exportMutations();
        if (activeLog.includes('earlierLists')) throw new Error('Undo state in the wire log');
        const replayed = fresh();
        replayed.importMutations(activeLog);
        const result = effectiveSourceRecord(replayed, id, line(id, token), 'IfcPerson', 'IFC4');
        if (result.text !== line(id, wanted) || result.notWritten.length !== Number(refused)) {
          failures.push(`${order} ${phase} ${count} log: expected ${line(id, wanted)}, got ${result.text}`);
        }
      }
    };
    for (const op of order) {
      const input = edits[op][0];
      rows.push(typeof input === 'string' && op !== 'S' ? view.setAttribute(id, name, input) : view.setPositionalAttribute(id, index, input));
      check(rows.length, 'edit');
    }
    for (let i = rows.length - 1; i >= 0; --i) { replay(view, rows[i], true); check(i, 'undo'); }
    for (let i = 0; i < rows.length; ++i) { replay(view, rows[i], false); check(i + 1, 'redo'); }
  }
  expect(failures.slice(0, 5), `${failures.length} failed saves`).toEqual([]);
}, 30_000);
