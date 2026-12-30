/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A property set of a deleted name, attached after the deletion (#15377): the
 * edit view shows it, an edit of the name reaches it, and the saved file, read
 * again, says the same. The Rust writer runs the saved side of these cases from
 * `rust/export/tests/fixtures/reattached_property_sets.json`.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView, replayPropertyMutation, type Mutation } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#30=IFCWALL('0wall00000000000000001',$,'Wall',$,$,$,$,$,$);
#31=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('old'),$);
#32=IFCPROPERTYSET('0psets3000000000000003',$,'P',$,(#31));
#33=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('new'),$);
#34=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('o'),$);
#35=IFCPROPERTYSET('0psets4000000000000004',$,'P',$,(#33,#34));
#36=IFCRELDEFINESBYPROPERTIES('0relprops0000000000002',$,$,$,(#30),#32);
#37=IFCWALLTYPE('0walltype0000000000002',$,'Other type',$,$,(#32),$,$,$,.SOLIDWALL.);
ENDSEC;
END-ISO-10303-21;`;

const WALL = 30, TYPE = 37;
const OLD = [{ P: { Reference: 'old' } }], NEW = [{ P: { Reference: 'new', Other: 'o' } }];

type Shown = Record<string, Record<string, unknown>>[];
type Store = Awaited<ReturnType<typeof parse>>;

const parse = (text: string) => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });

/** Without `reads`, a view as a host has it before it installs a reader. */
function viewOf(store: Store, reads = true): MutablePropertyView {
  const view = new MutablePropertyView(null, 'model');
  view.setAttributeSource(store);
  view.setExpressIdWatermark(Math.max(...store.entityIndex.byId.keys()));
  if (reads) readFrom(view, store);
  return view;
}

function readFrom(view: MutablePropertyView, store: Store): void {
  view.setOnDemandExtractor((id, current = view, owner = id) => extractPropertiesOnDemand(store, id, current, owner));
}

const shown = (view: MutablePropertyView, owner: number): Shown => view.getForEntity(owner)
  .map(set => ({ [set.name]: Object.fromEntries(set.properties.map(property => [property.name, property.value])) }));

/** The sets of `owner` in the saved file, from a new reading of it. */
async function saved(store: Store, view: MutablePropertyView, owner: number): Promise<Shown> {
  const text = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', timeStamp: '2020-01-01T00:00:00' }).content);
  return shown(viewOf(await parse(text)), owner);
}

/** Undo or redo one record as the viewer does (`mutation-history-apply.ts`). */
function replay(view: MutablePropertyView, record: Mutation, direction: 'undo' | 'redo'): void {
  view.replayRecord(record, direction, () => {
    if (record.setOverlay) view.restoreSetOverlay(direction === 'undo' ? record.setOverlay.before : record.setOverlay.after);
    else if (record.type !== 'UPDATE_POSITIONAL_ATTRIBUTE') replayPropertyMutation(view, record, direction, true);
    else if (direction === 'undo') view.removePositionalMutation(record.entityId, 5);
    else view.setPositionalAttribute(record.entityId, 5, ['#35'], true);
  });
}

function attach(view: MutablePropertyView, owner: number): void {
  if (owner === TYPE) view.setPositionalAttribute(TYPE, 5, ['#35']);
  else view.createEntity('IfcRelDefinesByProperties', ['0relprops0000000000009', null, null, null, [`#${owner}`], '#35']);
}

async function open(owner: number) {
  const store = await parse(SOURCE), view = viewOf(store);
  expect(shown(view, owner)).toEqual(OLD);
  view.deletePropertySet(owner, 'P');
  expect(shown(view, owner)).toEqual([]);
  attach(view, owner);
  return { store, view };
}

