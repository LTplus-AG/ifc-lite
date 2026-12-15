/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Static data shared by all three landing-page variants:
 *
 *   • CATALOG          — the auto-generated tool list (typed import of the JSON
 *                        emitted by `node packages/mcp/dist/cli.js --dump-tools`).
 *                        Until that script lands, `mcp-catalog.json` is hand-
 *                        seeded with the real shape of the v0.1 surface so the
 *                        UI is real.
 *   • CATEGORIES       — display order + short blurb per category.
 *   • CLIENTS          — the install-grid targets (Claude Desktop, Cursor,
 *                        Windsurf, VS Code, Goose).
 *   • RECIPES          — copy-pasteable starter prompts.
 *   • makeConfig…      — builds the JSON config snippet & deep-link URL each
 *                        client expects, so the install Dialog is one source
 *                        of truth instead of three.
 */

import catalogJson from '@/generated/mcp-catalog.json';
import type {
  CatalogTool,
  McpCatalog,
  McpClient,
  McpClientId,
  McpRecipe,
  ToolCategory,
} from './types';

export const CATALOG: McpCatalog = catalogJson as McpCatalog;

/**
 * The version we advertise on the page. Read from the catalog if present,
 * else fall back to a sensible default. (Kept here so the three landings
 * agree without re-reading the JSON.)
 */
export const MCP_VERSION = CATALOG.version ?? '0.1.0';

/**
 * Display order. Maps to the "package.json scripts" mental model so users
 * scanning the catalog land on Discovery → Query first (most common entry
 * points), then escalating capability tiers.
 */
export const CATEGORY_ORDER: ToolCategory[] = [
  'Discovery',
  'Query',
  'Geometry',
  'Validation',
  'Mutation',
  'BCF',
  'bSDD',
  'Diff',
  'Export',
  'Viewer',
  'Clash',
];

export const CATEGORY_BLURBS: Record<ToolCategory, string> = {
  Discovery: 'Models, schema, what’s loaded.',
  Query: 'Find entities, properties, materials, classifications.',
  Geometry: 'Bounding boxes, volumes, areas — read from quantity sets.',
  Validation: 'IDS specs and a built-in model audit.',
  Mutation: 'Queue property/attribute writes; persist on save.',
  BCF: 'Author and export buildingSMART topics + viewpoints.',
  bSDD: 'Look up canonical class/property metadata.',
  Diff: 'Compare two loaded models — added/removed/changed.',
  Export: 'Dump to .ifc, CSV, JSON, glTF, IFCx.',
  Viewer: 'Drive the live WebGL viewer; subscribe to user picks.',
  Clash: 'Mesh in-browser and detect hard/clearance interferences.',
};

export function toolsByCategory(): Map<ToolCategory, CatalogTool[]> {
  const map = new Map<ToolCategory, CatalogTool[]>();
  for (const cat of CATEGORY_ORDER) map.set(cat, []);
  for (const tool of CATALOG.tools) {
    const list = map.get(tool.category) ?? [];
    list.push(tool);
    map.set(tool.category, list);
  }
  for (const [cat, list] of map) {
    list.sort((a, b) => a.name.localeCompare(b.name));
    map.set(cat, list);
  }
  return map;
}

// ── install grid ────────────────────────────────────────────────────────────

export const CLIENTS: McpClient[] = [
  {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    blurb: 'Drop into the desktop config. Restart, ask Claude.',
    configHint: '~/Library/Application Support/Claude/claude_desktop_config.json',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    blurb: 'One-click install via deep link, or paste into mcp.json.',
    deepLinkPrefix: 'cursor://anysphere.cursor-deeplink/mcp/install',
    configHint: '~/.cursor/mcp.json',
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    blurb: 'Same shape as Cursor; deep link supported in 1.4+.',
    deepLinkPrefix: 'windsurf://mcp/install',
    configHint: '~/.codeium/windsurf/mcp_config.json',
  },
  {
    id: 'vscode',
    name: 'VS Code',
    blurb: 'GitHub Copilot Chat, agent mode. Adds an MCP entry.',
    deepLinkPrefix: 'vscode:mcp/install',
    configHint: '.vscode/mcp.json (workspace) or settings.json',
  },
  {
    id: 'goose',
    name: 'Goose',
    blurb: 'Block’s open-source agent. CLI install.',
    configHint: '~/.config/goose/profiles.yaml',
  },
];

/** Build the canonical JSON snippet for each client. */
export function makeConfigSnippet(client: McpClientId): string {
  const sample = '/abs/path/to/your/model.ifc';
  switch (client) {
    case 'claude-desktop':
      return JSON.stringify(
        {
          mcpServers: {
            'ifc-lite': {
              command: 'npx',
              args: ['-y', '@ifc-lite/mcp', sample],
            },
          },
        },
        null,
        2,
      );
    case 'cursor':
      return JSON.stringify(
        {
          mcpServers: {
            'ifc-lite': {
              command: 'npx',
              args: ['-y', '@ifc-lite/mcp', sample],
            },
          },
        },
        null,
        2,
      );
    case 'windsurf':
      return JSON.stringify(
        {
          mcpServers: {
            'ifc-lite': {
              command: 'npx',
              args: ['-y', '@ifc-lite/mcp', sample],
            },
          },
        },
        null,
        2,
      );
    case 'vscode':
      return JSON.stringify(
        {
          servers: {
            'ifc-lite': {
              type: 'stdio',
              command: 'npx',
              args: ['-y', '@ifc-lite/mcp', sample],
            },
          },
        },
        null,
        2,
      );
    case 'goose':
      return [
        '# In ~/.config/goose/profiles.yaml',
        'extensions:',
        '  ifc-lite:',
        '    cmd: npx',
        '    args: ["-y", "@ifc-lite/mcp", "/abs/path/to/your/model.ifc"]',
      ].join('\n');
  }
}

