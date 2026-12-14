/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CATALOG,
  CATEGORY_ORDER,
  EXAMPLES,
  catalogStats,
  exampleCall,
  makeConfigSnippet,
  makeDeepLink,
  paramsFor,
  toolsByCategory,
} from './data';
import type { CatalogTool } from './types';

describe('mcp/data', () => {
  it('paramsFor merges schema properties with fallback descriptions and appends fallback-only rows', () => {
    const tool: CatalogTool = {
      name: 'query_entities',
      description: 'Query IFC entities',
      scope: 'read',
      category: 'Query',
      inputSchema: {
        properties: {
          type: { type: 'string' },
          mode: { enum: ['fast', 'full'] },
        },
        required: ['type', 'limit'],
      },
    };

    const rows = paramsFor(tool);
    const byName = new Map(rows.map((r) => [r.name, r]));

    assert.deepEqual(byName.get('type'), {
      name: 'type',
      type: 'string',
      required: true,
      description: 'IFC entity type filter (e.g. "IfcWall").',
    });
    assert.deepEqual(byName.get('mode'), {
      name: 'mode',
      type: '"fast" | "full"',
      required: false,
      description: undefined,
    });
    assert.deepEqual(byName.get('limit'), {
      name: 'limit',
      type: 'integer',
      required: true,
      description: 'Cap the result count. Default 100.',
    });
    assert.deepEqual(byName.get('offset'), {
      name: 'offset',
      type: 'integer',
      required: false,
      description: 'Skip this many matches before returning.',
    });
  });

  it('exampleCall emits JSON-RPC tools/call payloads for known and unknown tools', () => {
    const known: CatalogTool = {
      name: 'query_entities',
      description: 'Query IFC entities',
      scope: 'read',
      category: 'Query',
      inputSchema: {},
    };
    const parsedKnown = JSON.parse(exampleCall(known));
    assert.equal(parsedKnown.jsonrpc, '2.0');
    assert.equal(parsedKnown.method, 'tools/call');
    assert.equal(parsedKnown.params.name, 'query_entities');
    assert.deepEqual(parsedKnown.params.arguments, EXAMPLES.query_entities);

    const unknown: CatalogTool = {
      name: 'unlisted_tool',
      description: 'Unlisted tool',
      scope: 'read',
      category: 'Discovery',
      inputSchema: {},
    };
    const parsedUnknown = JSON.parse(exampleCall(unknown));
    assert.equal(parsedUnknown.params.name, 'unlisted_tool');
    assert.deepEqual(parsedUnknown.params.arguments, {});
  });

  it('catalog and client helpers produce expected groupings, stats, configs, and deep links', () => {
    const grouped = toolsByCategory();
    assert.deepEqual([...grouped.keys()], CATEGORY_ORDER);

    let groupedTotal = 0;
    for (const list of grouped.values()) {
      groupedTotal += list.length;
      const names = list.map((tool) => tool.name);
      const sorted = [...names].sort((a, b) => a.localeCompare(b));
      assert.deepEqual(names, sorted);
    }
    assert.equal(groupedTotal, CATALOG.tools.length);

    const stats = catalogStats();
    assert.equal(stats.total, CATALOG.tools.length);
    assert.equal(stats.read + stats.mutate + stats.export, stats.total);

    const vscodeConfig = JSON.parse(makeConfigSnippet('vscode'));
    assert.equal(vscodeConfig.servers['ifc-lite'].type, 'stdio');
    assert.ok(makeConfigSnippet('goose').includes('extensions:'));

    assert.equal(makeDeepLink('claude-desktop'), null);
    const cursorLink = makeDeepLink('cursor');
    assert.ok(cursorLink && cursorLink.startsWith('cursor://'));
    const encodedConfig = new URL(cursorLink).searchParams.get('config');
    assert.ok(encodedConfig);
    assert.deepEqual(JSON.parse(atob(encodedConfig)), {
      name: 'ifc-lite',
      command: 'npx',
      args: ['-y', '@ifc-lite/mcp'],
    });
  });
});
