/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** "Clear all" clears at once; Undo in the notice brings the measurements back. */
import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Toaster } from '@/components/ui/toast';
import { cleanup, click, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore, type ViewerState } from '@/store';
import { useClearMeasurements } from './useClearMeasurements.js';

const point = (x: number) => ({ x, y: 0, z: 0, screenX: 0, screenY: 0 });
const measured = (id: string) => ({ id, start: point(0), end: point(1), distance: 1 }) as unknown as ViewerState['measurements'][number];
function Clear() {
  const clear = useClearMeasurements();
  return <><button type="button" onClick={clear}>clear</button><Toaster /></>;
}
const ids = () => useViewerStore.getState().measurements.map((m) => m.id);
const button = (host: ParentNode, text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text);
afterEach(() => { cleanup(); useViewerStore.setState({ measurements: [], models: new Map(), activeModelId: null }); });

describe('Clear all measurements', () => {
  it('undo brings them back and keeps what was measured since', () => {
    useViewerStore.setState({ ...fixtureModels(fixtureModel('m')), measurements: [measured('a'), measured('b')] });
    const host = render(<Clear />);
    click(button(host, 'clear')!);
    assert.deepEqual(ids(), []);
    assert.match(document.body.textContent ?? '', /2 measurements cleared/);
    useViewerStore.setState({ measurements: [measured('c')] });
    click(button(document.body, 'Undo')!);
    assert.deepEqual(ids(), ['a', 'b', 'c']);
  });

  it('undo does nothing once the measured model is gone', () => {
    useViewerStore.setState({ ...fixtureModels(fixtureModel('m')), measurements: [measured('a')] });
    const host = render(<Clear />);
    click(button(host, 'clear')!);
    useViewerStore.setState({ models: new Map() });
    click(button(document.body, 'Undo')!);
    assert.deepEqual(ids(), []);
  });
});
