/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15089: editing a property or quantity in a set and renaming the set
 * afterwards through its own `Name` attribute (named or positional `@2`) keeps
 * the edited value in the session, the saved STEP file, and a replayed journal,
 * across single/multi renames, rename-back, shared owners, type objects,
 * view merges, and undo/redo.
 */

import { describe, expect, it } from 'vitest';
import {
  IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, type IfcDataStore,
} from '@ifc-lite/parser';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, prepareMutationViewMerge, type Mutation } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
type Extractor = 'live' | 'file' | 'none';
const guid = (id: number): string => `1${'A'.repeat(18)}${String(id).padStart(3, '0')}`;

/**
 * Wall #1 has `P` #11 {N='a', Keep='kept'}, `P2` #31 {N='b', M='m'},
 * `Q` #15 {L=5, W=3}, `Q2` #34 {L=8, X=9}.
 * Wall #40 shares `P` #11 and `Q` #15.
 * WallType #50 owns `P` #51 {N='a'} and `Q` #53 {L=5}.
 */
const model = (schema: Schema): string => {
  const tag = schema === 'IFC2X3' ? '' : ',$';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-24T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCWALL('${guid(1)}',$,'W1',$,$,$,$,$${tag});
#6=IFCPROJECT('${guid(6)}',$,'Proj',$,$,$,$,$,$);
#9=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('kept'),$);
#10=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
#11=IFCPROPERTYSET('${guid(11)}',$,'P','P desc',(#10,#9));
#12=IFCRELDEFINESBYPROPERTIES('${guid(12)}',$,$,$,(#1),#11);
#13=IFCQUANTITYLENGTH('W',$,$,3.${tag});
#14=IFCQUANTITYLENGTH('L',$,$,5.${tag});
#15=IFCELEMENTQUANTITY('${guid(15)}',$,'Q','Q desc','BaseQuantities',(#14,#13));
#16=IFCRELDEFINESBYPROPERTIES('${guid(16)}',$,$,$,(#1),#15);
#28=IFCPROPERTYSINGLEVALUE('M',$,IFCLABEL('m'),$);
#30=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('b'),$);
#31=IFCPROPERTYSET('${guid(31)}',$,'P2',$,(#30,#28));
#32=IFCRELDEFINESBYPROPERTIES('${guid(32)}',$,$,$,(#1),#31);
#33=IFCQUANTITYLENGTH('X',$,$,9.${tag});
#36=IFCQUANTITYLENGTH('L',$,$,8.${tag});
#34=IFCELEMENTQUANTITY('${guid(34)}',$,'Q2',$,$,(#36,#33));
#35=IFCRELDEFINESBYPROPERTIES('${guid(35)}',$,$,$,(#1),#34);
#40=IFCWALL('${guid(40)}',$,'W2',$,$,$,$,$${tag});
#41=IFCRELDEFINESBYPROPERTIES('${guid(41)}',$,$,$,(#40),#11);
#42=IFCRELDEFINESBYPROPERTIES('${guid(42)}',$,$,$,(#40),#15);
#50=IFCWALLTYPE('${guid(50)}',$,'T',$,$,(#51,#53),$,$,$,.STANDARD.);
#51=IFCPROPERTYSET('${guid(51)}',$,'P',$,(#10));
#53=IFCELEMENTQUANTITY('${guid(53)}',$,'Q',$,$,(#14));
ENDSEC;
END-ISO-10303-21;
`;
};

async function open(text: string, extractor: Extractor = 'live', modelId = 'm') {
  const store: IfcDataStore = await new IfcParser().parseColumnar(
    new TextEncoder().encode(text).buffer as ArrayBuffer,
    { disableWorkerScan: true },
  );
  const view = new MutablePropertyView(null, modelId);
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  if (extractor !== 'none') {
    view.setQuantityExtractor((id, live) => {
      const reader = extractor === 'live' ? live : undefined;
      return id === 50 ? extractTypeEntityOwnQuantities(store, id, reader) : extractQuantitiesOnDemand(store, id, reader);
    });
  }
  return { store, view };
}
type Session = Awaited<ReturnType<typeof open>>;

const save = ({ store, view }: Session, schema: Schema): string =>
  new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content);

const kinds = {
  property: {
    old: 'P', other: 'P2', record: 11, typeRecord: 51,
    read: ({ view }: Session, id = 1) =>
      view.getForEntity(id).map(s => `${s.name}{${s.properties.map(p => `${p.name}=${String(p.value)}`).sort().join()}}`).sort(),
    edit: ({ view }: Session, set: string, id = 1, val = 'z') =>
      view.setProperty(id, set, 'N', val, PropertyValueType.Label),
    del: ({ view }: Session, set: string, id = 1) => view.deleteProperty(id, set, 'N'),
    otherSet: 'P2{M=m,N=b}',
    origMembers: '{Keep=kept,N=a}',
    editedMembers: '{Keep=kept,N=z}',
    editedWall2: '{Keep=kept,N=w}',
    deletedMembers: '{Keep=kept}',
    typeEdited: '{N=z}',
  },
  quantity: {
    old: 'Q', other: 'Q2', record: 15, typeRecord: 53,
    read: ({ view }: Session, id = 1) =>
      view.getQuantitiesForEntity(id).map(s => `${s.name}{${s.quantities.map(q => `${q.name}=${q.value}`).sort().join()}}`).sort(),
    edit: ({ view }: Session, set: string, id = 1, val = 7) =>
      view.setQuantity(id, set, 'L', Number(val), QuantityType.Length),
    del: ({ view }: Session, set: string, id = 1) => view.deleteQuantity(id, set, 'L'),
    otherSet: 'Q2{L=8,X=9}',
    origMembers: '{L=5,W=3}',
    editedMembers: '{L=7,W=3}',
    editedWall2: '{L=9,W=3}',
    deletedMembers: '{W=3}',
    typeEdited: '{L=7}',
  },
} as const;

describe.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('#15089 edit before set rename in %s', schema => {
  describe.each(['property', 'quantity'] as const)('%s set', kind => {
    const k = kinds[kind];

    /** Session, saved file, replayed journal, and saved replayed file all agree. */
    const expectAll = async (s: Session, expected: string[], id = 1) => {
      const sorted = [...expected].sort();
      expect(k.read(s, id), 'session').toEqual(sorted);
      expect(k.read(await open(save(s, schema)), id), 'saved file').toEqual(sorted);
      const replayed = await open(model(schema));
      replayed.view.importMutations(s.view.exportMutations());
      expect(k.read(replayed, id), 'replayed session').toEqual(sorted);
      expect(k.read(await open(save(replayed, schema)), id), 'replayed file').toEqual(sorted);
    };

    const renames = [
      ['by Name', (s: Session, id: number, name: string) => s.view.setAttribute(id, 'Name', name)],
      ['by @2', (s: Session, id: number, name: string) => s.view.setPositionalAttribute(id, 2, name)],
    ] as const;

    it.each(renames)('edit then rename %s keeps the edited value in session, file, and replay', async (_, rename) => {
      const s = await open(model(schema));
      k.edit(s, k.old);
      rename(s, k.record, 'R');
      await expectAll(s, [`R${k.editedMembers}`, k.otherSet]);
    });

    it('rename -> edit -> rename again -> rename back to old name (condition 5)', async () => {
      const s = await open(model(schema));
      s.view.setAttribute(k.record, 'Name', 'R1');
      k.edit(s, 'R1');
      s.view.setAttribute(k.record, 'Name', 'R2');
      await expectAll(s, [`R2${k.editedMembers}`, k.otherSet]);

      s.view.setAttribute(k.record, 'Name', k.old);
      await expectAll(s, [`${k.old}${k.editedMembers}`, k.otherSet]);
    });

    it('undo and redo of rename and edit agree across session, file, and replay', async () => {
      const s = await open(model(schema));
      const editRow = k.edit(s, k.old);
      const renameRow = s.view.setAttribute(k.record, 'Name', 'R');
      const step = (row: Mutation, side: 'undo' | 'redo') => s.view.replayRecord(row, side, () => {
        if (row === renameRow) {
          if (side === 'undo') s.view.removeAttributeMutation(k.record, 'Name');
          else s.view.setAttribute(k.record, 'Name', 'R', undefined, true);
        } else if (kind === 'property') {
          if (side === 'undo') s.view.setProperty(1, k.old, 'N', 'a', PropertyValueType.Label, undefined, true);
          else s.view.setProperty(1, k.old, 'N', 'z', PropertyValueType.Label, undefined, true);
        } else {
          if (side === 'undo') s.view.setQuantity(1, k.old, 'L', 5, QuantityType.Length, undefined, true);
          else s.view.setQuantity(1, k.old, 'L', 7, QuantityType.Length, undefined, true);
        }
      });

      await expectAll(s, [`R${k.editedMembers}`, k.otherSet]);
      step(renameRow, 'undo');
      await expectAll(s, [`${k.old}${k.editedMembers}`, k.otherSet]);
      step(editRow, 'undo');
      await expectAll(s, [`${k.old}${k.origMembers}`, k.otherSet]);
      step(editRow, 'redo');
      await expectAll(s, [`${k.old}${k.editedMembers}`, k.otherSet]);
      step(renameRow, 'redo');
      await expectAll(s, [`R${k.editedMembers}`, k.otherSet]);
    });

    it('shared set on walls #1 and #40 and type-owned set on #50 move together and undo together (condition 3)', async () => {
      const s = await open(model(schema));
      k.edit(s, k.old, 1);
      if (kind === 'property') s.view.setProperty(40, 'P', 'N', 'w', PropertyValueType.Label);
      else s.view.setQuantity(40, 'Q', 'L', 9, QuantityType.Length);
      k.edit(s, k.old, 50);

      const renameWallSet = s.view.setAttribute(k.record, 'Name', 'R');
      const renameTypeSet = s.view.setAttribute(k.typeRecord, 'Name', 'RT');
      await expectAll(s, [`R${k.editedMembers}`, k.otherSet], 1);
      await expectAll(s, [`R${k.editedWall2}`], 40);
      await expectAll(s, [`RT${k.typeEdited}`], 50);

      s.view.replayRecord(renameWallSet, 'undo', () => s.view.removeAttributeMutation(k.record, 'Name'));
      s.view.replayRecord(renameTypeSet, 'undo', () => s.view.removeAttributeMutation(k.typeRecord, 'Name'));
      await expectAll(s, [`${k.old}${k.editedMembers}`, k.otherSet], 1);
      await expectAll(s, [`${k.old}${k.editedWall2}`], 40);
      await expectAll(s, [`${k.old}${k.typeEdited}`], 50);
    });

    it('preserves edits across prepareMutationViewMerge in both directions, session and saved file, with undo/redo', async () => {
      const text = model(schema);
      for (const order of ['edit-preferred', 'rename-preferred'] as const) {
        const editSession = await open(text, 'live', 'edit');
        const renameSession = await open(text, 'live', 'rename');
        k.edit(editSession, k.old);
        renameSession.view.setAttribute(k.record, 'Name', 'R');
        const [preferred, other] = order === 'edit-preferred'
          ? [editSession, renameSession]
          : [renameSession, editSession];
        prepareMutationViewMerge(preferred.view, [other.view]).commit();

        expect(k.read(preferred), `${order} session`).toEqual([`R${k.editedMembers}`, k.otherSet].sort());
        expect(k.read(await open(save(preferred, schema))), `${order} file`).toEqual([`R${k.editedMembers}`, k.otherSet].sort());

        preferred.view.removeAttributeMutation(k.record, 'Name');
        expect(k.read(await open(save(preferred, schema))), `${order} undo file`).toEqual([`${k.old}${k.editedMembers}`, k.otherSet].sort());
        preferred.view.setAttribute(k.record, 'Name', 'R', undefined, true);
        expect(k.read(await open(save(preferred, schema))), `${order} redo file`).toEqual([`R${k.editedMembers}`, k.otherSet].sort());
      }
    });

    it('member deletion before rename stays deleted, and conflict with P2/Q2 (same member) is refused', async () => {
      const s = await open(model(schema));
      k.del(s, k.old);
      // P2 / Q2 already has member N / L -> must refuse renaming #11/#15 onto P2/Q2
      expect(() => s.view.setAttribute(k.record, 'Name', k.other)).toThrow(new RegExp(k.other));
      // Renaming onto unused name R succeeds and keeps member deleted
      s.view.setAttribute(k.record, 'Name', 'R');
      await expectAll(s, [`R${k.deletedMembers}`, k.otherSet]);
    });
  });

  it.each(['file', 'none'] as const)('file-only / unbacked quantity extractor (%s) preserves edited quantity across rename in saved file', async extractor => {
    const s = await open(model(schema), extractor);
    s.view.setQuantity(1, 'Q', 'L', 7, QuantityType.Length);
    s.view.setAttribute(15, 'Name', 'R');
    const reopened = await open(save(s, schema));
    expect(kinds.quantity.read(reopened)).toEqual(['Q2{L=8,X=9}', 'R{L=7,W=3}']);
  });

  it('keeps renameProperty unit/source linkage valid when the source set is renamed afterwards', async () => {
    const unitModel = model(schema).replace(
      /^#10=.*$/m,
      "#10=IFCPROPERTYSINGLEVALUE('N',$,IFCLENGTHMEASURE(5.),#60);\n#60=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
    );
    const s = await open(unitModel);
    s.view.renameProperty([1], { psetName: 'P', propName: 'N' }, { psetName: 'Target', propName: 'N' });
    s.view.setAttribute(11, 'Name', 'P_Renamed');
    const step = save(s, schema);
    expect(step).toContain("IFCPROPERTYSET");
    expect(step).toContain("'Target'");
    expect(step).toContain("'P_Renamed'");
    expect(step).toContain("IFCPROPERTYSINGLEVALUE('N',$,IFCLENGTHMEASURE(5.),#60)");
    const reopened = await open(step);
    expect(kinds.property.read(reopened)).toContain('Target{N=5}');
    expect(kinds.property.read(reopened)).toContain('P_Renamed{Keep=kept}');
  });
});
