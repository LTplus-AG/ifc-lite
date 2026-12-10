/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { cleanup, renderCommits } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { BsddCard } from './BsddCard.js';

const RESPONSE = {
  uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/IfcWall',
  code: 'IfcWall',
  name: 'IfcWall',
  definition: 'A wall.',
  classProperties: [
    { name: 'FireRating', propertyCode: 'FireRating', propertyUri: 'fire-rating', description: null, dataType: 'String', propertySet: 'Pset_WallCommon', units: [] },
  ],
};

const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCWALL('0Wall00000000000000010',$,'Wall A',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;

const realFetch = globalThis.fetch;
const originalState = useViewerStore.getState();
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  useViewerStore.setState(originalState, true);
});

it('#12305 BsddCard clears the previous class properties on the first commit when entityType changes', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer, { disableWorkerScan: true });
  let resolveNext!: (response: Response) => void;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    if (calls === 1) {
      return new Response(JSON.stringify(RESPONSE), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }
    return await new Promise<Response>((resolve) => { resolveNext = resolve; });
  }) as typeof fetch;
  const model = { ...fixtureModel('m1'), ifcDataStore: store, schemaVersion: 'IFC4' as const };
  useViewerStore.setState({ ...fixtureModels(model), editEnabled: true, mutationViews: new Map([['m1', new MutablePropertyView(null, 'm1')]]) });
  const card = (entityType: string) => (
    <BsddCard entityType={entityType} modelId="m1" entityId={10} existingPsets={[]} existingProps={new Set<string>()} />
  );

  const ui = renderCommits(card('IfcWall'), (container) => ({
    hasWallPset: container.textContent?.includes('Pset_WallCommon') ?? false,
  }));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
  assert.equal(ui.container.textContent?.includes('Pset_WallCommon'), true);

  const commits = ui.rerender(card('IfcSlab'));
  assert.ok(commits.length > 0);
  assert.equal(commits[0].hasWallPset, false, 'first commit for IfcSlab must not still render Pset_WallCommon');

  resolveNext?.(new Response(JSON.stringify({ ...RESPONSE, code: 'IfcSlab', name: 'IfcSlab', classProperties: [] }), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  }));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
});
