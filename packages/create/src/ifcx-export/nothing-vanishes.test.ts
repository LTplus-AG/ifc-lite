/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `issues` names everything that is not in the export. Every node of two files is edited in one step at a time: what
 * an edit adds has to change the output or the report, and an edge or node that an edit breaks has to be reported.
 */

import { describe, expect, it } from 'vitest';
import type { IfcxFile, IfcxNode } from '@ifc-lite/ifcx';
import { catalogExample, house, moved, node, TETRAHEDRON } from './__test__/ifcx-models.oracle.js';
import { exportParametricIfcx } from './export-parametric-ifcx.js';

const CLASS = 'bsi::ifc::class';
const MESH = 'usd::usdgeom::mesh';
const TRANSFORM = 'usd::xformop';
const IFC = 'ifcxparam::ifc';

interface Edit {
  name: string;
  /** Changes the node, and returns nodes to add. `undefined` where the edit does not apply. */
  apply: (at: IfcxNode, file: IfcxFile) => IfcxNode[] | undefined;
}

const attribute = (key: string, value: unknown): Edit => ({
  name: `attribute ${key}`,
  apply: at => {
    if (JSON.stringify(at.attributes?.[key]) === JSON.stringify(value)) return undefined;
    at.attributes = { ...at.attributes, [key]: value };
    return [];
  },
});
const child = (name: string, added: IfcxNode[], path = 'added'): Edit => ({
  name: `child ${name}`,
  apply: at => {
    at.children = { ...at.children, [name]: path };
    return structuredClone(added);
  },
});
const inherit = (edge: string, added: IfcxNode[], path = 'added'): Edit => ({
  name: `inherits ${edge}`,
  apply: at => {
    at.inherits = { ...at.inherits, [edge]: path };
    return structuredClone(added);
  },
});

const ADDITIONS: Edit[] = [
  attribute('org.example::prop::Extra', 1), attribute('org.example::note', { a: 1 }), attribute(MESH, TETRAHEDRON),
  attribute(TRANSFORM, { transform: moved(9, 0, 0) }), attribute('bsi::ifc::presentation::diffuseColor', [1, 0, 0]),
  attribute('bsi::ifc::prop::TypeName', 'Other'), attribute('ifcxparam::row', 'other'), attribute('ifcxparam::catalog', { articleNumber: 'A-1' }),
  attribute('ifcxparam::value::org.example::thing::width', 2), attribute('ifclite::materials', ['OTHER']),
  attribute('ifcxparam::stale', { status: 'stale' }), attribute('ifcxparam::stale', { status: 'unheard of' }),
  attribute(IFC, { type: { Description: 'extra' } }), attribute(IFC, { occurrence: { Description: 'extra' } }), attribute(IFC, { other: 1 }), attribute(IFC, 'text'),
  attribute('ifcxparam::catalog', { accessories: { extra: {} } }), attribute('ifcxparam::catalog', { colour: 'red' }), attribute('ifcxparam::catalog', 'text'),
  attribute('ifcxparam::classification', [{ system: 'S', code: 'C' }]), attribute('ifcxparam::classification', [{}]), attribute('ifcxparam::classification', {}),
  attribute('bsi::ifc::material', { code: 'STEEL' }), inherit('material', [node('added', undefined, { attributes: { 'bsi::ifc::material': { code: 'STEEL' } } })]),
  child('Prop', [node('added', undefined, { attributes: { 'org.example::prop::Extra': 1 } })]),
  child('Shape', [node('added', undefined, { mesh: true })]), child('Clearance.extra', [node('added', undefined, { mesh: true })]),
  child('Void', [node('added', undefined, { mesh: true })]),
  child('Room', [node('added', 'IfcSpace', { mesh: true })]), child('Valve', [node('added', 'IfcValve', { mesh: true })]),
  child('Group', [node('added', undefined, { children: { Deep: 'deep' } }), node('deep', undefined, { mesh: true })]),
  child('Steel', [node('added', undefined, { attributes: { 'bsi::ifc::material': { code: 'STEEL' } } })]),
  inherit('common', [node('added', undefined, { attributes: { 'org.example::prop::Extra': 1 } })]),
  inherit('otherType', [node('added', 'IfcValve', { attributes: { 'bsi::ifc::prop::TypeName': 'V' } })]),
];
/** Names the child of a node by its path from there, which no composition of layers follows. */
const BY_NAME: Edit = {
  name: 'path of child names',
  apply: at => [node(`${at.path}/${Object.keys(at.children ?? {})[0] ?? 'None'}`, undefined, { attributes: { 'org.example::prop::Extra': 1 } })],
};
/** These lead nowhere, so the output alone cannot show them. */
const BROKEN: Edit[] = [
  child('Steel', [], 'steel'), child('Lost', [], 'nowhere'), inherit('common', [], 'nowhere'), inherit('material', [], 'nowhere'), inherit('otherType', [], 'nowhere'),
  { name: 'child that is the node itself', apply: at => { at.children = { ...at.children, Self: at.path }; return []; } },
  { name: 'class that is not written', apply: at => {
    if (!at.attributes?.[CLASS] || ['IfcSpace', 'IfcProject'].includes((at.attributes[CLASS] as { code: string }).code)) return undefined;
    at.attributes[CLASS] = { code: 'IfcSpace' };
    return [];
  } },
  { name: 'no class', apply: at => {
    // An occurrence has the class of its type.
    if (at.inherits || !at.attributes?.[CLASS] || (at.attributes[CLASS] as { code: string }).code === 'IfcProject') return undefined;
    delete at.attributes[CLASS];
    return [];
  } },
  { name: 'no such node', apply: (at, file) => {
    if ((at.attributes?.[CLASS] as { code: string } | undefined)?.code === 'IfcProject') return undefined;
    file.data = file.data.filter(({ path }) => path !== at.path);
    return [];
  } },
];

