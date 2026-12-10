/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { parseCapability } from '@ifc-lite/extensions';
import type { BimContext } from '@ifc-lite/sdk';
import { createSandbox } from './sandbox.js';
import type { SemanticRuleRequest, SemanticRuleResult } from './semantic-rules.js';

function cap(raw: string) {
  const parsed = parseCapability(raw);
  if (!parsed.ok) throw new Error(parsed.errors[0].message);
  return parsed.value;
}

const STUB_RESULT: SemanticRuleResult = {
  inputTriples: 1,
  graphTriples: 2,
  operations: [{ id: 'op1', constructed: 1, added: 1, durationMs: 1 }],
  findings: [],
  queries: [],
  metrics: { durationMs: 2, remainingFuel: 999_000, wasmMemoryBytes: 65536 },
};

describe('bim.semantic bridge', () => {
  it('hides bim.semantic when semantic permission is disabled (default)', async () => {
    const sandbox = await createSandbox({} as BimContext);
    try {
      const result = await sandbox.eval('typeof bim.semantic', { typescript: false });
      expect(result.value).toBe('undefined');
    } finally {
      sandbox.dispose();
    }
  });

  it('refuses calls when permission is true but semantic.evaluate grant is absent', async () => {
    let called = false;
    const sandbox = await createSandbox({} as BimContext, {
      permissions: { semantic: true },
      semantic: {
        grants: [cap('model.read')],
        runner: async () => {
          called = true;
          return STUB_RESULT;
        },
      },
    });
    try {
      await expect(
        sandbox.eval('bim.semantic.evaluate({ inputs: [{ content: "<urn:a> <urn:p> <urn:b> .", format: "ntriples" }] })', {
          typescript: false,
        }),
      ).rejects.toThrow(/semantic\.evaluate/);
      expect(called).toBe(false);
    } finally {
      sandbox.dispose();
    }
  });

  it('validates requests, forwards hostSignal, and returns the runner result when granted', async () => {
    let seenRequest: SemanticRuleRequest | undefined;
    let seenSignal: AbortSignal | undefined;
    const sandbox = await createSandbox({} as BimContext, {
      permissions: { semantic: true },
      semantic: {
        grants: [cap('semantic.evaluate')],
        runner: async (req, signal) => {
          seenRequest = req;
          seenSignal = signal;
          return STUB_RESULT;
        },
      },
    });
    try {
      const res = await sandbox.eval(
        `bim.semantic.evaluate({
          inputs: [{ content: '<urn:a> <urn:p> "1" .', format: 'ntriples' }],
          operations: [{ id: 'op1', query: 'CONSTRUCT { ?s <urn:q> ?o } WHERE { ?s <urn:p> ?o }' }],
        })`,
        { typescript: false },
      );
      expect(res.value).toEqual({ type: 'fulfilled', value: STUB_RESULT });
      expect(seenRequest?.inputs).toHaveLength(1);
      expect(seenRequest?.operations?.[0]?.accumulate).toBe(true);
      expect(seenSignal).toBeInstanceOf(AbortSignal);
      expect(seenSignal?.aborted).toBe(false);

      await expect(
        sandbox.eval('bim.semantic.evaluate({ inputs: [] })', { typescript: false }),
      ).rejects.toThrow(/non-empty array/);

      await sandbox.eval(
        `bim.semantic.evaluate({
          inputs: [{ content: '<urn:a> <urn:p> "1" .', format: 'ntriples' }],
          limits: { maxRows: 5001, maxFindings: 99999 },
        })`,
        { typescript: false },
      );
      expect(seenRequest?.limits?.maxRows).toBe(5000);
      expect(seenRequest?.limits?.maxFindings).toBe(1000);

      await expect(
        sandbox.eval(
          `bim.semantic.evaluate({
            inputs: [{ content: '<urn:a> <urn:p> "1" .', format: 'ntriples' }],
            limits: { maxRows: 0 },
          })`,
          { typescript: false },
        ),
      ).rejects.toThrow(/positive integer/);

      await expect(
        sandbox.eval(
          `bim.semantic.evaluate({
            inputs: [{ content: '_:x <urn:p> "1" .', format: 'ntriples', skolemPrefix: '' }],
          })`,
          { typescript: false },
        ),
      ).rejects.toThrow(/skolemPrefix must be a non-empty string/);

      await expect(
        sandbox.eval(
          `bim.semantic.evaluate({
            inputs: [{ content: '<urn:a> <urn:p> "1" .', format: 'ntriples' }],
            operations: [{ id: 'op1', skolemPrefix: '', query: 'CONSTRUCT { _:b <urn:q> ?o } WHERE { ?s <urn:p> ?o }' }],
          })`,
          { typescript: false },
        ),
      ).rejects.toThrow(/skolemPrefix must be a non-empty string/);
    } finally {
      sandbox.dispose();
    }
  });

  it('aborts hostSignal when the sandbox timeout fires during bim.semantic.evaluate', async () => {
    let aborted = false;
    const sandbox = await createSandbox({} as BimContext, {
      permissions: { semantic: true },
      limits: { timeoutMs: 80 },
      semantic: {
        grants: [cap('semantic.evaluate')],
        runner: (_req, signal) => new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('cancelled'));
          }, { once: true });
        }),
      },
    });
    try {
      await expect(
        sandbox.eval('bim.semantic.evaluate({ inputs: [{ content: "<urn:a> <urn:p> <urn:b> .", format: "ntriples" }] })', {
          typescript: false,
        }),
      ).rejects.toThrow(/interrupted|timeout|timed out/i);
      expect(aborted).toBe(true);
    } finally {
      sandbox.dispose();
    }
  });

  it('keeps internal-only semantic rule helpers off the package root entrypoint', async () => {
    const entry = await import('./index.js');
    expect('validateSemanticRuleRequest' in entry).toBe(true);
    expect('SEMANTIC_RULE_DEFAULTS' in entry).toBe(true);
    expect('hasSemanticEvaluateGrant' in entry).toBe(false);
    expect('SemanticDeniedError' in entry).toBe(false);
    expect('SEMANTIC_RULE_CEILINGS' in entry).toBe(false);
  });
});
