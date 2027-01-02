/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15377: an element or a type can have two property sets of one name. An edit
 * of one of them must leave both in the saved file, each with its own members,
 * description, GlobalId and way of attachment. The Rust half is
 * `rust/export/tests/same_name_sets_15377.rs`; both read the same fixture.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { IfcParser, extractPredefinedPropertySetRefs, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

interface SavedSet { attached: 'own' | 'relationship'; globalId: string; description: string; members: string[] }
const fixture: {
  schemas: Array<'IFC2X3' | 'IFC4'>;
  sources: Record<string, string[]>;
  cases: Array<{ name: string; source: string; mutations: object[]; expected: SavedSet[]; kept?: string[] }>;
} = JSON.parse(readFileSync(fileURLToPath(new URL('../../../rust/export/tests/fixtures/same_name_sets.json', import.meta.url)), 'utf8'));

const refs = (text: string | undefined): string[] => text?.match(/#\d+/g) ?? [];

/** The sets of #20 as the STEP records state them, and the sets that nothing refers to. A GlobalId that `source` does not have is `<new>`. */
function savedSets(step: string, source: string): { sets: SavedSet[]; unreferenced: string[] } {
  const records = new Map([...step.matchAll(/^(#\d+)=(.*);$/gm)].map(([, id, record]) => [id!, record!]));
  const owner = records.get('#20')!;
  const named = new Set<string>();
  const attached: Array<[string, SavedSet['attached']]> = owner.startsWith('IFCWALLTYPE(')
    ? refs(/^IFCWALLTYPE\('[^']*',\$,'[^']*',\$,\$,([^)]*)/.exec(owner)?.[1]).map(id => [id, 'own']) : [];
  for (const record of records.values()) {
    const relation = /^IFCRELDEFINESBYPROPERTIES\(.*,\(([^)]*)\),(#\d+)\)$/.exec(record);
    if (relation) named.add(relation[2]!);
    if (relation && refs(relation[1]).includes('#20')) attached.push([relation[2]!, 'relationship']);
  }
  for (const [id] of attached) named.add(id);
  return {
    sets: attached.map(([id, how]) => {
      const [, globalId, description, members] = /^IFCPROPERTYSET\('([^']*)',\$,'Pset_Same',(\$|'[^']*'),\((.*)\)\)$/.exec(records.get(id) ?? '') ?? [];
      return { attached: how, globalId: globalId && !source.includes(`'${globalId}'`) ? '<new>' : globalId ?? '', description: description ?? '', members: refs(members).map(member => records.get(member) ?? '').sort() };
    }),
    unreferenced: [...records].filter(([id, record]) => record.startsWith('IFCPROPERTYSET(') && !named.has(id)).map(([, record]) => record),
  };
}

describe.each(fixture.schemas)('two property sets of one name in %s (#15377)', schema => {
  it.each(fixture.cases)('$name', async ({ source, mutations, expected, kept }) => {
    const step = ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('','',(''),(''),'','','');", `FILE_SCHEMA(('${schema}'));`,
      'ENDSEC;', 'DATA;', ...fixture.sources[source]!, 'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n');
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer);
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor((id, current = view, occurrenceId = id) => extractPropertiesOnDemand(store, id, current, occurrenceId));
    view.setPredefinedSetNames((id, occurrenceId, current = view) => extractPredefinedPropertySetRefs(store, id, current, occurrenceId));
    view.importMutations(JSON.stringify({ mutations: mutations.map((mutation, i) => ({ id: `m${i}`, timestamp: 0, modelId: 'model', ...mutation })) }));
    const saved = new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content);

    expect(savedSets(saved, step)).toEqual({ sets: expected, unreferenced: [] });
    const lines = saved.split('\n');
    for (const record of kept ?? []) expect(lines).toContain(record);
  });
});
