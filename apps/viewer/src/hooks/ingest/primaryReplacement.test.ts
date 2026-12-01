/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12218: the recorded scene replays the load options that shaped each model.
 * A LandXML source with no declared <Units> loaded only under the unit the user
 * chose; reopening it without that unit would hit the units refusal again.
 */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { FederatedModel } from '@/store/types';
import { captureReplacedScene } from './primaryReplacement.js';

const landXml = (units: { linearUnit: string; assumed: boolean }) => ({
  id: 'terrain', name: 'terrain.xml', visible: true, collapsed: false, loadedAt: 1, idOffset: 0, loadState: 'complete',
  sourceFile: new File(['<LandXML/>'], 'terrain.xml'), ifcDataStore: null,
  landXmlDocument: { units: { ...units, elevationUnit: units.linearUnit, linearScaleToMeters: 1, elevationScaleToMeters: 1 } },
}) as unknown as FederatedModel;

it('a LandXML model loaded under an assumed unit reopens with that unit; a declared unit adds nothing', () => {
  const assumed = captureReplacedScene(new Map([['terrain', landXml({ linearUnit: 'USSurveyFoot', assumed: true })]]));
  assert.equal(assumed?.[0].options.assumedLinearUnit, 'USSurveyFoot');
  const declared = captureReplacedScene(new Map([['terrain', landXml({ linearUnit: 'meter', assumed: false })]]));
  assert.equal(declared?.[0].options.assumedLinearUnit, undefined);
});

it('a LandXML model reopens under the georeference assumptions it applied, not the standing settings', () => {
  const model = { ...landXml({ linearUnit: 'meter', assumed: false }), landXmlAssumptionsApplied: ['sharedVerticalDatum'] } as unknown as FederatedModel;
  assert.deepEqual(captureReplacedScene(new Map([['terrain', model]]))?.[0].options.landXmlAssumptions, { sharedVerticalDatum: true, epsgFromName: false });
  const none = landXml({ linearUnit: 'meter', assumed: false });
  assert.deepEqual(captureReplacedScene(new Map([['terrain', none]]))?.[0].options.landXmlAssumptions, { sharedVerticalDatum: false, epsgFromName: false },
    'an explicit empty set, so the standing settings do not stand in for it');
});