/**
 * Build the deep-link URL for clients that support one-click install.
 * Returns null for clients that need manual config.
 */
export function makeDeepLink(client: McpClientId): string | null {
  const c = CLIENTS.find((x) => x.id === client);
  if (!c?.deepLinkPrefix) return null;
  const config = {
    name: 'ifc-lite',
    command: 'npx',
    args: ['-y', '@ifc-lite/mcp'],
  };
  const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(config))));
  return `${c.deepLinkPrefix}?name=ifc-lite&config=${encoded}`;
}

// ── recipes ─────────────────────────────────────────────────────────────────

export const RECIPES: McpRecipe[] = [
  {
    id: 'audit-fire-ratings',
    title: 'Audit fire-rating coverage',
    family: 'audit',
    prompt:
      'Run model_audit, then for every IfcWall and IfcDoor with no FireRating in Pset_WallCommon / Pset_DoorCommon, list the GlobalId and storey. Group by storey.',
    uses: ['model_audit', 'query_entities', 'properties_unique'],
  },
  {
    id: 'visualize-external-walls',
    title: 'Visualize all external walls',
    family: 'visualize',
    prompt:
      'Open the viewer, isolate IfcWall where Pset_WallCommon.IsExternal=true, color them red, frame the camera on the bounds.',
    uses: ['viewer_open', 'viewer_isolate', 'viewer_colorize', 'viewer_fly_to'],
  },
  {
    id: 'validate-ids',
    title: 'Validate against this IDS spec',
    family: 'validate',
    prompt:
      'Validate the model against ./specs/lod350-walls.ids. Summarize the failing specifications and color the offending entities red in the viewer.',
    uses: ['ids_validate', 'ids_explain', 'viewer_colorize'],
  },
  {
    id: 'narrow-doors',
    title: 'BCF every door under 80 cm',
    family: 'author',
    prompt:
      'Find every IfcDoor whose OverallWidth < 0.80m. For each, create a BCF topic with priority=Major and a viewpoint that selects only that door. Export the .bcf when done.',
    uses: ['query_entities', 'bcf_topic_create', 'bcf_viewpoint_create', 'bcf_export'],
  },
  {
    id: 'diff-versions',
    title: 'Diff two model revisions',
    family: 'compare',
    prompt:
      'Load arch.v3.ifc as model "v3" and arch.v4.ifc as model "v4". Run model_diff and quantity_diff(IfcWall, Volume). Tell me what walls were added or modified.',
    uses: ['model_load', 'model_diff', 'quantity_diff'],
  },
  {
    id: 'bsdd-properties',
    title: 'Lookup bSDD properties for IfcWall',
    family: 'discover',
    prompt:
      'Use bsdd_property_sets for IfcWall. List every Pset and the canonical property names + datatypes. Highlight any in our model that aren’t in the bSDD spec.',
    uses: ['bsdd_property_sets', 'properties_unique', 'schema_describe'],
  },
  {
    id: 'click-to-inspect',
    title: 'Click to inspect',
    family: 'visualize',
    prompt:
      'Open the viewer. When I click an entity, run viewer_describe_selection and tell me everything: attributes, properties, quantities, classifications, materials.',
    uses: ['viewer_open', 'viewer_wait_for_selection', 'viewer_describe_selection'],
  },
  {
    id: 'space-program',
    title: 'Check the space program',
    family: 'audit',
    prompt:
      'Group IfcSpace by storey, sum the area, and tell me which storeys are over/under their target gross area from Pset_SpaceProgram.',
    uses: ['query_entities', 'count_entities', 'geometry_area'],
  },
];

export const FAMILY_ACCENT_CHANNELS: Record<McpRecipe['family'], string> = {
  audit: 'var(--stage-accent-rgb)',
  visualize: 'var(--stage-visualize-rgb)',
  validate: 'var(--stage-validate-rgb)',
  author: 'var(--stage-author-rgb)',
  compare: 'var(--stage-compare-rgb)',
  discover: 'var(--stage-discover-rgb)',
};

// ── stats helpers ───────────────────────────────────────────────────────────

export function catalogStats() {
  const tools = CATALOG.tools;
  const byScope = { read: 0, mutate: 0, export: 0 };
  for (const t of tools) byScope[t.scope]++;
  return {
    total: tools.length,
    categories: new Set(tools.map((t) => t.category)).size,
    read: byScope.read,
    mutate: byScope.mutate,
    export: byScope.export,
  };
}

export { paramsFor, type ParamRow } from './tool-params';
export { EXAMPLES, exampleCall } from './examples';