describe.each([['an element', WALL], ['a type', TYPE]])('a property set attached to %s after a deletion of its name (#15377)', (_, owner) => {
  it('shows as its record says, and is saved so', async () => {
    const { store, view } = await open(owner);
    expect(shown(view, owner)).toEqual(NEW);
    expect(view.getPropertyValue(owner, 'P', 'Reference')).toBe('new');
    expect(view.getPropertyMutationsForSet(owner, 'P')).toEqual([]);
    expect(await saved(store, view, owner)).toEqual(NEW);
  });

  it('loses one property, with a record that undo and redo follow', async () => {
    const { store, view } = await open(owner);
    const left = [{ P: { Other: 'o' } }];
    const record = view.deleteProperty(owner, 'P', 'Reference');
    expect(record).toMatchObject({ type: 'DELETE_PROPERTY', entityId: owner, psetName: 'P', propName: 'Reference', oldValue: 'new' });
    expect(view.getMutations().at(-1)).toMatchObject({ type: 'DELETE_PROPERTY', propName: 'Reference' });
    expect(shown(view, owner)).toEqual(left);
    expect(await saved(store, view, owner)).toEqual(left);

    replay(view, record!, 'undo');
    expect(shown(view, owner)).toEqual(NEW);
    expect(await saved(store, view, owner)).toEqual(NEW);

    replay(view, record!, 'redo');
    expect(shown(view, owner)).toEqual(left);
    expect(await saved(store, view, owner)).toEqual(left);
  });

  it('takes an edited value and a new property', async () => {
    const { store, view } = await open(owner);
    const edited = view.setProperty(owner, 'P', 'Reference', 'newer');
    expect(edited).toMatchObject({ type: 'UPDATE_PROPERTY', oldValue: 'new' });
    const added = view.setProperty(owner, 'P', 'Added', 'a');
    expect(added.type).toBe('CREATE_PROPERTY');
    const both = [{ P: { Reference: 'newer', Other: 'o', Added: 'a' } }];
    expect(shown(view, owner)).toEqual(both);
    expect(await saved(store, view, owner)).toEqual(both);

    replay(view, added, 'undo');
    replay(view, edited, 'undo');
    expect(shown(view, owner)).toEqual(NEW);
    expect(await saved(store, view, owner)).toEqual(NEW);
  });

  it('is gone after another deletion of the name', async () => {
    const { store, view } = await open(owner);
    view.deleteProperty(owner, 'P', 'Reference');
    const deletion = view.deletePropertySet(owner, 'P');
    expect(shown(view, owner)).toEqual([]);
    expect(await saved(store, view, owner)).toEqual([]);

    replay(view, deletion, 'undo');
    expect(shown(view, owner)).toEqual([{ P: { Other: 'o' } }]);
    expect(await saved(store, view, owner)).toEqual([{ P: { Other: 'o' } }]);
  });

  it.each([
    ['direct deletion', (view: MutablePropertyView, id: number) => { view.deleteProperty(id, 'P', 'Reference'); }],
    ['update then deletion', (view: MutablePropertyView, id: number) => {
      view.setProperty(id, 'P', 'Reference', 'tmp');
      view.deleteProperty(id, 'P', 'Reference');
    }],
  ])('comes back from the journal (%s), also where the view gets its reader later', async (_what, edit) => {
    const { store, view } = await open(owner);
    edit(view, owner);
    const journal = view.exportMutations(), created = view.getNewEntities();
    for (const reads of [true, false]) {
      const other = viewOf(store, reads);
      for (const entity of created) other.restoreNewEntity(entity);
      other.importMutations(journal);
      if (!reads) expect(await saved(store, other, owner)).toEqual([{ P: { Other: 'o' } }]);
      if (!reads) readFrom(other, store);
      expect(shown(other, owner)).toEqual([{ P: { Other: 'o' } }]);
      expect(await saved(store, other, owner)).toEqual([{ P: { Other: 'o' } }]);
    }
  });

  it('comes back as it was when a later deletion of the name is undone after an import', async () => {
    const { store, view } = await open(owner);
    view.deleteProperty(owner, 'P', 'Reference');
    view.deletePropertySet(owner, 'P');
    const other = viewOf(store);
    for (const entity of view.getNewEntities()) other.restoreNewEntity(entity);
    other.importMutations(view.exportMutations());
    expect(shown(other, owner)).toEqual([]);
    replay(other, other.getMutations().at(-1)!, 'undo');
    expect(shown(other, owner)).toEqual([{ P: { Other: 'o' } }]);
    expect(await saved(store, other, owner)).toEqual([{ P: { Other: 'o' } }]);
  });

  it('reports the edit against the value of the attached set', async () => {
    const { view } = await open(owner);
    view.setProperty(owner, 'P', 'Reference', 'newer');
    expect(view.getEffectiveChanges(owner).filter(change => change.kind === 'property' && change.setName === 'P' && change.name === 'Reference'))
      .toEqual([expect.objectContaining({ previousValue: 'new', newValue: 'newer' })]);
  });

  it('undoes and redoes the deletion, attachment and member edit one by one', async () => {
    const { store, view } = await open(owner);
    view.deleteProperty(owner, 'P', 'Reference');
    const records = view.getMutations(), states = [OLD, [], NEW, [{ P: { Other: 'o' } }]];
    expect(records.map(record => record.type)).toEqual([
      'DELETE_PROPERTY_SET', owner === WALL ? 'CREATE_ENTITY' : 'UPDATE_POSITIONAL_ATTRIBUTE', 'DELETE_PROPERTY',
    ]);
    // The viewer stashes the created relationship on undo and restores that same entity on redo.
    const relation = owner === WALL ? view.getNewEntity(records[1].entityId) : null;
    function step(record: Mutation, direction: 'undo' | 'redo') {
      if (record.type !== 'CREATE_ENTITY') return replay(view, record, direction);
      if (!relation) throw new Error('Missing IfcRelDefinesByProperties for the wall');
      view.replayRecord(record, direction, () => {
        if (direction === 'undo') view.deleteEntity(relation.expressId);
        else view.restoreNewEntity(relation);
      });
    }

    for (let at = records.length - 1; at >= 0; at--) {
      step(records[at], 'undo');
      expect(shown(view, owner), `undo ${at}`).toEqual(states[at]);
      expect(await saved(store, view, owner), `undo ${at}, saved`).toEqual(states[at]);
    }
    for (const [at, record] of records.entries()) {
      step(record, 'redo');
      expect(shown(view, owner), `redo ${at}`).toEqual(states[at + 1]);
      expect(await saved(store, view, owner), `redo ${at}, saved`).toEqual(states[at + 1]);
    }
  });
});

