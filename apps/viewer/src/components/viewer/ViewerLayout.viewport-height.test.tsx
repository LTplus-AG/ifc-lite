/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
Object.assign(globalThis, { __APP_VERSION__: '0.0.0-test' });
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';
import { cleanup } from '@/test/render.js';
import { renderViewerLayout } from '@/test/viewer-layout-harness.js';
import { useViewerStore } from '@/store';
import { formFactorState } from '@/test/form-factor-state';

const HERE = dirname(fileURLToPath(import.meta.url));
const VIEWER_SRC = join(HERE, '../..');
afterEach(() => cleanup());

describe('ViewerLayout viewport height', () => {
  it('resolves the rendered shell height to 100dvh in compiled Tailwind CSS', async () => {
    const { css } = await postcss([tailwindcss()]).process(
      '@import "../../index.css";\n@source "./ViewerLayout.tsx";\n',
      { from: join(HERE, 'viewer-height.probe.css'), to: undefined },
    );
    useViewerStore.setState({ models: new Map(), ...formFactorState(false), leftPanelCollapsed: true, rightPanelCollapsed: true });
    const shell = renderViewerLayout().querySelector('header')?.parentElement;
    assert.ok(shell, 'ViewerLayout shell rendered');
    const classes = new Set(shell.classList);
    let winningHeight: string | undefined;
    postcss.parse(css).walkAtRules('layer', (layer) => {
      for (const node of layer.nodes ?? [])
        if (node.type === 'rule' && node.selector.startsWith('.') && classes.has(node.selector.slice(1)))
          node.walkDecls('height', (decl) => { winningHeight = decl.value.trim(); });
    });
    assert.equal(winningHeight, '100dvh');
  });

  it('forbids pairing h-screen and h-dvh on the same className line in viewer sources', () => {
    const offenders: string[] = [];
    const scan = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) { scan(full); continue; }
        if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
        readFileSync(full, 'utf8').split('\n').forEach((line, idx) => {
          // @source-text-assertion-ok guards viewer sources against conflicting h-screen + h-dvh pairs
          if (/\bclassName\b/.test(line) && /\bh-screen\b/.test(line) && /\bh-dvh\b/.test(line))
            offenders.push(`${relative(VIEWER_SRC, full).replaceAll('\\', '/')}:${idx + 1}`);
        });
      }
    };
    scan(VIEWER_SRC);
    assert.deepEqual(offenders, []);
  });
});
