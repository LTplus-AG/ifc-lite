/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the page says about a file before it is sent. */

import { afterEach, expect, it, vi } from 'vitest';
import { certifyPage } from '../src/pages/certify.js';

interface Fake { tag: string; children: unknown[] }
const page = vi.hoisted(() => ({ pick: undefined as ((file: File) => void) | undefined }));

/** There is no DOM here, so elements are plain objects. */
vi.mock('../src/dom.js', () => ({
  bytes: (size: number) => `${size} bytes`,
  h: (tag: string, _attributes: unknown, ...children: unknown[]): Fake => ({ tag, children }),
  fill: (host: Fake, ...children: unknown[]) => { host.children = children; },
  filePicker: ({ pick }: { pick: (file: File) => void }): Fake => { page.pick = pick; return { tag: 'picker', children: [] }; },
}));
vi.mock('../src/certify/result.js', () => ({ resultView: () => undefined }));

const text = (node: unknown): string => (typeof node === 'string' ? node : node ? (node as Fake).children.map(text).join('') : '');

afterEach(() => vi.unstubAllGlobals());

it('says what happens to a file, and sends nothing before the button is pressed', async () => {
  const request = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ maxUploadBytes: 1000, comparison: false, ephemeralKey: false }));
  vi.stubGlobal('fetch', request);
  const view = certifyPage();
  page.pick!(new File(['ISO-10303-21;\nEND-ISO-10303-21;\n'], 'house.ifc'));
  await vi.waitFor(() => expect(text(view)).toContain('Send 32 bytes and check'));
  expect(text(view)).toContain('Nothing has been sent yet. For the check the file goes to our server, which reads it in memory. '
    + 'We do not save the file or the result. The server may put parts of its memory on its own disk.');
  expect(request.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([['/api/health', undefined]]);
});
