# @ifc-lite/param-runtime

Evaluate stale IFCX parametric geometry in a browser module worker. The
`@ifc-lite/wasm/ifcx-param` payload is loaded on the first evaluation request.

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

Reuse the evaluator across parses to reuse its worker. A missed deadline
terminates the worker and rejects that request; the parser keeps the stored
geometry. Requests queued behind it for other definitions retry once on a
fresh worker. The timed-out definition, or a worker that failed to start,
fails at once for `retryAfterMs` (default 30 seconds) and is retried by the
same evaluator after that. A new evaluator skips the cooldown, so keep
reusing the existing one.
The evaluator supports the `block`, `extrude` and `revolve` solids of `ifcx-param` 0.4.0. A stale
group with shared generated children keeps its stored bake and reports a
pending diagnostic.
