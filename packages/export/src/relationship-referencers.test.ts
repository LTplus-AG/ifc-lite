// SPDX-License-Identifier: MPL-2.0
import { expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveReferencers, sourceReferencers } from './edit-ownership.js';

const file = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('project',$,'Project',$,$,$,$,$,$);
#2=IFCOPENINGELEMENT('opening',$,$,$,$,$,$,$,.OPENING.);
#3=IFCDOOR('door',$,$,$,$,$,$,$,$,$,$,$,$);
#30=IFCRELVOIDSELEMENT('ignore',$,$,$,#2,#3);
#8=IFCRELFILLSELEMENT('one',$,$,$,#2,#3);
#20=ifcrelfillselement('two',$,'#30',$,#2,#3);
#8=IFCRELFILLSELEMENT('three',$,$,$,#2,#3);
#9=IFCRELFILLSELEMENT('four',$,$,$,#2,#3);
ENDSEC;
END-ISO-10303-21;`;

it('#15259 scoped inverse preserves the full index order and duplicate multiplicity, even with a deferred index', async () => {
  const parsed = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
  const fill = 'IfcRelFillsElement';
  const view = new MutablePropertyView(null, 'm');
  const refs = [...parsed.entityIndex.byId];
  const split = {
    ...parsed,
    entityIndex: { ...parsed.entityIndex, byId: new Map(refs.filter(([id]) => id !== 9)) },
    deferredEntityIndex: new Map(refs.filter(([id]) => id === 9)),
  };
  for (const store of [parsed, split]) {
    const scoped = sourceReferencers(store, fill);
    const full = sourceReferencers(store);
    const typed = effectiveReferencers(store, view, fill);
    const live = effectiveReferencers(store, view);
    for (const id of [2, 3, 30, 999]) {
      expect(scoped(id)).toEqual(full(id).filter(parent => parent !== 30));
      expect(typed(id)).toEqual(live(id).filter(parent => parent !== 30));
    }
    expect(full(2)).toContain(30);
    expect(scoped(2)).toEqual(store === parsed ? [8, 8, 9, 20] : [8, 20, 9]);
    expect(sourceReferencers(store, 'IFCRELVOIDSELEMENT')(2)).toEqual([30]);
    expect(sourceReferencers(store, 'IFCRELASSOCIATES')(2)).toEqual([]);
  }
});

it('#15259 both readers still work as `map` callbacks, whose index is no class', async () => {
  const parse = () => new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
  const stores = [await parse(), await parse()];
  for (const [i, referencing] of stores.map(sourceReferencers).entries()) {
    expect(referencing(2)).toEqual(sourceReferencers(stores[i])(2));
    expect(referencing(2)).toContain(30);
  }
  const views = [new MutablePropertyView(null, 'a'), new MutablePropertyView(null, 'b')];
  views[1].deleteEntity(8);
  const live = views.map(effectiveReferencers.bind(null, stores[0]));
  expect(live.map(referencing => referencing(2))).toEqual(views.map(view => effectiveReferencers(stores[0], view)(2)));
  expect(live[1](2)).toEqual([9, 20, 30]);
});