describe('the deletion and the attachment of a type (#15377)', () => {
  it('leave a set that can be renamed, whole or one property of it', async () => {
    for (const [from, to, expected] of [
      [{ psetName: 'P' }, { psetName: 'Q' }, [{ Q: { Reference: 'new', Other: 'o' } }]],
      [{ psetName: 'P', propName: 'Reference' }, { psetName: 'P', propName: 'Mark' }, [{ P: { Mark: 'new', Other: 'o' } }]],
    ] as const) {
      const { store, view } = await open(TYPE);
      view.renameProperty([TYPE], from, to);
      expect(shown(view, TYPE)).toEqual(expected);
      expect(await saved(store, view, TYPE)).toEqual(expected);
    }
  });

  it('leave the wall with the same set as it is', async () => {
    const { store, view } = await open(TYPE);
    view.deleteProperty(TYPE, 'P', 'Reference');
    expect(shown(view, WALL)).toEqual(OLD);
    expect(await saved(store, view, WALL)).toEqual(OLD);
  });

  it('does not apply an update-then-delete recorded before the attachment on a late reader', async () => {
    const store = await parse(SOURCE), view = viewOf(store);
    view.deletePropertySet(TYPE, 'P');
    view.setProperty(TYPE, 'P', 'Reference', 'tmp');
    view.deleteProperty(TYPE, 'P', 'Reference');
    attach(view, TYPE);
    const other = viewOf(store, false);
    other.importMutations(view.exportMutations());
    expect(await saved(store, other, TYPE)).toEqual(NEW);
    readFrom(other, store);
    expect(shown(other, TYPE)).toEqual(NEW);
    expect(await saved(store, other, TYPE)).toEqual(NEW);
  });

  it('keeps and edits a set attached under another name and then renamed to the deleted one', async () => {
    const renamed = SOURCE.replace(
      "#35=IFCPROPERTYSET('0psets4000000000000004',$,'P',$,(#33,#34));",
      "#35=IFCPROPERTYSET('0psets4000000000000004',$,'Q',$,(#33,#34));",
    );
    const store = await parse(renamed), view = viewOf(store);
    view.deletePropertySet(TYPE, 'P');
    view.setPositionalAttribute(TYPE, 5, ['#35']);
    view.setAttribute(35, 'Name', 'P');
    expect(shown(view, TYPE)).toEqual(NEW);
    expect(await saved(store, view, TYPE)).toEqual(NEW);
    view.deleteProperty(TYPE, 'P', 'Reference');
    const left = [{ P: { Other: 'o' } }];
    expect(shown(view, TYPE)).toEqual(left);
    expect(await saved(store, view, TYPE)).toEqual(left);
  });
});

