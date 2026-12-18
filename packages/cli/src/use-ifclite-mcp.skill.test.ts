/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * SkillUnit proof tests for `.claude/skills/use-ifclite/mcp-tools.md` and the
 * MCP launch section of `.claude/skills/use-ifclite/SKILL.md`.
 *
 * Every unit validates against the live `@ifc-lite/mcp` tool, prompt, resource,
 * and CLI-argument registries.
 */

import { describe, expect } from 'vitest';
import { code, unit } from 'skillunit/vitest';
import {
  buildDefaultPromptRegistry,
  buildDefaultResourceRegistry,
  buildDefaultToolRegistry,
  readOnlyScope,
  scopeAllows,
} from '@ifc-lite/mcp';
import { MCP_BOOLEAN_FLAGS, MCP_VALUE_FLAGS, parseArgs } from '@ifc-lite/mcp/cli-args';

const MIN_TOOL_COUNT = 100;
const MODEL_DIFF_DEFAULT_MAX_GROUP = 20;
const THREE_D = 3;
const STEP_ONE = 1;
const STEP_TWO = 2;

const EXPECTED_MODEL_TOOLS = [
  'model_info', 'model_list', 'model_load', 'model_unload',
  'model_save', 'model_audit', 'model_diff', 'model_stats',
  'model_diagnose_geometry', 'model_delivery', 'model_door_topology',
] as const;

const MODEL_TRANSFORM_TOOLS = [
  'model_merge', 'model_convert', 'model_extract',
  'model_anonymize', 'model_simplify', 'model_lod',
] as const;

const DISCOVERY_TOOLS = [
  'schema_describe', 'units', 'georeferencing', 'georeferencing_check',
  'classifications_list', 'materials_list', 'spatial_hierarchy',
  'containment_chain', 'relationships', 'storey_list', 'query_rooms',
  'structural_data', 'cost_data',
] as const;

const QUERY_TOOLS = [
  'query_entities', 'count_entities', 'get_entity',
  'get_entities_bulk', 'properties_unique', 'quantity_diff',
] as const;

const GEOMETRY_TOOLS = [
  'geometry_get', 'geometry_bbox', 'geometry_area',
  'geometry_volume', 'raycast',
] as const;

const VALIDATION_TOOLS = [
  'ids_validate', 'ids_explain', 'check_rules', 'review_findings', 'cost_evaluate',
] as const;

const IDS_AUTHORING_TOOLS = [
  'ids_schema_search', 'ids_schema_entity', 'ids_schema_pset',
  'ids_read', 'ids_apply_ops', 'ids_write', 'ids_lint', 'ids_audit', 'ids_diff',
  'ids_preview', 'ids_test', 'ids_coverage', 'ids_infer',
] as const;

const CLASH_TOOLS = ['clash_check', 'clash_matrix'] as const;

const BSDD_TOOLS = [
  'bsdd_search', 'bsdd_class', 'bsdd_match', 'bsdd_property_sets',
] as const;

const MUTATION_CORE_TOOLS = [
  'entity_create', 'entity_delete',
  'entity_set_attribute', 'entity_set_property', 'entity_delete_property',
  'georeferencing_write', 'georeferencing_fix',
  'mutation_batch', 'mutation_diff', 'mutation_undo',
] as const;

const MODELLING_TOOLS = [
  'place_door', 'place_window', 'place_opening', 'place_curtain_wall', 'place_grid',
  'place_grid_column', 'edit_hosted_element', 'edit_element_geometry',
  'copy_elements', 'array_elements', 'mirror_elements', 'duplicate_element',
  'copy_to_storeys', 'join_walls', 'room_command', 'set_top_constraint',
  'add_classification', 'assign_classification',
] as const;

const STOREY_MUTATION_TOOLS = [
  'storey_add', 'storey_plan_add', 'storey_rename', 'storey_edit', 'storey_plan_edit', 'storey_delete',
] as const;

const EXPORT_TOOLS = [
  'export_csv', 'export_json', 'export_ifc', 'export_ifcx',
  'export_glb', 'export_gltf', 'export_obj', 'export_jsonld', 'export_usd',
  'export_3dm', 'export_cityjson', 'export_cityjsonseq', 'export_hbjson',
  'export_dfjson',
] as const;

