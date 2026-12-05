/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IfcApplication declares UR1 (ApplicationIdentifier) and UR2 (ApplicationFullName,
 * Version), so a merged file may not write two applications sharing them.
 */

import { describe, it, expect } from 'vitest';
import { MergedExporter, type MergeModelInput } from './merged-exporter.js';
import { asSourceBytes, type IfcDataStore } from '@ifc-lite/parser';

type Entry = [number, string, string];

function model(id: string, entries: Entry[]): MergeModelInput {
  const encoder = new TextEncoder();
  const byId = new Map<number, unknown>();
  const byType = new Map<string, number[]>();
  const parts: Uint8Array[] = [];
  let offset = 0;
  for (const [expressId, type, text] of entries) {
    const bytes = encoder.encode(text);
    const upper = type.toUpperCase();
    byId.set(expressId, { expressId, type: upper, byteOffset: offset, byteLength: bytes.byteLength, lineNumber: 0 });
    byType.set(upper, [...(byType.get(upper) ?? []), expressId]);
    parts.push(bytes);
    offset += bytes.byteLength;
  }
  const source = new Uint8Array(offset);
  let at = 0;
  for (const part of parts) { source.set(part, at); at += part.byteLength; }
  const dataStore = { fileSize: offset, schemaVersion: 'IFC4', entityCount: entries.length, parseTime: 0,
    source: asSourceBytes(source), entityIndex: { byId, byType } } as unknown as IfcDataStore;
  return { id, name: id, dataStore };
}

const g = (label: string) => (label + '0'.repeat(22)).slice(0, 22);

/** One file: project, owner history naming an application, a wall owned by it. */
function file(tag: string, app: string, developer: string, extra: Entry[] = []): Entry[] {
  return [
    [1, 'IFCPROJECT', `#1=IFCPROJECT('${g(tag + 'p')}',#2,'P',$,$,$,$,$,$);`],
    [2, 'IFCOWNERHISTORY', `#2=IFCOWNERHISTORY(#3,#5,$,.ADDED.,1,#3,#5,1);`],
    [3, 'IFCPERSONANDORGANIZATION', `#3=IFCPERSONANDORGANIZATION(#4,#7,$);`],
    [4, 'IFCPERSON', `#4=IFCPERSON('u${tag}',$,$,$,$,$,$,$);`],
    [5, 'IFCAPPLICATION', `#5=IFCAPPLICATION(#6,${app});`],
    [6, 'IFCORGANIZATION', `#6=IFCORGANIZATION($,'${developer}',$,$,$);`],
    [7, 'IFCORGANIZATION', `#7=IFCORGANIZATION($,'Owner ${tag}',$,$,$);`],
    [8, 'IFCWALL', `#8=IFCWALL('${g(tag + 'w')}',#2,'W${tag}',$,$,$,$,$);`],
    ...extra,
  ];
}

const SKETCHUP = "'5.3.3','IFC manager for sketchup','su_ifcmanager'";

async function merged(models: MergeModelInput[]): Promise<string> {
  const { content } = await new MergedExporter(models).exportAsync({ schema: 'IFC4', projectStrategy: 'keep-first' });
  return new TextDecoder().decode(content);
}

async function mergedVisible(models: MergeModelInput[], hidden?: Map<string, Set<number>>, isolated?: Map<string, Set<number>>): Promise<string> {
  const { content } = await new MergedExporter(models).exportAsync({ schema: 'IFC4', projectStrategy: 'keep-first', visibleOnly: true,
    hiddenEntityIdsByModel: hidden, isolatedEntityIdsByModel: isolated });
  return new TextDecoder().decode(content);
}