describe('a relation whose endpoints change separately (#15377)', () => {
  it('does not drop a property on a late reader when its definition changes before its owner', async () => {
    const source = SOURCE.replace(
      '#37=IFCWALLTYPE',
      "#38=IFCWALL('0wall00000000000000002',$,'Other wall',$,$,$,$,$,$);\n"
      + "#39=IFCRELDEFINESBYPROPERTIES('0relprops0000000000003',$,$,$,(#38),#32);\n"
      + '#37=IFCWALLTYPE',
    );
    const store = await parse(source), view = viewOf(store);
    view.deletePropertySet(WALL, 'P');
    view.setPositionalAttribute(39, 5, '#35');
    view.setProperty(WALL, 'P', 'Reference', 'tmp');
    view.deleteProperty(WALL, 'P', 'Reference');
    view.setPositionalAttribute(39, 4, [`#${WALL}`]);
    expect(shown(view, WALL)).toEqual(NEW);
    expect(await saved(store, view, WALL)).toEqual(NEW);

    const checkBlind = async (expected: Shown) => {
      for (const withSource of [true, false]) {
        const other = new MutablePropertyView(null, 'model');
        if (withSource) other.setAttributeSource(store);
        other.setExpressIdWatermark(Math.max(...store.entityIndex.byId.keys()));
        other.importMutations(view.exportMutations());
        expect(await saved(store, other, WALL)).toEqual(expected);
        readFrom(other, store);
        expect(shown(other, WALL)).toEqual(expected);
        expect(await saved(store, other, WALL)).toEqual(expected);
      }
    };
    await checkBlind(NEW);

    view.setProperty(WALL, 'P', 'Reference', 'tmp2');
    view.deleteProperty(WALL, 'P', 'Reference');
    const left = [{ P: { Other: 'o' } }];
    expect(shown(view, WALL)).toEqual(left);
    expect(await saved(store, view, WALL)).toEqual(left);
    await checkBlind(left);
  });

  it('keeps a deletion on a late reader without attributeSource when an already-owned relation expands later', async () => {
    const source = SOURCE.replace(
      '#37=IFCWALLTYPE',
      "#38=IFCWALL('0wall00000000000000002',$,'Other wall',$,$,$,$,$,$);\n"
      + '#37=IFCWALLTYPE',
    );
    const store = await parse(source), view = viewOf(store);
    view.deletePropertySet(WALL, 'P');
    view.setPositionalAttribute(36, 5, '#35');
    view.setProperty(WALL, 'P', 'Reference', 'tmp');
    view.deleteProperty(WALL, 'P', 'Reference');
    view.setPositionalAttribute(36, 4, [`#${WALL}`, '#38']);
    const left = [{ P: { Other: 'o' } }];
    expect(shown(view, WALL)).toEqual(left);
    expect(await saved(store, view, WALL)).toEqual(left);

    for (const withSource of [false, true]) {
      const other = new MutablePropertyView(null, 'model');
      if (withSource) other.setAttributeSource(store);
      other.setExpressIdWatermark(Math.max(...store.entityIndex.byId.keys()));
      other.importMutations(view.exportMutations());
      expect(await saved(store, other, WALL)).toEqual(left);
      readFrom(other, store);
      expect(shown(other, WALL)).toEqual(left);
      expect(await saved(store, other, WALL)).toEqual(left);
    }

    const direct = new MutablePropertyView(null, 'model');
    direct.setExpressIdWatermark(Math.max(...store.entityIndex.byId.keys()));
    direct.importMutations(view.exportMutations());
    readFrom(direct, store);
    expect(shown(direct, WALL)).toEqual(left);
    expect(await saved(store, direct, WALL)).toEqual(left);
  });
});

describe('a session saved before attached sets showed (#15377)', () => {
  it('shows the attached set with the value that was written beside it', async () => {
    const store = await parse(SOURCE), view = viewOf(store);
    // The view hid the attached set then, so the edit was recorded as a new property.
    const mutations = [
      { type: 'DELETE_PROPERTY_SET', psetName: 'P' },
      { type: 'UPDATE_POSITIONAL_ATTRIBUTE', attributeName: '@5', newValue: ['#35'] },
      { type: 'CREATE_PROPERTY', psetName: 'P', propName: 'Reference', oldValue: null, newValue: 'written', valueType: 0 },
    ].map((row, index) => ({ id: `m${index}`, timestamp: index, modelId: 'model', entityId: TYPE, ...row }));
    view.importMutations(JSON.stringify({ modelId: 'model', mutations }));
    const both = [{ P: { Reference: 'written', Other: 'o' } }];
    expect(shown(view, TYPE)).toEqual(both);
    expect(await saved(store, view, TYPE)).toEqual(both);
  });
});

it('matches zero-padded relation endpoints in the view and STEP export (#15377)', async () => {
  const store = await parse(SOURCE), view = viewOf(store);
  view.deletePropertySet(WALL, 'P');
  view.setPositionalAttribute(36, 4, ['#0030']);
  view.setPositionalAttribute(36, 5, '#035');
  expect(shown(view, WALL)).toEqual(NEW);
  expect(await saved(store, view, WALL)).toEqual(NEW);
});
