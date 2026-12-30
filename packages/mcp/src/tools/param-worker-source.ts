/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The worker thread that holds the ifcx-param evaluator (see param-worker.ts).
 * CommonJS source text, like safe-write-child.ts, so it starts the same way
 * from `dist/` and from a test run of `src/`.
 *
 * `workerData` names the modules as file URLs and the wasm as a path, all
 * resolved by the host from its own dependency. The worker gets no path from a
 * call. `file`, when a message has it, replaces every document a pin was
 * found in before. Anything a tool throws is reported as `error`: a tool
 * returns wrong input as a result, so a throw is a wasm trap, a stack that ran
 * out, or a fault of the package, and the host drops this worker for it.
 */
export const PARAM_WORKER_SOURCE = String.raw`
const { readFileSync } = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');

let make;
let tools;

// ifcx-param 0.5 accepts a single list and identifies meshes by their two arrays
// before it checks kind. Only pass entries it will read as the kind the project declared.
function matchesKind(text, mesh, limit) {
  if (text.length > limit || Buffer.byteLength(text) > limit) return false;
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
  const geometry = Array.isArray(value?.points) && Array.isArray(value?.faceVertexIndices);
  const document = value?.kind === 'definition' || value?.kind === 'package';
  return mesh ? geometry && !document : document && !geometry;
}

async function load() {
  const [evaluator, { createTools, MAX_DOCUMENT }] = await Promise.all([import(workerData.evaluator), import(workerData.tools)]);
  evaluator.initSync(readFileSync(workerData.wasm));
  return ({ documents = [], meshes = [] } = {}) => {
    const bundle = [
      ...documents.filter((text) => matchesKind(text, false, MAX_DOCUMENT)),
      ...meshes.filter((text) => matchesKind(text, true, MAX_DOCUMENT)),
    ];
    return new Map(createTools(evaluator, { bundle }).map((tool) => [tool.name, tool]));
  };
}

parentPort.on('message', async ({ name, args, file }) => {
  try {
    make ??= await load();
    if (file || !tools) tools = make(file);
    const result = tools.get(name).call(JSON.parse(args));
    parentPort.postMessage({ result, text: JSON.stringify(result) });
  } catch (err) {
    parentPort.postMessage({ error: err instanceof Error ? String(err.stack ?? err) : String(err) });
  }
});
`;
