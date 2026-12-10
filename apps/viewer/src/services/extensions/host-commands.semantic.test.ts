/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ExtensionRuntime, type Bundle, type InstalledExtensionRecord } from '@ifc-lite/extensions';
import { createBimContext } from '@ifc-lite/sdk';
import { evaluateSemanticRules, setCompiledSemanticWasmModule } from '@ifc-lite/semantic/rules';
import type { SemanticRuleRunner } from '@ifc-lite/sandbox';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { createSemanticWorkerRunner, type SemanticWorkerLike } from '@/lib/extensions/semantic-worker-client';
import { runExtensionCommand } from './host-commands.js';
import { createBimSandboxFactory } from './sandbox-factory.js';

const wasmPath = resolve(import.meta.dirname, '../../../../../packages/wasm/pkg-semantic/ifc-lite-semantic_bg.wasm');
const hasWasm = existsSync(wasmPath);
if (hasWasm) {
  setCompiledSemanticWasmModule(new WebAssembly.Module(readFileSync(wasmPath)));
}

const extensionId = 'local.example.semantic-rules';
const commandId = 'local.example.semantic-rules.check';
const entryPath = 'src/check.js';

const SYNTHETIC_ONTOLOGY = `
@prefix ex: <https://example.invalid/rules#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:HeightCheck rdfs:subClassOf ex:Check .
`;

const SYNTHETIC_DATA = `
@prefix ex: <https://example.invalid/rules#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:bldg-1 a ex:Building ;
  ex:requiresMainSide true ;
  ex:height "12.50"^^xsd:decimal ;
  ex:limit "10.0"^^xsd:decimal ;
  ex:hasSide ex:s1, ex:s2 .
ex:s1 ex:isMain true .
ex:s2 ex:isMain true .
`;

const SYNTHETIC_SHAPES = `
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <https://example.invalid/rules#> .
ex:CompareHeight a sh:NodeShape ;
  sh:targetClass ex:Check ;
  sh:property [
    sh:path ex:actual ;
    sh:lessThanOrEquals ex:maximum ;
    sh:message "height exceeds limit" ;
  ] .
ex:SingleMainSide a sh:NodeShape ;
  sh:targetSubjectsOf ex:requiresMainSide ;
  sh:property [
    sh:path ex:hasSide ;
    sh:qualifiedValueShape [
      sh:property [ sh:path ex:isMain ; sh:hasValue true ]
    ] ;
    sh:qualifiedMinCount 1 ;
    sh:qualifiedMaxCount 1 ;
    sh:message "must have exactly one main side" ;
  ] .
`;

const COMMAND_SOURCE = `
async function run(ctx) {
  if (!ctx.bim.semantic || typeof ctx.bim.semantic.evaluate !== 'function') {
    throw new Error('semantic capability unavailable: bim.semantic = ' + typeof ctx.bim.semantic);
  }
  return await ctx.bim.semantic.evaluate(ctx.args);
}
`;

