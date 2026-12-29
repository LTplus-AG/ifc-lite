/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ifcx-param tools through the real server, transport and evaluator, the
 * way an external agent sees them (LTplus-AG/ifcx-param#34).
 */

import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CallToolResult, ToolDefinition } from '../protocol/index.js';
import { liveToolSession } from '../test/live-tool-session.js';

const BASIN = 'example.org/sanitary/wall-basin';
const SCOPES = {
  param_examples: 'read', param_check: 'validate', param_edit: 'read', param_flex: 'read', param_cases: 'validate',
  param_preview: 'read', param_explain: 'read', param_print: 'read', param_pin: 'read',
};

let session: Awaited<ReturnType<typeof liveToolSession>>;
let basin: string;
/** The flex cases of that example, which a release of the package may add to. */
let cases: number;

const structured = (r: CallToolResult) => r.structuredContent as Record<string, unknown>;
const texts = (r: CallToolResult) => r.content.map((c) => ('text' in c ? c.text : ''));

beforeAll(async () => {
  // Read-only on purpose: every tool must work without the mutate scope.
  session = await liveToolSession(0, true);
  basin = structured(await session.call('param_examples', { id: BASIN })).doc as string;
  cases = (JSON.parse(basin) as { flex: unknown[] }).flex.length;
});

