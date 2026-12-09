/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { readProvenance } from './provenance-read.js';
import { createProvenanceManifest, getProvenance, setProvenance, type ProvenanceAuthor } from './provenance.js';
import { PROVENANCE_KEY, type IfcxFile } from './types.js';

const bare: IfcxFile = {
  header: { id: '', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 't', timestamp: '2026-01-01T00:00:00.000Z' },
  imports: [],
  schemas: {},
  data: [],
};

/** A layer whose header stores `manifest` unvalidated, as a foreign tool may write it. */
const stored = (manifest: unknown): IfcxFile => ({
  ...bare,
  header: { ...bare.header, [PROVENANCE_KEY]: manifest } as IfcxFile['header'],
});

describe('readProvenance reads stored manifests other tools wrote (#12390)', () => {
  it('reads a valid manifest back unchanged', () => {
    const manifest = createProvenanceManifest({
      author: { kind: 'agent', principal: 'bot', tool: 't@1', session: 's' },
      intent: 'x',
      base: { kind: 'stack', id: 'blake3:00' },
      instructions_digest: 'blake3:11',
      checks: [{ tool: 'ids', spec: 'fire', result: 'pass', report: 'blake3:22' }],
      merge: { candidate: 'blake3:c', into: 'main', resolutions: [{ entity: 'w', choice: 'ours' }], waived_checks: [], resolver: 'r' },
      scope_claim: ['attr:*'],
      parents: ['blake3:p'],
      identity_map: [{ base: 'a', here: 'b', reason: 'derived' }],
      signatures: [{ alg: 'ed25519', key: 'k', sig: 's' }],
    });
    assert.deepStrictEqual(readProvenance(setProvenance(bare, manifest)), manifest);
  });

  it('returns the declared v1 fields only; the raw manifest keeps an undeclared key', () => {
    const author: ProvenanceAuthor = Object.assign({ kind: 'human' as const, principal: 'alice' }, { 'vendor:role': 'checker' });
    const file = setProvenance(bare, createProvenanceManifest({ author, intent: 'x', base: null }));
    assert.deepStrictEqual(readProvenance(file)?.author, { kind: 'human', principal: 'alice' });
    assert.strictEqual((getProvenance(file)?.author as unknown as Record<string, unknown>)['vendor:role'], 'checker');
  });

  it('returns nested records as their declared fields, never the stored objects', () => {
    const x = { 'vendor:role': 'checker' };
    const read = readProvenance(stored({
      identity_map: [{ base: 'a', here: 'b', reason: 'derived', ...x }],
      signatures: [{ alg: 'ed25519', key: 'k', sig: 's', ...x }],
      merge: {
        candidate: 'blake3:c', into: 'main', resolver: 'r',
        resolutions: [{ entity: 'w', choice: 'ours', ...x }, { entity: 'v', componentKey: 'c', choice: 'edited' }],
        waived_checks: [{ spec: 's', reason: 'r', waivedBy: 'w', ...x }],
      },
    }));
    assert.deepStrictEqual(read?.identity_map, [{ base: 'a', here: 'b', reason: 'derived' }]);
    assert.deepStrictEqual(read?.signatures, [{ alg: 'ed25519', key: 'k', sig: 's' }]);
    assert.deepStrictEqual(read?.merge, {
      candidate: 'blake3:c', into: 'main', resolver: 'r',
      resolutions: [{ entity: 'w', choice: 'ours' }, { entity: 'v', componentKey: 'c', choice: 'edited' }],
      waived_checks: [{ spec: 's', reason: 'r', waivedBy: 'w' }],
    });
  });

  it('reads no manifest for an absent key, null, or a non-object', () => {
    for (const value of [undefined, null, 'x', 42, []]) {
      assert.strictEqual(readProvenance(stored(value)), undefined, JSON.stringify(value));
    }
  });

  it('reads an absent or malformed author as unknown, keeping a stated string principal', () => {
    const cases: Array<[unknown, unknown]> = [
      [undefined, { kind: undefined, principal: undefined }],
      ['alice', { kind: undefined, principal: undefined }],
      [{ kind: 'robot', principal: 42 }, { kind: undefined, principal: undefined }],
      [{ kind: 'human', principal: '  ' }, { kind: 'human', principal: '  ' }],
      [{ kind: 'agent', principal: 'bot', model: 7 }, { kind: 'agent', principal: 'bot' }],
    ];
    for (const [author, expected] of cases) {
      assert.deepStrictEqual(readProvenance(stored({ author }))?.author, expected, JSON.stringify(author));
    }
  });

  it('leaves out a missing or non-string created and intent, and defaults every list', () => {
    assert.deepStrictEqual(readProvenance(stored({ created: 5, intent: null, parents: 'x', merge: { into: 'main' } })), {
      author: { kind: undefined, principal: undefined },
      base: null,
      parents: [],
      scope_claim: [],
      identity_map: [],
      checks: [],
      merge: null,
      signatures: [],
    });
  });

  it('never reads a malformed base, scope or merge as a baseless, unrestricted or plain layer', () => {
    const read = readProvenance(stored({
      base: 'blake3:00',
      scope_claim: ['attr:*', 42],
      merge: { candidate: 'blake3:c', resolutions: 'x' },
    }));
    assert.deepStrictEqual(read?.base, { kind: 'layer', id: '' });
    assert.deepStrictEqual(readProvenance(stored({ base: { id: 'blake3:00' } }))?.base, { kind: 'layer', id: 'blake3:00' });
    assert.deepStrictEqual(readProvenance(stored({ base: { kind: 'commit', id: 'blake3:00' } }))?.base, { kind: 'layer', id: '' });
    assert.strictEqual(readProvenance({ ...bare, header: null as unknown as IfcxFile['header'] }), undefined);
    assert.deepStrictEqual(read?.scope_claim, ['attr:*', '42']);
    assert.deepStrictEqual(read?.merge, { candidate: 'blake3:c', into: '', resolutions: [], waived_checks: [], resolver: '' });
    assert.deepStrictEqual(readProvenance(stored({ scope_claim: 'attr:*' }))?.scope_claim, ['attr:*']);
    assert.deepStrictEqual(readProvenance(stored({ scope_claim: null }))?.scope_claim, []);
    assert.deepStrictEqual(readProvenance(stored({ checks: { tool: 'ids', result: 'pass', spec: 'IDS-1' } }))?.checks, [{ tool: 'ids', spec: 'IDS-1', result: 'fail' }]);
  });

  it('keeps a malformed check as a failing one, so it can never read as green', () => {
    const checks = readProvenance(stored({ checks: [null, { tool: 'ids', spec: 'fire', result: 'pass', report: 9 }, { tool: 'ok', result: 'pass' }] }))?.checks;
    assert.deepStrictEqual(checks, [
      { tool: '', result: 'fail' },
      { tool: 'ids', spec: 'fire', result: 'fail' },
      { tool: 'ok', result: 'pass' },
    ]);
  });
});
