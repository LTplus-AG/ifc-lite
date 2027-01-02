/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useSelectionQuantitySummary } from './use-selection-quantity-summary';

/** The assignment goes through a usage. Only concrete has a density by default. */
async function wall(second = '#21', owner = '#20', extra = '', edit = (s: string) => s) {
  const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);
#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);
#20=IFCMATERIAL('Concrete',$,$);
#21=IFCMATERIAL('Insulation',$,$);
#22=IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#23),${owner});
#23=IFCPROPERTYSINGLEVALUE('MassDensity',$,IFCMASSDENSITYMEASURE(2.4),#54);
#30=IFCMATERIALLAYER(#20,0.2,$,$,$,$,$);
#31=IFCMATERIALLAYER(${second},0.1,$,$,$,$,$);
#40=IFCMATERIALLAYERSET((#30,#31),'Wall',$);
#41=IFCMATERIALLAYERSETUSAGE(#40,.AXIS2.,.POSITIVE.,0.,$);
#42=IFCRELASSOCIATESMATERIAL('0000000000000000000042',$,$,$,(#10),#41);
#50=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);
#51=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);
#52=IFCDERIVEDUNITELEMENT(#50,1);
#53=IFCDERIVEDUNITELEMENT(#51,-3);
#54=IFCDERIVEDUNIT((#52,#53),.MASSDENSITYUNIT.,$);
${extra}
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(edit(text)).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties, 'model');
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const model = {
    ...fixtureModel('model'), ifcDataStore: store,
    geometryResult: {
      meshes: [], totalVertices: 0, totalTriangles: 0, instancedGeometryVolumes: new Map([[10, 1]]),
      coordinateInfo: { originShift: bounds.min, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
    },
  };
  const read = (edits?: MutablePropertyView, legacy = false) => {
    useViewerStore.setState({
      ...fixtureModels(model),
      ...(legacy ? { models: new Map(), ifcDataStore: store, geometryResult: model.geometryResult } : {}),
      selectedEntity: { modelId: legacy ? 'default' : 'model', expressId: 10 }, selectedEntitiesSet: new Set(),
      mutationViews: edits ? new Map([[legacy ? '__legacy__' : 'model', edits]]) : new Map(),
      mutationVersion: edits?.getMutationRevision() ?? 0,
    });
    let answer: number | string | undefined;
    function Probe() {
      const weights = useSelectionQuantitySummary().summary?.weights;
      const mass = weights?.rows[0]?.total;
      answer = mass === undefined ? Object.entries(weights?.withheld ?? {}).find(([, count]) => count)?.[0] : Math.round(mass);
      return null;
    }
    try {
      render(<Probe />);
      return answer;
    } finally {
      cleanup();
    }
  };
  return { view, read, store, model };
}

