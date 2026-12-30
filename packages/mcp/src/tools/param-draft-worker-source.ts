/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The worker thread that applies parametric operations to a draft. Source text for the reason param-worker-source.ts
 * gives. One message has the whole batch and one answer has all that it changes, so nothing is applied when the thread
 * ends early. An operation that cannot be applied is a result, `refused`; anything thrown is a fault, and the host
 * drops this worker for it.
 */
export const PARAM_DRAFT_WORKER_SOURCE = String.raw`
const { readFileSync } = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');

let loaded;

async function load() {
  const [ifcx, runtime, kernel, evaluator] = await Promise.all(
    [workerData.ifcx, workerData.runtime, workerData.kernel, workerData.evaluator].map((url) => import(url)));
  kernel.initSync({ module: readFileSync(workerData.kernelWasm) });
  evaluator.initSync(readFileSync(workerData.evaluatorWasm));
  return { ifcx, host: () => runtime.createLocalParamHost(kernel, evaluator) };
}

async function apply({ content, ops }, revision) {
  const { ifcx, host } = loaded;
  const evaluators = host();
  try {
    const isCurrent = () => Atomics.load(revision, 0) === 0;
    const { applied, nodes, removed, schemas } = await ifcx.applyParamDraftOps({ ...content, isCurrent }, ops, evaluators);
    return { ok: true, applied, nodes, removed, schemas };
  } catch (err) {
    if (!(err instanceof ifcx.ParamDraftError)) throw err;
    return { ok: false, refused: { index: err.index, message: err.message, code: err.code } };
  } finally {
    evaluators.dispose();
  }
}

parentPort.on('message', async ({ args, revision }) => {
  try {
    loaded ??= await load();
    parentPort.postMessage({ result: await apply(JSON.parse(args), revision), text: '' });
  } catch (err) {
    parentPort.postMessage({ error: err instanceof Error ? String(err.stack ?? err) : String(err) });
  }
});
`;
