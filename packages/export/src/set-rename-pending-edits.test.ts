/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15089: renaming a property or quantity set through its own `Name` attribute
 * carries pending edits of all owning elements (occurrences and types), supports
 * multi-hop and round-trip renames, refuses conflicting local renames while
 * keeping non-local replay non-refusable, and preserves a sibling taking the
 * old name of a `renameProperty`-moved set.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  EntityExtractor,
  IfcParser,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
  extractTypeEntityOwnQuantities,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const guid = (id: number): string => `2${'C'.repeat(18)}${String(id).padStart(3, '0')}`;
const WALL1 = 1;
const WALL2 = 2;
const WALL_TYPE = 3;
const P1 = 11;
const P2 = 12;
const P3 = 31;
const Q1 = 15;
const Q2 = 17;
const TQ1 = 19;

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('set-rename-pending-edits.ifc','2026-12-29T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('${guid(WALL1)}',$,'Wall 1',$,$,$,$,$,$);
#2=IFCWALL('${guid(WALL2)}',$,'Wall 2',$,$,$,$,$,$);
#3=IFCWALLTYPE('${guid(WALL_TYPE)}',$,'WallType',$,$,(#11,#19),$,$,$,.STANDARD.);
#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#101=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),#8);
#102=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('fromP'),$);
#11=IFCPROPERTYSET('${guid(P1)}',$,'P',$,(#101,#102));
#103=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('fromR'),$);
#104=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('fromR'),$);
#12=IFCPROPERTYSET('${guid(P2)}',$,'R',$,(#103,#104));
#105=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('fromP2'),$);
#31=IFCPROPERTYSET('${guid(P3)}',$,'P2',$,(#105));
#21=IFCRELDEFINESBYPROPERTIES('${guid(21)}',$,$,$,(#1,#2),#11);
#22=IFCRELDEFINESBYPROPERTIES('${guid(22)}',$,$,$,(#1),#12);
#25=IFCRELDEFINESBYPROPERTIES('${guid(25)}',$,$,$,(#1),#31);
#111=IFCQUANTITYLENGTH('L',$,$,5.,$);
#112=IFCQUANTITYLENGTH('KeepQ',$,$,3.,$);
#15=IFCELEMENTQUANTITY('${guid(Q1)}',$,'Q',$,'m1',(#111,#112));
#113=IFCQUANTITYLENGTH('W',$,$,7.,$);
#114=IFCQUANTITYLENGTH('SharedQ',$,$,2.,$);
#17=IFCELEMENTQUANTITY('${guid(Q2)}',$,'RQ',$,'m2',(#113,#114));
#115=IFCQUANTITYLENGTH('TL',$,$,4.,$);
#19=IFCELEMENTQUANTITY('${guid(TQ1)}',$,'TQ',$,'m3',(#115));
#23=IFCRELDEFINESBYPROPERTIES('${guid(23)}',$,$,$,(#1,#2),#15);
#24=IFCRELDEFINESBYPROPERTIES('${guid(24)}',$,$,$,(#1),#17);
ENDSEC;
END-ISO-10303-21;
`;

async function open(text: string, typeAwareQuantities = true) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(
    new TextEncoder().encode(text).buffer,
    { disableWorkerScan: true },
  );
  const view = new MutablePropertyView(null, 'm');
  view.setAttributeSource(store);
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  view.setQuantityExtractor((id, live = view) => {
    if (typeAwareQuantities && id === WALL_TYPE) {
      return extractTypeEntityOwnQuantities(store, id, live).map(set => {
        const mapped = {
          ...set,
          quantities: set.quantities.map(q => ({ name: q.name, type: q.type, value: q.value, unit: q.explicitUnit })),
        };
        const setId = (set as { expressId?: number }).expressId;
        return setId !== undefined ? Object.defineProperty(mapped, 'expressId', { value: setId }) : mapped;
      });
    }
    return extractQuantitiesOnDemand(store, id, live);
  });
  return { store, view };
}
type Session = Awaited<ReturnType<typeof open>>;

const save = ({ store, view }: Session): string =>
  new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);

const psets = ({ view }: Session, id = WALL1): string[] =>
  view.getForEntity(id)
    .map(set => `${set.name}{${set.properties.map(p => `${p.name}=${String(p.value)}`).sort().join()}}`)
    .sort();

const qsets = ({ view }: Session, id = WALL1): string[] =>
  view.getQuantitiesForEntity(id)
    .map(set => `${set.name}{${set.quantities.map(q => `${q.name}=${q.value}`).sort().join()}}`)
    .sort();

function renameRecord(view: MutablePropertyView, id: number, name: string, via: 'Name' | 'position') {
  if (via === 'Name') view.setAttribute(id, 'Name', name);
  else view.setPositionalAttribute(id, 2, name);
}

function undoRename(view: MutablePropertyView, id: number, via: 'Name' | 'position') {
  if (via === 'Name') view.removeAttributeMutation(id, 'Name');
  else view.removePositionalMutation(id, 2);
}

describe('#15089 renaming a set keeps pending edits', () => {
  describe.each(['Name', 'position'] as const)('renamed via %s', via => {
    it('carries property and quantity edits across rename and undo in session and saved file', async () => {
      const s = await open(MODEL);
      s.view.setProperty(WALL1, 'P', 'N', 'z', PropertyValueType.Label);
      s.view.setQuantity(WALL1, 'Q', 'L', 7, QuantityType.Length);

      renameRecord(s.view, P1, 'RenamedP', via);
      renameRecord(s.view, Q1, 'RenamedQ', via);

      expect(psets(s)).toContain('RenamedP{N=z,Shared=fromP}');
      expect(qsets(s)).toContain('RenamedQ{KeepQ=3,L=7}');

      const reopened = await open(save(s));
      expect(psets(reopened)).toContain('RenamedP{N=z,Shared=fromP}');
      expect(qsets(reopened)).toContain('RenamedQ{KeepQ=3,L=7}');

      undoRename(s.view, P1, via);
      undoRename(s.view, Q1, via);
      expect(psets(s)).toContain('P{N=z,Shared=fromP}');
      expect(qsets(s)).toContain('Q{KeepQ=3,L=7}');

      const undoneFile = await open(save(s));
      expect(psets(undoneFile)).toContain('P{N=z,Shared=fromP}');
      expect(qsets(undoneFile)).toContain('Q{KeepQ=3,L=7}');
    });

    it('preserves edits while clearing and restoring both set names', async () => {
      const s = await open(MODEL);
      s.view.setProperty(WALL1, 'P', 'N', 'retained', PropertyValueType.Label);
      s.view.setQuantity(WALL1, 'Q', 'L', 9, QuantityType.Length);
      for (const [id, original] of [[P1, 'P'], [Q1, 'Q']] as const) {
        renameRecord(s.view, id, 'Temporary', via);
        renameRecord(s.view, id, '', via);
        const member = id === P1 ? 'N' : 'L';
        expect(s.view.getMutationsForCurrentSets(WALL1).find(row => row.propName === member)?.psetName).toBe('');
        expect(s.view.getMutations().find(row => row.propName === member)?.psetName).toBe(original);
        renameRecord(s.view, id, original, via);
      }
      for (const session of [s, await open(save(s))]) {
        expect(psets(session)).toContain('P{N=retained,Shared=fromP}');
        expect(qsets(session)).toContain('Q{KeepQ=3,L=9}');
      }
    });

    it('projects both historical addresses after an intervening value edit without rewriting replay', async () => {
      const s = await open(MODEL);
      for (const [i, prefix] of ['', 'Mid'].entries()) {
        s.view.setProperty(WALL1, prefix + 'P', 'N', String(i), PropertyValueType.Label);
        s.view.setQuantity(WALL1, prefix + 'Q', 'L', i + 9, QuantityType.Length);
        const next = i === 0 ? 'Mid' : 'Final';
        renameRecord(s.view, P1, next + 'P', via);
        renameRecord(s.view, Q1, next + 'Q', via);
      }
      const addresses = (rows: ReturnType<MutablePropertyView['getMutations']>) =>
        rows.filter(r => r.propName === 'N' || r.propName === 'L').map(r => r.psetName);
      expect(addresses(s.view.getMutationsForCurrentSets(WALL1))).toEqual(['FinalP', 'FinalQ', 'FinalP', 'FinalQ']);
      expect(addresses(s.view.getMutations())).toEqual(['P', 'Q', 'MidP', 'MidQ']);
      const file = await open(save(s));
      expect(psets(file)).toContain('FinalP{N=1,Shared=fromP}');
      expect(qsets(file)).toContain('FinalQ{KeepQ=3,L=10}');
    });

    it('handles multi-hop (rename -> edit -> rename again) and round-trip rename back', async () => {
      const s = await open(MODEL);
      renameRecord(s.view, P1, 'Hop1P', via);
      s.view.setProperty(WALL1, 'Hop1P', 'N', 'hopped', PropertyValueType.Label);
      renameRecord(s.view, P1, 'Hop2P', via);

      renameRecord(s.view, Q1, 'Hop1Q', via);
      s.view.setQuantity(WALL1, 'Hop1Q', 'L', 9, QuantityType.Length);
      renameRecord(s.view, Q1, 'Hop2Q', via);

      expect(psets(s)).toContain('Hop2P{N=hopped,Shared=fromP}');
      expect(qsets(s)).toContain('Hop2Q{KeepQ=3,L=9}');

      const hop2File = await open(save(s));
      expect(psets(hop2File)).toContain('Hop2P{N=hopped,Shared=fromP}');
      expect(qsets(hop2File)).toContain('Hop2Q{KeepQ=3,L=9}');

      // Rename back to original file names.
      renameRecord(s.view, P1, 'P', via);
      renameRecord(s.view, Q1, 'Q', via);
      expect(psets(s)).toContain('P{N=hopped,Shared=fromP}');
      expect(qsets(s)).toContain('Q{KeepQ=3,L=9}');

      const backFile = await open(save(s));
      expect(psets(backFile)).toContain('P{N=hopped,Shared=fromP}');
      expect(qsets(backFile)).toContain('Q{KeepQ=3,L=9}');
    });
  });

  it('condition 1 & 2: refuses conflicting local renames, allows non-conflicting namesakes, and never refuses journal import', async () => {
    const s = await open(MODEL);
    // Editing N (only in P, not in R) and renaming P -> R is allowed.
    s.view.setProperty(WALL1, 'P', 'N', 'safe', PropertyValueType.Label);
    s.view.setAttribute(P1, 'Name', 'R');
    expect(psets(s)).toContain('R{N=safe,Shared=fromP}');
    expect(psets(s)).toContain('R{B=fromR,Shared=fromR}');

    // Editing Shared (exists in both P and R) refuses local rename P -> R.
    const conflict = await open(MODEL);
    conflict.view.setProperty(WALL1, 'P', 'Shared', 'edited', PropertyValueType.Label);
    expect(() => conflict.view.setAttribute(P1, 'Name', 'R')).toThrow(/already has "Shared"/);
    expect(psets(conflict)).toContain('P{N=a,Shared=edited}');

    // Deleting Shared in P also refuses local rename P -> R.
    const delConflict = await open(MODEL);
    delConflict.view.deleteProperty(WALL1, 'P', 'Shared');
    expect(() => delConflict.view.setAttribute(P1, 'Name', 'R')).toThrow(/already has "Shared"/);

    // Journal import (non-refusable) applies rename, leaves conflicting edit under old name, and warns.
    const imported = await open(MODEL);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const log = JSON.stringify({
        mutations: [
          { id: 'm1', type: 'UPDATE_PROPERTY', timestamp: 1, modelId: 'm', entityId: WALL1, psetName: 'P', propName: 'Shared', newValue: 'edited', valueType: PropertyValueType.Label },
          { id: 'm2', type: 'UPDATE_ATTRIBUTE', timestamp: 2, modelId: 'm', entityId: P1, attributeName: 'Name', newValue: 'R', oldValue: 'P' },
        ],
      });
      expect(() => imported.view.importMutations(log)).not.toThrow();
      expect(imported.view.getAttributeMutationsForEntity(P1)).toContainEqual({ name: 'Name', value: 'R' });
      expect(imported.view.getPropertyMutation(WALL1, 'P', 'Shared')?.value).toBe('edited');
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('condition 3 & type-owned sets: shared sets across occurrences and types move together and undo in one step', async () => {
    for (const typeAware of [true, false]) {
      const s = await open(MODEL, typeAware);
      s.view.setProperty(WALL1, 'P', 'N', 'w1', PropertyValueType.Label);
      s.view.setProperty(WALL2, 'P', 'N', 'w2', PropertyValueType.Label);
      s.view.setProperty(WALL_TYPE, 'P', 'N', 'wt', PropertyValueType.Label);
      s.view.setQuantity(WALL1, 'Q', 'L', 11, QuantityType.Length);
      s.view.setQuantity(WALL2, 'Q', 'L', 12, QuantityType.Length);
      s.view.setQuantity(WALL_TYPE, 'TQ', 'TL', 44, QuantityType.Length);

      s.view.setAttribute(P1, 'Name', 'SharedP');
      s.view.setAttribute(Q1, 'Name', 'SharedQ');
      s.view.setAttribute(TQ1, 'Name', 'RenamedTQ');

      expect(psets(s, WALL1)).toContain('SharedP{N=w1,Shared=fromP}');
      expect(psets(s, WALL2)).toContain('SharedP{N=w2,Shared=fromP}');
      expect(psets(s, WALL_TYPE)).toContain('SharedP{N=wt,Shared=fromP}');

      const exported = save(s);
      const reopened = await open(exported, true);
      expect(psets(reopened, WALL1)).toContain('SharedP{N=w1,Shared=fromP}');
      expect(psets(reopened, WALL2)).toContain('SharedP{N=w2,Shared=fromP}');
      expect(psets(reopened, WALL_TYPE)).toContain('SharedP{N=wt,Shared=fromP}');
      expect(qsets(reopened, WALL1)).toContain('SharedQ{KeepQ=3,L=11}');
      expect(qsets(reopened, WALL2)).toContain('SharedQ{KeepQ=3,L=12}');
      expect(qsets(reopened, WALL_TYPE)).toEqual(['RenamedTQ{TL=44}']);

      if (typeAware) {
        s.view.removeAttributeMutation(P1, 'Name');
        s.view.removeAttributeMutation(TQ1, 'Name');
        expect(psets(s, WALL1)).toContain('P{N=w1,Shared=fromP}');
        expect(psets(s, WALL2)).toContain('P{N=w2,Shared=fromP}');
        expect(psets(s, WALL_TYPE)).toContain('P{N=wt,Shared=fromP}');
        expect(qsets(s, WALL_TYPE)).toContain('TQ{TL=44}');
      }
    }
  });

  it('keeps a removed native member hidden when the visible namesake is edited', async () => {
    const s = await open(MODEL.replace("'Keep',$,IFCLABEL('fromP2')", "'N',$,IFCLABEL('fromP2')"));
    // Give the second set the same name only after the unambiguous member move.
    s.view.renameProperty([WALL1], { psetName: 'P', propName: 'N' }, { psetName: 'P', propName: 'Moved' });
    s.view.setAttribute(P3, 'Name', 'P');
    s.view.setProperty(WALL1, 'P', 'N', 'second', PropertyValueType.Label);
    s.view.setAttribute(P1, 'Name', 'First');
    expect(psets(s)).toContain('P{N=second}');
    expect(psets(s)).toContain('First{Moved=a,Shared=fromP}');
  });

  it('keeps the type-owned member deleted when the synthetic set still has another member', async () => {
    const { store } = await open(MODEL);
    const view = new MutablePropertyView(null, 'm');
    view.setAttributeSource(store);
    view.setQuantity(WALL_TYPE, 'TQ', 'TL', 11, QuantityType.Length);
    view.setQuantity(WALL_TYPE, 'TQ', 'Extra', 7, QuantityType.Length);
    view.deleteQuantity(WALL_TYPE, 'TQ', 'TL');
    view.setAttribute(TQ1, 'Name', 'After');
    const reopened = await open(save({ store, view }));
    expect(qsets(reopened, WALL_TYPE)).toEqual(['After{Extra=7}']);
  });

  for (const unit of [null, 'mm']) {
    it(`carries a type-owned unit change to ${unit ?? 'no explicit unit'} through rename`, async () => {
      // Named units require a project (#14048). Keep metres as the project
      // unit so the writer must preserve an explicit millimetre override.
      const model = MODEL.replace("'TL',$,$,4.", "'TL',$,#8,4.").replace('DATA;', `DATA;
#4=IFCPROJECT('${guid(4)}',$,'Project',$,$,$,$,$,#5);
#5=IFCUNITASSIGNMENT((#8));
#9=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`);
      const s = await open(model, false);
      const [before] = extractTypeEntityOwnQuantities(s.store, WALL_TYPE, s.view);
      expect(before.quantities[0].explicitUnit).toBe('m');
      s.view.setQuantity(WALL_TYPE, 'TQ', 'TL', 13, QuantityType.Length, unit);
      s.view.setAttribute(TQ1, 'Name', 'After');
      const reopened = await open(save(s));
      expect(qsets(reopened, WALL_TYPE)).toEqual(['After{TL=13}']);
      const [source] = extractTypeEntityOwnQuantities(reopened.store, WALL_TYPE, reopened.view);
      expect(source.quantities[0].explicitUnit).toBe(unit ?? undefined);
      expect(source.quantities[0].explicitUnitSiScale).toBe(unit === 'mm' ? 0.001 : undefined);
    });
  }

  it('carries only unclaimed synthetic members and retains the conflicting old value', async () => {
    const s = await open(MODEL, false);
    s.view.setQuantity(WALL_TYPE, 'TQ', 'TL', 44, QuantityType.Length);
    s.view.setQuantity(WALL_TYPE, 'TQ', 'Extra', 7, QuantityType.Length);
    s.view.setAttribute(TQ1, 'Name', 'RenamedTQ');
    s.view.setQuantity(WALL_TYPE, 'RenamedTQ', 'TL', 55, QuantityType.Length);

    const reopened = await open(save(s));
    expect(qsets(reopened, WALL_TYPE)).toEqual(['RenamedTQ{Extra=7,TL=55}', 'TQ{TL=44}']);
    expect(qsets(s, WALL_TYPE)).toContain('TQ{Extra=7,TL=44}');
  });

  it('checks a retained file-only quantity on every rename, including a return to its own name', async () => {
    const s = await open(MODEL.replace("'SharedQ',$,$,2.", "'L',$,$,2."));
    s.view.setQuantityExtractor(id => extractQuantitiesOnDemand(s.store, id));
    s.view.setQuantity(WALL1, 'Q', 'L', 9, QuantityType.Length);
    s.view.setAttribute(Q1, 'Name', 'Mid');
    expect(s.view.getQuantityMutation(WALL1, 'Q', 'L')?.value).toBe(9);
    expect(() => s.view.setAttribute(Q1, 'Name', 'RQ')).toThrow(/already has "L"/);
    expect(s.view.getAttributeMutationsForEntity(Q1)).toContainEqual({ name: 'Name', value: 'Mid' });
    s.view.setAttribute(Q1, 'Name', 'Q');
    expect(qsets(s)).toContain('Q{KeepQ=3,L=9}');
  });

  it('refuses a return to the retained address when a live sibling has claimed its member', async () => {
    const s = await open(MODEL.replace("'SharedQ',$,$,2.", "'L',$,$,2."));
    s.view.setQuantityExtractor(id => extractQuantitiesOnDemand(s.store, id));
    s.view.setQuantity(WALL1, 'RQ', 'L', 9, QuantityType.Length);
    s.view.setAttribute(Q2, 'Name', 'Mid');
    s.view.setAttribute(Q1, 'Name', 'RQ');
    expect(() => s.view.setAttribute(Q2, 'Name', 'RQ')).toThrow(/"Mid" to "RQ".*already has "L"/);
    expect(s.view.getAttributeMutationsForEntity(Q2)).toContainEqual({ name: 'Name', value: 'Mid' });
    expect(s.view.getQuantityMutation(WALL1, 'RQ', 'L')?.value).toBe(9);
  });

  it('drops the temporary set when a file-only quantity is first edited under its new name (#15089)', async () => {
    const s = await open(MODEL);
    s.view.setQuantityExtractor(id => extractQuantitiesOnDemand(s.store, id));
    s.view.setAttribute(Q1, 'Name', 'Mid');
    s.view.setQuantity(WALL1, 'Mid', 'L', 9, QuantityType.Length);
    s.view.setAttribute(Q1, 'Name', 'Q');

    const expected = ['Q{KeepQ=3,L=9}', 'RQ{SharedQ=2,W=7}'];
    expect(qsets(s)).toEqual(expected);
    expect(qsets(await open(save(s)))).toEqual(expected);
  });

  it.each(['Final', 'Q'])('keeps the file-only sibling edit before and after renaming After to %s', async finalName => {
    const s = await open(MODEL);
    s.view.setQuantityExtractor(id => extractQuantitiesOnDemand(s.store, id));
    s.view.setQuantity(WALL1, 'Q', 'L', 9, QuantityType.Length);
    s.view.setAttribute(Q1, 'Name', 'Mid');
    s.view.setAttribute(Q2, 'Name', 'Q');
    s.view.setQuantity(WALL1, 'Q', 'W', 11, QuantityType.Length);
    const reused = ['Mid{KeepQ=3,L=9}', 'Q{SharedQ=2,W=11}'];
    const checkReusedName = async () => {
      // The file reader still uses Q and RQ. Verify which record exposes
      // each edit before the writer replaces those names with Mid and Q.
      const sets = s.view.getQuantitiesForEntity(WALL1);
      const values = (id: number) => sets.find(set => set.globalId === guid(id))?.quantities
        .map(q => [q.name, q.value]);
      expect(values(Q1)).toEqual([['L', 9], ['KeepQ', 3]]);
      expect(values(Q2)).toEqual([['W', 11], ['SharedQ', 2]]);
      expect(qsets(await open(save(s)))).toEqual(reused);
    };
    await checkReusedName();
    s.view.setAttribute(Q2, 'Name', 'After');

    expect(s.view.getQuantityMutation(WALL1, 'Q', 'L')?.value).toBe(9);
    expect(s.view.getQuantityMutation(WALL1, 'Q', 'W')).toBeUndefined();
    expect(s.view.getQuantityMutation(WALL1, 'After', 'W')?.value).toBe(11);
    expect(s.view.getQuantityMutation(WALL1, 'After', 'L')).toBeUndefined();
    const expected = ['After{SharedQ=2,W=11}', 'Mid{KeepQ=3,L=9}'];
    expect(qsets(await open(save(s)))).toEqual(expected);

    // The temporary set that exposes the edit to the file reader cannot linger.
    s.view.setPositionalAttribute(Q2, 2, finalName);
    if (finalName === 'Q') await checkReusedName();
    else expect(qsets(await open(save(s)))).toEqual(['Final{SharedQ=2,W=11}', 'Mid{KeepQ=3,L=9}']);
  });

  it.each([false, true])('keeps redirected W on its own RQ record (direct sibling edit: %s)', async direct => {
    // Both file records own W. The first one still answers to RQ after
    // the second takes Q, so the two edits must not share a lookup key.
    const model = MODEL.replace('#113=', `#116=IFCQUANTITYLENGTH('W',$,$,6.,$);
#16=IFCELEMENTQUANTITY('${guid(16)}',$,'RQ',$,'other',(#116));
#113=`).replace('#24=', `#20=IFCRELDEFINESBYPROPERTIES('${guid(20)}',$,$,$,(#1),#16);
#24=`);
    const s = await open(model);
    s.view.setQuantityExtractor(id => extractQuantitiesOnDemand(s.store, id));
    const fileSets = () => s.view.getQuantitiesForEntity(WALL1);
    expect(fileSets().filter(set => set.name === 'RQ').map(set => set.globalId)).toEqual([guid(16), guid(Q2)]);
    s.view.setQuantity(WALL1, 'Q', 'L', 9, QuantityType.Length);
    s.view.setAttribute(Q1, 'Name', 'Mid');
    s.view.setAttribute(Q2, 'Name', 'Q');
    if (direct) s.view.setQuantity(WALL1, 'RQ', 'W', 13, QuantityType.Length);
    s.view.setQuantity(WALL1, 'Q', 'W', 11, QuantityType.Length);

    const other = direct ? 13 : 6;
    const checkOwners = async () => {
      const sets = fileSets();
      const members = (id: number) => sets.find(set => set.globalId === guid(id))?.quantities
        .map(q => [q.name, q.value]);
      expect(members(Q1)).toEqual([['L', 9], ['KeepQ', 3]]);
      expect(members(16)).toEqual([['W', other]]);
      expect(members(Q2)).toEqual([['W', 11], ['SharedQ', 2]]);
      const file = await open(save(s));
      expect(qsets(file)).toEqual(['Mid{KeepQ=3,L=9}', 'Q{SharedQ=2,W=11}', `RQ{W=${other}}`]);
      const reopened = file.view.getQuantitiesForEntity(WALL1);
      expect(reopened.find(set => set.name === 'RQ')?.globalId).toBe(guid(16));
      expect(reopened.find(set => set.name === 'Q')?.globalId).toBe(guid(Q2));
    };
    await checkOwners();
    s.view.setAttribute(Q2, 'Name', 'After');
    expect(qsets(await open(save(s)))).toEqual(['After{SharedQ=2,W=11}', 'Mid{KeepQ=3,L=9}', `RQ{W=${other}}`]);
    s.view.setPositionalAttribute(Q2, 2, 'Q');
    await checkOwners();
  });

  const twoTypeSets = MODEL.replace('(#11,#19)', '(#11,#19,#17)');

  it('routes an edit to its native member among type-owned namesakes and new members to the first set', async () => {
    const s = await open(twoTypeSets.replace("'RQ'", "'TQ'"), false);
    s.view.setQuantity(WALL_TYPE, 'TQ', 'W', 44, QuantityType.Length);
    s.view.setQuantity(WALL_TYPE, 'TQ', 'Extra', 8, QuantityType.Length);
    s.view.setAttribute(TQ1, 'Name', 'First');
    s.view.setAttribute(Q2, 'Name', 'Second');
    const reopened = await open(save(s));
    expect(qsets(reopened, WALL_TYPE)).toEqual(['First{Extra=8,TL=4}', 'Second{SharedQ=2,W=44}']);
  });

  it('keeps the latest edit across aliases without leaving duplicate synthetic sets', async () => {
    const s = await open(MODEL, false);
    s.view.setQuantity(WALL_TYPE, 'TQ', 'TL', 10, QuantityType.Length);
    s.view.setPositionalAttribute(TQ1, 2, 'Mid');
    s.view.setQuantity(WALL_TYPE, 'Mid', 'TL', 20, QuantityType.Length);
    s.view.setAttribute(TQ1, 'Name', 'After');
    expect(qsets(await open(save(s)), WALL_TYPE)).toEqual(['After{TL=20}']);
  });

  it.each([
    ['W', 'TQ{TL=2,W=11}'],
    ['TL', 'TQ{TL=11,W=7}'],
  ])('keeps both type owners when the sibling reuses the name and edits %s', async (member, sibling) => {
    const s = await open(twoTypeSets.replace("'SharedQ',$,$,2.", "'TL',$,$,2."), false);
    s.view.setQuantity(WALL_TYPE, 'TQ', 'TL', 44, QuantityType.Length);
    s.view.setQuantity(WALL_TYPE, 'TQ', 'Extra', 8, QuantityType.Length);
    s.view.setAttribute(TQ1, 'Name', 'After');
    s.view.setAttribute(Q2, 'Name', 'TQ');
    s.view.setQuantity(WALL_TYPE, 'TQ', member, 11, QuantityType.Length);
    const reopened = await open(save(s));
    expect(qsets(reopened, WALL_TYPE)).toEqual(['After{Extra=8,TL=44}', sibling]);
  });

  it('preserves the moved property unit and keeps the reused name attached to the sibling', async () => {
    const s = await open(MODEL);
    s.view.deletePropertySet(WALL1, 'R');
    s.view.renameProperty([WALL1], { psetName: 'P' }, { psetName: 'RenamedByMove' });
    s.view.setAttribute(P3, 'Name', 'P');

    const reopened = await open(save(s));
    const sets = extractPropertiesOnDemand(reopened.store, WALL1);
    const moved = sets.find(set => set.name === 'RenamedByMove');
    // The source remains shared with the other wall and type. Its copy
    // needs a distinct identity and must retain N's own unit reference.
    expect(moved?.globalId).toBeTruthy();
    expect(moved?.globalId).not.toBe(guid(P1));
    expect(extractPropertiesOnDemand(reopened.store, WALL2).find(set => set.name === 'P')?.globalId).toBe(guid(P1));
    expect(sets.find(set => set.name === 'P')?.globalId).toBe(guid(P3));
    const n = moved?.properties.find(p => p.name === 'N');
    expect(n?.unit).toBe('m');
    const id = (n as { expressId?: number } | undefined)?.expressId;
    expect(id).toBeDefined();
    const atom = new EntityExtractor(reopened.store.source).extractEntity(reopened.store.entityIndex.byId.get(id!)!);
    expect(atom?.attributes[3]).toBe(8);
    expect(psets(reopened, WALL1)).toContain('RenamedByMove{N=a,Shared=fromP}');
    expect(psets(reopened, WALL1)).toContain('P{Keep=fromP2}');
  });
});