test('#12420 mounted extension command enforces semantic.evaluate grant, runs metered SPARQL+SHACL, and recovers after timeout', async (t) => {
  if (!hasWasm) {
    t.skip('packages/wasm/pkg-semantic/ifc-lite-semantic_bg.wasm not built');
    return;
  }

  let terminatedWorkers = 0;
  let stallNext = false;
  const workerBackedRunner: SemanticRuleRunner = createSemanticWorkerRunner({
    workerFactory: () => {
      let active = true;
      const worker: SemanticWorkerLike = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(message) {
          if (stallNext) {
            stallNext = false;
            return;
          }
          void evaluateSemanticRules(message.request).then(
            (result) => {
              if (active) worker.onmessage?.({ data: { id: message.id, result } } as MessageEvent);
            },
            (err: unknown) => {
              if (active) {
                worker.onmessage?.({
                  data: { id: message.id, error: err instanceof Error ? err.message : String(err) },
                } as MessageEvent);
              }
            },
          );
        },
        terminate() {
          if (active) {
            active = false;
            terminatedWorkers += 1;
          }
        },
      };
      return worker;
    },
  });

  const sdk = createBimContext({ backend: new LocalBackend(useViewerStore) });
  const runtime = new ExtensionRuntime({
    sdk,
    factory: createBimSandboxFactory({ sdk, semanticRunner: workerBackedRunner }),
    defaultLimits: { memoryBytes: 64 * 1024 * 1024, timeoutMs: 250, maxStackBytes: 1 * 1024 * 1024 },
  });
  t.after(() => runtime.disposeAll());

  const record: InstalledExtensionRecord = {
    id: extensionId,
    version: '0.1.0',
    installedAt: '2026-12-06T00:00:00.000Z',
    source: 'local',
    bundleHash: 'fixture-semantic',
    enabled: true,
    grantedCapabilities: ['model.read'],
  };
  const bundle: Bundle = {
    manifest: {
      manifestVersion: 1,
      id: extensionId,
      name: 'Semantic rules test',
      description: 'Verifies semantic.evaluate capability and metered evaluation',
      version: '0.1.0',
      license: 'MPL-2.0',
      engines: { ifcLiteSdk: '>=0.0.0' },
      capabilities: ['model.read', 'semantic.evaluate'],
      activation: [`onCommand:${commandId}`],
      contributes: { commands: [{ id: commandId, title: 'Run semantic rules' }] },
      entry: { commands: { [commandId]: entryPath } },
    },
    files: new Map([[entryPath, { path: entryPath, bytes: new TextEncoder().encode(COMMAND_SOURCE), text: COMMAND_SOURCE }]]),
  };

  const invoke = (args: Record<string, unknown>) =>
    runExtensionCommand({
      sdk,
      runtime,
      storage: { listExtensions: async () => [record] },
      loader: { getBundle: () => bundle },
      dispatcher: { fire: async () => [] },
    }, commandId, extensionId, args);

  const validRequest = {
    inputs: [
      { content: SYNTHETIC_ONTOLOGY, format: 'turtle', skolemPrefix: 'onto1' },
      { content: SYNTHETIC_DATA, format: 'turtle' },
    ],
    canonicalizeNumbers: true,
    operations: [{
      id: 'derive-height',
      skolemPrefix: 'op1',
      query: `
        PREFIX ex: <https://example.invalid/rules#>
        CONSTRUCT { _:c a ex:HeightCheck ; ex:actual ?h ; ex:maximum ?l }
        WHERE { ?b a ex:Building ; ex:height ?h ; ex:limit ?l }
      `,
    }],
    shapes: SYNTHETIC_SHAPES,
  };

  // 1. Without semantic.evaluate grant, bim.semantic is not exposed.
  await assert.rejects(invoke(validRequest), /bim\.semantic = undefined/);
  assert.equal(terminatedWorkers, 0);

  // 2. Grant semantic.evaluate and run full SPARQL + compiled SHACL job.
  await runtime.deactivate(extensionId);
  record.grantedCapabilities = ['model.read', 'semantic.evaluate'];
  const outcome = await invoke(validRequest);
  const value = outcome?.value as { type: string; value: { findings: Array<{ path?: string; value?: string }> } };
  assert.equal(value.type, 'fulfilled');
  assert.equal(value.value.findings.length, 2);
  assert.ok(value.value.findings.some((f) => f.path === 'https://example.invalid/rules#actual' && f.value === '12.5'));
  assert.ok(value.value.findings.some((f) => f.path === 'https://example.invalid/rules#hasSide'));
  assert.equal(terminatedWorkers, 1);

  // 3. Output triple overflow and unsupported SHACL shapes are refused cleanly.
  await assert.rejects(
    invoke({ ...validRequest, limits: { maxOutputTriples: 1 } }),
    /graph triple limit/,
  );
  await assert.rejects(
    invoke({ ...validRequest, shapes: `${SYNTHETIC_SHAPES}\nex:Bad a sh:NodeShape ; sh:targetClass ex:Check ; sh:js [] .` }),
    /Unsupported SHACL constraint/,
  );

  // 4. Forced timeout aborts and terminates the disposable worker; next call recovers cleanly.
  stallNext = true;
  const beforeStall = terminatedWorkers;
  await assert.rejects(invoke(validRequest), /interrupted|timeout|timed out/i);
  assert.equal(terminatedWorkers, beforeStall + 1);

  const recovered = await invoke(validRequest);
  const recValue = recovered?.value as { type: string; value: { findings: unknown[] } };
  assert.equal(recValue.type, 'fulfilled');
  assert.equal(recValue.value.findings.length, 2);
});

test('createSemanticWorkerRunner enforces concurrent worker admission cap and releases slots on abort', async () => {
  let created = 0;
  let terminated = 0;
  const runner = createSemanticWorkerRunner({
    maxConcurrent: 2,
    workerFactory: () => {
      created += 1;
      let active = true;
      const worker: SemanticWorkerLike = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage() {},
        terminate() {
          if (active) { active = false; terminated += 1; }
        },
      };
      return worker;
    },
  });

  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const req = { inputs: [{ content: '<urn:a> <urn:p> "1" .', format: 'ntriples' as const }] };
  const p1 = runner(req, ac1.signal);
  const p2 = runner(req, ac2.signal);
  // 3rd concurrent call is rejected BEFORE creating a 3rd worker.
  await assert.rejects(runner(req), /Too many concurrent semantic rule evaluations/);
  assert.equal(created, 2);

  ac1.abort();
  await assert.rejects(p1, /cancelled/);
  assert.equal(terminated, 1);

  // Slot released: another job can now be admitted.
  const ac3 = new AbortController();
  const p3 = runner(req, ac3.signal);
  assert.equal(created, 3);
  ac2.abort();
  ac3.abort();
  await assert.rejects(p2, /cancelled/);
  await assert.rejects(p3, /cancelled/);
  assert.equal(terminated, 3);

  // Non-finite maxConcurrent (NaN) must still enforce the host cap (2), not bypass it.
  let nanCreated = 0;
  const nanRunner = createSemanticWorkerRunner({
    maxConcurrent: Number.NaN,
    workerFactory: () => {
      nanCreated += 1;
      return {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage() {},
        terminate() {},
      };
    },
  });
  const n1 = new AbortController();
  const n2 = new AbortController();
  const np1 = nanRunner(req, n1.signal);
  const np2 = nanRunner(req, n2.signal);
  await assert.rejects(nanRunner(req), /Too many concurrent semantic rule evaluations/);
  assert.equal(nanCreated, 2);
  n1.abort();
  n2.abort();
  await assert.rejects(np1, /cancelled/);
  await assert.rejects(np2, /cancelled/);
});
