/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IncomingMessage } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RattleCheckStatus, RattleValidationReport } from '@ifc-lite/validate/rattle';
import { canonicalize } from '@ifc-lite/certify-receipt';
import { receiptFinding, verdictOf } from '../src/certify.js';
import { loadConfig, PINNED_RELEASE } from '../src/config.js';
import { diffFindings, parseReference } from '../src/diff.js';
import { headerViewDefinition } from '../src/header.js';
import { clientKey, JobQueue, RateLimiter } from '../src/limits.js';

describe('loadConfig', () => {
  const env = { RATTLE_BIN_DIR: '/rattle' };

  it('pins the release and makes a temporary key outside production', () => {
    expect(loadConfig(env)).toMatchObject({ release: PINNED_RELEASE, ephemeralKey: true, issuer: 'https://certify.ifclite.dev', maxUploadBytes: 50 * 1024 * 1024 });
    expect(loadConfig(env)).not.toHaveProperty('compare');
  });

  it('pins the release that the public trust page describes', () => {
    const { commit, manifestSha256 } = JSON.parse(readFileSync(new URL('../../certify-web/public/trust-data.json', import.meta.url), 'utf8')) as typeof PINNED_RELEASE;
    expect(loadConfig(env).release).toEqual({ commit, manifestSha256 });
  });

  it('refuses to start in production without a key', () => {
    expect(() => loadConfig({ ...env, NODE_ENV: 'production' })).toThrow('CERTIFY_SIGNING_KEY_PEM');
    const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const first = loadConfig({ ...env, NODE_ENV: 'production', CERTIFY_SIGNING_KEY_PEM: pem });
    // Many hosts store the line breaks of a variable as \n.
    const second = loadConfig({ ...env, NODE_ENV: 'production', CERTIFY_SIGNING_KEY_PEM: pem.replace(/\n/g, '\\n') });
    expect(first.ephemeralKey).toBe(false);
    expect(second.signer.keyId).toBe(first.signer.keyId);
  });

  it('refuses malformed values', () => {
    for (const wrong of [
      { MAX_UPLOAD_BYTES: '50MB' }, { PORT: '-1' }, { RATTLE_IFC_COMMIT: 'a'.repeat(40) }, { CERTIFY_ISSUER: 'http://certify.ifclite.dev' },
      { CERTIFY_ISSUER: 'https://certify.ifclite.dev/x' }, { BSMART_VALIDATOR_CMD: '[]' }, { CERTIFY_SIGNING_KEY_PEM: 'x' }, { RATTLE_BIN_DIR: '' },
    ]) expect(() => loadConfig({ ...env, ...wrong }), JSON.stringify(wrong)).toThrow();
  });
});

describe('limits', () => {
  const request = (remoteAddress: string, forwarded?: string) => ({ socket: { remoteAddress }, headers: forwarded ? { 'x-forwarded-for': forwarded } : {} }) as unknown as IncomingMessage;

  it('believes only the entries its own proxies appended', () => {
    expect(clientKey(request('10.0.0.1', '1.1.1.1, 2.2.2.2'), 0)).toBe('10.0.0.1');
    expect(clientKey(request('10.0.0.1', '1.1.1.1, 2.2.2.2'), 1)).toBe('2.2.2.2');
    expect(clientKey(request('10.0.0.1', 'forged, 1.1.1.1, 2.2.2.2'), 2)).toBe('1.1.1.1');
    expect(clientKey(request('10.0.0.1'), 1)).toBe('10.0.0.1');
    expect(clientKey(request('::ffff:10.0.0.1'), 0)).toBe('10.0.0.1');
  });

  it('limits an IPv6 network as one client', () => {
    expect(clientKey(request('2001:db8:1:2::5'), 0)).toBe('2001:db8:1:2');
    expect(clientKey(request('2001:db8:1:2:ffff:1:2:3'), 0)).toBe('2001:db8:1:2');
    expect(clientKey(request('2001:db8:1:3::5'), 0)).not.toBe('2001:db8:1:2');
    expect(clientKey(request('2001:db8::5'), 0)).toBe('2001:db8:0:0');
  });

  it('counts requests per client and window', () => {
    let now = 1000;
    const limiter = new RateLimiter({ requests: 2, windowMs: 10_000 }, () => now);
    limiter.take('a');
    limiter.take('a');
    limiter.take('b');
    expect(() => limiter.take('a')).toThrow(expect.objectContaining({ status: 429, headers: { 'Retry-After': '10' } }) as Error);
    now += 10_000;
    expect(() => limiter.take('a')).not.toThrow();
  });

  it('runs a bounded number of jobs and refuses more than the queue holds', async () => {
    const queue = new JobQueue(1, 1);
    const [first, second] = [queue.admit(), queue.admit()];
    expect(() => queue.admit()).toThrow(expect.objectContaining({ status: 503 }) as Error);
    let running = 0;
    let most = 0;
    const job = async () => { most = Math.max(most, ++running); await new Promise(resolve => setTimeout(resolve, 5)); running--; };
    await Promise.all([queue.run(job), queue.run(async () => { await job(); throw new Error('x'); }).catch(() => undefined), queue.run(job)]);
    expect(most).toBe(1);
    first();
    second();
    expect(() => queue.admit()).not.toThrow();
  });
});

