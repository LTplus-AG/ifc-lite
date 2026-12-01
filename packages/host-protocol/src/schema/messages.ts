/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The message schemas of both versions: one document per direction and
 * version, each a `oneOf` over its message types, sharing `$defs`.
 */

import { REQUEST_TYPES, EVENT_TYPES } from '../messages.js';
import { MAX_STREAM_LENGTH } from '../resume.js';
import { VIEWER_TAG } from '../v1.js';
import { closed, payloadRefs, ref, sharedDefs } from './defs.js';

const BASE = 'https://ifclite.dev/schemas/host-protocol';
const DRAFT = 'https://json-schema.org/draft/2020-12/schema';

type Payloads = ReturnType<typeof payloadRefs>;
const payload = (type: keyof Payloads) => payloadRefs()[type];

/** A request as the viewer reads it; `extra` adds the envelope's own members. */
function request(type: (typeof REQUEST_TYPES)[number], extra: Record<string, unknown>, required: string[]) {
  const body = payload(type);
  return {
    type: 'object',
    required: [...required, 'type', 'id', ...(body ? ['payload'] : [])],
    properties: { ...extra, type: { const: type }, id: ref('requestId'), ...(body ? { payload: body } : { payload: false }) },
  };
}

const event = (type: (typeof EVENT_TYPES)[number], extra: Record<string, unknown>, required: string[]) =>
  closed({ ...extra, type: { const: type }, payload: payload(type) }, [...required, 'type', 'payload']);

function build() {
  const v1Out = { source: { const: VIEWER_TAG }, version: { const: 1 } };
  const v1In = { target: { const: VIEWER_TAG } };

  const V1_VIEWER_SCHEMA = {
    $schema: DRAFT,
    $id: `${BASE}/v1/viewer-message.json`,
    title: 'ifc-lite host protocol v1: viewer to host (window message)',
    oneOf: [
      closed({ ...v1Out, type: { const: 'ready' }, payload: closed({ clashRuns: ref('clashRunDelivery') }, ['clashRuns']) }, ['source', 'version', 'type', 'payload']),
      ...EVENT_TYPES.map((type) => event(type, v1Out, ['source', 'version'])),
      closed({ ...v1Out, type: { const: 'reply' }, payload: ref('reply') }, ['source', 'version', 'type', 'payload']),
    ],
    $defs: sharedDefs(),
  } as const;

  const V1_HOST_SCHEMA = {
    $schema: DRAFT,
    $id: `${BASE}/v1/host-message.json`,
    title: 'ifc-lite host protocol v1: host to viewer (window message)',
    oneOf: REQUEST_TYPES.map((type) => request(type, v1In, ['target'])),
    $defs: sharedDefs(),
  } as const;

  /**
   * The handshake messages are open in both directions: every reader ignores members it does not
   * know, and a minor release may add optional ones, so a schema must not refuse them.
   */
  const open = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', required, properties });
  const refused = open({ type: { const: 'hello-refused' }, reason: { enum: ['unsupported-major', 'already-connected', 'malformed-hello'] }, protocol: ref('protocolVersion') }, ['type', 'reason', 'protocol']);
  const bye = closed({ type: { const: 'bye' } }, ['type']);
  // connection.resume (resume.ts): the host asks for numbered events, or names where its previous page left off.
  const stream = { type: 'string', minLength: 1, maxLength: MAX_STREAM_LENGTH };
  const resume = { anyOf: [{ const: true }, closed({ stream, seq: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } }, ['stream', 'seq'])] };
  const seq = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };

  const V2_VIEWER_SCHEMA = {
    $schema: DRAFT,
    $id: `${BASE}/v2/viewer-message.json`,
    title: 'ifc-lite host protocol v2: viewer to host or panel',
    description: 'The offer is a window message to a panel frame, with a MessagePort transferred; everything else travels on that port.',
    oneOf: [
      open({ source: { const: VIEWER_TAG }, type: { const: 'hello' }, protocol: ref('protocolVersion'), capabilities: ref('capabilities'), clashRuns: ref('clashRunDelivery') }, ['source', 'type', 'protocol', 'capabilities', 'clashRuns']),
      open({ source: false, type: { const: 'hello' }, protocol: ref('protocolVersion'), capabilities: ref('capabilities'), clashRuns: ref('clashRunDelivery'), stream, seq: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } }, ['type', 'protocol', 'capabilities', 'clashRuns']),
      refused,
      ref('replyOnPort'),
      ...EVENT_TYPES.map((type) => event(type, { seq }, [])),
      bye,
    ],
    $defs: {
      ...sharedDefs(),
      replyOnPort: {
        oneOf: [
          closed({ type: { const: 'reply' }, id: { anyOf: [ref('requestId'), { type: 'null' }] }, ok: { const: true }, result: {} }, ['type', 'id', 'ok', 'result']),
          closed({ type: { const: 'reply' }, id: { anyOf: [ref('requestId'), { type: 'null' }] }, ok: { const: false }, error: { type: 'string' } }, ['type', 'id', 'ok', 'error']),
        ],
      },
    },
  } as const;

  const V2_HOST_SCHEMA = {
    $schema: DRAFT,
    $id: `${BASE}/v2/host-message.json`,
    title: 'ifc-lite host protocol v2: host or panel to viewer',
    description: 'The hello is a window message to the viewer with a MessagePort transferred; everything else travels on that port.',
    oneOf: [
      { type: 'object', required: ['target', 'type', 'protocol'], properties: { target: { const: VIEWER_TAG }, type: { const: 'hello' }, protocol: ref('protocolVersion'), wants: ref('capabilities'), connectionId: { type: 'string', minLength: 1, maxLength: 128 }, resume } },
      { type: 'object', required: ['type', 'protocol'], properties: { target: false, type: { const: 'hello' }, protocol: ref('protocolVersion'), wants: ref('capabilities') } },
      refused,
      ...REQUEST_TYPES.map((type) => request(type, {}, [])),
      bye,
    ],
    $defs: sharedDefs(),
  } as const;
  return {
    'v1-viewer-message': V1_VIEWER_SCHEMA,
    'v1-host-message': V1_HOST_SCHEMA,
    'v2-viewer-message': V2_VIEWER_SCHEMA,
    'v2-host-message': V2_HOST_SCHEMA,
  } as const;
}

// Built on first use, never at load (the package is side-effect free).
let schemas: ReturnType<typeof build> | null = null;

/** Every schema, by the file name it is committed under in `schemas/`. */
export const getHostProtocolSchemas = () => (schemas ??= build());
/** Version 1, viewer to host (window message). */
export const getV1ViewerSchema = () => getHostProtocolSchemas()['v1-viewer-message'];
/** Version 1, host to viewer (window message). */
export const getV1HostSchema = () => getHostProtocolSchemas()['v1-host-message'];
/** Version 2, viewer to host or panel. */
export const getV2ViewerSchema = () => getHostProtocolSchemas()['v2-viewer-message'];
/** Version 2, host or panel to viewer. */
export const getV2HostSchema = () => getHostProtocolSchemas()['v2-host-message'];
