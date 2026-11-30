/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The JSON Schemas against the types and the recorded transcripts: every
 * message type has a typed sample the schema accepts, the schemas' type
 * lists are the types' lists, every transcript message validates (and each
 * deliberately malformed one does not), and no message can carry credentials.
 */

import { describe, expect, it } from 'vitest';
import {
  EVENT_TYPES, REQUEST_TYPES, V1_OUTBOUND_TYPES, VIEWER_TAG,
  type EventPayloads, type HostSavedView, type RequestPayloads, type V1HostRequest, type V1ViewerMessage, type V2Event, type V2Request,
} from '../src/index.js';
import { getHostProtocolSchemas } from '../src/schema/index.js';

const HOST_PROTOCOL_SCHEMAS = getHostProtocolSchemas();
import { schemaErrors, transcripts } from './helpers.js';

const VIEW: HostSavedView = {
  version: 1,
  camera: { projection: 'orthographic', position: [1, 2, 3], direction: [0, 0, -1], up: [0, 1, 0], viewToWorldScale: 12 },
  models: { visible: ['arch'], hidden: ['struct'] },
  hidden: [{ model: 'arch', globalId: '0K7w7JN4X3Ae9wq8z_zF2v' }],
  isolated: [{ globalId: '1hOSvn6df7F8_7GcBWlRGQ' }],
  section: { planes: [{ location: [0, 0, 1], direction: [0, 0, 1] }] },
};
const REPORT = { applied: { models: ['arch'], hidden: 1, isolated: null }, missingModels: ['struct'], missingElements: 1, skippedElements: [{ model: 'struct', globalId: 'x', reason: 'model-not-loaded' as const, list: 'hidden' as const }] };
const DOCUMENT = { schema: 'https://ifclite.dev/schemas/clash-run/v1.json', version: 1 as const, runId: null, createdAt: '2026-11-30T00:00:00.000Z', labels: [], manifest: {}, findings: [] };

/** One sample per request; a type added without a sample fails to compile here. */
const REQUESTS: { [T in keyof RequestPayloads]: RequestPayloads[T] } = {
  'apply-view': VIEW,
  'capture-view': undefined,
  'apply-clash-decisions': [{ legacyKey: 'r1|a|b', status: 'accepted', disposition: 'ignored', comment: 'sleeve' }],
};
/** Every event, with each shape it can take. */
const EVENTS: { [T in keyof EventPayloads]: EventPayloads[T][] } = {
  'start-view': [
    { state: 'complete', missingSlots: [], ...REPORT },
    { state: 'partial', missingSlots: ['struct'], ...REPORT, isolationSkipped: true },
    { state: 'dropped' }, { state: 'failed', error: 'load failed' },
    { state: 'refused', reason: 'webgpu-unavailable' }, { state: 'refused', reason: 'invalid-view', error: 'Invalid saved view: camera' },
  ],
  'view-saved': [{ ok: true, view: VIEW, unnamedElements: 2 }, { ok: false, error: 'no renderer' }],
  'clash-run': [{ ok: true, document: DOCUMENT, missingSlots: ['struct'] }, { ok: false, error: 'no document' }],
  'clash-decision': [
    { legacyKey: 'r1|a|b', review: { status: 'accepted', disposition: 'ignored', updatedAt: 1 }, attribution: 'run', findings: [{ id: 'f1', key: 'k' }], run: { runId: null, createdAt: DOCUMENT.createdAt } },
    { legacyKey: 'r1|a|b', review: { status: 'open' }, attribution: 'run-pending', findings: [], run: null },
  ],
};

const enumOf = (schema: unknown): unknown[] => (schema as { enum: unknown[] }).enum;
const defs = HOST_PROTOCOL_SCHEMAS['v2-viewer-message'].$defs;