const BCF_CORE_TOOLS = [
  'bcf_topic_create', 'bcf_topic_update', 'bcf_topic_close',
  'bcf_topic_list', 'bcf_viewpoint_create', 'bcf_export',
] as const;

const BCF_PUB_TOOLS = [
  'bcf_publications_list', 'bcf_publication_check',
  'bcf_publication_reconcile', 'bcf_publication_confirm_absent',
] as const;

const LAYER_TOOLS = [
  'create_draft_layer', 'draft_apply_ops',
  'diff_layer', 'dry_run_merge', 'list_conflicts', 'publish_layer',
  'request_review', 'respond_to_review', 'add_review_topic',
  'add_review_feedback', 'get_review_feedback',
] as const;

const FLOW_TOOLS = ['describe_flow', 'run_flow', 'propose_flow', 'resume_flow'] as const;

const VIEWER_TOOLS = [
  'viewer_open', 'viewer_close', 'viewer_status', 'viewer_colorize', 'viewer_color_by_property',
  'viewer_color_by_storey', 'viewer_isolate', 'viewer_hide', 'viewer_show',
  'viewer_fly_to', 'viewer_set_section', 'viewer_clear_section', 'viewer_reset',
  'viewer_get_selection', 'viewer_wait_for_selection', 'viewer_describe_selection',
  'viewer_select', 'viewer_ask',
] as const;

const PRESENT_TOOLS = ['present_query', 'present_ids_results', 'present_clash_results'] as const;

const SAMPLE_PROMPTS = [
  'audit_model', 'find_fire_rated_doors',
  'generate_bcf_from_ids', 'compare_versions', 'space_program_check',
] as const;

