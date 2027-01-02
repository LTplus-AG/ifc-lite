/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Positive and negative stdio tests for `ids_read`, `check_rules`, and
 * `model_load` input schemas, descriptions, and precedence (#16210 Repair 4).
 */

import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createMCPServer,
  InMemoryModelRegistry,
  PROTOCOL_VERSION,
  StdioTransport,
} from '../index.js';
import type { CallToolResult, ToolDefinition } from '../protocol/index.js';

const HELLO_WALL_IFC = fileURLToPath(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
const HELLO_WALL_IFCX = fileURLToPath(new URL('../../../../apps/viewer/public/samples/hello-wall.ifcx', import.meta.url));

function sampleIdsXml(title: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>${title}</title></info>
  <specifications>
    <specification name="Walls must be named" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
      </requirements>
    </specification>
  </specifications>
</ids>`;
}

const PASSING_RULE_SET = {
  version: 1,
  name: 'Inline rule set',
  rules: [
    {
      id: 'wall-name',
      name: 'Walls have Name',
      applicability: { groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', op: 'in', values: ['IfcWall'] }] }], authoredAs: 'chips' },
      requirement: { kind: 'element', block: { groups: [{ combinator: 'AND', rules: [{ kind: 'name', op: 'ne', value: '' }] }], authoredAs: 'chips' } },
    },
  ],
};

const FAILING_RULE_SET = {
  version: 1,
  name: 'Disk rule set',
  rules: [
    {
      id: 'impossible-name',
      name: 'Walls named NeverMatches',
      applicability: { groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', op: 'in', values: ['IfcWall'] }] }], authoredAs: 'chips' },
      requirement: { kind: 'element', block: { groups: [{ combinator: 'AND', rules: [{ kind: 'name', op: 'eq', value: 'NeverMatches' }] }], authoredAs: 'chips' } },
    },
  ],
};

interface StdioHarness {
  request<T>(method: string, params?: unknown): Promise<T>;
  call(name: string, args: Record<string, unknown>): Promise<CallToolResult>;
  close(): void;
}

async function openStdioSession(allowedPaths: string[]): Promise<StdioHarness> {
  const input = new PassThrough();
  const output = new PassThrough();
  const stderr = new PassThrough();
  const registry = new InMemoryModelRegistry();
  const server = createMCPServer({
    version: '0.0.0-test',
    registry,
    config: { allowedPaths },
  });
  const transport = new StdioTransport({ stdin: input, stdout: output, stderr });
  await transport.connect(server);

  const pending = new Map<number, (msg: { result?: unknown; error?: { code: number; message: string } }) => void>();
  let buffer = '';
  output.setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const idx = buffer.indexOf('\n');
      if (idx === -1) break;
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const parsed = JSON.parse(line) as { id?: number; result?: unknown; error?: { code: number; message: string } };
      if (typeof parsed.id === 'number') {
        const resolve = pending.get(parsed.id);
        if (resolve) {
          pending.delete(parsed.id);
          resolve(parsed);
        }
      }
    }
  });

  let nextId = 1;
  const request = <T,>(method: string, params?: unknown): Promise<T> => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, (msg) => {
      if (msg.error) reject(new Error(`${msg.error.code}: ${msg.error.message}`));
      else resolve(msg.result as T);
    });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })}\n`);
  });

  await request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'input-contracts-stdio', version: '1' },
  });
  input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  return {
    request,
    call: (name, args) => request<CallToolResult>('tools/call', { name, arguments: args }),
    close() {
      transport.close();
      for (const m of registry.list()) m.backend.dispose();
    },
  };
}

const textOf = (r: CallToolResult) => r.content.map((c) => ('text' in c ? c.text : '')).join('\n');

let root: string;
let session: StdioHarness;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'mcp-input-contracts-')));
  session = await openStdioSession([root, dirname(HELLO_WALL_IFC)]);
});

afterEach(async () => {
  session.close();
  await rm(root, { recursive: true, force: true });
});

describe('tools/list schemas and descriptions for ids_read, check_rules, and model_load', () => {
  it('keeps root schema compatibility while documenting source rules, examples, and path rules', async () => {
    const { tools } = await session.request<{ tools: ToolDefinition[] }>('tools/list', {});
    const byName = new Map(tools.map((t) => [t.name, t]));

    const idsRead = byName.get('ids_read')!;
    const checkRules = byName.get('check_rules')!;
    const modelLoad = byName.get('model_load')!;

    for (const tool of [idsRead, checkRules, modelLoad]) {
      expect('anyOf' in tool.inputSchema).toBe(false);
      expect('oneOf' in tool.inputSchema).toBe(false);
      expect('allOf' in tool.inputSchema).toBe(false);
    }

    expect(idsRead.description).toMatch(/ids_validate/);
    expect(idsRead.description).toMatch(/check_rules/);
    expect(idsRead.inputSchema.properties?.ids_xml?.description).toMatch(/ids_xml.*takes precedence/i);
    expect(idsRead.inputSchema.properties?.ids_path?.description).toMatch(/ids_xml.*takes precedence/i);

    expect(checkRules.description).toMatch(/ids_validate/);
    expect(checkRules.description).toMatch(/ids_read/);
    expect(checkRules.description).toMatch(/"version":1/);
    expect(checkRules.inputSchema.properties?.rules_json?.description).toMatch(/rules_json.*takes precedence/i);
    expect(checkRules.inputSchema.properties?.rules_path?.description).toMatch(/rules_json.*takes precedence/i);

    expect(modelLoad.description).toMatch(/relative.*working directory/i);
    expect(modelLoad.description).toMatch(/--allow/);
    expect(modelLoad.description).toMatch(/\.ifc/i);
    expect(modelLoad.description).toMatch(/\.ifczip/i);
    expect(modelLoad.description).toMatch(/\.ifcx/i);
    expect(modelLoad.inputSchema.properties?.file_path?.minLength).toBe(1);
  });
});