describe('JSON Schemas match the types', () => {
  it('list exactly the request and event types', () => {
    expect(enumOf(defs.requestType)).toEqual([...REQUEST_TYPES]);
    expect(enumOf(defs.eventType)).toEqual([...EVENT_TYPES]);
    expect(Object.keys(REQUESTS).sort()).toEqual([...REQUEST_TYPES].sort());
    expect(Object.keys(EVENTS).sort()).toEqual([...EVENT_TYPES].sort());
    expect(HOST_PROTOCOL_SCHEMAS['v1-viewer-message'].oneOf).toHaveLength(V1_OUTBOUND_TYPES.length);
  });

  for (const type of REQUEST_TYPES) {
    it(`accept a typed ${type} request in both versions`, () => {
      const payload = REQUESTS[type];
      const v1 = { target: VIEWER_TAG, id: 1, type, ...(payload === undefined ? {} : { payload }) } as V1HostRequest;
      const v2 = { id: 'a', type, ...(payload === undefined ? {} : { payload }) } as V2Request;
      expect(schemaErrors(1, 'host', v1)).toBeNull();
      expect(schemaErrors(2, 'host', v2)).toBeNull();
    });
  }

  for (const type of EVENT_TYPES) {
    it(`accept every shape of a typed ${type} event in both versions`, () => {
      for (const payload of EVENTS[type]) {
        const v1 = { source: VIEWER_TAG, version: 1, type, payload } as V1ViewerMessage;
        const v2 = { type, payload } as V2Event;
        expect(schemaErrors(1, 'viewer', v1)).toBeNull();
        expect(schemaErrors(2, 'viewer', v2)).toBeNull();
      }
    });
  }

  const refusals: Array<[string, 1 | 2, 'host' | 'viewer', unknown]> = [
    ['an orthographic camera without its scale', 1, 'host', { target: VIEWER_TAG, id: 1, type: 'apply-view', payload: { ...VIEW, camera: { ...VIEW.camera, viewToWorldScale: undefined } } }],
    ['a blank GlobalId', 2, 'host', { id: 1, type: 'apply-view', payload: { ...VIEW, hidden: [{ globalId: '  ' }] } }],
    ['a GlobalId with a control character inside', 2, 'host', { id: 1, type: 'apply-view', payload: { ...VIEW, hidden: [{ globalId: 'a\u0001b' }] } }],
    ['a GlobalId that is only a control character', 1, 'host', { target: VIEWER_TAG, id: 1, type: 'apply-view', payload: { ...VIEW, isolated: [{ model: '\u0001', globalId: 'x' }] } }],
    ['a zero camera direction', 2, 'host', { id: 1, type: 'apply-view', payload: { ...VIEW, camera: { ...VIEW.camera, direction: [0, 0, 0] } } }],
    ['a zero camera up', 1, 'host', { target: VIEWER_TAG, id: 1, type: 'apply-view', payload: { ...VIEW, camera: { ...VIEW.camera, up: [0, 0, 0] } } }],
    ['a zero section plane direction', 2, 'host', { id: 1, type: 'apply-view', payload: { ...VIEW, section: { planes: [{ location: [0, 0, 0], direction: [0, 0, 0] }] } } }],
    ['a hello with an empty connectionId', 2, 'host', { target: VIEWER_TAG, type: 'hello', protocol: { major: 2, minor: 0 }, connectionId: '' }],
    ['ignored without accepted', 2, 'host', { id: 1, type: 'apply-clash-decisions', payload: [{ legacyKey: 'k', status: 'open', disposition: 'ignored' }] }],
    ['capture-view with a payload', 1, 'host', { target: VIEWER_TAG, id: 1, type: 'capture-view', payload: {} }],
    ['an empty id', 2, 'host', { id: '', type: 'capture-view' }],
    ['a start-view outcome with an unknown state', 2, 'viewer', { type: 'start-view', payload: { state: 'done' } }],
    ['a v1 message without its version', 1, 'viewer', { source: VIEWER_TAG, type: 'ready', payload: { clashRuns: 'on-submit' } }],
  ];
  for (const [name, version, from, message] of refusals) {
    it(`refuse ${name}`, () => { expect(schemaErrors(version, from, message)).not.toBeNull(); });
  }

  // A newer minor may add version or hello members; every reader ignores them, so no handshake schema may refuse them.
  const newer = { major: 2, minor: 1, build: 'dev' };
  const handshakes: Array<[string, 1 | 2, 'host' | 'viewer', unknown]> = [
    ['a host hello', 2, 'host', { target: VIEWER_TAG, type: 'hello', protocol: newer, connectionId: '\u{1F600}'.repeat(128), resumeFrom: 7 }],
    ['a panel hello', 2, 'host', { type: 'hello', protocol: newer, wants: ['clash.run'], extra: true }],
    ['a refusal from the host side', 2, 'host', { type: 'hello-refused', reason: 'unsupported-major', protocol: newer, detail: 'x' }],
    ['a viewer hello', 2, 'viewer', { type: 'hello', protocol: newer, capabilities: ['view.apply', 'from.a.newer.minor'], clashRuns: 'on-submit', extra: true }],
    ['a viewer offer to a panel', 2, 'viewer', { source: VIEWER_TAG, type: 'hello', protocol: newer, capabilities: [], clashRuns: 'every-run', extra: true }],
    ['a refusal from the viewer', 2, 'viewer', { type: 'hello-refused', reason: 'malformed-hello', protocol: newer, detail: 'x' }],
  ];
  for (const [name, version, from, message] of handshakes) {
    it(`accept ${name} carrying members a newer minor added`, () => { expect(schemaErrors(version, from, message)).toBeNull(); });
  }
  // The published pattern is `\u0000-\u001f` escapes, not caret notation: ordinary and real GlobalIds must pass it in every schema.
  const viewRefs = ['Hello', '0K7w7JN4X3Ae9wq8z_zF2v', '3$qwq2Bj1EzgHZ0ZWkfpXP', 'arch', 'processed:' + 'a'.repeat(64)];
  for (const name of Object.keys(HOST_PROTOCOL_SCHEMAS) as Array<keyof typeof HOST_PROTOCOL_SCHEMAS>) {
    it(`accept ordinary and real GlobalIds with capitals and underscores in ${name}'s viewRef pattern`, () => {
      const { pattern } = HOST_PROTOCOL_SCHEMAS[name].$defs.viewRef as { pattern: string };
      const regex = new RegExp(pattern, 'u');
      for (const value of viewRefs) expect(regex.test(value), value).toBe(true);
      for (const value of ['', '   ', 'a\u0001b', '\u007f']) expect(regex.test(value), JSON.stringify(value)).toBe(false);
    });
  }
  it('accept "Hello" and a real GlobalId through a whole saved view, both versions', () => {
    const view = { ...VIEW, models: { visible: ['Hello'] }, hidden: [{ model: 'Hello', globalId: '0K7w7JN4X3Ae9wq8z_zF2v' }] };
    expect(schemaErrors(1, 'host', { target: VIEWER_TAG, id: 1, type: 'apply-view', payload: view })).toBeNull();
    expect(schemaErrors(2, 'host', { id: 1, type: 'apply-view', payload: view })).toBeNull();
    expect(schemaErrors(2, 'viewer', { type: 'view-saved', payload: { ok: true, view, unnamedElements: 0 } })).toBeNull();
  });

  it('still refuse a handshake version without its minor, or with a major below 1', () => {
    expect(schemaErrors(2, 'viewer', { type: 'hello', protocol: { major: 2 }, capabilities: [], clashRuns: 'on-submit' })).not.toBeNull();
    expect(schemaErrors(2, 'host', { target: VIEWER_TAG, type: 'hello', protocol: { major: 0, minor: 0 } })).not.toBeNull();
  });

  it('give no message a field for credentials (no token, cookie, session or authorization crosses the bridge)', () => {
    const names = new Set<string>();
    const walk = (node: unknown) => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (typeof node !== 'object' || node === null) return;
      const props = (node as { properties?: Record<string, unknown> }).properties;
      if (props) for (const key of Object.keys(props)) names.add(key.toLowerCase());
      Object.values(node).forEach(walk);
    };
    walk(HOST_PROTOCOL_SCHEMAS);
    expect(names.size).toBeGreaterThan(20);
    for (const name of names) expect(name).not.toMatch(/token|authori[sz]ation|cookie|session|password|secret/);
  });
});

describe('recorded transcripts', () => {
  for (const transcript of transcripts()) {
    it(`${transcript.name}: every message validates, and every deliberately malformed one does not`, () => {
      for (const [i, step] of transcript.steps.entries()) {
        const errors = schemaErrors(transcript.version, step.from, step.message);
        if (step.outsideSchema) expect(errors, `step ${i}`).not.toBeNull();
        else expect(errors, `step ${i}: ${errors}`).toBeNull();
      }
    });
  }
});
