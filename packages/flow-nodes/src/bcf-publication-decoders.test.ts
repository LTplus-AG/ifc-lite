/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stored-record decoders return freshly built records, detached from the parsed
 * JSON: a valid record decodes to an equal value, and the strict field sets
 * still refuse unknown keys rather than silently dropping them.
 */

import { describe, expect, it } from 'vitest';
import { decodeAttempt, decodeCheck, decodeOutcome, intentDigest, normalizeIntent } from './bcf-publication-codec.js';
import { loadCheckEpoch, verifyCheckEpoch } from './bcf-publication-epochs.js';

const AT = '2026-12-14T00:00:00.000Z';
const HEX = (c: string) => c.repeat(64);
const intent = normalizeIntent({ nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl: 'https://bcf.example.com/bcf',
  version: '3.0', projectId: 'project-1', payload: { title: 'Clash at grid C4' } });
const digest = intentDigest(intent);
const id = `${digest}-1`;
const filename = `${id}.intent.json`;
const rawAttempt = () => ({ version: 1, id, digest, generation: 1, intent: structuredClone(intent), queuedAt: AT, owner: { pid: 42, host: HEX('a') } });
const attempt = decodeAttempt(rawAttempt(), filename);
const enoent = () => Object.assign(new Error('missing'), { code: 'ENOENT' });

describe('decodeAttempt (#13375)', () => {
  it('decodes a valid attempt to an equal, detached record', () => {
    const raw = rawAttempt();
    const decoded = decodeAttempt(raw, filename);
    expect(decoded).toEqual(raw);
    expect(decoded).not.toBe(raw);
    expect(decoded.owner).not.toBe(raw.owner);
    raw.owner.pid = 7;
    expect(decoded.owner.pid).toBe(42);
  });

  it('keeps a complete owner identity and refuses a partial one', () => {
    const raw = { ...rawAttempt(), owner: { pid: 42, host: HEX('a'), boot: HEX('b'), domain: HEX('c'), instance: HEX('d') } };
    expect(decodeAttempt(raw, filename).owner).toEqual(raw.owner);
    expect(() => decodeAttempt({ ...rawAttempt(), owner: { pid: 42, host: HEX('a'), boot: HEX('b') } }, filename)).toThrow(/incomplete owner identity/);
    expect(() => decodeAttempt({ ...rawAttempt(), owner: { pid: 42, host: HEX('a'), boot: 'B', domain: HEX('c'), instance: HEX('d') } }, filename)).toThrow(/incomplete owner identity/);
  });

  it('refuses unknown attempt and owner keys', () => {
    expect(() => decodeAttempt({ ...rawAttempt(), extra: true }, filename)).toThrow(/unknown attempt fields/);
    expect(() => decodeAttempt({ ...rawAttempt(), owner: { pid: 42, host: HEX('a'), extra: true } }, filename)).toThrow(/malformed attempt/);
  });
});

describe('decodeOutcome (#13375)', () => {
  const done = () => ({ version: 1, id, digest, state: 'done', receipt: { remoteGuid: 'topic-1', at: AT, evidence: 'response' } });
  const failed = () => ({ version: 1, id, digest, state: 'failed', failure: { code: 'auth', message: 'Unauthorized', at: AT, status: 401 } });

  it('decodes valid done and failed outcomes to equal, detached records', () => {
    for (const raw of [done(), failed()]) {
      const decoded = decodeOutcome(raw, attempt);
      expect(decoded).toEqual(raw);
      expect(decoded).not.toBe(raw);
    }
    const raw = done();
    expect(decodeOutcome(raw, attempt).receipt).not.toBe(raw.receipt);
  });

  it('omits status when the failure has none', () => {
    const raw = { version: 1, id, digest, state: 'uncertain', failure: { code: 'no-response', message: 'Timed out', at: AT } };
    const decoded = decodeOutcome(raw, attempt);
    expect(decoded).toEqual(raw);
    expect(decoded.failure && 'status' in decoded.failure).toBe(false);
  });

  it('refuses unknown outcome, receipt and failure keys', () => {
    expect(() => decodeOutcome({ ...done(), extra: true }, attempt)).toThrow(/unknown outcome fields/);
    expect(() => decodeOutcome({ ...done(), receipt: { ...done().receipt, extra: true } }, attempt)).toThrow(/invalid receipt/);
    expect(() => decodeOutcome({ ...failed(), failure: { ...failed().failure, extra: true } }, attempt)).toThrow(/invalid failure/);
  });
});

