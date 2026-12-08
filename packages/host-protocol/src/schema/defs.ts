/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The payload definitions both versions share, as JSON Schema (draft
 * 2020-12) `$defs`. Plain data, built from the same constants the types use;
 * the committed `schemas/*.json` are generated from it and a test fails when
 * they drift.
 *
 * Inbound messages (host to viewer) are described as the viewer accepts
 * them: unknown members are allowed, because the viewer drops them. The run
 * document is checked here only for the members every reader relies on;
 * `@ifc-lite/clash` publishes its full schema.
 */

import { MAX_DECISION_COMMENT_LENGTH, MAX_DECISION_KEY_LENGTH } from '../clash.js';
import { EVENT_TYPES, MAX_REQUEST_ID_LENGTH, REQUEST_TYPES } from '../messages.js';
import { CAPABILITY_IDS } from '../version.js';
import { MAX_VIEW_ELEMENTS, MAX_VIEW_PLANES, MAX_VIEW_REF_LENGTH } from '../view.js';

const ref = (name: string) => ({ $ref: `#/$defs/${name}` });
const vec3 = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
/** A direction: the viewer refuses the zero vector. */
const direction = { ...vec3, not: { const: [0, 0, 0] } };
const strings = { type: 'array', items: { type: 'string' } };
const count = { type: 'integer', minimum: 0 };
const closed = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', additionalProperties: false, required, properties });

function applyReportProps() {
  return {
  applied: closed({ models: strings, hidden: count, isolated: { anyOf: [count, { type: 'null' }] } }, ['models', 'hidden', 'isolated']),
  missingModels: strings,
  missingElements: count,
  skippedElements: {
    type: 'array',
    items: closed({
      model: { type: 'string' },
      globalId: { type: 'string' },
      reason: { enum: ['model-not-loaded', 'not-in-model', 'ambiguous'] },
      list: { enum: ['hidden', 'isolated'] },
    }, ['globalId', 'reason', 'list']),
  },
  isolationSkipped: { const: true },
  };
}
const applyReportRequired = ['applied', 'missingModels', 'missingElements', 'skippedElements'];

