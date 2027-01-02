/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { expect, it } from 'vitest';
import * as frame from './world-frame.js';

// #16104. Execute the guide's example so edits to the recipe are tested too.
it('recovers an IFC vertex with both shifts, a mesh origin and millimetre units', () => {
  const guide = readFileSync(new URL('../../../docs/guide/geometry.md', import.meta.url), 'utf8');
  const section = guide.split('### From a mesh vertex to IFC coordinates')[1]?.split('\n### ')[0];
  const example = section?.match(/```typescript\n([\s\S]*?)\n```/)?.[1];
  if (!example) throw new Error('Missing geometry guide coordinate example');
  const { outputText } = transpileModule(example, {
    compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.CommonJS },
  });
  const mesh = { origin: [10, 20, 30], positions: Float32Array.of(0, 0, 0, 1, 2, 3) };
  const info = {
    originShift: { x: 100, y: 200, z: 300 },
    wasmRtcOffset: { x: 2600000, y: 1200000, z: 400 },
    lengthUnitScale: 0.001,
  };
  const result: unknown = runInNewContext(outputText + '\nifcVertex(mesh, 1, info)', {
    mesh, info, exports: {},
    require(name: string) {
      if (name !== '@ifc-lite/geometry/world-frame') throw new Error('Unexpected import ' + name);
      return frame;
    },
  }, { timeout: 1000 });
  // Render (11, 22, 33) plus the Y-up shift gives (111, 222, 333).
  // In IFC axes that is (111, -333, 222), before restoring the IFC translation.
  expect(result).toEqual({
    metres: [2600111, 1199667, 622],
    projectUnits: [2600111000, 1199667000, 622000],
  });
});
