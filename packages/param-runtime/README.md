# @ifc-lite/param-runtime

Install this package only if you read parametric `.ifcx` files with `parseIfcx` from [`@ifc-lite/ifcx`](https://www.npmjs.com/package/@ifc-lite/ifcx) in a browser and want stale definitions re-evaluated in a worker. To read `.ifcx` files, `@ifc-lite/ifcx` alone is enough.

Evaluate stale IFCX parametric geometry in a browser module worker. The
`@ifc-lite/wasm/ifcx-param` payload is loaded on the first evaluation request.

## Install

```bash
npm install @ifc-lite/param-runtime
```

```ts
import { parseIfcx } from '@ifc-lite/ifcx';
import { createIfcxEvaluator } from '@ifc-lite/param-runtime';

const evaluator = createIfcxEvaluator();
try {
  const model = await parseIfcx(await file.arrayBuffer(), {
    evaluator,
    onParamDiagnostic: diagnostic => console.warn(diagnostic),
  });
  console.log(model.meshes.length);
} finally {
  evaluator.dispose();
}
```

Reuse the evaluator across parses to reuse its worker. One occurrence may take
30 seconds (`requestTimeoutMs`) and the occurrences of one file 120 seconds
(`fileTimeoutMs`). A missed deadline terminates the worker and leaves the occurrence
`pending`; the parser keeps the stored geometry. Requests queued behind it for other definitions retry once on a
fresh worker. The timed-out definition, or a worker that failed to start,
fails at once for `retryAfterMs` (default 30 seconds) and is retried by the
same evaluator after that. A new evaluator skips the cooldown, so keep
reusing the existing one.
The evaluator is `ifcx-param` 0.6.1: it supports the `block`, `extrude` and `revolve` solids, and
`difference` and `union` of them, which ifc-lite's boolean kernel computes. A boolean the kernel
cannot compute reports `kernelBoolean`; one that needs too much work stays pending. A stale
group with shared generated children keeps its stored bake and reports a
pending diagnostic.

## Evaluate draft edits locally

`@ifc-lite/param-runtime/local` runs on the calling thread. Initialize
`ifcx-param` 0.6.1 and `@ifc-lite/wasm/ifcx-param` in that thread before
creating a host. The entry point loads neither module. To keep the UI
responsive or stop a long evaluation, run the host in a dedicated worker.

```ts
import { applyParamDraftOps, type ParamDraftContent, type ParamDraftOp } from '@ifc-lite/ifcx';
import { createLocalParamHost, type LocalKernel, type ValuesEvaluator } from '@ifc-lite/param-runtime/local';

async function prepareDraft(
  content: ParamDraftContent, ops: ParamDraftOp[], kernel: LocalKernel, evaluator: ValuesEvaluator,
) {
  const host = createLocalParamHost(kernel, evaluator);
  try {
    return await applyParamDraftOps(content, ops, host);
  } finally {
    host.dispose();
  }
}
```

Use one host per batch. The writer releases each evaluation file and
`dispose()` frees remaining handles, including any held by an interrupted
batch. Recheck the model and draft revision before installing the result.
For values and canonical definitions alone, use `createLocalValues(evaluator)`.
Call `release(file)` after the last request for that file and `dispose()` when
finished. A released file identity cannot be reopened.