describe('headerViewDefinition', () => {
  const read = (header: string) => headerViewDefinition(Buffer.from(`ISO-10303-21;HEADER;${header}ENDSEC;DATA;`));
  it('reads the claim and is not misled by comments, strings or data', () => {
    expect(read("FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');")).toBe('ReferenceView_V1.2');
    expect(read("/* FILE_DESCRIPTION(('ViewDefinition [Fake]')); */FILE_DESCRIPTION(('it''s; x','ViewDefinition[CoordinationView]'),'2;1');")).toBe('CoordinationView');
    expect(read("FILE_NAME('ViewDefinition [Fake]');FILE_DESCRIPTION((''),'2;1');")).toBeNull();
    expect(read("FILE_DESCRIPTION((''),'2;1');FILE_NAME('ViewDefinition [Fake]');")).toBeNull();
  });
});

describe('verdictOf', () => {
  const report = (changes: Partial<RattleValidationReport>, status: RattleCheckStatus = 'complete', whereUnknown = 0) =>
    ({ schema: 'IFC4', valid: true, findings: [], notEvaluated: [], attestation: { checks: { integrity: 'complete', 'entity-where': status }, whereUnknown }, ...changes }) as unknown as RattleValidationReport;

  it('passes only when every check gave its answer', () => {
    expect(verdictOf(report({}))).toBe('pass');
    for (const status of ['timed-out', 'not-installed', 'refused', 'unsupported'] as const) expect(verdictOf(report({}, status))).toBe('incomplete');
    expect(verdictOf(report({ notEvaluated: [{ scope: '', owner: '', label: '', reason: '' }] }))).toBe('incomplete');
    const finding = { category: 'schema', rule: 'x', message: '', check: 'integrity' } as const;
    expect(verdictOf(report({ findings: [finding], valid: false }, 'refused'))).toBe('fail');
    expect(verdictOf(report({ schema: 'unsupported', findings: [finding], valid: false }))).toBe('unsupported');
  });

  it('does not pass while a rule gave no answer, and still reports what is certain', () => {
    const finding = { category: 'schema', rule: 'x', message: '', check: 'integrity' } as const;
    expect(verdictOf(report({}, 'complete', 1))).toBe('incomplete');
    expect(verdictOf(report({ findings: [finding], valid: false }, 'complete', 1))).toBe('fail');
    expect(verdictOf(report({ findings: [finding], valid: false }))).toBe('fail');
    expect(verdictOf(report({ schema: 'unsupported', findings: [finding], valid: false }, 'unsupported', 1))).toBe('unsupported');
    expect(verdictOf(report({}))).toBe('pass');
  });

  it('keeps a message signable when the limit cuts a character in half', () => {
    const { message } = receiptFinding({ category: 'schema', rule: 'x', check: 'integrity', message: `${'a'.repeat(398)}\u{1F3E0}${'b'.repeat(50)}` });
    expect(() => canonicalize(message)).not.toThrow();
  });
});

describe('diffFindings', () => {
  const line = (value: object) => JSON.stringify({ level: 'error', ...value });
  it('pairs the two reports by rule and instance', () => {
    const reference = parseReference([
      line({ type: 'entity_rule', attribute: 'IfcQuantityLength.WR22', instance: '#134=IfcQuantityLength()', message: 'x\n\nOn instance:\n  #134=' }),
      line({ type: 'schema', attribute: 'IfcWall.OwnerHistory', instance: '#5=IfcWall()', message: 'Attribute not optional' }),
      line({ message: 'On instance:\n    #62=IfcDoor()\nRule IfcRoot.UR1:\n    unique\nViolated by:\n    #73=IfcWindow()' }),
      line({ type: 'entity_rule', attribute: 'IfcWall.WR1', instance: '#9=IfcWall()', message: 'only there' }),
      '{"level":"warning","message":"ignored"}', 'No validation issues found.',
    ].join('\n'));
    const diff = diffFindings([
      { category: 'entity_rule', rule: 'IfcQuantityLength.WR22', check: 'field-ledger', message: 'a', instance: 134 },
      { category: 'schema', rule: 'not-optional', attribute: 'IfcWall.OwnerHistory', check: 'field-ledger', message: 'b', instance: 5 },
      { category: 'unique_rule', rule: 'IfcRoot.UR1', check: 'unique', message: 'GlobalId must be unique; also used by #62', instance: 73 },
      { category: 'schema', rule: 'guid-format', attribute: 'IfcWall.GlobalId', check: 'field-ledger', message: 'only here', instance: 60 },
    ], reference);
    expect(diff).toMatchObject({ matched: 3, onlyVerified: 1, onlyReference: 1, truncated: false });
    expect(diff.rows.slice(0, 2)).toEqual([
      { rule: 'guid-format IfcWall.GlobalId', instance: 60, verified: 'only here' },
      { rule: 'IfcWall.WR1', instance: 9, entity: 'IfcWall', reference: 'only there' },
    ]);
  });
});
