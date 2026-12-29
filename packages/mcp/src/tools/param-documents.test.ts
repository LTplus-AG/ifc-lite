/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The rows of the catalog products in an open IFCX model, over the MCP server:
 * a call finds what a definition pins in that model and in the named draft, and
 * in nothing else of the session.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseIfcxJson, stringifyIfcx, type IfcxFile } from '@ifc-lite/ifcx';
import * as crate from 'ifcx-param';
import { MAX_BUNDLE } from 'ifcx-param/tools';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fullScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { loadIfcModelFromBytes } from '../loader.js';
import type { CallToolResult } from '../protocol/index.js';
import { liveToolSession } from '../test/live-tool-session.js';
import { createDraft, getLayerWorkspace, resetLayerWorkspace } from './layer-store.js';
import { paramTools } from './param.js';

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../../../${path}`, import.meta.url)), 'utf8');
const digest = (text: string) => `sha256-${createHash('sha256').update(text).digest('hex')}`;

/** Written by the ifcx-param crate: three wall basins and an elbow, with what they pin. */
const PRODUCTS = parseIfcxJson(read('tests/vectors/ifcx-param/catalog-products.ifcx')) as IfcxFile;
const embedded = (id: string) => PRODUCTS.data.map((n) => n.attributes?.['ifcxparam::definition'])
  .find((text): text is string => typeof text === 'string' && JSON.parse(text).id === id)!;
const BASIN = embedded('example.org/sanitary/wall-basin');
const BASIN_ROWS = embedded('example.org/sanitary/wall-basin-catalog');
const ELBOW = embedded('example.org/pipe/copper-elbow');
/** A reference product of ifcx-param, with the catalog package that holds its rows. */
const VESSEL = read('rust/ifcx-kernel/tests/fixtures/expansion-vessel.json').trimEnd();
const VESSEL_ROWS = read('rust/ifcx-kernel/tests/fixtures/expansion-vessel-catalog.json').trimEnd();

/** An IFCX file whose project embeds `documents`. */
function embedding(...documents: string[]): IfcxFile {
  const names = documents.map((text) => `definition:${digest(text).slice(7)}`);
  return {
    header: PRODUCTS.header, imports: [], schemas: {},
    data: [
      { path: 'project', attributes: { 'bsi::ifc::class': { code: 'IfcProject' } }, children: Object.fromEntries(names.map((name, i) => [name, `document-${i}`])) },
      ...documents.map((text, i) => ({ path: `document-${i}`, attributes: { 'ifcxparam::definition': text } })),
    ],
  };
}

function supplyingMesh(text: string, name = `mesh:${digest(text).slice(7)}`): IfcxFile {
  const file = embedding();
  file.data[0].children = { [name]: 'supplied' };
  file.data.push({ path: 'supplied', attributes: { 'ifcxparam::mesh': text } });
  return file;
}

let session: Awaited<ReturnType<typeof liveToolSession>>;
const structured = (r: CallToolResult) => r.structuredContent as Record<string, unknown>;
const call = async (name: string, args: Record<string, unknown>) => structured(await session.call(name, args));
const open = async (id: string, file: IfcxFile) => session.registry.add(await loadIfcModelFromBytes(new TextEncoder().encode(stringifyIfcx(file, false)), `${id}.ifcx`, id));

/** The source hash of a row, from the evaluator itself with the package given by hand. */
function crateHash(definition: string, rows: string, row: string, representations: string[] = [], beside: Record<string, crate.FlexValue> = {}): string | undefined {
  const { id, version } = JSON.parse(rows) as { id: string; version: string };
  const loaded = crate.load(definition, [rows]);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.diagnostics));
  const node = loaded.document.typeNode(row, {}, { catalog: { package: `${id}@${version}`, digest: digest(rows) }, part: 'values' });
  if (!node.ok) throw new Error(JSON.stringify(node.diagnostics));
  return loaded.document.flex({ ...node.values, ...beside }, { representations, part: 'values' }).sourceHash;
}

beforeAll(() => {
  crate.initSync(readFileSync(fileURLToPath(import.meta.resolve('ifcx-param/wasm'))));
});
beforeEach(async () => {
  resetLayerWorkspace();
  session = await liveToolSession(0, true);
});
afterEach(() => {
  for (const { id } of session.registry.list()) session.registry.remove(id);
});

describe('param_* tools with an open model', () => {
  it('flexes a row of a catalog package to the digest the crate gives', async () => {
    await open('products', PRODUCTS);
    // The file states the hash of a B600 with its bake profile and its material node, so the row's values are the file's.
    const b600Type = PRODUCTS.data.find((n) => n.attributes?.['ifcxparam::row'] === 'B600')!.attributes!;
    const material = b600Type['ifcxparam::value::org.example::sanitary.wall-basin::material'] as { ref: string };
    const stored = PRODUCTS.data.map((n) => (n.attributes?.['ifcxparam::derived'] as { sourceHash?: string } | undefined)?.sourceHash);
    expect(stored).toContain(crateHash(BASIN, BASIN_ROWS, 'B600', ['Body', 'Clearance'], { material }));

    const b600 = await call('param_flex', { doc: BASIN, row: 'B600' });
    expect(b600).toMatchObject({ ok: true, properties: { 'bsi::ifc::prop::Width': 0.6 } });
    expect(b600.sourceHash).toBe(crateHash(BASIN, BASIN_ROWS, 'B600'));
    const b700 = await call('param_flex', { doc: BASIN, row: 'B700' });
    expect(b700.sourceHash).toBe(crateHash(BASIN, BASIN_ROWS, 'B700'));
    expect(b700.sourceHash).not.toBe(b600.sourceHash);
  });

  it('flexes a row of a reference product to the digest the crate gives', async () => {
    await open('heating', embedding(VESSEL, VESSEL_ROWS));
    for (const row of ['V2000', 'V35']) {
      const flexed = await call('param_flex', { doc: VESSEL, row });
      expect(flexed.ok).toBe(true);
      expect(flexed.sourceHash).toBe(crateHash(VESSEL, VESSEL_ROWS, row));
    }
  });

  it('checks, runs and pins with what the model embeds', async () => {
    await open('products', PRODUCTS);
    expect(await call('param_check', { doc: ELBOW })).toMatchObject({ ok: true });
    expect(await call('param_cases', { doc: ELBOW })).toMatchObject({ ok: true });
    expect(await call('param_check', { doc: BASIN_ROWS })).toMatchObject({ ok: true, definition: 'example.org/sanitary/wall-basin@1.0.0' });
    expect(await call('param_pin', { doc: ELBOW, path: '#/tables/dims' })).toMatchObject({ ok: true, matches: true });
  });

  it('leaves a catalog package unresolved when the project supplies it as a mesh (ifcx-param#34)', async () => {
    const dims = embedded('example.org/pipe/copper-elbow-dims');
    await open('catalog', embedding(dims));
    await open('misplaced', supplyingMesh(dims));
    // Only the declared kind changes between calls. Reusing the preceding bundle would resolve this pin.
    const pin = (model_id: string) => call('param_pin', { model_id, doc: ELBOW, path: '#/tables/dims' });
    expect(await pin('catalog')).toMatchObject({ ok: true, matches: true });
    expect(await pin('misplaced')).toMatchObject({ ok: false, diagnostics: [{ diagnostic: { code: 'unresolved' } }] });
    expect(await call('param_check', { model_id: 'misplaced', doc: ELBOW })).toMatchObject({
      ok: false, diagnostics: [{ diagnostic: { code: 'unresolved', path: '#/tables/dims' }, message: expect.stringContaining("'misplaced'") }],
    });
    expect(await pin('catalog')).toMatchObject({ ok: true, matches: true });
  });

  it('resolves a mesh only under its own mesh name and digest (ifcx-param#34)', async () => {
    const mesh = '{"faceVertexIndices":[0,1,2],"points":[[0,0,0],[1,0,0],[0,1,0]]}';
    const doc = { op: 'mesh', digest: digest(mesh) };
    const pin = (model_id: string) => call('param_pin', { model_id, doc, path: '#' });
    await open('triangle', supplyingMesh(mesh));
    await open('document', embedding(mesh));
    await open('wrong', supplyingMesh(mesh, `mesh:${digest('other').slice(7)}`));
    await open('malformed', supplyingMesh(mesh, 'mesh:other'));
    expect(await pin('triangle')).toMatchObject({ ok: true, matches: true, kind: 'mesh', digest: doc.digest });
    for (const id of ['document', 'wrong', 'malformed']) {
      expect(await pin(id)).toMatchObject({ ok: false, diagnostics: [{ diagnostic: { code: 'meshUnresolved' } }] });
    }
    expect(await pin('triangle')).toMatchObject({ ok: true, matches: true });
  });

  it('distinguishes a wrong digest from a missing package without silently changing the pin', async () => {
    await open('products', PRODUCTS);
    const doc = JSON.parse(ELBOW);
    const path = '#/tables/dims';
    const expected = doc.tables.dims.digest;
    doc.tables.dims.digest = digest('');
    expect(await call('param_check', { doc })).toMatchObject({
      ok: false, diagnostics: [{ diagnostic: { code: 'unresolved', path } }],
    });
    expect(await call('param_pin', { doc, path })).toMatchObject({ ok: true, matches: false, digest: expected });
    expect(await call('param_check', { doc })).toMatchObject({ ok: false });
    expect(await call('param_check', { doc: ELBOW })).toMatchObject({ ok: true });
  });

  it('#15900 names the searched model when a found definition has an unresolved pin', async () => {
    await open('nested', embedding(ELBOW));
    const doc = embedded('example.org/pipe/copper-elbow-dims');
    const result = await call('param_check', { doc });
    expect(result).toMatchObject({
      ok: false, definition: 'example.org/pipe/copper-elbow@1.0.0',
      diagnostics: [{
        diagnostic: { code: 'unresolved', path: '#/for' },
        message: expect.stringContaining("the open model 'nested'"),
        hint: expect.stringMatching(/param_check.*model_load/),
      }],
    });
  });

  it('says which model does not hold a package', async () => {
    await open('products', PRODUCTS);
    const r = await session.call('param_flex', { doc: VESSEL, row: 'V2000' });
    expect(structured(r)).toMatchObject({ ok: false, diagnostics: [{ diagnostic: { code: 'unresolved' }, message: expect.stringContaining("It is not in the open model 'products'."), hint: expect.stringContaining('model_load') }] });
    // The JSON text says the same as the structured result.
    expect(JSON.parse((r.content.at(-1) as { text: string }).text)).toEqual(structured(r));
    expect(await call('param_edit', { doc: VESSEL, ops: [] })).toMatchObject({ ok: true });
    const elbow = await call('param_pin', { doc: { ...JSON.parse(ELBOW), tables: { dims: { package: 'example.org/other@1.0.0', digest: digest('') } } }, path: '#/tables/dims' });
    expect(elbow).toMatchObject({ ok: false, diagnostics: [{ message: expect.stringContaining("'products'") }] });
  });

  it('says so when no model is open, and works for a definition that pins nothing', async () => {
    expect(await call('param_flex', { doc: BASIN, row: 'B600' })).toMatchObject({ ok: false, diagnostics: [{ message: expect.stringContaining('No model is open') }] });
    expect(await call('param_flex', { doc: BASIN })).toMatchObject({ ok: true });
    const edited = await call('param_edit', { doc: ELBOW, ops: [] });
    expect(edited).toMatchObject({ ok: true, check: { ok: false, diagnostics: [{ message: expect.stringContaining('No model is open') }] } });
  });

  it('never looks in another model of the session', async () => {
    await open('products', PRODUCTS);
    await open('heating', embedding(VESSEL, VESSEL_ROWS));
    const row = { doc: BASIN, row: 'B600' };
    expect(await call('param_flex', { ...row, model_id: 'products' })).toMatchObject({ ok: true });
    // The same thread held the package a call ago.
    expect(await call('param_flex', { ...row, model_id: 'heating' })).toMatchObject({ ok: false, diagnostics: [{ message: expect.stringMatching(/not in the open model 'heating'\.$/) }] });
    expect(await call('param_flex', { ...row, model_id: 'products' })).toMatchObject({ ok: true });
    const queued = await Promise.all(['products', 'heating', 'products'].map((model_id) => call('param_flex', { ...row, model_id })));
    expect(queued.map((answer) => answer.ok)).toEqual([true, false, true]);
    const unnamed = await call('param_flex', row);
    expect(unnamed).toMatchObject({ ok: false, diagnostics: [{ message: expect.stringContaining('2 models are open') }] });
    expect(JSON.stringify(unnamed)).not.toContain('products');
    expect(await call('param_flex', { ...row, model_id: 'products' })).toMatchObject({ ok: true });
    expect(await call('param_flex', { ...row, model_id: 'gone' })).toMatchObject({ code: 'MODEL_NOT_FOUND' });
  });

  it('answers every tool alike, whatever another session looked up before', async () => {
    await open('products', PRODUCTS);
    const other = await liveToolSession(0, true);
    const calls: [string, Record<string, unknown>][] = [
      ['param_examples', { query: 'basin' }], ['param_explain', { code: 'range' }],
      ['param_check', { doc: ELBOW }], ['param_edit', { doc: ELBOW, ops: [] }], ['param_flex', { doc: ELBOW }],
      ['param_cases', { doc: ELBOW }], ['param_preview', { doc: ELBOW }], ['param_print', { doc: ELBOW, form: 'source' }],
      ['param_pin', { doc: ELBOW, path: '#/tables/dims' }],
    ];
    expect(calls).toHaveLength(9);
    const said = async (at: typeof session, [name, args]: typeof calls[number]) => structured(await at.call(name, args));
    for (const each of calls) {
      await call('param_explain', { code: 'range' });
      await said(other, ['param_flex', { doc: ELBOW }]);
      const [theirs, ours] = [await said(other, each), await said(session, each)];
      // Each session has just looked its own up, so a document that stayed in the thread would show here.
      await said(session, ['param_flex', { doc: ELBOW }]);
      expect(await said(other, each)).toEqual(theirs);
      await said(other, ['param_flex', { doc: ELBOW }]);
      expect(await said(session, each)).toEqual(ours);
      if (each[1].doc) {
        expect(JSON.stringify(theirs)).toContain('No model is open');
        expect(ours.ok).toBe(true);
        expect(JSON.stringify(ours)).not.toContain('unresolved');
      }
    }
  });

  it('counts and names only the models the token may use', async () => {
    await open('products', PRODUCTS);
    await open('heating', embedding(VESSEL, VESSEL_ROWS));
    const as = (...modelIds: string[]) => ({
      registry: session.registry, scope: { ...fullScope(), modelIds }, progress: NOOP_PROGRESS, log: SILENT_LOGGER,
      signal: new AbortController().signal, config: DEFAULT_CONFIG,
    });
    const flex = paramTools.find((tool) => tool.name === 'param_flex')!;
    const row = { doc: BASIN, row: 'B600' };
    const heating = as('heating');
    const missing = structured(await flex.handler(row, heating));
    expect(missing).toMatchObject({ ok: false, diagnostics: [{ message: expect.stringContaining("open model 'heating'") }] });
    expect(JSON.stringify(missing)).not.toContain('products');
    expect(structured(await flex.handler({ doc: VESSEL, row: 'V35' }, heating))).toMatchObject({ ok: true });
    expect(structured(await flex.handler(row, as('elsewhere')))).toMatchObject({
      ok: false, diagnostics: [{ message: expect.stringContaining('No model is open') }],
    });
    await expect(flex.handler({ ...row, model_id: 'products' }, heating)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(structured(await flex.handler({ ...row, model_id: '', draft_id: '' }, heating))).toEqual(missing);
  });

  it('rechecks the implicitly selected model after evaluation (#14637)', async () => {
    await open('products', PRODUCTS);
    const flex = paramTools.find((tool) => tool.name === 'param_flex')!;
    let scope = { ...fullScope(), modelIds: ['products'] };
    const pending = flex.handler({ doc: BASIN, row: 'B600' }, {
      registry: session.registry, scope, currentScope: () => scope, progress: NOOP_PROGRESS, log: SILENT_LOGGER,
      signal: new AbortController().signal, config: DEFAULT_CONFIG,
    });
    scope = { ...scope, modelIds: ['heating'] };
    await expect(pending).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('finds what a draft embeds, for its owner only', async () => {
    const draft = (owner?: string) => createDraft(getLayerWorkspace(), { base: null, baseFiles: [embedding(BASIN, BASIN_ROWS)], intent: 'test', claims: [], rawClaims: [], owner }).id;
    const row = { doc: BASIN, row: 'B600' };
    const draft_id = draft();
    expect((await call('param_flex', { ...row, draft_id })).sourceHash).toBe(crateHash(BASIN, BASIN_ROWS, 'B600'));
    expect(await call('param_flex', { doc: VESSEL, row: 'V35', draft_id })).toMatchObject({ ok: false, diagnostics: [{ message: expect.stringContaining(`It is not in the draft '${draft_id}'.`) }] });
    // The open model holds the same rows as another version, which the draft revises: only the draft's count.
    await open('products', { ...PRODUCTS });
    const revised = JSON.stringify({ ...JSON.parse(BASIN_ROWS), version: '2026.2.0' });
    const revision = createDraft(getLayerWorkspace(), { base: null, baseFiles: [embedding(BASIN, revised)], intent: 'test', claims: [], rawClaims: [] }).id;
    expect(await call('param_flex', { ...row, draft_id: revision })).toMatchObject({ ok: true });
    expect(await call('param_flex', { ...row, draft_id: revision, model_id: 'products' })).toMatchObject({ ok: false, diagnostics: [{ diagnostic: { code: 'rowAmbiguous' } }] });
    expect(await call('param_flex', { ...row, draft_id: draft('someone else') })).toMatchObject({ code: 'ENTITY_NOT_FOUND' });
  });

  it('uses none of the documents when they pass the size of a bundle, and says so', async () => {
    await open('large', embedding(BASIN, BASIN_ROWS));
    const model = session.registry.get('large')!;
    const filler = JSON.stringify('x'.repeat(4_000_000));
    model.embedded = { documents: [...model.embedded!.documents, ...Array.from({ length: Math.ceil(MAX_BUNDLE / filler.length) }, (_, i) => `${filler}${' '.repeat(i)}`)], meshes: [] };
    expect(await call('param_flex', { doc: BASIN, row: 'B600' })).toMatchObject({ ok: false, diagnostics: [{ message: expect.stringMatching(/open model 'large' was used.*limitEmbedded/) }] });
    expect(await call('param_flex', { doc: BASIN })).toMatchObject({ ok: true });
  });
});
