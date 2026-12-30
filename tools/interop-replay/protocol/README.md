# Build an offline v1 adapter

Use Node.js 20+ from this directory. Keep [benchmark.mjs](../v1/benchmark.mjs)
in its sibling directory. The contract tests need only Node built-ins.

```sh
node --test contract.test.mjs
```

## Connect your reader

Save this example as `adapter.mjs`. Supply a local `reader.mjs` exporting
`readOccurrences(path)` that opens one IFC file, returns an array of plain
rows, and releases the model before returning. The example handles the CLI
and serialization. It requires your reader implementation to run.

```js
import { join } from 'node:path';
import { readOccurrences } from './reader.mjs';

try {
  const [dir, ...extra] = process.argv.slice(2);
  if (!dir || extra.length) throw Error('Usage: node adapter.mjs INPUT_DIR');
  const cases = {};
  for (const name of ['base', 'renumbered', 'reassigned']) {
    cases[name] = await readOccurrences(join(dir, name + '.ifc'));
  }
  process.stdout.write(JSON.stringify({ version: 1, cases }) + '\n');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
```

For each file, enumerate all IfcWall and IfcBeam occurrences. Keep both
walls even though their names match. Return exactly these fields per row.

| Field | How to obtain it |
| --- | --- |
| GlobalId | Read the occurrence GlobalId as a string. |
| type | Use the EXPRESS class name, e.g. `IfcWall`. |
| Name | Decode the STEP string, including escaped apostrophes. |
| storey | Find the occurrence in IfcRelContainedInSpatialStructure.RelatedElements and read RelatingStructure.GlobalId. |
| Mark | Follow IfcRelDefinesByProperties from RelatedObjects to RelatingPropertyDefinition named `Bench`. In HasProperties unwrap the `Mark` IfcPropertySingleValue.NominalValue as an IfcLabel string. Preserve `"007"`. |
| Factor | In the same set unwrap `Factor` as a finite JSON number. Preserve zero and negative values. |

Resolve STEP references within each file. Renumbering changes record order
and identifiers. Reassignment changes containment and a property. Send
reader logs to stderr so stdout contains only one UTF-8 JSON document.

## Run a reader check

Use a fresh directory and give the adapter only the models. Run each
command after the previous one succeeds.

```sh
work=$(mktemp -d ./replay.XXXXXX)
node ../v1/benchmark.mjs generate "$work/generated"
mkdir "$work/input"
cp "$work/generated/"*.ifc "$work/input/"
node adapter.mjs "$work/input" > "$work/results.json"
node ../v1/benchmark.mjs score "$work/results.json"
```

Inspect [the sample output](../v1/fixtures/expected.json) during development.
The scorer independently builds its expected rows. A pass exits 0 with
`passed: true`, nine matches and no errors. A mismatch exits 1 with a JSON
report. Extra rows can fail with nine matches. Malformed JSON or a file
error can exit nonzero with only stderr.

## Coverage and limits

[results.schema.json](results.schema.json) describes adapter output in
JSON Schema Draft 2020-12. An existing offline validator can check it
separately. The scorer and Node tests do not load the schema.
`uniqueItems` rejects identical rows but allows different rows sharing a
GlobalId. The scorer checks identity and exact values per case, ignoring
row and object key order. JSON parsing can discard duplicate object keys.

The tests mutate generated answers to exercise the scorer. They do not
run a vendor reader. A passing document alone cannot prove how it was
obtained. These three synthetic IFC4 files exercise metadata extraction
only and provide no evidence about geometry, speed or other schemas.