describe('decodeCheck (#13375)', () => {
  const checked = () => ({ version: 1, id, digest, checkId: '1',
    check: { at: AT, result: 'absent', candidates: [], fullReadAccessConfirmed: true } });
  const ambiguous = () => ({ version: 1, id, digest, checkId: '2',
    check: { at: AT, result: 'ambiguous', candidates: [{ guid: 'topic-1' }, { guid: 'topic-2' }] } });

  it('decodes valid checks to equal, detached records', () => {
    const raw = checked();
    const decoded = decodeCheck(raw, attempt, `${id}.checked-1.json`);
    expect(decoded).toEqual(raw);
    expect(decoded).not.toBe(raw);
    expect(decoded.check).not.toBe(raw.check);
    const many = ambiguous();
    const decodedMany = decodeCheck(many, attempt, `${id}.checked-2.json`);
    expect(decodedMany).toEqual(many);
    expect(decodedMany.check.candidates[0]).not.toBe(many.check.candidates[0]);
  });

  it('leaves fullReadAccessConfirmed absent when it was not given and refuses false', () => {
    const { fullReadAccessConfirmed: _confirmed, ...check } = checked().check;
    const decoded = decodeCheck({ ...checked(), check }, attempt, `${id}.checked-1.json`);
    expect('fullReadAccessConfirmed' in decoded.check).toBe(false);
    expect(() => decodeCheck({ ...checked(), check: { ...check, fullReadAccessConfirmed: false } }, attempt, `${id}.checked-1.json`))
      .toThrow(/invalid checked candidates/);
  });

  it('refuses unknown check, body and candidate keys', () => {
    const name = `${id}.checked-1.json`;
    expect(() => decodeCheck({ ...checked(), extra: true }, attempt, name)).toThrow(/invalid checked candidates/);
    expect(() => decodeCheck({ ...checked(), check: { ...checked().check, extra: true } }, attempt, name)).toThrow(/invalid checked candidates/);
    expect(() => decodeCheck({ ...ambiguous(), check: { ...ambiguous().check, candidates: [{ guid: 'g', extra: 1 }] } }, attempt, `${id}.checked-2.json`))
      .toThrow(/invalid checked candidates/);
  });
});

describe('single-element arrays in string fields (#13375)', () => {
  // Earlier decoders compared `String(value)`, so `['failed']` passed as `'failed'`.
  it('refuses an array-valued outcome state', () => {
    const raw = { version: 1, id, digest, state: ['failed'], failure: { code: 'auth', message: 'Unauthorized', at: AT, status: 401 } };
    expect(() => decodeOutcome(raw, attempt)).toThrow(/malformed outcome/);
  });

  it('refuses an array-valued failure code', () => {
    const raw = { version: 1, id, digest, state: 'failed', failure: { code: ['auth'], message: 'Unauthorized', at: AT, status: 401 } };
    expect(() => decodeOutcome(raw, attempt)).toThrow(/invalid failure/);
  });

  it('refuses an array-valued receipt evidence on a checked outcome', () => {
    const raw = { version: 1, id, digest, state: 'done', receipt: { remoteGuid: 'topic-1', at: AT, evidence: ['reconciled'] } };
    expect(() => decodeOutcome(raw, attempt, true)).toThrow(/invalid receipt/);
  });

  it('refuses an array-valued check result', () => {
    const raw = { version: 1, id, digest, checkId: '1', check: { at: AT, result: ['absent'], candidates: [] } };
    expect(() => decodeCheck(raw, attempt, `${id}.checked-1.json`)).toThrow(/invalid checked candidates/);
  });
});

describe('recovery epoch markers (#13375)', () => {
  const previous = () => ({ version: 1, id, digest, checkId: '16', check: { at: AT, result: 'unavailable', candidates: [] } });
  const markers = () => new Map<number, unknown>([
    [1, { version: 1, id, digest, epoch: 1 }],
    [2, { version: 1, id, digest, epoch: 2, previous: previous() }],
  ]);

  it('returns the preceding proof as an equal, detached record', async () => {
    const stored = markers();
    const result = await loadCheckEpoch(attempt, async (epoch, name) => {
      if (name === 'marker.json' && stored.has(epoch)) return stored.get(epoch);
      throw enoent();
    });
    const raw = (stored.get(2) as { previous: unknown }).previous;
    expect(result).toEqual({ checks: [raw], pending: false });
    expect(result.checks[0]).not.toBe(raw);
  });

  it('accepts an equal marker and refuses one with an unknown key', () => {
    const expected = { version: 1 as const, id, digest, epoch: 1 };
    expect(() => verifyCheckEpoch({ version: 1, id, digest, epoch: 1 }, expected, attempt)).not.toThrow();
    expect(() => verifyCheckEpoch({ version: 1, id, digest, epoch: 1, extra: true }, expected, attempt)).toThrow(/invalid recovery epoch/);
  });
});
