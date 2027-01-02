/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The hierarchy panel under the browser build's alias for the grouping builders:
 * they load on demand, and a load that fails is shown and can be repeated.
 * With an import the alias does not match, the panel would be ready at once.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { act } from 'react';
import { IfcParser } from '@ifc-lite/parser';
import { setLocale } from '@/i18n';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { useViewerStore } from '@/store';
import { cleanup, click, render, waitFor } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

for (const key of ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth']) {
  Object.defineProperty(HTMLElement.prototype, key, { configurable: true, value: 600 });
}

// Vite defines `__dirname` for its config files.
Object.assign(globalThis, { __dirname: fileURLToPath(new URL('../../../../', import.meta.url)) });
const { viewerAliases } = await import('../../../../vite-aliases');
const aliases = new Map(Object.entries(viewerAliases).filter(([key]) => key.startsWith('@/components/viewer/hierarchy/')));
let offline = true;
let requests = 0;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('/nonSpatialTreeBuilders.impl.js')) {
    requests++;
    if (offline) throw new TypeError('Failed to fetch dynamically imported module');
  }
  const alias = aliases.get(specifier);
  return nextResolve(alias ? pathToFileURL(alias).href : specifier, context);
} });
const { HierarchyPanel } = await import('../HierarchyPanel.js');

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });
after(() => hooks.deregister());

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('a.ifc','2020-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCGROUP('0Group0000000000000001',$,'Escape route',$,$);
#11=IFCWALL('0Wall00000000000000001',$,'Fence',$,$,$,$,$,$);
#12=IFCRELASSIGNSTOGROUP('0Rel000000000000000001',$,$,$,(#11),$,#10);
ENDSEC;
END-ISO-10303-21;`;

it('a grouping whose builders did not load says so, and Retry loads them', async () => {
  setLocale('en');
  const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(MODEL).buffer, { disableWorkerScan: true });
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), maxExpressId: 12, ifcDataStore }), hierarchyMode: 'spatial' });
  const ui = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);
  assert.equal(requests, 0, 'the default tab needs no grouping builder');

  act(() => useViewerStore.setState({ hierarchyMode: 'groups' }));
  assert.equal(ui.querySelector('[role="tree"]')?.getAttribute('aria-busy'), 'true', 'the builders are not part of the panel');
  const failed = () => ui.textContent?.includes('Unable to load this grouping') === true;
  await waitFor(failed, 'the failed load is shown');
  assert.equal(requests, 1);

  const retry = () => {
    const button = [...ui.querySelectorAll('button')].find((b) => b.textContent === 'Retry');
    assert.ok(button);
    click(button);
  };
  retry();
  assert.equal(failed(), false, 'a new attempt is under way');
  await waitFor(failed, 'a second failure is shown too');
  assert.equal(requests, 2, 'Retry asks for the module again');

  offline = false;
  retry();
  await waitFor(() => ui.textContent?.includes('Escape route') === true, 'the groups are listed');
  assert.equal(ui.querySelector('[role="tree"]')?.getAttribute('aria-busy'), 'false');
});
