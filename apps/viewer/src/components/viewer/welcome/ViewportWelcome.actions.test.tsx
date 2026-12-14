/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, it } from 'node:test';
import { cleanup, click, render, waitFor } from '@/test/render';
import { captureFetch } from '@/test/fetch-stub';
import { resetFeaturesForTest } from '@/lib/features';
import { ViewportWelcomeCard } from '../ViewportWelcomeCard';

const props = {
  webgpu: { supported: true, checking: false },
  onOpenClick: () => assert.fail('the sample must not open the local file picker'),
  onStartBlank: () => assert.fail('the sample must not create a blank project'),
  recentFiles: [],
  loadFile: async () => {},
};

afterEach(() => {
  cleanup();
  resetFeaturesForTest();
});

it('offers the sample immediately after Open and passes the shipped building to the viewer loader', async () => {
  const bytes = readFileSync(new URL('../../../../public/samples/building-architecture.ifc', import.meta.url));
  const request = captureFetch(() => new Response(bytes));
  const files: File[] = [];
  try {
    const card = render(<ViewportWelcomeCard {...props} loadFile={async file => { files.push(file); }} />);
    const [open, sample] = card.querySelectorAll('button');
    assert.match(open.textContent ?? '', /Open model file/);
    assert.match(sample.textContent ?? '', /Explore sample building/);
    click(sample);
    assert.equal(sample.disabled, true);
    await waitFor(() => files.length > 0 && !sample.disabled, 'the demo finishes loading');
    assert.equal(files[0].name, 'building-architecture.ifc');
    assert.equal(files[0].size, bytes.length);
    assert.equal(request.sent.length, 1);
  } finally {
    request.restore();
  }
});

it('does not invite people to explore a sample when the host disables samples', () => {
  resetFeaturesForTest({ default: 'all', disable: ['files.samples'] });
  const card = render(<ViewportWelcomeCard {...props} />);
  assert.doesNotMatch(card.textContent ?? '', /sample building|demo project/i);
  assert.match(card.textContent ?? '', /Open model file/);
});