describe('ids_read over stdio', () => {
  it('refuses empty {}, loads inline or disk XML, and documents inline-over-path precedence', async () => {
    const empty = await session.call('ids_read', {});
    expect(empty.isError).toBe(true);
    expect(empty.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

    const diskPath = join(root, 'disk.ids');
    await writeFile(diskPath, sampleIdsXml('Disk Title'), 'utf-8');

    const fromDisk = await session.call('ids_read', { ids_path: diskPath });
    expect(fromDisk.isError).toBeFalsy();
    expect(textOf(fromDisk)).toContain('Disk Title');

    const fromInline = await session.call('ids_read', { ids_xml: sampleIdsXml('Inline Title') });
    expect(fromInline.isError).toBeFalsy();
    expect(textOf(fromInline)).toContain('Inline Title');

    const both = await session.call('ids_read', { ids_xml: sampleIdsXml('Inline Wins'), ids_path: diskPath });
    expect(both.isError).toBeFalsy();
    expect(textOf(both)).toContain('Inline Wins');
    expect(textOf(both)).toMatch(/ignored ids_path/i);
    expect(both.structuredContent).toMatchObject({ sourceUsed: 'ids_xml', ignoredSource: 'ids_path' });

    const denied = await session.call('ids_read', { ids_path: '/etc/hosts' });
    expect(denied.isError).toBe(true);
    expect(denied.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});

describe('check_rules over stdio', () => {
  it('refuses empty {}, executes the documented v1 example, honors inline precedence, and rejects bad inputs', async () => {
    const loaded = await session.call('model_load', { file_path: HELLO_WALL_IFC, model_id: 'wall' });
    expect(loaded.isError).toBeFalsy();

    const empty = await session.call('check_rules', {});
    expect(empty.isError).toBe(true);
    expect(empty.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

    // Extract the documented v1 JSON example straight from tools/list and run it live.
    const { tools } = await session.request<{ tools: ToolDefinition[] }>('tools/list', {});
    const desc = tools.find((t) => t.name === 'check_rules')!.description;
    const jsonStart = desc.indexOf('{"version":1');
    expect(jsonStart).toBeGreaterThan(-1);
    const exampleJson = desc.slice(jsonStart);
    expect(() => JSON.parse(exampleJson)).not.toThrow();

    const fromExample = await session.call('check_rules', { rules_json: exampleJson });
    expect(fromExample.isError).toBeFalsy();
    expect(fromExample.structuredContent).toMatchObject({
      report: { summary: { totalSpecifications: 1 } },
    });

    const diskRulesPath = join(root, 'disk.rules.json');
    await writeFile(diskRulesPath, JSON.stringify(FAILING_RULE_SET), 'utf-8');

    const fromDisk = await session.call('check_rules', { rules_path: diskRulesPath });
    expect(fromDisk.isError).toBeFalsy();
    expect(fromDisk.structuredContent).toMatchObject({
      report: { summary: { passedSpecifications: 0, totalSpecifications: 1 } },
    });

    const both = await session.call('check_rules', {
      rules_json: JSON.stringify(PASSING_RULE_SET),
      rules_path: diskRulesPath,
    });
    expect(both.isError).toBeFalsy();
    expect(textOf(both)).toMatch(/ignored rules_path/i);
    expect(both.structuredContent).toMatchObject({
      sourceUsed: 'rules_json',
      ignoredSource: 'rules_path',
      report: { summary: { passedSpecifications: 1, totalSpecifications: 1 } },
    });

    const badJson = await session.call('check_rules', { rules_json: '{bad' });
    expect(badJson.isError).toBe(true);
    expect(badJson.structuredContent).toMatchObject({ code: 'PARSE_FAILED' });

    const denied = await session.call('check_rules', { rules_path: '/etc/hosts' });
    expect(denied.isError).toBe(true);
    expect(denied.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});

describe('model_load over stdio', () => {
  it('rejects empty file_path in schema, resolves relative paths from cwd, loads IFC/IFCX, and enforces allowedPaths', async () => {
    const empty = await session.call('model_load', { file_path: '' });
    expect(empty.isError).toBe(true);
    expect(empty.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: {
        errors: expect.arrayContaining([expect.objectContaining({ path: '$.file_path' })]),
      },
    });

    const relativeIfc = relative(process.cwd(), HELLO_WALL_IFC);
    const relResult = await session.call('model_load', { file_path: relativeIfc, model_id: 'rel_wall' });
    expect(relResult.isError).toBeFalsy();
    expect(relResult.structuredContent).toMatchObject({ id: 'rel_wall' });

    const ifcxResult = await session.call('model_load', { file_path: HELLO_WALL_IFCX, model_id: 'ifcx_wall' });
    expect(ifcxResult.isError).toBeFalsy();
    expect(ifcxResult.structuredContent).toMatchObject({ id: 'ifcx_wall', schema: 'IFC5' });

    const denied = await session.call('model_load', { file_path: '/etc/hosts' });
    expect(denied.isError).toBe(true);
    expect(denied.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});
