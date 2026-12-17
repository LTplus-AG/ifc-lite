/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral coverage for DataConnector's extracted upload, preview,
 * match-stats, and dialog-chrome sections (#13380).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { act } from 'react';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { setLocale } from '@/i18n';
import { useViewerStore } from '@/store';
import { advance, cleanup, click, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { DataConnector } from './DataConnector.js';

const GUID_MATCHED = '2O2Fr$t4X7Zf8NOew3FLOH';
const GUID_MISSING = '2O2Fr$t4X7Zf8NOew3ZZZZ';
const originalState = useViewerStore.getState();

function seedModel() {
  const view = new MutablePropertyView(null, 'model-a');
  useViewerStore.setState({
    ...originalState,
    ...fixtureModels(
      fixtureModel('model-a', {
        entities: [{ expressId: 40, type: 'IfcWall', name: 'Wall 1', globalId: GUID_MATCHED }],
      }),
    ),
    mutationViews: new Map([['model-a', view]]),
    collabRole: null,
    editEnabled: true,
  });
}

async function openConnector(container: HTMLElement) {
  click([...container.querySelectorAll('button')].find((b) => b.textContent === 'Open')!);
  await advance(0);
}

async function uploadCsv(text: string, name = 'walls.csv') {
  const input = document.body.querySelector<HTMLInputElement>('input[type="file"]');
  assert.ok(input, 'CSV file input renders');
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [new File([text], name, { type: 'text/csv' })],
  });
  act(() => {
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  await advance(50);
}

beforeEach(() => {
  setLocale('en');
  seedModel();
});

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

describe('DataConnector upload, preview, and match results (#13380)', () => {
  it('renders CSV preview rows, runs match preview, and reports matched and unmatched counts', async () => {
    const container = render(<DataConnector trigger={<button>Open</button>} />);
    await openConnector(container);

    await uploadCsv(`GlobalId,FireRating\n${GUID_MATCHED},REI60\n${GUID_MISSING},REI90\n`);

    assert.ok(document.body.textContent?.includes('walls.csv'), 'uploaded filename badge renders');
    assert.ok(document.body.textContent?.includes('REI60'), 'CSV preview table renders cell values');

    const previewBtn = [...document.body.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Preview Matches'),
    );
    assert.ok(previewBtn && !previewBtn.disabled, 'Preview Matches button is enabled after CSV upload');
    click(previewBtn);
    await advance(20);

    assert.ok(document.body.textContent?.includes('1 matched'), 'match results report 1 matched row');
    assert.ok(document.body.textContent?.includes('1 unmatched'), 'match results report 1 unmatched row');
    const importBtn = [...document.body.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Import 1 row'),
    );
    assert.ok(importBtn && !importBtn.disabled, 'footer Import button reflects matched row count');
  });

  it('shows a destructive alert when a header-only CSV has no data rows', async () => {
    const container = render(<DataConnector trigger={<button>Open</button>} />);
    await openConnector(container);

    await uploadCsv('GlobalId,FireRating\n', 'empty.csv');

    assert.ok(
      document.body.textContent?.includes('CSV must have at least a header row and one data row'),
      'empty CSV surfaces parse error alert',
    );
  });
});
