/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The playground's file lists live outside React. Copied into state by an
 * effect, a file that arrived between the first render and that effect was
 * missing until the next change (#13381).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, useLayoutEffect } from 'react';
import { cleanup, render } from '@/test/render.js';
import { playgroundFiles, usePlaygroundFiles } from './playground-files';
import { playgroundUploads, usePlaygroundUploads } from './playground-uploads';

const write = (filename: string) => playgroundFiles.add({
  filename, mimeType: 'text/plain', size: 1, blob: new Blob(['x']), source: 'test',
});

afterEach(() => {
  cleanup();
  playgroundFiles.clear();
  playgroundUploads.clear();
});

test('#13381 a file written while the panel mounts is listed', () => {
  function Panel() {
    const files = usePlaygroundFiles();
    useLayoutEffect(() => { write('first.bcf'); }, []);
    return <p>{files.map((file) => file.filename).join(',')}</p>;
  }
  const root = render(<Panel />);
  assert.equal(root.textContent, 'first.bcf');

  act(() => { write('second.bcf'); });
  assert.equal(root.textContent, 'second.bcf,first.bcf');
});

test('#13381 an upload removed while the panel mounts is no longer listed', async () => {
  await playgroundUploads.add(new File(['<ids/>'], 'rules.ids'));
  function Panel() {
    const uploads = usePlaygroundUploads();
    useLayoutEffect(() => { playgroundUploads.remove('rules.ids'); }, []);
    return <p>{uploads.map((upload) => upload.name).join(',')}</p>;
  }
  assert.equal(render(<Panel />).textContent, '');
});