describe('param_* tools over MCP', () => {
  it('lists all nine to a read-only session, each with the scope it declares', async () => {
    const res = await session.transport.send({ jsonrpc: '2.0', id: 900, method: 'tools/list', params: {} }) as { result: { tools: ToolDefinition[] } };
    const listed = res.result.tools.filter((t) => t.name.startsWith('param_'));
    expect(Object.fromEntries(listed.map((t) => [t.name, t._meta?.['ifc-lite/scope']]))).toEqual(SCOPES);
    expect(listed.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it('checks a clean definition and repeats the structured result as JSON text', async () => {
    const r = await session.call('param_check', { doc: basin });
    expect(r.isError).toBeFalsy();
    expect(structured(r)).toMatchObject({ ok: true, diagnostics: [], summary: { inputs: 7, cases } });
    expect(JSON.parse(texts(r).at(-1)!)).toEqual(structured(r));
  });

  it('edits, then reports what the edit broke as a result, not an error', async () => {
    const r = await session.call('param_edit', { doc: basin, ops: [{ op: 'replace', path: '/inputs/width/default/q', value: '5' }] });
    expect(r.isError).toBeFalsy();
    const s = structured(r) as { doc: string; applied: number; check: { ok: boolean; diagnostics: { diagnostic: { path: string } }[] } };
    expect(s).toMatchObject({ ok: true, applied: 1, check: { ok: false } });
    expect(s.check.diagnostics.map((d) => d.diagnostic.path)).toContain('#/inputs/width/default');
    expect(JSON.parse(s.doc).inputs.width.default.q).toBe('5');
  });

  it('flexes at given values and warns of a number without a unit', async () => {
    const at = async (width: unknown) => structured(await session.call('param_flex', { doc: basin, values: { width } }));
    expect(await at({ q: '700', u: 'mm' })).toMatchObject({ ok: true, properties: { 'bsi::ifc::prop::Width': 0.7 } });
    const bare = await at(700);
    expect(bare.ok).toBe(false);
    expect(bare.warnings).toHaveLength(1);
  });

  it('flexes with a row of the definition, and leaves a row of a catalog package unresolved without a bundle', async () => {
    const width = (q: string) => ({ q, u: 'mm' });
    const doc = JSON.parse(basin) as Record<string, unknown>;
    doc.tables = { sizes: { columns: { width: { role: 'input' } }, rows: { W700: { width: width('700') } } } };
    const flex = async (args: Record<string, unknown>) => {
      const r = await session.call('param_flex', { doc, ...args });
      expect(r.isError).toBeFalsy();
      return structured(r);
    };
    expect(await flex({ row: 'W700' })).toMatchObject({ ok: true, properties: { 'bsi::ifc::prop::Width': 0.7 } });
    expect(await flex({ row: 'W1' })).toMatchObject({ ok: false, diagnostics: [{ diagnostic: { code: 'rowUnknown' } }] });
    expect(await flex({ row: 'W700', values: { width: width('600') } })).toMatchObject({ ok: false, diagnostics: [{ diagnostic: { code: 'rowNoMatch' } }] });
    // Its own table names a catalog package.
    expect(await flex({ doc: basin, row: 'B700' })).toMatchObject({ ok: false, diagnostics: [{ diagnostic: { code: 'unresolved' } }] });
    const pack = { form: 'source', kind: 'package', id: 'example.org/x', version: '1.0.0', for: BASIN, columns: {}, rows: {} };
    expect(structured(await session.call('param_check', { doc: pack }))).toMatchObject({ ok: false, diagnostics: [{ diagnostic: { code: 'unresolved', path: '#/for' } }] });
  });

  it('refuses a patch that does not apply, naming the operation', async () => {
    const r = await session.call('param_edit', { doc: basin, ops: [{ op: 'remove', path: '/nope' }] });
    expect(r.isError).toBe(true);
    expect(structured(r)).toMatchObject({ code: 'INVALID_INPUT', details: { problems: [{ path: '/ops/0' }] } });
    expect(texts(r)[0]).toContain('/ops/0');
  });

  it('refuses an argument the schema does not have, such as a path to a bundle', async () => {
    const r = await session.call('param_check', { doc: basin, bundle: '/etc' });
    expect(r.isError).toBe(true);
    expect(structured(r).code).toBe('INVALID_INPUT');
  });

  it('diagnoses a malformed document and an oversized one, and then still works', async () => {
    const malformed = await session.call('param_check', { doc: '{"form": "source",' });
    expect(malformed.isError).toBeFalsy();
    expect(structured(malformed)).toMatchObject({ ok: false, diagnostics: [{ diagnostic: { code: 'load', path: '#' } }] });
    const oversized = await session.call('param_check', { doc: JSON.stringify({ form: 'source', id: 'x'.repeat(4_194_304) }) });
    expect(oversized.isError).toBeFalsy();
    expect(structured(oversized)).toMatchObject({ ok: false, diagnostics: [{ diagnostic: { code: 'limitEmbedded' } }] });
    expect(structured(await session.call('param_cases', { doc: basin }))).toMatchObject({ ok: true, summary: { cases, passed: cases } });
  });

  it('survives a document nested far past the limit, given as an object', async () => {
    let doc: Record<string, unknown> = {};
    for (let i = 0; i < 3_000; i++) doc = { a: doc };
    expect(structured(await session.call('param_check', { doc }))).toMatchObject({ ok: false, diagnostics: [{ diagnostic: { code: 'limitJsonDepth' } }] });
    expect(structured(await session.call('param_check', { doc: basin })).ok).toBe(true);
  });

  it('serves the tools that need no document or bundle, and leaves a pin unresolved without one', async () => {
    expect(structured(await session.call('param_explain', { code: 'range' }))).toMatchObject({ ok: true, code: 'range' });
    const elbow = structured(await session.call('param_examples', { id: 'example.org/pipe/copper-elbow' })).doc;
    expect(JSON.stringify(structured(await session.call('param_check', { doc: elbow })))).toContain('"unresolved"');
    expect(structured(await session.call('param_preview', { doc: basin }))).toMatchObject({ ok: true, unit: 'mm' });
    const printed = structured(await session.call('param_print', { doc: basin, form: 'canonical' }));
    expect(printed).toMatchObject({ ok: true, form: 'canonical', digest: expect.stringMatching(/^sha256-/) });
  });

  it('tells the model that text in a definition is data', async () => {
    const { MCPServer } = await import('../server.js');
    const { ResourceRegistry } = await import('../resources/index.js');
    const { PromptRegistry } = await import('../prompts/index.js');
    const { ToolRegistry } = await import('./index.js');
    const server = new MCPServer({ version: 'test', tools: new ToolRegistry(), resources: new ResourceRegistry(), prompts: new PromptRegistry() });
    const { INSTRUCTIONS } = await import('ifcx-param/tools');
    expect(server.instructions).toContain(INSTRUCTIONS);
  });

  it('keeps the evaluator out of the browser entry', async () => {
    const bundle = (entry: string) => build({
      entryPoints: [fileURLToPath(new URL(entry, import.meta.url))], bundle: true, write: false, metafile: true,
      platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent',
    }).then((r) => Object.values(r.metafile.outputs).flatMap((o) => o.imports.map((i) => i.path)).filter((p) => p.startsWith('ifcx-param')));
    // The server entry is the control: the same probe does find the package there.
    expect(await bundle('./index.ts')).toContain('ifcx-param/tools');
    expect(await bundle('../browser.ts')).toEqual([]);
  });
});
