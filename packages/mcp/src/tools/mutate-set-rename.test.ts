/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15089 Step 1 MCP test: `entity_set_attribute` refuses renaming a set record
 * with pending edits, leaves state unchanged, and succeeds after `mutation_undo`.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModel } from '../loader.js';
import { mutationTools } from './mutate.js';

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0aaaaaaaaaaaaaaaaaaaaa',$,'Wall',$,$,$,$,$,.STANDARD.);
#2=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
#3=IFCPROPERTYSET('0bbbbbbbbbbbbbbbbbbbbb',$,'P',$,(#2));
#4=IFCRELDEFINESBYPROPERTIES('0ccccccccccccccccccccc',$,$,$,(#1),#3);
ENDSEC;
END-ISO-10303-21;`;

describe('MCP set-rename refusal (#15089 Step 1)', () => {
  it('refuses entity_set_attribute Name on an edited set, preserves state, and succeeds after mutation_undo', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-set-rename-'));
    try {
      const input = join(dir, 'in.ifc');
      await writeFile(input, SOURCE);
      const ctx: ToolContext = {
        registry: new InMemoryModelRegistry(),
        scope: fullScope(),
        progress: NOOP_PROGRESS,
        log: SILENT_LOGGER,
        signal: new AbortController().signal,
        config: { ...DEFAULT_CONFIG, allowedPaths: [dir] },
      };
      const loaded = await loadIfcModel(input, { modelId: 'm' });
      ctx.registry.add(loaded);

      const setProp = mutationTools.find(t => t.name === 'entity_set_property')!;
      const setAttr = mutationTools.find(t => t.name === 'entity_set_attribute')!;
      const undo = mutationTools.find(t => t.name === 'mutation_undo')!;

      expect((await setProp.handler({ model_id: 'm', express_id: 1, pset: 'P', name: 'N', value: 'z' }, ctx)).isError).toBeUndefined();
      await expect(async () => setAttr.handler({ model_id: 'm', express_id: 3, attribute: 'Name', value: 'R' }, ctx)).rejects.toThrow(/#1/);
      expect(loaded.backend.getMutationView()?.getAttributeMutationsForEntity(3)).toEqual([]);

      // Undo the pending edit -> renaming #3 now succeeds.
      expect((await undo.handler({ model_id: 'm' }, ctx)).isError).toBeUndefined();
      expect((await setAttr.handler({ model_id: 'm', express_id: 3, attribute: 'Name', value: 'R' }, ctx)).isError).toBeUndefined();
      expect(loaded.backend.getMutationView()?.getAttributeMutationsForEntity(3)).toEqual([{ name: 'Name', value: 'R' }]);

      // Undo of a rename while an edit is pending on the renamed name returns the warning in MCP output.
      loaded.backend.getMutationView()?.setProperty(1, 'R', 'N', 'after-rename', 0, undefined, true);
      const undoRes = await undo.handler({ model_id: 'm' }, ctx);
      expect(undoRes.isError).toBeUndefined();
      const text = undoRes.content.map(c => ('text' in c ? c.text : '')).join('\n');
      expect(text).toContain('Renamed set "R" (#3) to "P", leaving pending edits (N) on #1 under "R".');
      expect((undoRes.structuredContent as { warnings?: string[] } | undefined)?.warnings).toEqual([
        'Renamed set "R" (#3) to "P", leaving pending edits (N) on #1 under "R".',
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
