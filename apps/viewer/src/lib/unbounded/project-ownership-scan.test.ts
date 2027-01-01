/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RelationshipType } from '@ifc-lite/data';
import { resolveOwningIfcProjectId } from '@ifc-lite/parser';
import { requiredModule } from '@/i18n/__tests__/required-module.js';

const ownership = () => requiredModule(() => import('./project-ownership-scan.js'), 'read-only streaming tells which project owns an element');

const WINDOW = 8 * 1024 * 1024;
const fileOf = (records: readonly string[]) =>
  new File([`ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n${records.join('\n')}\nENDSEC;END-ISO-10303-21;`], 'merged.ifc');
const refs = (ids: readonly number[]) => `(${ids.map(id => `#${id}`).join()})`;
const aggregates = (id: number, relating: number, related: readonly number[]) => `#${id}=IFCRELAGGREGATES('g',$,$,$,#${relating},${refs(related)});`;

/** The project of each of `ids`, `undefined` when no relation names it. Class 7 + n is the project at n. */
async function owners(records: readonly string[], projects: readonly number[], ids: readonly number[]) {
  const { readOwnershipEdges, classifyOwners } = await ownership();
  const edges = await readOwnershipEdges(fileOf(records));
  assert.ok(edges);
  const owned = classifyOwners(edges, projects, projects.map((_, i) => 7 + i));
  const classes = new Map(Array.from(owned.ids, (id, i) => [id, owned.classes[i]!]));
  return ids.map(id => classes.has(id) ? projects[classes.get(id)! - 7] ?? 'no project' : undefined);
}

