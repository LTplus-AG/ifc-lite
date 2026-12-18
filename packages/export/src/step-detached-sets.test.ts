/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it } from 'vitest';
import { IfcParser, extractTypeEntityOwnQuantities, extractPropertiesOnDemand, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('test.ifc','2026-12-16T00:00:00',(''),(''),'test','test','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#3=IFCPROJECT('1CCCCCCCCCCCCCCCCCCCCC',$,'Project',$,$,$,$,$,#4);
#4=IFCUNITASSIGNMENT((#5));
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAAA',$,'Wall A',$,$,$,$,$,.STANDARD.);
#2=IFCWALL('1BBBBBBBBBBBBBBBBBBBBB',$,'Wall B',$,$,$,$,$,.STANDARD.);
#10=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI60'),$);
#11=IFCPROPERTYSINGLEVALUE('Width',$,IFCPOSITIVELENGTHMEASURE(200.),$);
#12=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDDDDD',$,'Pset_WallCommon',$,(#10,#11));
#13=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEEEE',$,$,$,(#1,#2),#12);
#30=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL(''),$);
#31=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.F.),$);
#32=IFCPROPERTYSET('1HHHHHHHHHHHHHHHHHHHHH',$,'Pset_WallCommon',$,(#30,#31));
#33=IFCRELDEFINESBYPROPERTIES('1IIIIIIIIIIIIIIIIIIIII',$,$,$,(#1,#2),#32);
#40=IFCQUANTITYLENGTH('Length',$,$,2.,$);
#41=IFCELEMENTQUANTITY('1JJJJJJJJJJJJJJJJJJJJJ',$,'Qto_WallBaseQuantities',$,$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('1KKKKKKKKKKKKKKKKKKKKK',$,$,$,(#1,#2),#41);
#50=IFCQUANTITYLENGTH('Length',$,$,0.,$);
#51=IFCELEMENTQUANTITY('1LLLLLLLLLLLLLLLLLLLLL',$,'Qto_WallBaseQuantities',$,$,(#50));
#52=IFCRELDEFINESBYPROPERTIES('1MMMMMMMMMMMMMMMMMMMMM',$,$,$,(#1,#2),#51);
ENDSEC;
END-ISO-10303-21;`;
const good = '1DDDDDDDDDDDDDDDDDDDDD';
const junk = '1HHHHHHHHHHHHHHHHHHHHH';
const qGood = '1JJJJJJJJJJJJJJJJJJJJJ';
const qJunk = '1LLLLLLLLLLLLLLLLLLLLL';
const parse = (text: string) => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer);

async function fixture(text = source) {
  const store = await parse(text);
  const view = new MutablePropertyView(null, 'test');
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
  const write = () => new TextDecoder().decode(new StepExporter(store, view).export({
    schema: 'IFC4', applyMutations: true,
  }).content);
  return { view, write, store };
}

describe('shared namesakes (#13829)', () => {
  it('narrows only the selected relations and preserves the source records', async () => {
    const { view, write } = await fixture();
    view.deletePropertySet(1, 'Pset_WallCommon', { globalId: junk });
    view.deleteQuantitySet(1, 'Qto_WallBaseQuantities', { globalId: qJunk });
    const text = write();
    const result = await parse(text);
    expect(extractPropertiesOnDemand(result, 1).map(s => s.globalId)).toEqual([good]);
    expect(extractPropertiesOnDemand(result, 2).map(s => s.globalId)).toEqual([good, junk]);
    expect(extractQuantitiesOnDemand(result, 1).map(s => s.globalId)).toEqual([qGood]);
    expect(extractQuantitiesOnDemand(result, 2).map(s => s.globalId)).toEqual([qGood, qJunk]);
    for (const line of source.split('\n').filter(line => /^#(?:10|11|12|13|32|41|42|51)=/.test(line))) {
      expect(text).toContain(line);
    }
    expect(text).toMatch(/#33=IFCRELDEFINESBYPROPERTIES\(.*\(#2\),#32\);/);
    expect(text).toMatch(/#52=IFCRELDEFINESBYPROPERTIES\(.*\(#2\),#51\);/);
  });

  it('prunes only unreferenced atoms after the last owner leaves', async () => {
    const { view, write } = await fixture(source.replace('(#30,#31)', '(#30,#31,#11)'));
    for (const id of [1, 2]) view.deletePropertySet(id, 'Pset_WallCommon', { globalId: junk });
    const result = await parse(write());
    for (const id of [30, 31, 32, 33]) expect(result.entityIndex.byId.has(id)).toBe(false);
    for (const id of [10, 11, 12, 13]) expect(result.entityIndex.byId.has(id)).toBe(true);
  });

  it('keeps other owners when the removed instances also belong to a type', async () => {
    const { view, write } = await fixture(source.replace('DATA;', `DATA;
#60=IFCWALLTYPE('1NNNNNNNNNNNNNNNNNNNNN',$,'Type',$,$,(#12,#32,#41,#51),$,$,$,.STANDARD.);`));
    view.deletePropertySet(60, 'Pset_WallCommon', { globalId: junk });
    view.deleteQuantitySet(60, 'Qto_WallBaseQuantities', { globalId: qJunk });
    const text = write();
    expect(text).toMatch(/#60=IFCWALLTYPE\(.*\(#12,#41\),/);
    const result = await parse(text);
    expect(extractPropertiesOnDemand(result, 1).map(s => s.globalId)).toEqual([good, junk]);
    expect(extractQuantitiesOnDemand(result, 1).map(s => s.globalId)).toEqual([qGood, qJunk]);
  });

  it('exports the live mask after undo and redo, ignoring stale journal entries', async () => {
    const { view, write } = await fixture();
    const mutation = view.deletePropertySet(1, 'Pset_WallCommon', { globalId: junk });
    view.restoreSetOverlay(mutation.setOverlay!.before);
    expect(extractPropertiesOnDemand(await parse(write()), 1).map(s => s.globalId)).toEqual([good, junk]);
    view.restoreSetOverlay(mutation.setOverlay!.after);
    expect(extractPropertiesOnDemand(await parse(write()), 1).map(s => s.globalId)).toEqual([good]);
  });

  it.each(["''", '$'])('exports selective detaches of empty set names encoded as %s (#13912)', async token => {
    const { view, write } = await fixture(source.replaceAll("'Pset_WallCommon'", token).replaceAll("'Qto_WallBaseQuantities'", token));
    view.deletePropertySet(1, '', { globalId: junk });
    view.deleteQuantitySet(1, '', { globalId: qJunk });
    const result = await parse(write());
    expect(extractPropertiesOnDemand(result, 1).map(s => s.globalId)).toEqual([good]);
    expect(extractQuantitiesOnDemand(result, 1).map(s => s.globalId)).toEqual([qGood]);
    expect(extractPropertiesOnDemand(result, 2).map(s => s.globalId)).toEqual([good, junk]);
    expect(extractQuantitiesOnDemand(result, 2).map(s => s.globalId)).toEqual([qGood, qJunk]);
  });

  it.each(['Name', 'GlobalId'])('keeps a shared property set detached after a native %s edit (#13912)', async field => {
    const { view, write, store } = await fixture();
    view.setOnDemandExtractor((id, current, owner) => extractPropertiesOnDemand(store, id, current, owner));
    view.deletePropertySet(1, 'Pset_WallCommon', { globalId: junk });
    const globalId = field === 'Name' ? junk : '1NNNNNNNNNNNNNNNNNNNNN';
    const name = field === 'Name' ? 'Renamed' : 'Pset_WallCommon';
    if (field === 'Name') view.setAttribute(32, 'Name', name);
    else view.setPositionalAttribute(32, 0, globalId);
    const result = await parse(write());
    for (const sets of [
      view.getForEntity(1),
      view.getForEntity(1, () => view.getBasePropertiesForEntity(2)),
      extractPropertiesOnDemand(result, 1),
    ]) {
      expect(sets.map(s => s.globalId)).toEqual([good]);
      expect(sets[0].properties.map(p => [p.name, p.value])).toEqual([['FireRating', 'EI60'], ['Width', 200]]);
    }
    for (const sets of [view.getForEntity(2), extractPropertiesOnDemand(result, 2)]) {
      expect(sets.map(s => s.globalId)).toEqual([good, globalId]);
      expect(sets[1].name).toBe(name);
    }
  });

  it.each(['Name', 'GlobalId'])('keeps quantity values and owners after a native %s edit (#13912)', async field => {
    const { view, write, store } = await fixture();
    view.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, current));
    expect(() => view.deleteQuantitySet(1, 'Other', { globalId: qGood })).toThrow(/No source set/);
    view.deleteQuantitySet(1, 'Qto_WallBaseQuantities', { globalId: qJunk });
    const globalId = field === 'Name' ? qJunk : '1NNNNNNNNNNNNNNNNNNNNN';
    const name = field === 'Name' ? 'Renamed' : 'Qto_WallBaseQuantities';
    if (field === 'Name') view.setAttribute(51, 'Name', name);
    else view.setPositionalAttribute(51, 0, globalId);
    const live = (id: number) => extractQuantitiesOnDemand(store, id, view);
    const result = await parse(write());
    const retained = { globalId: qGood, quantities: [{ name: 'Length', value: 2 }] };
    for (const sets of [view.getQuantitiesForEntity(1), view.getQuantitiesForEntity(1, live), extractQuantitiesOnDemand(result, 1)]) {
      expect(sets).toMatchObject([retained]);
    }
    for (const sets of [view.getQuantitiesForEntity(2), extractQuantitiesOnDemand(result, 2)]) {
      expect(sets).toMatchObject([retained, { name, globalId, quantities: [{ name: 'Length', value: 0 }] }]);
    }
  });

  it.each([false, true])('pins the selected records across rename, detach and GlobalId edit (reuse=%s, #13912)', async reuse => {
    const { view, store, write } = await fixture();
    const configure = (target: MutablePropertyView) => {
      target.setOnDemandExtractor((id, current, owner) => extractPropertiesOnDemand(store, id, current, owner));
      target.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, current));
    };
    configure(view);
    view.setAttribute(32, 'Name', 'Renamed');
    view.setAttribute(51, 'Name', 'Measured');
    const prop = view.deletePropertySet(1, 'Renamed', { globalId: junk });
    const qty = view.deleteQuantitySet(1, 'Measured', { globalId: qJunk });
    const changed = '1NNNNNNNNNNNNNNNNNNNNN', measured = '1OOOOOOOOOOOOOOOOOOOOO';
    view.setPositionalAttribute(32, 0, changed);
    view.setPositionalAttribute(51, 0, measured);
    if (reuse) {
      view.setAttribute(12, 'Name', 'Renamed');
      view.setPositionalAttribute(12, 0, junk);
      view.setAttribute(41, 'Name', 'Measured');
      view.setPositionalAttribute(41, 0, qJunk);
    }
    const property = { globalId: reuse ? junk : good, properties: [{ value: 'EI60' }, { value: 200 }] };
    const quantity = { globalId: reuse ? qJunk : qGood, quantities: [{ value: 2 }] };
    const check = (target: MutablePropertyView) => {
      expect(target.getForEntity(1)).toMatchObject([property]);
      expect(target.getQuantitiesForEntity(1)).toMatchObject([quantity]);
    };
    check(view);
    const replay = new MutablePropertyView(null, 'test');
    replay.importMutations(view.exportMutations());
    configure(replay);
    check(replay);
    const options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
    const restored = new MutablePropertyView(null, 'test');
    restoreOverlay(restored, snapshotOverlay(view, options), options);
    configure(restored);
    check(restored);
    view.restoreSetOverlay(prop.setOverlay!.before);
    view.restoreSetOverlay(qty.setOverlay!.before);
    expect(view.getForEntity(1)).toHaveLength(2);
    expect(view.getQuantitiesForEntity(1)).toHaveLength(2);
    view.restoreSetOverlay(prop.setOverlay!.after);
    view.restoreSetOverlay(qty.setOverlay!.after);
    check(view);
    const result = await parse(write());
    expect(extractPropertiesOnDemand(result, 1)).toMatchObject([property]);
    expect(extractQuantitiesOnDemand(result, 1)).toMatchObject([quantity]);
    expect(extractPropertiesOnDemand(result, 2)).toMatchObject([property, { name: 'Renamed', globalId: changed }]);
    expect(extractQuantitiesOnDemand(result, 2)).toMatchObject([quantity, { name: 'Measured', globalId: measured }]);
  });

  it('regenerates edits to the surviving record after it takes the detached pair (#13912)', async () => {
    const { view, store, write } = await fixture();
    view.setOnDemandExtractor((id, current, owner) => extractPropertiesOnDemand(store, id, current, owner));
    view.setAttribute(32, 'Name', 'Renamed');
    view.deletePropertySet(1, 'Renamed', { globalId: junk });
    view.setPositionalAttribute(32, 0, '1NNNNNNNNNNNNNNNNNNNNN');
    view.setAttribute(12, 'Name', 'Renamed');
    view.setPositionalAttribute(12, 0, junk);
    view.deleteEntity(11);
    view.setProperty(1, 'Renamed', 'FireRating', 'EI90');
    const result = await parse(write());
    expect(extractPropertiesOnDemand(result, 1)).toMatchObject([
      { name: 'Renamed', properties: [{ name: 'FireRating', value: 'EI90' }] },
    ]);
  });

  it('preserves native identity when projecting a surviving type quantity edit (#13912)', async () => {
    const { view, store, write } = await fixture(source.replace('DATA;', `DATA;
#60=IFCWALLTYPE('1NNNNNNNNNNNNNNNNNNNNN',$,'Type',$,$,(#41,#51),$,$,$,.STANDARD.);`));
    view.setQuantityExtractor((id, current) => extractTypeEntityOwnQuantities(store, id, current));
    view.setAttribute(51, 'Name', 'Measured');
    view.deleteQuantitySet(60, 'Measured', { globalId: qJunk });
    view.setPositionalAttribute(51, 0, '1OOOOOOOOOOOOOOOOOOOOO');
    view.setAttribute(41, 'Name', 'Measured');
    view.setPositionalAttribute(41, 0, qJunk);
    const retained = view.getQuantitiesForEntity(60);
    expect(retained).toMatchObject([{ globalId: qJunk, quantities: [{ value: 2 }] }]);
    view.setQuantity(60, 'Measured', 'Length', 7, retained[0].quantities[0].type);
    const result = await parse(write());
    expect(extractTypeEntityOwnQuantities(result, 60)).toMatchObject([
      { name: 'Measured', quantities: [{ name: 'Length', value: 7 }] },
    ]);
  });

  it('matches the edited identity when a live extractor observes a native rename first', async () => {
    const { store, view, write } = await fixture();
    view.setOnDemandExtractor((id, current, owner) => extractPropertiesOnDemand(store, id, current, owner));
    view.setAttribute(32, 'Name', 'Renamed');
    expect(view.getForEntity(1).find(s => s.globalId === junk)?.name).toBe('Renamed');
    view.deletePropertySet(1, 'Renamed', { globalId: junk });
    expect(extractPropertiesOnDemand(await parse(write()), 1).map(s => s.globalId)).toEqual([good]);
  });

  it('rebuilds native member edits without a detached duplicate in the base', async () => {
    const { view, write } = await fixture();
    view.deletePropertySet(1, 'Pset_WallCommon', { globalId: junk });
    view.deleteEntity(11);
    view.setProperty(1, 'Pset_WallCommon', 'FireRating', 'EI90');
    const sets = extractPropertiesOnDemand(await parse(write()), 1);
    expect(sets.map(set => set.properties.map(p => p.name))).toEqual([['FireRating']]);
  });

  it('retains definitions and members named by a template after the last owner leaves', async () => {
    const { view, write } = await fixture(source.replace('DATA;', `DATA;
#60=IFCPROPERTYSETTEMPLATE('1NNNNNNNNNNNNNNNNNNNNN',$,'Template',$,$,$,());
#61=IFCRELDEFINESBYTEMPLATE('1OOOOOOOOOOOOOOOOOOOOO',$,$,$,(#32),#60);`));
    for (const id of [1, 2]) view.deletePropertySet(id, 'Pset_WallCommon', { globalId: junk });
    const result = await parse(write());
    expect(result.entityIndex.byId.has(33)).toBe(false);
    for (const id of [30, 31, 32, 61]) expect(result.entityIndex.byId.has(id)).toBe(true);
  });

  it('regenerates the surviving private set without borrowing detached members', async () => {
    const { view, write } = await fixture(source.replaceAll('(#1,#2)', '(#1)'));
    view.deletePropertySet(1, 'Pset_WallCommon', { globalId: junk });
    view.setProperty(1, 'Pset_WallCommon', 'FireRating', 'EI90');
    const text = write();
    const sets = extractPropertiesOnDemand(await parse(text), 1);
    expect(sets).toHaveLength(1);
    expect(sets[0].properties.map(p => p.name).sort()).toEqual(['FireRating', 'Width']);
    expect(sets[0].properties.find(p => p.name === 'FireRating')?.value).toBe('EI90');
    expect(text).toContain('#11=IFCPROPERTYSINGLEVALUE');
    expect(text).not.toContain('#31=IFCPROPERTYSINGLEVALUE');
  });
});