function buildDefs() {
  const applyReport = applyReportProps();
  return {
  requestId: { anyOf: [{ type: 'string', minLength: 1, maxLength: MAX_REQUEST_ID_LENGTH }, { type: 'number' }] },
  capability: { enum: [...CAPABILITY_IDS] },
  // Strings, not the enum: a peer of a newer minor may list capabilities this one does not know (they are dropped).
  capabilities: { type: 'array', items: { type: 'string' } },
  /** Open in every direction: a reader ignores version members it does not know (a newer minor may add some). */
  protocolVersion: { type: 'object', required: ['major', 'minor'], properties: { major: { type: 'integer', minimum: 1 }, minor: { type: 'integer', minimum: 0 } } },
  clashRunDelivery: { enum: ['on-submit', 'every-run'] },
  requestType: { enum: [...REQUEST_TYPES] },
  eventType: { enum: [...EVENT_TYPES] },
  viewRef: { type: 'string', minLength: 1, maxLength: MAX_VIEW_REF_LENGTH, pattern: '^[^\\u0000-\\u001f\\u007f]*[^\\s\\u0000-\\u001f\\u007f][^\\u0000-\\u001f\\u007f]*$' },
  viewElement: {
    type: 'object',
    required: ['globalId'],
    properties: { model: ref('viewRef'), globalId: ref('viewRef') },
  },
  viewElements: { type: 'array', maxItems: MAX_VIEW_ELEMENTS, items: ref('viewElement') },
  savedView: {
    title: 'HostSavedView',
    type: 'object',
    required: ['version', 'camera'],
    properties: {
      version: { const: 1 },
      camera: {
        type: 'object',
        required: ['projection', 'position', 'direction', 'up'],
        properties: {
          projection: { enum: ['perspective', 'orthographic'] },
          position: vec3,
          direction,
          up: direction,
          fieldOfView: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 180 },
          viewToWorldScale: { type: 'number', exclusiveMinimum: 0 },
        },
        if: { properties: { projection: { const: 'orthographic' } } },
        // JSON Schema's if/then keyword, plain data that is never awaited.
        // eslint-disable-next-line unicorn/no-thenable
        then: { required: ['viewToWorldScale'] },
      },
      models: {
        type: 'object',
        required: ['visible'],
        properties: { visible: { type: 'array', items: ref('viewRef') }, hidden: { type: 'array', items: ref('viewRef') } },
      },
      hidden: ref('viewElements'),
      isolated: ref('viewElements'),
      section: {
        type: 'object',
        required: ['planes'],
        properties: {
          planes: {
            type: 'array',
            maxItems: MAX_VIEW_PLANES,
            items: { type: 'object', required: ['location', 'direction'], properties: { location: vec3, direction } },
          },
        },
      },
    },
  },
  applyReport: { title: 'HostViewApplyReport', ...closed(applyReport, applyReportRequired) },
  startViewOutcome: {
    title: 'StartViewOutcome',
    oneOf: [
      closed({ state: { enum: ['complete', 'partial'] }, missingSlots: strings, ...applyReport }, ['state', 'missingSlots', ...applyReportRequired]),
      closed({ state: { const: 'dropped' } }, ['state']),
      closed({ state: { const: 'failed' }, error: { type: 'string' } }, ['state', 'error']),
      closed({ state: { const: 'refused' }, reason: { const: 'webgpu-unavailable' } }, ['state', 'reason']),
      closed({ state: { const: 'refused' }, reason: { const: 'invalid-view' }, error: { type: 'string' } }, ['state', 'reason', 'error']),
    ],
  },
  viewSaved: {
    oneOf: [
      closed({ ok: { const: true }, view: ref('savedView'), unnamedElements: count }, ['ok', 'view', 'unnamedElements']),
      closed({ ok: { const: false }, error: { type: 'string' } }, ['ok', 'error']),
    ],
  },
  clashReview: closed({
    status: { enum: ['open', 'resolved', 'accepted'] },
    comment: { type: 'string' },
    updatedAt: { type: 'number' },
    disposition: { const: 'ignored' },
  }, ['status']),
  clashRunDocument: {
    description: 'A clash run document, version 1 or 2, as @ifc-lite/clash writes it; that package publishes the full schema.',
    type: 'object',
    required: ['schema', 'version', 'runId', 'createdAt', 'manifest', 'findings'],
    properties: {
      schema: { type: 'string' },
      version: { enum: [1, 2] },
      runId: { type: ['string', 'null'] },
      createdAt: { type: 'string' },
      manifest: { type: 'object' },
      findings: { type: 'array' },
    },
  },
  clashRun: {
    oneOf: [
      closed({ ok: { const: true }, document: ref('clashRunDocument'), missingSlots: strings }, ['ok', 'document', 'missingSlots']),
      closed({ ok: { const: false }, error: { type: 'string' } }, ['ok', 'error']),
    ],
  },
  clashDecision: closed({
    legacyKey: { type: 'string' },
    review: ref('clashReview'),
    attribution: { enum: ['run', 'run-pending', 'no-run'] },
    findings: { type: 'array', items: closed({ id: { type: 'string' }, key: { type: ['string', 'null'] } }, ['id', 'key']) },
    run: { anyOf: [closed({ runId: { type: ['string', 'null'] }, createdAt: { type: 'string' } }, ['runId', 'createdAt']), { type: 'null' }] },
  }, ['legacyKey', 'review', 'attribution', 'findings', 'run']),
  clashDecisionInput: {
    type: 'object',
    required: ['legacyKey', 'status'],
    properties: {
      legacyKey: { type: 'string', minLength: 1, maxLength: MAX_DECISION_KEY_LENGTH, pattern: '\\S' },
      status: { enum: ['open', 'resolved', 'accepted'] },
      comment: { type: 'string', maxLength: MAX_DECISION_COMMENT_LENGTH },
      disposition: { const: 'ignored' },
    },
    if: { required: ['disposition'] },
    // JSON Schema's if/then keyword, plain data that is never awaited.
    // eslint-disable-next-line unicorn/no-thenable
    then: { properties: { status: { const: 'accepted' } } },
  },
  reply: {
    oneOf: [
      closed({ id: { anyOf: [ref('requestId'), { type: 'null' }] }, ok: { const: true }, result: {} }, ['id', 'ok', 'result']),
      closed({ id: { anyOf: [ref('requestId'), { type: 'null' }] }, ok: { const: false }, error: { type: 'string' } }, ['id', 'ok', 'error']),
    ],
  },
  } as const;
}

/** The payload definition of each request and event, by message type. */
function buildPayloadRefs() {
  return {
  'apply-view': ref('savedView'),
  'capture-view': null,
  'apply-clash-decisions': { type: 'array', items: ref('clashDecisionInput') },
  'start-view': ref('startViewOutcome'),
  'view-saved': ref('viewSaved'),
  'clash-run': ref('clashRun'),
  'clash-decision': ref('clashDecision'),
  } as const;
}

// Built on first use, never at load: the package is side-effect free, so a bundle that imports only
// its types or constants (the viewer's eager chunk) carries none of this.
let defs: ReturnType<typeof buildDefs> | null = null;
let payloads: ReturnType<typeof buildPayloadRefs> | null = null;
/** The shared `$defs`. */
export const sharedDefs = () => (defs ??= buildDefs());
/** The payload definition of each request and event, by message type. */
export const payloadRefs = () => (payloads ??= buildPayloadRefs());

export { ref, closed };