describe('the project of each element of a streamed file (#14634)', () => {
  it('is the one a parsed file gives it, for every kind of relation and any graph', async () => {
    let seed = 14634;
    const random = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
    // How each relation is written: the keyword, and its arguments for a relating and a related entity.
    const kinds: Array<[RelationshipType, string, (relating: number, related: number) => string]> = [
      [RelationshipType.ContainsElements, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', (a, b) => `(#${b}),#${a}`],
      [RelationshipType.Aggregates, 'IFCRELAGGREGATES', (a, b) => `#${a},(#${b})`],
      [RelationshipType.Aggregates, 'IFCRELNESTS', (a, b) => `#${a},(#${b})`],
      [RelationshipType.VoidsElement, 'IFCRELVOIDSELEMENT', (a, b) => `#${a},#${b}`],
      [RelationshipType.FillsElement, 'IFCRELFILLSELEMENT', (a, b) => `#${a},#${b}`],
      [RelationshipType.Declares, 'IFCRELDECLARES', (a, b) => `#${a},(#${b})`],
      [RelationshipType.AssignsToGroup, 'IFCRELASSIGNSTOGROUP', (a, b) => `(#${b}),$,#${a}`],
      [RelationshipType.DefinesByType, 'IFCRELDEFINESBYTYPE', (a, b) => `(#${b}),#${a}`],
      [RelationshipType.ServicesBuildings, 'IFCRELSERVICESBUILDINGS', (a, b) => `#${a},(#${b})`],
    ];
    const projects = [50, 9, 30], ids = Array.from({ length: 60 }, (_, i) => i + 1), found = new Set<unknown>();
    for (let round = 0; round < 60; round++) {
      const records: string[] = [], edges: Array<[RelationshipType, number, number]> = [];
      for (let i = 0; i < 45; i++) {
        const [type, keyword, args] = kinds[random(kinds.length)]!, relating = random(60) + 1, related = random(60) + 1;
        if (relating === related) continue;
        records.push(`#${1000 + i}=${keyword}('g',$,$,$,${args(relating, related)});`);
        edges.push([type, relating, related]);
      }
      const named = new Set<number>(projects), seen: RelationshipType[] = [];
      const expected = ids.map(start => resolveOwningIfcProjectId({ byId: new Map<number, never>(), byType: new Map([['IFCPROJECT', projects]]) }, {
        getRelated(id, type, direction) {
          seen.push(type);
          // From an occurrence to its type, as the geometry engine goes, and only for the element itself.
          if (type === RelationshipType.DefinesByType) return id === start ? edges.flatMap(([t, a, b]) => t === type && b === id ? [a] : []) : [];
          return edges.flatMap(([t, a, b]) => t !== type ? [] : direction === 'forward' ? (a === id ? [b] : []) : b === id ? [a] : []);
        },
      }, start));
      assert.ok(kinds.every(([type]) => seen.includes(type)), 'the rule asks for every relation above');
      for (const [type, relating, related] of edges) named.add(type === RelationshipType.ServicesBuildings ? relating : related);
      const actual = await owners(records, projects, ids);
      for (const [i, id] of ids.entries()) {
        // One that no relation leads from has no project either way.
        if (!named.has(id)) assert.deepEqual([actual[i], expected[i]], [undefined, undefined], `#${id} in round ${round}`);
        // Class 0 is the first project: what the rule cannot place belongs to it.
        else assert.equal(actual[i], expected[i] ?? 'no project', `#${id} in round ${round}: ${records.join('')}`);
        found.add(actual[i]);
      }
    }
    assert.deepEqual(found, new Set([...projects, 'no project', undefined]), 'premise: every outcome occurred');
  });

  it('reads records that go over from one window of the file to the next, and those longer than one', async () => {
    const pad = (id: number, bytes: number) => `#${id}=IFCLABEL('${'x'.repeat(bytes)}');`;
    for (const shift of [0, 1, 2, 9, 20, 35, 52]) {
      const head = fileOf([]).size - 'ENDSEC;END-ISO-10303-21;\n'.length + 2;
      assert.deepEqual(await owners([pad(90, WINDOW - head - 18 - shift), aggregates(91, 2, [20]), aggregates(92, 1, [10])], [1, 2], [10, 20]), [1, 2], `shift ${shift}`);
    }
    assert.deepEqual(await owners([aggregates(91, 2, [20]), pad(90, 2 * WINDOW + 5), aggregates(92, 2, [10])], [1, 2], [10, 20]), [2, 2]);
  });

  it('goes on behind any length of text without a record that counts', async () => {
    const { readOwnershipEdges } = await ownership();
    const row = (text: string) => text.repeat(Math.ceil(WINDOW / text.length));
    // As long as what may stay open of one record, and more: removed records, numbers beyond 32 bits, a comment.
    const found: Record<string, unknown> = {}, right = { owners: [[2], [2], []], readOnce: true };
    for (const [name, text] of Object.entries({
      spaces: [row(' ')], numbers: [row(`#5000000000=IFCLABEL('${'x'.repeat(4000)}');\n`)],
      comment: [row("it's #93=IFCRELAGGREGATES('g',$,$,$,#1,(#23)); "), '*/'],
    })) {
      const parts = [`ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;${aggregates(91, 2, [20])}${name === 'comment' ? '/*' : ''}`,
        ...Array<string>(9).fill(text[0]!), text[1] ?? '', aggregates(92, 2, [10]), 'ENDSEC;END-ISO-10303-21;'];
      let read = 0;
      const file = new File(parts, 'long.ifc'), edges = await readOwnershipEdges({
        size: file.size, slice: (start, end) => { read += end! - start!; return file.slice(start, end); },
      });
      found[name] = edges && { owners: [20, 10, 23].map(id => edges.byType.get(RelationshipType.Aggregates)!.valuesOf(id)), readOnce: read === file.size };
    }
    assert.deepEqual(found, { spaces: right, numbers: right, comment: right });
  });

  it('finds the end of a comment on the edge of a window', async () => {
    const head = fileOf([]).size - 'ENDSEC;END-ISO-10303-21;\n'.length + 1;
    for (const shift of [0, 1, 2, 3, 4]) {
      const comment = `/*${' '.repeat(WINDOW - head - 2 - shift)}*/`;
      assert.deepEqual(await owners([`${comment}${aggregates(91, 2, [20])}`], [1, 2], [20]), [2], `shift ${shift}`);
    }
  });

  it('tells from the start and the end of a file only what they say', async () => {
    const { readPartialEdges, classifyOwners } = await ownership();
    assert.ok(readPartialEdges, 'there is a reader for the two parts');
    const bytes = (text: string) => new TextEncoder().encode(text);
    const head = bytes(`ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;${aggregates(91, 2, [20])}${aggregates(92, 20, [21])}${aggregates(93, 40, [41])}${aggregates(94, 3, [30])}#95=IFCRELAGG`);
    // Project 3 has units that are not known yet, and nothing places 40.
    const owned = (tail: string) => {
      const { ids, classes } = classifyOwners(readPartialEdges(head, bytes(tail), new Uint8Array(3)), [1, 2, 3], [0, 1, undefined], { partial: true });
      return Array.from(ids, (id, i) => [id, classes[i]]);
    };
    assert.deepEqual(owned(`x);${aggregates(96, 1, [50])}`), [[1, 0], [2, 1], [20, 1], [21, 1], [50, 0]]);
    assert.deepEqual(owned(`x');${aggregates(96, 1, [50])}#97=IFCLABEL('y');`), [[1, 0], [2, 1], [20, 1], [21, 1]], 'the end may begin inside a text');
    assert.deepEqual(owned(`x');\n${aggregates(96, 1, [50])}#97=IFCLABEL('y');`), [[1, 0], [2, 1], [20, 1], [21, 1], [50, 0]], 'then it counts from the next line');
  });

  it('reads any spelling of a record, and no relation inside a text or a comment', async () => {
    assert.deepEqual(await owners([
      '#91 = /* x */ IfcRelAggregates ( \'a;(#1)\' , $, $, $, #2, ( #20,\n #21 ) ) ;',
      "/* #92=IFCRELAGGREGATES('g',$,$,$,#1,(#22)); */", "#93=IFCLABEL('#94=IFCRELAGGREGATES($,$,$,$,#1,(#23));');",
    ], [1, 2], [20, 21, 22, 23]), [2, 2, undefined, undefined]);
  });

  it('gives up beyond its limit, and not before', async () => {
    const { readOwnershipEdges } = await ownership();
    const file = fileOf([aggregates(91, 2, [20, 21]), aggregates(92, 1, [10])]);
    assert.ok(await readOwnershipEdges(file, 3));
    assert.equal(await readOwnershipEdges(file, 2), null);
  });
});