describe('use-ifclite MCP skill proof', { timeout: 60_000 }, () => {
  const registry = buildDefaultToolRegistry();
  const prompts = buildDefaultPromptRegistry();
  const resources = buildDefaultResourceRegistry();

  unit(
    'skill-mcp-overview',
    { target: './SKILL.md', values: { minTools: MIN_TOOL_COUNT } },
    (u) => {
      expect(registry.list().length).toBeGreaterThan(MIN_TOOL_COUNT);
      expect(prompts.list().length).toBeGreaterThan(0);
      u.markdown(
        [
          'For agents that speak the Model Context Protocol, `@ifc-lite/mcp` exposes the',
          `same capabilities as more than ${MIN_TOOL_COUNT} typed tools (model/query/IDS/BCF/clash/`,
          'export/viewer/mutation/storeys/layers/flow) plus pre-baked prompts.',
        ].join('\n'),
      );
    },
  );

  unit('skill-mcp-launch', { target: './SKILL.md' }, (u) => {
    const stdio = parseArgs(['./model.ifc']);
    expect(stdio.transport).toBe('stdio');
    expect(stdio.files).toEqual(['./model.ifc']);
    expect(stdio.readOnly).toBe(false);

    const ro = parseArgs(['./model.ifc', '--read-only']);
    expect(ro.readOnly).toBe(true);

    const multi = parseArgs(['./arch.ifc', './struct.ifc']);
    expect(multi.files).toEqual(['./arch.ifc', './struct.ifc']);

    const http = parseArgs(['--transport', 'http', '--port', '8765', '--token', 'secret']);
    expect(http.transport).toBe('http');
    expect(http.port).toBe(8765);
    expect(http.tokens).toEqual(['secret']);

    u.example(
      'bash',
      [
        'ifc-lite mcp ./model.ifc                 # stdio transport (default)',
        'ifc-lite mcp ./model.ifc --read-only     # hide all mutation tools',
        'ifc-lite mcp ./arch.ifc ./struct.ifc     # several files, one session',
        'ifc-lite mcp --transport http --port 8765 --token <secret>',
        '# (equivalent standalone binary: ifc-lite-mcp …)',
      ].join('\n'),
    );
  });

  unit('mcp-launch-flags', { target: './mcp-tools.md' }, (u) => {
    for (const flag of ['--read-only', '--insecure', '--bridge'] as const) {
      expect(MCP_BOOLEAN_FLAGS.includes(flag), `${flag} should be a boolean MCP flag`).toBe(true);
    }
    for (const flag of [
      '--transport', '--port', '--host', '--token', '--read-only-token', '--bsdd', '--allow',
    ] as const) {
      expect(MCP_VALUE_FLAGS.includes(flag), `${flag} should be a value MCP flag`).toBe(true);
    }

    const parsed = parseArgs([
      '--transport', 'http', '--port', '8765', '--host', '127.0.0.1',
      '--token', 'tok-a', '--read-only-token', 'tok-ro',
      '--bsdd', 'https://api.bsdd.buildingsmart.org', '--allow', './models',
    ]);
    expect(parsed.transport).toBe('http');
    expect(parsed.tokens).toEqual(['tok-a']);
    expect(parsed.readOnlyTokens).toEqual(['tok-ro']);
    expect(parsed.allowedPaths).toHaveLength(1);

    u.markdown(
      [
        'The standalone binary `ifc-lite-mcp …` accepts the same flags. Useful options:',
        '`--read-only`, `--transport stdio|http`, `--port`, `--host`',
        '(loopback by default; non-loopback needs `--token`, `--read-only-token` or `--insecure`), `--token`',
        '(repeatable bearer token for HTTP auth; combine with `--read-only` to scope the',
        'whole server read-only), `--read-only-token` (repeatable, the `--read-only` preset: no edits, but export and flow-checkpoint tools still write files under the allowed roots),',
        '`--bsdd <url>`, `--allow <path>` (restrict filesystem access), and the',
        '`--bridge` flags.',
      ].join('\n'),
    );
  });

  unit(
    'mcp-discovery-first',
    { target: './mcp-tools.md', values: { stepOne: STEP_ONE, stepTwo: STEP_TWO } },
    (u) => {
      for (const name of ['model_list', 'model_info', 'schema_describe'] as const) {
        const tool = registry.get(name);
        expect(tool, `${name} should be registered`).not.toBeNull();
        expect(tool?.scope).toBe('read');
      }
      u.markdown(
        [
          `${STEP_ONE}. \`model_list\` / \`model_info\` — what's loaded, schema, counts, units, georeferencing.`,
          `${STEP_TWO}. \`schema_describe\` — entity metadata, inheritance chains, attribute shapes.`,
        ].join('\n'),
      );
    },
  );

  unit('mcp-manifest-resource', { target: './mcp-tools.md' }, (u) => {
    expect(resources.matchProvider('ifc-lite://server/manifest')).not.toBeNull();
    u.markdown(
      [
        'The authoritative list for a session is `tools/list` (or the tool catalog in the',
        '`ifc-lite://server/manifest` resource); it shows only what the session\'s scope',
        'allows. The main families:',
      ].join('\n'),
    );
  });

  unit('mcp-models-family', { target: './mcp-tools.md' }, (u) => {
    const liveModelTools = registry
      .list()
      .map((tool) => tool.name)
      .filter((name) => name.startsWith('model_'));

    const transformSet = new Set<string>(MODEL_TRANSFORM_TOOLS);
    const liveModelsFamily = liveModelTools.filter((name) => !transformSet.has(name));

    expect(new Set(liveModelsFamily)).toEqual(new Set(EXPECTED_MODEL_TOOLS));
    expect(liveModelsFamily).toHaveLength(EXPECTED_MODEL_TOOLS.length);

    u.value(`**Models** — ${code([...EXPECTED_MODEL_TOOLS]).join(', ')}.`);
  });

  unit(
    'mcp-model-diff-options',
    { target: './mcp-tools.md', values: { defaultMaxGroup: MODEL_DIFF_DEFAULT_MAX_GROUP } },
    (u) => {
      const diffTool = registry.get('model_diff');
      expect(diffTool).not.toBeNull();
      const props = (diffTool?.inputSchema.properties ?? {}) as Record<string, { default?: unknown }>;
      expect(props).toHaveProperty('by_content');
      expect(props.max_group_members?.default).toBe(MODEL_DIFF_DEFAULT_MAX_GROUP);
      u.markdown(
        [
          '`model_diff` compares by GlobalId, so two revisions of the same building read as',
          '"everything deleted and re-added" whenever the second was re-exported from',
          'scratch. Pass `by_content: true` to match entities by content instead. It',
          'answers at data scope only (no geometry pipeline in the server) and reports',
          '`duplicated` / `deduplicated` / `ambiguous` matches as groups of candidates —',
          'those need a human, so do not collapse them to a single pairing. Long groups are',
          `cut to \`max_group_members\` (default ${MODEL_DIFF_DEFAULT_MAX_GROUP}) per side, with \`baseCount\` / \`headCount\``,
          'reporting the whole size. Any mutation you have queued but not saved is part of',
          'the answer, and `contentDiff.pendingMutations` says how many.',
        ].join('\n'),
      );
    },
  );

  unit('mcp-discovery-family', { target: './mcp-tools.md' }, (u) => {
    for (const name of DISCOVERY_TOOLS) {
      expect(registry.has(name), `${name} should be registered`).toBe(true);
    }
    u.markdown(
      [
        `**Discovery & metadata** — ${code(DISCOVERY_TOOLS.slice(0, 4)).join(', ')},`,
        `${code(DISCOVERY_TOOLS.slice(4, 7)).join(', ')},`,
        `${code(DISCOVERY_TOOLS.slice(7, 11)).join(', ')},`,
        `${code(DISCOVERY_TOOLS.slice(11)).join(', ')}.`,
      ].join('\n'),
    );
  });

  unit('mcp-query-family', { target: './mcp-tools.md' }, (u) => {
    for (const name of QUERY_TOOLS) {
      expect(registry.has(name), `${name} should be registered`).toBe(true);
    }
    u.markdown(
      [
        `**Query** — ${code(QUERY_TOOLS.slice(0, 3)).join(', ')},`,
        `${code(QUERY_TOOLS.slice(3)).join(', ')}.`,
      ].join('\n'),
    );
  });

  unit('mcp-geometry-family', { target: './mcp-tools.md' }, (u) => {
    for (const name of GEOMETRY_TOOLS) {
      expect(registry.has(name), `${name} should be registered`).toBe(true);
    }
    u.markdown(
      [
        `**Geometry** — ${code(GEOMETRY_TOOLS.slice(0, 3)).join(', ')},`,
        `${code(GEOMETRY_TOOLS.slice(3)).join(', ')}.`,
      ].join('\n'),
    );
  });

  unit('mcp-validation-family', { target: './mcp-tools.md' }, (u) => {
    for (const name of VALIDATION_TOOLS) {
      expect(registry.has(name), `${name} should be registered`).toBe(true);
    }
    u.markdown(
      [
        '**Validation** — `ids_validate`, `ids_explain`, `check_rules` (a `.rules.json`',
        'rule set), `review_findings`, `cost_evaluate`.',
      ].join('\n'),
    );
  });

  unit('mcp-ids-authoring-family', { target: './mcp-tools.md' }, (u) => {
    for (const name of IDS_AUTHORING_TOOLS) {
      expect(registry.has(name), `${name} should be registered`).toBe(true);
    }
    u.markdown(
      [
        `**IDS authoring** — ${code(IDS_AUTHORING_TOOLS.slice(0, 3)).join(', ')},`,
        `${code(IDS_AUTHORING_TOOLS.slice(3, 9)).join(', ')},`,
        `${code(IDS_AUTHORING_TOOLS.slice(9)).join(', ')}.`,
      ].join('\n'),
    );
  });

  unit('mcp-clash-family', { target: './mcp-tools.md' }, (u) => {
    const liveClash = registry.list().map((t) => t.name).filter((n) => n.startsWith('clash_'));
    expect(new Set(liveClash)).toEqual(new Set(CLASH_TOOLS));
    u.value(`**Clash** — ${code([...CLASH_TOOLS]).join(', ')}.`);
  });

  unit('mcp-bsdd-family', { target: './mcp-tools.md' }, (u) => {
    const liveBsdd = registry.list().map((t) => t.name).filter((n) => n.startsWith('bsdd_'));
    expect(new Set(liveBsdd)).toEqual(new Set(BSDD_TOOLS));
    u.value(`**bSDD** — ${code([...BSDD_TOOLS]).join(', ')}.`);
  });

  unit('mcp-mutations-family', { target: './mcp-tools.md' }, (u) => {
    const roScope = readOnlyScope();
    const readOnlyMutationHelpers = ['mutation_diff', 'storey_plan_add', 'storey_plan_edit'] as const;
    const readOnlySet = new Set<string>(readOnlyMutationHelpers);
    for (const name of [...MUTATION_CORE_TOOLS, ...MODELLING_TOOLS, ...STOREY_MUTATION_TOOLS]) {
      const tool = registry.get(name);
      expect(tool, `${name} should be registered`).not.toBeNull();
      const expectedScope = readOnlySet.has(name) ? 'read' : 'mutate';
      expect(tool?.scope, `${name} should have ${expectedScope} scope`).toBe(expectedScope);
      expect(scopeAllows(roScope, tool!.scope), `${name} visibility under --read-only`).toBe(expectedScope === 'read');
    }
    u.markdown(
      [
        `**Mutations** (hidden under \`--read-only\`, except read-scoped ${code([...readOnlyMutationHelpers]).join(', ')}) — \`entity_create\`, \`entity_delete\`,`,
        '`entity_set_attribute`, `entity_set_property`, `entity_delete_property`,',
        '`georeferencing_write` (set/update/remove IfcMapConversion + IfcProjectedCRS, or `site`',
        'for IfcSite RefLatitude/RefLongitude; refuses rather than guess a CRS, unit or scale),',
        '`georeferencing_fix` (applies the `ready` fixes of `georeferencing_check`; pass values',
        'only the user gave in `values`, never invented ones),',
        '`mutation_batch`, `mutation_diff`, `mutation_undo`, plus modelling tools:',
        '`place_door`, `place_window`, `place_opening`, `place_curtain_wall`, `place_grid`,',
        '`place_grid_column`, `edit_hosted_element`, `edit_element_geometry`,',
        '`copy_elements`, `array_elements`, `mirror_elements`, `duplicate_element`,',
        '`copy_to_storeys`, `join_walls`, `room_command`, `set_top_constraint`,',
        '`add_classification`, `assign_classification`, and the storey tools `storey_add`,',
        '`storey_plan_add`, `storey_rename`, `storey_edit`, `storey_plan_edit`,',
        '`storey_delete`.',
      ].join('\n'),
    );
  });

  unit('mcp-scripting-family', { target: './mcp-tools.md' }, (u) => {
    const readTool = registry.get('script_run');
    const mutateTool = registry.get('script_run_mutate');
    expect(readTool?.scope).toBe('read');
    expect(mutateTool?.scope).toBe('mutate');
    expect(readTool?.inputSchema.properties).toHaveProperty('timeout_ms');
    expect(readTool?.inputSchema.properties).toHaveProperty('memory_mb');
    u.markdown(
      [
        '**Scripting**: `script_run` (read-only) and `script_run_mutate` (hidden under',
        '`--read-only`): JavaScript against the `bim` SDK in the QuickJS sandbox, with',
        '`timeout_ms` and `memory_mb` limits.',
        'One script replaces many single-purpose calls.',
      ].join('\n'),
    );
  });

  unit('mcp-export-family', { target: './mcp-tools.md' }, (u) => {
    const liveExport = registry.list().map((t) => t.name).filter((n) => n.startsWith('export_'));
    expect(new Set(liveExport)).toEqual(new Set(EXPORT_TOOLS));
    u.markdown(
      [
        `**Export** — ${code(EXPORT_TOOLS.slice(0, 4)).join(', ')},`,
        `${code(EXPORT_TOOLS.slice(4, 9)).join(', ')},`,
        `${code(EXPORT_TOOLS.slice(9, 13)).join(', ')},`,
        `${code(EXPORT_TOOLS.slice(13)).join(', ')}.`,
      ].join('\n'),
    );
  });

  unit('mcp-model-transforms-family', { target: './mcp-tools.md' }, (u) => {
    for (const name of MODEL_TRANSFORM_TOOLS) {
      const tool = registry.get(name);
      expect(tool, `${name} should be registered`).not.toBeNull();
      expect(tool?.inputSchema.properties).toHaveProperty('file_path');
    }
    u.markdown(
      [
        '**Model transforms** (write to `file_path`, replacing a file already there, never a loaded model\'s source; the loaded model is untouched):',
        '`model_merge`, `model_convert` (schema version, with a loss report),',
        '`model_extract` (byte-preserving subset), `model_anonymize`,',
        '`model_simplify`, `model_lod`.',
      ].join('\n'),
    );
  });

  unit('mcp-bcf-family', { target: './mcp-tools.md' }, (u) => {
    const liveBcf = registry.list().map((t) => t.name).filter((n) => n.startsWith('bcf_'));
    expect(new Set(liveBcf)).toEqual(new Set([...BCF_CORE_TOOLS, ...BCF_PUB_TOOLS]));
    u.markdown(
      [
        `**BCF** — ${code(BCF_CORE_TOOLS.slice(0, 3)).join(', ')},`,
        `${code(BCF_CORE_TOOLS.slice(3)).join(', ')}; durable server`,
        `publication: ${code(BCF_PUB_TOOLS.slice(0, 2)).join(', ')},`,
        `${code(BCF_PUB_TOOLS.slice(2)).join(', ')}.`,
      ].join('\n'),
    );
  });

  unit('mcp-layers-family', { target: './mcp-tools.md' }, (u) => {
    for (const name of LAYER_TOOLS) {
      expect(registry.has(name), `${name} should be registered`).toBe(true);
    }
    u.markdown(
      [
        `**Draft layers and review** — ${code(LAYER_TOOLS.slice(0, 2)).join(', ')},`,
        `${code(LAYER_TOOLS.slice(2, 6)).join(', ')},`,
        `${code(LAYER_TOOLS.slice(6, 9)).join(', ')},`,
        `${code(LAYER_TOOLS.slice(9)).join(', ')}.`,
      ].join('\n'),
    );
  });

  unit('mcp-flow-family', { target: './mcp-tools.md' }, (u) => {
    for (const name of FLOW_TOOLS) {
      expect(registry.has(name), `${name} should be registered`).toBe(true);
    }
    u.value(`**Flow** — ${code([...FLOW_TOOLS]).join(', ')}.`);
  });

  unit(
    'mcp-viewer-family',
    { target: './mcp-tools.md', values: { threeD: THREE_D } },
    (u) => {
      const liveViewer = registry.list().map((t) => t.name).filter((n) => n.startsWith('viewer_'));
      expect(new Set(liveViewer)).toEqual(new Set(VIEWER_TOOLS));
      expect(MCP_BOOLEAN_FLAGS.includes('--viewer')).toBe(true);
      expect(MCP_BOOLEAN_FLAGS.includes('--open')).toBe(true);
      u.markdown(
        [
          `**Viewer** (interactive ${THREE_D}D. \`viewer_open\` serves a loaded model and returns its URL. In stdio mode, \`--viewer\` starts the viewer when a model is preloaded; \`--open\` also launches a browser.) — \`viewer_open\`,`,
          `${code(VIEWER_TOOLS.slice(1, 5)).join(', ')},`,
          `${code(VIEWER_TOOLS.slice(5, 9)).join(', ')},`,
          `${code(VIEWER_TOOLS.slice(9, 13)).join(', ')},`,
          `${code(VIEWER_TOOLS.slice(13, 16)).join(', ')},`,
          `${code(VIEWER_TOOLS.slice(16)).join(', ')}.`,
        ].join('\n'),
      );
    },
  );

  unit('mcp-present-tools', { target: './mcp-tools.md' }, (u) => {
    const livePresent = registry.list().map((t) => t.name).filter((n) => n.startsWith('present_'));
    expect(new Set(livePresent)).toEqual(new Set(PRESENT_TOOLS));
    expect(registry.get('present_query')?.inputSchema.properties).toHaveProperty('groupBy');
    u.markdown(
      [
        '- File-serving server: `present_query` (query + column paths, optional',
        '  `groupBy`), `present_ids_results`, `present_clash_results`. Hosts that render',
        '  MCP Apps show a table with stats; every host gets a text summary.',
      ].join('\n'),
    );
  });

  unit('mcp-prebaked-prompts', { target: './mcp-tools.md' }, (u) => {
    const registeredPrompts = new Set(prompts.list().map((p) => p.name));
    for (const name of SAMPLE_PROMPTS) {
      expect(registeredPrompts.has(name), `${name} prompt should be registered`).toBe(true);
    }
    u.markdown(
      [
        'The server ships prompt templates that package a BIM-expert intent plus the',
        `right tool sequence, e.g. ${code(SAMPLE_PROMPTS.slice(0, 2)).join(', ')},`,
        `${code(SAMPLE_PROMPTS.slice(2)).join(', ')}. Surface`,
        'these to the user as one-click starting points where the host supports MCP',
        'prompts.',
      ].join('\n'),
    );
  });
});