describe('the density of the current material assignment (#16154)', () => {
  const another = (id: number) => `#43=IFCRELASSOCIATESMATERIAL('0000000000000000000043',$,$,$,(#10),#${id});`;

  it('counts missing properties, air gaps and extra associations', async () => {
    for (const second of ['#21', '$', '#999']) {
      assert.strictEqual((await wall(second)).read(), 'density-incomplete');
    }
    assert.strictEqual((await wall('#21', '#30', another(30))).read(), 'density-incomplete');
    assert.strictEqual((await wall('#21', '#40', another(21))).read(), 'density-incomplete');
    assert.strictEqual((await wall('#21', '#41')).read(), 'density-incomplete');
  });

  it('accepts a sole set through its usage or one material repeated in both layers', async () => {
    assert.strictEqual((await wall('#21', '#40')).read(), 2400);
    assert.strictEqual((await wall('#20')).read(), 2400);
  });

  it('reads the edited project unit when the property has none', async () => {
    const { view, read } = await wall('#20', '#20', '#55=IFCUNITASSIGNMENT((#54));');
    view.setPositionalAttribute(23, 3, null);
    view.setPositionalAttribute(1, 8, '#55');
    assert.equal(read(view), 2400);
    view.setPositionalAttribute(50, 2, '.KILO.');
    assert.equal(read(view), 2400000);
  });

  it('does not read material records for a declared weight or a missing volume', async () => {
    const declared = await wall('#20', '#20', `
#70=IFCQUANTITYWEIGHT('NetWeight',$,$,80.,$);
#71=IFCELEMENTQUANTITY('0000000000000000000071',$,'Qto_WallBaseQuantities',$,$,(#70));
#72=IFCRELDEFINESBYPROPERTIES('0000000000000000000072',$,$,$,(#10),#71);`);
    const unproved = await wall('#20');
    unproved.model.geometryResult.instancedGeometryVolumes.clear();
    for (const { store } of [declared, unproved]) {
      const get = store.getEntity.bind(store);
      store.getEntity = id => {
        assert.ok(id < 20 || id > 54, `unnecessary material read #${id}`);
        return get(id);
      };
    }
    assert.equal(declared.read(), 80);
    assert.equal(unproved.read(), 'no-volume');
  });

  it('follows edits to the assignment, value, unit and unit reference in the same view', async () => {
    const { view, read } = await wall();
    assert.strictEqual(read(view), 'density-incomplete');
    view.setPositionalAttribute(42, 5, '#20');
    assert.strictEqual(read(view), 2400);
    view.setPositionalAttribute(23, 2, ['IFCMASSDENSITYMEASURE', 2]);
    assert.strictEqual(read(view), 2000);
    view.setPositionalAttribute(50, 2, '.KILO.');
    assert.strictEqual(read(view), 2000000);
    view.setPositionalAttribute(23, 3, '#999');
    assert.strictEqual(read(view), 'density-unit-unreadable');
    view.setPositionalAttribute(42, 5, '#21');
    assert.strictEqual(read(view), 'no-density');
  });

  it('rejects millimetres and force per volume on an untyped density', async () => {
    for (const ref of ['#51', '#59']) {
      const wrong = await wall('#20', '#20', `
#55=IFCSIUNIT(*,.FORCEUNIT.,.KILO.,.NEWTON.);
#56=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#57=IFCDERIVEDUNITELEMENT(#55,1);
#58=IFCDERIVEDUNITELEMENT(#56,-3);
#59=IFCDERIVEDUNIT((#57,#58),.MODULUSOFSUBGRADEREACTIONUNIT.,$);`, s =>
        s.replace('IFCMASSDENSITYMEASURE(2.4),#54', 'IFCREAL(2400.),' + ref).replace('.CENTI.', '.MILLI.'));
      assert.equal(wrong.read(), 'density-unit-unreadable', ref);
    }
  });

  it('requires full constituent coverage and weights known fractions', async () => {
    const fractions = (a: number, b?: number) => wall('#20', '#20', `
#60=IFCMATERIALCONSTITUENT('Concrete',$,#20,${a},$);
#61=IFCMATERIALCONSTITUENT('Foam',$,#21,${b ?? 0},$);
#62=IFCMATERIALCONSTITUENTSET($,$,(#60${b == null ? '' : ',#61'}));
#63=IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#64),#21);
#64=IFCPROPERTYSINGLEVALUE('MassDensity',$,IFCREAL(100.),$);`, s => s.replace('(#10),#41', '(#10),#62'));
    assert.equal((await fractions(0.7)).read(), 'density-incomplete');
    assert.equal((await fractions(0.7, 0.6)).read(), 'density-incomplete');
    assert.equal((await fractions(0.7, 0.3)).read(), 1710);
  });

  it('can use the same material at both ends of a tapered beam', async () => {
    const beam = await wall('#20', '#20', `
#60=IFCMATERIALPROFILE($,$,#20,#65,$,$);
#61=IFCMATERIALPROFILE($,$,#20,#66,$,$);
#62=IFCMATERIALPROFILESET('Start',$,(#60),$);
#63=IFCMATERIALPROFILESET('End',$,(#61),$);
#64=IFCMATERIALPROFILESETUSAGETAPERING(#62,$,$,#63,$);
#65=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.1,0.2);
#66=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.2,0.2);`, s =>
      s.replace('IFCWALL(', 'IFCBEAM(').replace('Concrete', 'Steel').replace('2.4)', '7.85)').replace('(#10),#41', '(#10),#64'));
    assert.equal(beam.read(), 7850);
  });

  it('accepts one layer without thickness and a sole direct layer declaration', async () => {
    assert.equal((await wall('#21', '#20', '', s => s.replace('(#30,#31)', '(#30)').replace('#20,0.2,', '#20,$,'))).read(), 2400);
    assert.equal((await wall('#21', '#30', '', s => s.replace('(#10),#41', '(#10),#30'))).read(), 2400);
  });

  it('uses each layer density only for its own share', async () => {
    const layers = await wall('#21', '#30', `
#60=IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#61),#31);
#61=IFCPROPERTYSINGLEVALUE('MassDensity',$,IFCREAL(90.),$);`);
    assert.equal(layers.read(), 1630);
  });

  it('ignores unrelated context-dependent units but honours the edited force convention', async () => {
    const { view, read } = await wall('#20', '#20', `
#55=IFCUNITASSIGNMENT((#56,#57,#58));
#56=IFCCONTEXTDEPENDENTUNIT(*,.USERDEFINED.,'PCS');
#57=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#58=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`, s => s.replace("'P',$,$,$,$,$,$", "'P',$,$,$,$,$,#55"));
    view.setPositionalAttribute(23, 2, ['IFCREAL', 2400]);
    view.setPositionalAttribute(23, 3, null);
    assert.equal(read(view), 2400);
    view.setPositionalAttribute(23, 3, '#54');
    view.setPositionalAttribute(57, 2, null);
    view.setPositionalAttribute(57, 3, '.NEWTON.');
    assert.equal(read(view), 'weight-unit-is-force');
  });

  it('honours legacy edits and references written as text inside the density unit', async () => {
    const { view, read } = await wall('#20', '#20', '#60=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);');
    view.setPositionalAttribute(23, 2, ['IFCMASSDENSITYMEASURE', 2]);
    assert.equal(read(view, true), 2000);
    view.setPositionalAttribute(52, 0, '#60');
    assert.equal(read(view), 2000000);
  });

  it('follows a conversion factor and its unit component after edited references', async () => {
    const { view, read } = await wall('#20', '#20', `
#60=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#61=IFCMEASUREWITHUNIT(IFCMASSMEASURE(2.),#50);
#62=IFCCONVERSIONBASEDUNIT($,.MASSUNIT.,'pair',#61);
#63=IFCMEASUREWITHUNIT(IFCMASSMEASURE(3.),#50);`);
    view.setPositionalAttribute(52, 0, '#62');
    assert.equal(read(view), 4800);
    view.setPositionalAttribute(62, 3, '#63');
    assert.equal(read(view), 7200);
    view.setPositionalAttribute(63, 1, '#60');
    assert.equal(read(view), 7200000);
  });

  // A project with its own length unit stands on its own. An open editing
  // view must not turn omitted units into units from a different project.
  const secondProject = (firstUnit: string) => wall('#20', '#20', `
#55=IFCUNITASSIGNMENT((#58,${firstUnit}));
#56=IFCUNITASSIGNMENT((#58));
#57=IFCSIUNIT(*,.MASSUNIT.,$,.NEWTON.);
#58=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#60=IFCPROJECT('0000000000000000000060',$,'Second',$,$,$,$,$,#56);
#61=IFCBUILDING('0000000000000000000061',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#62=IFCRELAGGREGATES('0000000000000000000062',$,$,$,#60,(#61));
#63=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000063',$,$,$,(#10),#61);`, s =>
    s.replace("'P',$,$,$,$,$,$", "'P',$,$,$,$,$,#55")
      .replace('IFCMASSDENSITYMEASURE(2.4),#54', 'IFCMASSDENSITYMEASURE(2400.),$'));

  it('keeps the second project in kg/m³ when the first uses g/cm³', async () => {
    const { view, read } = await secondProject('#54');
    assert.equal(read(), 2400);
    assert.equal(read(view), 2400);
  });

  it('does not inherit the first project’s force convention in the second project', async () => {
    const { view, read } = await secondProject('#57');
    assert.equal(read(), 2400);
    assert.equal(read(view), 2400);
  });
});
