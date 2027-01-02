/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { IfcxParamFile } from '@ifc-lite/wasm/ifcx-param';

// Plain .mjs outside the viewer: a computed specifier keeps it out of the typed module graph.
const hostPreconditions = new URL('../../../../scripts/lib/host-preconditions.mjs', import.meta.url).href;
const { skipUnlessFilesExist }: {
  skipUnlessFilesExist: (root: string, files: string[], remedy: string) => string | false;
} = await import(hostPreconditions);

const ROOT = new URL('../../../../', import.meta.url);
const PAYLOAD = 'packages/wasm/pkg-ifcx-param/ifc-lite-ifcx-param';
const WASM = new URL(`${PAYLOAD}_bg.wasm`, ROOT);
/** Why a test that evaluates is skipped, or false. CI never skips one: without the payload it fails there. */
export const PARAM_PAYLOAD_MISSING = skipUnlessFilesExist(fileURLToPath(ROOT), [`${PAYLOAD}.js`, `${PAYLOAD}_bg.wasm`], 'pnpm build:wasm');

/** The evaluator worker's body in process: init loads the payload, evaluate maps the result. */
export class InProcessWorker extends EventTarget {
  static evaluations = 0;
  static released = 0;
  private readonly files = new Map<number, IfcxParamFile>();
  constructor(private readonly options: { fail?: string } = {}) {
    super();
  }
  postMessage(message: { type: 'init' } | { type: 'release'; file: number } | {
    type: 'evaluate'; id: number; file: number; open?: { documents: string[]; meshes: string[] };
    input: { definitionDigest: string; path: string; nodesJson: string; profile: string[] };
  }) {
    if (message.type === 'release') {
      InProcessWorker.released++;
      this.files.get(message.file)?.free();
      this.files.delete(message.file);
      return;
    }
    void this.answer(message).then(
      (data) => this.dispatchEvent(new MessageEvent('message', { data })),
      () => this.dispatchEvent(new Event('error')),
    );
  }
  private async answer(message: Exclude<Parameters<InProcessWorker['postMessage']>[0], { type: 'release' }>) {
    const wasm = await import('@ifc-lite/wasm/ifcx-param');
    if (message.type === 'init') {
      wasm.initSync({ module: readFileSync(WASM) });
      return { type: 'ready' };
    }
    InProcessWorker.evaluations++;
    if (this.options.fail) return { type: 'result', id: message.id, result: { status: 'failed', message: this.options.fail } };
    if (message.open) this.files.set(message.file, new wasm.IfcxParamFile(message.open.documents, message.open.meshes));
    const { definitionDigest, path, nodesJson, profile } = message.input;
    const result = this.files.get(message.file)!.evaluate(definitionDigest, path, nodesJson, profile);
    if (result.status === 'pending') return { type: 'result', id: message.id, result: { status: 'pending', message: result.message } };
    if (result.status !== 'ok') return { type: 'result', id: message.id, result: { status: 'failed', message: result.message, code: result.code } };
    const meshes = result.children.map(({ name, invisible, mesh }) => ({ name, invisible, ...mesh }));
    return { type: 'result', id: message.id, result: { status: 'ok', sourceHash: result.sourceHash, records: result.records, meshes } };
  }
  terminate() {
    for (const file of this.files.values()) file.free();
    this.files.clear();
  }
}
