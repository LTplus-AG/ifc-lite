/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Static descriptors for the viewer command, operation, artifact, screenshot
 * and model-opening tools served by the ifc-lite browser viewer over
 * `--bridge` (#15949).
 */

import type { BridgeToolDescriptor } from './protocol.js';

const ARTIFACT_ID_PROPERTY = { type: 'string', minLength: 1, maxLength: 200 };

const ARTIFACT_ID_SCHEMA = {
  type: 'object',
  properties: { artifact_id: ARTIFACT_ID_PROPERTY },
  required: ['artifact_id'],
};

const OPERATION_EXECUTION_SCHEMA = {
  type: 'object',
  properties: {
    model_id: { type: 'string' },
    operation_id: { type: 'string' },
    input: { type: 'object' },
    expected_revision: { type: 'integer', minimum: 0 },
    idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
    background: { type: 'boolean' },
  },
  required: ['operation_id'],
};

const JOB_ID_SCHEMA = {
  type: 'object',
  properties: { job_id: { type: 'string' } },
  required: ['job_id'],
};

/** The 16 viewer-native tools offered by the main viewer tab. */
export const STATIC_VIEWER_BRIDGE_TOOLS: readonly BridgeToolDescriptor[] = [
  {
    name: 'viewer_artifacts',
    description: 'List bounded artifacts owned by this agent connection. Handles cannot be used by another host and expire on disconnect.',
    inputSchema: { type: 'object', properties: {} },
    readOnly: true,
  },
  {
    name: 'viewer_artifact_read',
    description: 'Read up to 65536 bytes of a connection-owned artifact as base64 with a byte offset. Continue using next_offset; null means EOF.',
    inputSchema: {
      type: 'object',
      properties: {
        artifact_id: ARTIFACT_ID_PROPERTY,
        offset: { type: 'integer', minimum: 0 },
        length: { type: 'integer', minimum: 1, maximum: 65536 },
      },
      required: ['artifact_id'],
    },
    readOnly: true,
  },
  {
    name: 'viewer_artifact_download',
    description: 'Dispatch the native browser download for a connection-owned artifact. Requires the live commands-and-edits grant; dispatch is not confirmation of a saved file.',
    inputSchema: ARTIFACT_ID_SCHEMA,
    readOnly: false,
  },
  {
    name: 'viewer_artifact_delete',
    description: 'Delete an artifact owned by this connection and release its quota. Requires the live commands-and-edits grant.',
    inputSchema: ARTIFACT_ID_SCHEMA,
    readOnly: false,
  },
  {
    name: 'viewer_operation_coverage',
    description: 'Summarize the built-in viewer coverage audit by row, including completeness and gap IDs. Pass section for a page of detailed control bindings and host boundaries, optionally filtered by row_id. Follow next_offset for additional rows. Grouped controls list several operations without assigning each to a specific part of the control.',
    inputSchema: {
      type: 'object',
      properties: {
        section: { type: 'string', enum: ['panels', 'tools', 'exports', 'non_panel', 'human_only'] },
        row_id: { type: 'string', minLength: 1, maxLength: 200, description: 'Select one row in the requested section.' },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 5, default: 3 },
      },
    },
    readOnly: true,
  },
  {
    name: 'viewer_operations',
    description: 'Search native parameterized viewer operations by natural-language task (query: "measure distance", "color walls", "screenshot"); results are ranked best first. operation_id describes one operation with its exact input/output schema. Workflow: model_list (model ids) → query_entities (express ids) → viewer_operations {query} → viewer_operations {operation_id} → viewer_operation_inspect (read-only) or viewer_operation_execute (needs the commands-and-edits grant the user toggles in the tab). Covers camera, section planes, visibility, selection, appearance, lighting, authoring review, analysis, documents, exports, sources and workflows. Discovery does not execute operations; opening panels is separate (viewer_commands).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 200 },
        operation_id: { type: 'string', maxLength: 200 },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
    },
    readOnly: true,
  },
  {
    name: 'viewer_operation_inspect',
    description: 'Execute a read-only operation. Discover needs: model operations require an explicit target; viewer operations omit model_id. background=true returns a job; use viewer_operation_job for its actual completion and results. Does not change viewer state.',
    inputSchema: OPERATION_EXECUTION_SCHEMA,
    readOnly: true,
  },
  {
    name: 'viewer_operation_execute',
    description: 'Execute an exact parameterized native operation. Discover needs and its input/output schema first. Requires commands and edits permission at execution. Inputs are validated before any effects. Supply expected_revision from inspection to refuse stale requests. Sensitive effects retain their declared native transaction, export, provider and review policies. This grant does not bypass exact-candidate approval.',
    inputSchema: OPERATION_EXECUTION_SCHEMA,
    readOnly: false,
  },
  {
    name: 'viewer_operation_job',
    description: 'Inspect an operation job owned by this viewer host. Returns running or terminal state and structured result. Succeeded results are refused after model replacement or edits.',
    inputSchema: JOB_ID_SCHEMA,
    readOnly: true,
  },
  {
    name: 'viewer_operation_cancel',
    description: 'Request cancellation of a read operation job owned by this viewer host. Running means the native service has not settled yet; cancellation does not roll back effects.',
    inputSchema: JOB_ID_SCHEMA,
    readOnly: true,
  },
  {
    name: 'viewer_screenshot',
    description: 'Capture the 3D viewport as the user currently sees it (camera, visibility, section cuts, selection highlight) and return it as an image. Downscaled to max_width pixels wide (256-1920, default 1024), aspect kept; JPEG by default, PNG on request. Does not change the model or the view. Fails when no viewport is mounted.',
    inputSchema: {
      type: 'object',
      properties: {
        max_width: { type: 'integer', minimum: 256, maximum: 1920, default: 1024 },
        format: { type: 'string', enum: ['jpeg', 'png'], default: 'jpeg' },
      },
    },
    readOnly: true,
  },
  {
    name: 'viewer_open_model',
    description: 'Open a model in the viewer tab and wait until it has loaded. Pass `sample` for a bundled model (demo: small house, IFC4, 444 entities; demo-rev-b: revision B of demo with a clash, for compare; hello-wall: one wall, minimal IFC; infra-bridge: IFC4X3 bridge with alignment; layers-demo: stacked .ifcx layers (replaces the current models)) or `url` for an https model file whose path ends in its extension (not .gltf: its buffers cannot come along), fetched by the tab (CORS, no credentials, redirects followed; HTML pages refused). `mode` is `replace` (default when nothing is loaded) or `add` to federate with the loaded models; it is required while models are loaded. Replacing models with unexported edits is refused. Returns the loaded models with their model_id. Requires the commands and edits permission.',
    inputSchema: {
      type: 'object',
      properties: {
        sample: { type: 'string', enum: ['demo', 'demo-rev-b', 'hello-wall', 'infra-bridge', 'layers-demo'] },
        url: { type: 'string', maxLength: 2048 },
        mode: { type: 'string', enum: ['replace', 'add'] },
      },
    },
    readOnly: false,
  },
  {
    name: 'viewer_select',
    description: 'Replace the native viewer selection with express_ids from one model. Validates every entity before changing either selection channel. Use query_entities to find ids, then run frame/hide/basket commands. An empty array clears selection. Requires commands and edits permission.',
    inputSchema: {
      type: 'object',
      properties: {
        model_id: { type: 'string' },
        express_ids: { type: 'array', items: { type: 'integer', minimum: 1 }, maxItems: 1000 },
      },
      required: ['express_ids'],
    },
    readOnly: false,
  },
  {
    name: 'viewer_get_selection',
    description: 'Read the current renderer selection as model-qualified IFC entity references.',
    inputSchema: { type: 'object', properties: {} },
    readOnly: true,
  },
  {
    name: 'viewer_commands',
    description: 'Discover the live viewer command palette. Search by natural-language task (ranked), then inspect an exact command_id. Returns availability and no-argument input schemas. Commands launch native actions or interactive panels; opening a panel does not perform its workflow. Call again after changing selection or viewer state.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 200 },
        command_id: { type: 'string', maxLength: 300 },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
    },
    readOnly: true,
  },
  {
    name: 'viewer_command_run',
    description: 'Dispatch an exact command_id discovered with viewer_commands through the native palette. Requires the tab user to allow commands and edits. Rechecks availability and permission at dispatch. Returns dispatched, NOT workflow completion; native dialogs and panels may need user input. No code, selectors or arbitrary arguments are accepted. File-picker commands require a real user gesture and cannot run here.',
    inputSchema: {
      type: 'object',
      properties: {
        command_id: { type: 'string', maxLength: 300 },
      },
      required: ['command_id'],
    },
    readOnly: false,
  },
];
