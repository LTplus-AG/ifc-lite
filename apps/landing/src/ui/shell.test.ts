/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, mock, test } from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const [, script = ''] = /<script>([\s\S]*?)<\/script>/.exec(html) ?? [];

/** Runs the script in the head as a browser does, before the page's own script. */
function shell({ webgl = true, hash = '' } = {}) {
  const classes = new Set<string>();
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const scrolled: string[] = [];
  const page: Record<string, unknown> = {
    console, setTimeout, clearTimeout,
    localStorage: { getItem: () => null },
    location: { hash },
    document: {
      documentElement: { dataset: {}, classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) } },
      getElementById: (id: string) => ({ scrollIntoView: () => scrolled.push(id) }),
    },
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
    removeEventListener: (type: string, listener: (event: unknown) => void) => listeners.get(type)?.delete(listener),
  };
  if (webgl) page.WebGL2RenderingContext = class {};
  page.window = page;
  runInNewContext(script, page);
  const fire = (type: string, tagName?: string): void => listeners.get(type)?.forEach((listener) => listener({ target: { tagName } }));
  return { classes, scrolled, fire };
}

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout'] });
});

test('without the page\'s script every sheet is shown again', () => {
  const { classes } = shell();
  assert.ok(classes.has('world'));
  mock.timers.tick(10_000);
  assert.ok(!classes.has('world'));
  assert.ok(classes.has('gave-up'), 'which offers to try the picture again');
});

test('a script that cannot be loaded gives the plain document at once, at the sheet in the address', () => {
  const { classes, scrolled, fire } = shell({ hash: '#storey-how' });
  fire('error', 'IMG');
  assert.ok(classes.has('world'));
  fire('error', 'SCRIPT');
  assert.ok(!classes.has('world'));
  assert.deepEqual(scrolled, ['storey-how']);
});

test('once the page\'s script has reported in, the shell leaves the page to it', () => {
  const { classes, fire } = shell();
  fire('page-script');
  fire('error', 'SCRIPT');
  mock.timers.tick(60_000);
  assert.ok(classes.has('world'));
});

test('a browser without WebGL gets the plain document from the start', () => {
  const { classes } = shell({ webgl: false });
  assert.ok(!classes.has('world'));
  assert.ok(!classes.has('gave-up'), 'there is nothing to try again');
});