const lines = (text: string, type: string) => text.split('\n').filter(l => new RegExp(`^#\\d+=${type}\\(`).test(l));
function dangling(text: string): number[] {
  const defined = new Set([...text.matchAll(/(^|\n)#(\d+)=/g)].map(m => +m[2]));
  return [...new Set([...text.matchAll(/#(\d+)/g)].map(m => +m[1]).filter(id => !defined.has(id)))];
}
describe('merged IfcApplication uniqueness', () => {
  it('writes an application repeated by a second file once, and points both owner histories at it', async () => {
    const out = await merged([model('a', file('a', SKETCHUP, 'BIM-Tools')), model('b', file('b', SKETCHUP, 'BIM-Tools'))]);
    const apps = lines(out, 'IFCAPPLICATION');
    expect(apps).toHaveLength(1);
    const appId = /^#(\d+)=/.exec(apps[0])![1];
    const histories = lines(out, 'IFCOWNERHISTORY');
    expect(histories).toHaveLength(2);
    for (const h of histories) expect(h).toContain(`,#${appId},`);
    expect(dangling(out)).toEqual([]);
  });

  it('keeps the first developer, and still writes the organization of a repeat that names a different one', async () => {
    const out = await merged([model('a', file('a', SKETCHUP, 'BIM-Tools')), model('b', file('b', SKETCHUP, 'Other Vendor'))]);
    expect(lines(out, 'IFCAPPLICATION')).toHaveLength(1);
    const first = /^#(\d+)=/.exec(lines(out, 'IFCORGANIZATION').find(l => l.includes("'BIM-Tools'"))!)![1];
    expect(lines(out, 'IFCAPPLICATION')[0]).toContain(`(#${first},`);
    expect(out).toContain("'Other Vendor'");
    expect(dangling(out)).toEqual([]);
  });

  it('keeps two applications that differ in identifier and name', async () => {
    const other = "'1.0','Other Tool','other_tool'";
    const out = await merged([model('a', file('a', SKETCHUP, 'BIM-Tools')), model('b', file('b', other, 'BIM-Tools'))]);
    expect(lines(out, 'IFCAPPLICATION')).toHaveLength(2);
    expect(dangling(out)).toEqual([]);
  });

  it('does not unify applications sharing only the identifier (no rename is invented)', async () => {
    const newer = "'6.0.0','IFC manager for sketchup','su_ifcmanager'";
    const out = await merged([model('a', file('a', SKETCHUP, 'BIM-Tools')), model('b', file('b', newer, 'BIM-Tools'))]);
    expect(lines(out, 'IFCAPPLICATION')).toHaveLength(2);
  });

  it('leaves a single file untouched, repeats inside it included', async () => {
    const twin: Entry[] = [[9, 'IFCAPPLICATION', `#9=IFCAPPLICATION(#6,${SKETCHUP});`]];
    const out = await merged([model('a', file('a', SKETCHUP, 'BIM-Tools', twin))]);
    expect(lines(out, 'IFCAPPLICATION')).toHaveLength(2);
  });

  it('writes one application across three files', async () => {
    const out = await merged(['a', 'b', 'c'].map(t => model(t, file(t, SKETCHUP, `Dev ${t}`))));
    expect(lines(out, 'IFCAPPLICATION')).toHaveLength(1);
    expect(lines(out, 'IFCOWNERHISTORY')).toHaveLength(3);
    expect(dangling(out)).toEqual([]);
  });

  it('names no unwritten application when a visibleOnly merge hides every product of the first file', async () => {
    const out = await mergedVisible([model('a', file('a', SKETCHUP, 'BIM-Tools')), model('b', file('b', SKETCHUP, 'BIM-Tools'))],
      new Map([['a', new Set([8])]]));
    expect(lines(out, 'IFCAPPLICATION')).toHaveLength(1);
    expect(dangling(out)).toEqual([]);
  });

  it('does not unify applications whose identifying attributes cannot be read', async () => {
    const stub = "'5.3.3','IFC manager for sketchup'";
    const out = await merged([model('a', file('a', stub, 'BIM-Tools')), model('b', file('b', stub, 'BIM-Tools'))]);
    expect(lines(out, 'IFCAPPLICATION')).toHaveLength(2);
  });

  it('keeps a first-model application with no inbound references as a visibility root', async () => {
    const first = file('a', "'1.0','Other Tool','other_tool'", 'First developer', [
      [9, 'IFCAPPLICATION', `#9=IFCAPPLICATION(#6,${SKETCHUP});`],
    ]);
    const models = [model('a', first), model('b', file('b', SKETCHUP, 'Second developer'))];
    const out = await mergedVisible(models, new Map([['a', new Set([8])]]));
    expect(lines(out, 'IFCAPPLICATION')).toHaveLength(2);
    expect(lines(out, 'IFCAPPLICATION')).toContain(`#9=IFCAPPLICATION(#6,${SKETCHUP});`);
    expect(lines(out, 'IFCOWNERHISTORY').some(line => line.includes(',#9,'))).toBe(true);
    expect(dangling(out)).toEqual([]);
  });
});
