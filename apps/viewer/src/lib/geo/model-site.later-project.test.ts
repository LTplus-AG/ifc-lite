/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The site of a later IfcProject of the file (#14634): its elevation, which
 * goes into the solar study and the Radiance sky, is in the length unit of
 * that project.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { inMetres, joinProjects, LATER } from '../../../../../packages/parser/test/support/joined-projects.js';
import { modelSiteLocation } from './model-site';

/** A project in millimetres whose site stands at `place`. */
const project = (place: string) => `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Site00000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCSITE('0Site00000000000000004',$,'S',$,$,$,$,$,.ELEMENT.,${place},$,$);
#5=IFCRELAGGREGATES('0Site00000000000000005',$,$,$,#1,(#4));
ENDSEC;
END-ISO-10303-21;
`;
const NOWHERE = project('$,$,$'), PLACED = project('(47,22,0),(8,33,0),45000.');
const ELEVATION_SLOT = 11;

const parse = async (text: string) =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });

describe('the site of a later project (#14634)', () => {
  for (const [name, first, later, metres] of [
    ['millimetres after metres', inMetres(NOWHERE), PLACED, 45],
    ['metres after millimetres', NOWHERE, inMetres(PLACED), 45000],
  ] as const) {
    it(`has its elevation in its own length unit, ${name}`, async () => {
      const alone = modelSiteLocation(await parse(later), null);
      assert.equal(alone?.elevation, metres);
      const both = await parse(joinProjects(first, later));
      assert.deepEqual(modelSiteLocation(both, null), alone);

      const view = new MutablePropertyView(null, 'm');
      view.setPositionalAttribute(LATER + 4, ELEVATION_SLOT, 90000);
      assert.equal(modelSiteLocation(both, view)?.elevation, metres * 2, 'after an edit');
    });
  }

  it('has a place but no elevation when the length unit of its project cannot be read', async () => {
    const both = await parse(joinProjects(NOWHERE, PLACED.replace('((#3))', '((#999))')));
    const site = modelSiteLocation(both, null);
    assert.ok(site && Math.abs(site.latitude - (47 + 22 / 60)) < 1e-9);
    assert.equal(site.elevation, undefined);
  });
});