type Outcome = { content: string; reports: Set<string> } | 'stopped';
async function outcome(...layers: IfcxFile[]): Promise<Outcome> {
  try {
    const { content, issues } = await exportParametricIfcx(layers, { schema: 'IFC4' });
    return { content: content.slice(content.indexOf('DATA;')), reports: new Set(issues.map(issue => JSON.stringify(issue))) };
  } catch (error) {
    // The export stops at a spatial structure that IFC cannot hold, which says more than a report.
    if (error instanceof Error && /spatial node|IFC has no/.test(error.message)) return 'stopped';
    throw error;
  }
}

/** The edits after which something is gone and `issues` says nothing. `asLayer` has an edit in a second layer. */
async function silent(
  original: IfcxFile, edits: readonly Edit[], isSeen: (before: Exclude<Outcome, 'stopped'>, after: Exclude<Outcome, 'stopped'>) => boolean, asLayer = false,
): Promise<string[]> {
  const before = await outcome(original);
  if (before === 'stopped') throw new Error('The unedited file has to export');
  const found: string[] = [];
  for (const [i, { path }] of original.data.entries()) {
    for (const { name, apply } of edits) {
      const file = structuredClone(original);
      const added = apply(file.data[i], file);
      if (!added) continue;
      file.data.push(...added);
      const after = await (asLayer ? outcome(original, { ...file, data: [file.data[i], ...added] }) : outcome(file));
      if (after !== 'stopped' && !isSeen(before, after)) found.push(`${name} on ${path}`);
    }
  }
  return found;
}
const reported = (before: { reports: Set<string> }, after: { reports: Set<string> }): boolean => [...after.reports].some(report => !before.reports.has(report));

describe.each([['the catalogue example', catalogExample()], ['a house', house()]])('one edit of %s', (_, file) => {
  it('adds nothing that neither the output nor the report shows', async () => {
    expect(await silent(file, ADDITIONS, (before, after) => before.content !== after.content || reported(before, after))).toEqual([]);
  }, 120_000);

  it('adds nothing in a second layer that neither the output nor the report shows', async () => {
    expect(await silent(file, [...ADDITIONS, BY_NAME], (before, after) => before.content !== after.content || reported(before, after), true)).toEqual([]);
  }, 120_000);

  it('breaks no edge and removes no node without a report', async () => {
    expect(await silent(file, BROKEN, reported)).toEqual([]);
  }, 120_000);
});
