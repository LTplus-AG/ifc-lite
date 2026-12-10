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
terminates the worker and rejects outstanding requests. The parser retains
the stored geometry in that case. Create a new evaluator for later retries.
The M0.5 evaluator supports the `ifcx-param` 0.2.1 extrusion slice. A stale
group with shared generated children keeps its stored bake and reports a
pending diagnostic.
