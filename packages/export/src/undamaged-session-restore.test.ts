/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Undamaged sessions with real-parser property/unit/set/record edits must never be refused on snapshot restore or undo/redo (#14989).
 * Trust boundary: validation refuses only intra-session self-contradictions, never differences from the file alone.
 */
import { describe, expect, it, vi } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import {
  MutablePropertyView,
  replayPropertyMutation,
  restoreOverlay,
  snapshotOverlay,
  type Mutation,
} from '@ifc-lite/mutations';
import { extractPropertiesOnDemand, IfcParser } from '@ifc-lite/parser';

type PositionalValue = Parameters<MutablePropertyView['setPositionalAttribute']>[2];

const guid = (i: number) => String(i).padStart(22, '0');
/** Wall #2 with set "P" (#13): Gap (#12, unit #30) and Tmp (#15, project unit). #18 is another Gap, in no set. */
const FILE = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'P',$,$,$,$,$,$);
#2=IFCWALL('${guid(2)}',$,'w',$,$,$,$,$,$);
#30=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCPROPERTYSINGLEVALUE('Gap',$,IFCLENGTHMEASURE(20.),#30);
#15=IFCPROPERTYSINGLEVALUE('Tmp',$,IFCLENGTHMEASURE(7.),$);
#18=IFCPROPERTYSINGLEVALUE('Gap',$,IFCLENGTHMEASURE(4.),#31);
#13=IFCPROPERTYSET('${guid(3)}',$,'P',$,(#12,#15));
#14=IFCRELDEFINESBYPROPERTIES('${guid(4)}',$,$,$,(#2),#13);
ENDSEC;
END-ISO-10303-21;
`;

const WALL = 2;
const HASH = { sourceContentHash: 'a'.repeat(64) };
const Real = PropertyValueType.Real;

async function parseFixture() {
  const bytes = new TextEncoder().encode(FILE);
  const store = await new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
  const open = () => {
    const view = new MutablePropertyView(null, 'm');
    view.setExpressIdWatermark(40);
    view.setOnDemandExtractor((id, edits = view, owner = id) => extractPropertiesOnDemand(store, id, edits, owner));
    return view;
  };
  return { open };
}

const shown = (view: MutablePropertyView) => JSON.stringify(
  view.getForEntity(WALL).map(set => [
    set.name,
    set.properties.map(p => [p.name, p.value, p.unit, p.unitSiScale, p.unitSiOffset, p.dataType]),
  ]),
);

/** Undo or redo one record, mirroring viewer `mutation-history-apply.ts`. */
function replay(view: MutablePropertyView, r: Mutation, direction: 'undo' | 'redo'): void {
  const undo = direction === 'undo';
  const value = undo ? r.oldValue : r.newValue;
  const none = value === null || value === undefined;
  view.replayRecord(r, direction, () => {
    if (r.setOverlay) {
      view.restoreSetOverlay(r.setOverlay[undo ? 'before' : 'after']);
    } else if (r.type === 'UPDATE_POSITIONAL_ATTRIBUTE') {
      const index = Number((r.attributeName ?? '').slice(1));
      if (undo && none && !r.oldValueCleared) view.removePositionalMutation(r.entityId, index);
      else view.setPositionalAttribute(r.entityId, index, (value ?? null) as PositionalValue, true);
    } else if (r.type === 'UPDATE_ATTRIBUTE') {
      if (none) view.removeAttributeMutation(r.entityId, r.attributeName ?? '');
      else view.setAttribute(r.entityId, r.attributeName ?? '', String(value), undefined, true);
    } else if (r.type === 'DELETE_ENTITY') {
      if (undo) view.restoreFromTombstone(r.entityId);
      else view.deleteEntity(r.entityId);
    } else if (r.type === 'UPDATE_ENTITY_TYPE') {
      if (undo && (none || value === '')) view.removeTypeMutation(r.entityId);
      else view.setEntityType(r.entityId, String(undo ? value : r.entityType ?? value), undo ? undefined : r.predefinedType ?? undefined, undefined, true);
    } else if (/PROPERTY/.test(r.type)) {
      replayPropertyMutation(view, r, direction, true);
    } else {
      throw new Error(`No replay handler for ${r.type}`);
    }
  });
}

describe('undamaged sessions with unit, set, and record edits restore without refusal (#14989)', () => {
  it('restores fixed real-parser unit-attribute, unit-deletion undo, and set-listing swap sessions', async () => {
    const { open } = await parseFixture();

    // Case 1a: named Prefix edit on unit #30 before and after rename.
    const v1a = open();
    v1a.setAttribute(30, 'Prefix', 'CENTI');
    v1a.renameProperty([WALL], { psetName: 'P', propName: 'Gap' }, { psetName: 'P', propName: 'Width' });
    v1a.setAttribute(30, 'Prefix', 'MILLI');
    const r1a = open();
    restoreOverlay(r1a, snapshotOverlay(v1a, HASH), HASH);
    expect(shown(r1a)).toBe(shown(v1a));

    // Case 1b: delete unit #30, rename Gap -> Width, then LIFO undo both.
    const v1b = open();
    v1b.deleteEntity(30);
    const del30 = v1b.getMutations().at(-1)!;
    const beforeRename = v1b.getMutationCount();
    v1b.renameProperty([WALL], { psetName: 'P', propName: 'Gap' }, { psetName: 'P', propName: 'Width' });
    const renameRecords = v1b.getMutations(beforeRename);
    for (const r of [...renameRecords].reverse()) replay(v1b, r, 'undo');
    replay(v1b, del30, 'undo');
    const r1b = open();
    restoreOverlay(r1b, snapshotOverlay(v1b, HASH), HASH);
    expect(shown(r1b)).toBe(shown(v1b));

    // Case 2a: swap set #13 listed property #18 before rename, then back to #12 after rename, then edit unit to 'mm' and clear with null.
    const v2a = open();
    v2a.setPositionalAttribute(13, 4, ['#18']);
    v2a.renameProperty([WALL], { psetName: 'P', propName: 'Gap' }, { psetName: 'P', propName: 'Width' });
    v2a.setPositionalAttribute(13, 4, ['#12']);
    const r2a = open();
    restoreOverlay(r2a, snapshotOverlay(v2a, HASH), HASH);
    expect(shown(r2a)).toBe(shown(v2a));

    v2a.setProperty(WALL, 'P', 'Width', 5, Real, 'mm');
    const cleared = v2a.setProperty(WALL, 'P', 'Width', 6, Real, null);
    const r2aCleared = open();
    restoreOverlay(r2aCleared, snapshotOverlay(v2a, HASH), HASH);
    expect(shown(r2aCleared)).toBe(shown(v2a));
    replay(r2aCleared, cleared, 'undo');
    replay(r2aCleared, cleared, 'redo');
    expect(shown(r2aCleared)).toBe(shown(v2a));
    expect(() => v2a.exportMutations()).not.toThrow();
  });

  it('never refuses or alters display across fixed-seed randomized real-parser sessions', async () => {
    const { open } = await parseFixture();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let seed = 1;
    const below = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const pick = <T,>(items: readonly T[]): T => items[below(items.length)];
    const sets = ['P', 'Q'] as const;
    const names = ['Gap', 'Width', 'Tmp'] as const;
    const units: ReadonlyArray<string | null | undefined> = [undefined, undefined, null, 'mm', 'METRE', ''];
    const createUnits: ReadonlyArray<string | undefined> = [undefined, undefined, 'mm', 'METRE', ''];
    const edits: Array<() => (v: MutablePropertyView) => void> = [
      () => { const id = pick([30, 31]), p = pick(['.CENTI.', '.DECI.', '.MILLI.', null]); return v => v.setPositionalAttribute(id, 2, p); },
      () => { const id = pick([30, 31]), p = pick(['CENTI', 'DECI', 'MILLI']); return v => v.setAttribute(id, 'Prefix', p); },
      () => { const id = pick([12, 15]), u = pick(['#30', '#31', null]); return v => v.setPositionalAttribute(id, 3, u); },
      () => { const list = pick([['#12', '#15'], ['#18', '#15'], ['#18'], ['#12'], ['#15', '#12']]); return v => v.setPositionalAttribute(13, 4, list); },
      () => { const id = pick([12, 13, 14, 15, 30, 31]); return v => { v.deleteEntity(id); }; },
      () => { const n = pick(['Gap', 'Other']); return v => v.setPositionalAttribute(12, 0, n); },
      () => { const n = pick(['Gap', 'Other']); return v => v.setAttribute(12, 'Name', n); },
      () => { const n = pick(['P', 'Zed']); return v => v.setAttribute(13, 'Name', n); },
      () => { const n = pick(['a', 'b']); return v => v.setAttribute(WALL, 'Name', n); },
      () => { const t = pick(['IfcWallStandardCase', 'IfcSlab', 'IfcWall']); return v => v.setEntityType(WALL, t); },
      ...[0, 1, 2, 3].map(() => (): ((v: MutablePropertyView) => void) => {
        const fromSet = pick(sets), fromName = pick(names), toSet = pick(sets), toName = pick(names);
        return v => v.renameProperty([WALL], { psetName: fromSet, propName: fromName }, { psetName: toSet, propName: toName });
      }),
      () => { const s = pick(sets); return v => v.renameProperty([WALL], { psetName: s }, { psetName: s === 'P' ? 'Q' : 'P' }); },
      () => { const s = pick(sets), n = pick(names), u = pick(units); return v => { v.setProperty(WALL, s, n, 5, Real, u); }; },
      () => {
        const s = pick(sets), u = pick(createUnits), w = pick(createUnits);
        return v => { v.createPropertySet(WALL, s, [{ name: 'Gap', value: 3, type: Real, unit: u }, { name: 'Tmp', value: 4, type: Real, unit: w, dataType: 'IFCLENGTHMEASURE' }]); };
      },
      () => { const s = pick(sets), n = pick(names); return v => { v.deleteProperty(WALL, s, n); }; },
      () => { const s = pick(sets); return v => { v.deletePropertySet(WALL, s); }; },
    ];

    try {
      for (let i = 0; i < 600; i++) {
        let view = open();
        const done: Mutation[][] = [];
        let undone: Mutation[][] = [];
        for (let left = 4 + below(7); left > 0; left--) {
          const kind = below(10);
          if (kind < 3) {
            const isUndo = kind < 2;
            const from = isUndo ? done : undone;
            const records = from.pop();
            if (!records) continue;
            for (const r of isUndo ? [...records].reverse() : records) replay(view, r, isUndo ? 'undo' : 'redo');
            (isUndo ? undone : done).push(records);
          } else if (kind === 3) {
            const next = open();
            restoreOverlay(next, snapshotOverlay(view, HASH), HASH);
            view = next;
          } else {
            const edit = pick(edits)();
            const before = view.getMutationCount();
            try {
              edit(view);
            } catch (err) {
              // Expected domain guards (e.g. ambiguous or missing rename source); validation TypeErrors must never occur.
              if (err instanceof TypeError) throw err;
              continue;
            }
            const records = view.getMutations(before);
            if (!records.length) continue;
            done.push([...records]);
            undone = [];
          }
          const back = open();
          restoreOverlay(back, snapshotOverlay(view, HASH), HASH);
          expect(shown(back)).toBe(shown(view));
        }
      }
    } finally {
      warnSpy.mockRestore();
    }
  });
});
