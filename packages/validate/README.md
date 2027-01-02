# @ifc-lite/validate

Install this package to run EXPRESS schema checks or Zod authoring validation in JS/TS; on the command line, use `ifc-lite validate`.

IFC validation generated from the official buildingSMART EXPRESS schemas by `@ifc-lite/codegen`. Every WHERE rule, DERIVE expression, FUNCTION and global RULE of IFC2X3 TC1, IFC4 ADD2 TC1 and IFC4X3 is compiled to TypeScript, so a model can be checked anywhere JavaScript runs: Node, browsers and Cloudflare Workers (no Node built-ins at runtime).

## IFC format, IDS or custom rules?

| Package | CLI | Job |
|---|---|---|
| [`@ifc-lite/validate`](https://www.npmjs.com/package/@ifc-lite/validate) | `ifc-lite validate model.ifc --express` | Run structural checks and compiled EXPRESS checks, including WHERE, UNIQUE, INVERSE and global rules. Omit `--express` for structural checks alone. |
| [`@ifc-lite/ids`](https://www.npmjs.com/package/@ifc-lite/ids) | `ifc-lite ids model.ifc rules.ids` or `ifc-lite ids audit rules.ids` | Check a model against IDS or audit the IDS XML itself. |
| [`@ifc-lite/rules`](https://www.npmjs.com/package/@ifc-lite/rules) | `ifc-lite check model.ifc --rules checks.rules.json` | Run custom rules. The library also filters elements. |
| [`@ifc-lite/ids-authoring`](https://www.npmjs.com/package/@ifc-lite/ids-authoring) | `ifc-lite ids lint rules.ids` | Lint the specification. The library also edits, compares and merges IDS documents. |

For specialist checks, use [`@ifc-lite/georef-check`](https://www.npmjs.com/package/@ifc-lite/georef-check) for georeferencing or [`@ifc-lite/flood-check`](https://www.npmjs.com/package/@ifc-lite/flood-check) for surface-runoff screening.

## What it checks

| Category | Checks |
|---|---|
| `schema` | unknown or abstract entities, attribute count, mandatory attributes, value types (INTEGER vs REAL, typed values only in SELECT slots, references to the declared entity), aggregate bounds, `*` exactly where a subtype redeclares an attribute as DERIVE, INVERSE cardinalities, GlobalId format |
| `simpletype_rule` | WHERE rules of defined types (and the types they are based on) on every attribute value, including inside aggregates and typed SELECT values |
| `entity_rule` | WHERE rules of each entity and its supertypes |
| `unique_rule` | UNIQUE rules across the population of the declaring entity |
| `global_rule` | global RULEs |
| `header` | FILE_DESCRIPTION and FILE_NAME attribute types |
| `evaluation_error` | a rule that could not be decided, for example a CASE on a missing value; reported, never passed silently |

Selecting only `evaluation_error` runs type, entity and global rules and reports evaluation failures. Ordinary rule violations are filtered out. Evaluation failures encountered while running any selected rule family are always reported.

Compiled rules check aggregate bounds, element types, optional elements and uniqueness when constructing or updating a value. An invalid write produces an `evaluation_error` finding for the rule that attempted it.

Rules follow ISO 10303-11 three-valued logic: a rule is violated only when it evaluates to FALSE. Where the standard leaves an indeterminate case open, the runtime follows IfcOpenShell, the engine behind the buildingSMART validation service.

## Validate a model

```ts
import { validateStepText } from '@ifc-lite/validate';

const response = await fetch('/models/model.ifc');
if (!response.ok) throw new Error(`Model request failed (HTTP ${response.status})`);
const ifcText = await response.text();
const report = await validateStepText(ifcText);
if (!report.valid) {
  for (const f of report.findings) console.log(f.category, f.rule, f.instance, f.message);
}
```

A model parsed by `@ifc-lite/parser` validates without re-reading the file:

```ts
import { parseModel } from '@ifc-lite/parser';
import { validateDataStore } from '@ifc-lite/validate';

const response = await fetch('/models/model.ifc');
if (!response.ok) throw new Error(`Model request failed (HTTP ${response.status})`);
const buffer = await response.arrayBuffer();
const { store, report: scan } = await parseModel(buffer);
if (scan.completeness !== 'complete') throw new Error(`Incomplete record scan: ${scan.completeness}`);
const report = await validateDataStore(store);
```

The validator selects the first recognized identifier in `FILE_SCHEMA`. The IFC2X3 tables come from TC1, the IFC4 tables from ADD2 TC1, and the IFC4X3 tables from the development snapshot `IFC4X3_DEV_923b0514`. Files declaring `IFC4X3_ADD2` use that snapshot. Check `report.schema` for the exact EXPRESS table name, `report.schemaIdentifiers` for the file's declarations, and `report.schemaNote` for a substitution or explicit override. Findings produced by a table carry its name in `finding.schema`. An unrecognized or missing declaration produces a `schema-not-supported` finding and `report.schema` is `unsupported`; passing an explicit schema selects that table. The root entry dynamically imports the selected release. A single-file browser IIFE includes all three releases. An ESM build with code splitting can load the selected release’s chunk on demand. `report.notEvaluated` lists rules the generator could not compile; for the bundled schemas it is empty.

## Validate before writing (zod)

Every entity and type has a zod 4 schema for its authoring form: attributes by EXPRESS name, entity references as `{ ref }`, enumeration items as strings, defined-type values in a SELECT as `{ typed: { type, value } }`. Defined types carry their WHERE rules, and entities the WHERE rules they can decide from their own attributes.

When independent supertypes both contribute an explicit attribute with the same name, use the EXPRESS group qualifier for each authoring key, such as `SELF\A.X` and `SELF\B.X`. An attribute with a single visible spelling uses its ordinary name.

```ts
import { IfcWall } from '@ifc-lite/validate/ifc4/zod';

const result = IfcWall.safeParse({
  GlobalId: '2O2Fr$t4X7Zf8NOew3FLOH',
  OwnerHistory: { ref: 5 },
  Name: 'Wall A',
  PredefinedType: 'USERDEFINED',
});
// result.error: IfcWall.CorrectPredefinedType (USERDEFINED needs an ObjectType)
```

## Verified engine (Node, Linux x86-64 with AVX2)

`@ifc-lite/validate/rattle` runs the Rattle programs on a file. “Verified” means that their checking libraries are proved against our own specifications, but the main programs around them are not. The programs are not bundled in this package:

- **Programs:** download and unpack the [v0.3.0 release](https://github.com/LTplus-AG/ifc-rattle/releases/tag/v0.3.0), then pass the folder as `binDir` or in `IFC_LITE_RATTLE_BIN`.
- **Container transport:** pass `dockerImage` (or set `IFC_LITE_RATTLE_DOCKER`) with an image that you built from `docker/rattle/Dockerfile`. The programs run inside `docker run --rm -i --network=none --read-only --platform=linux/amd64 --entrypoint=`.
- **Checksum pinning:** pass `verifySums` (path or bytes of `SHA256SUMS`) or call `verifyRattleManifest(binDir, sha256sumsText)` to refuse tampered or mismatched binaries and bundles before execution. `verifySums` covers a directory and a Docker image; for an image, `attestation.dockerImageId` names the one that was checked and run.

The package's other entries never import `./rattle`, so browsers and Workers stay free of Node built-ins.

```ts
import { readFile } from 'node:fs/promises';
import { compareWithJsValidator, locateRattleBinaries, validateWithRattle } from '@ifc-lite/validate/rattle';

const source = await readFile('model.ifc');
const engine = locateRattleBinaries();
if (engine.available) {
  const report = await validateWithRattle(source);
  console.log(report.valid, report.attestation.transport, report.attestation.sourceSha256, report.attestation.notCovered);
  const { agrees, onlyJs, onlyRattle } = await compareWithJsValidator(source);
  console.log(agrees, onlyJs, onlyRattle);
} else {
  // The same programs from an image that you built yourself:
  const report = await validateWithRattle(source, { dockerImage: 'my-rattle-image' });
  console.log(report.valid, report.attestation.transport, report.attestation.dockerImage);
}
```

`report.valid` is `true` only without a finding and when every check and every rule that applies to the file gave an answer. `report.notEvaluated` has one entry for each open check or rule. For IFC2X3, this engine does not cover all `INVERSE`, `UNIQUE` and `WHERE` rules and attribute types, so an IFC2X3 file is never `valid` today. `report.findings` tells a confirmed error from an open check.

The report is a `ValidationReport` whose findings also carry the deciding `check` and a `span` of byte offsets. The programs check syntax, ids and references, the field ledger (counts, mandatory and derived attributes, sign rules, GlobalId form), `IfcShapeModel.WR11`, `INVERSE` and `UNIQUE` rules, `IfcSingleProjectInstance` and local placement chains.

Two optional programs add more for IFC4 and IFC4X3. `ifc-where` evaluates the entity `WHERE` rules that have a compiled program (651 of 652 in IFC4, 752 of 752 in IFC4X3) and needs `ifc4.wherebin` with `ifc4.where.json`, or the `ifc4x3` pair, beside the programs. `ifc-type` checks every attribute value against its declared type, including reference targets, enumerations, `SELECT` values and aggregates, and needs `ifc4.typebin` or `ifc4x3.typebin`. Without them the other checks still run, the attestation marks `entity-where` or `attribute-type` as `not-installed`, and the file cannot be valid. A rule that two programs decide is reported once. `attestation.whereFailures` and `typeFailures` count before that merge.

`attestation.notCovered` names the rules and limits outside the verified programs. The generated TypeScript validator of this package checks them in the same run, except two rules of the STEP format: capital letters, and at most 32,769 bytes for one text. No proof covers it: a rule that it finds broken, cannot decide or fails on becomes an entry in `report.notEvaluated` with the owner `@ifc-lite/validate`, never a finding. So the file is not valid, but it has no confirmed error either. `report.ordinary` says whether this part ran and how many rules it evaluated. Pass `ordinaryChecks: false` to leave it out; a valid report then says nothing about these families. For IFC2X3 pass `expressSchema: 'IFC2X3_TC1.exp'`; WR11, `INVERSE`, `UNIQUE`, entity `WHERE` rules and attribute types are not covered there.

`ifc-schema-check` (named `ifc-certify` in earlier releases; both names are accepted when verified) decides everything in one process and is used when it is installed. It gives no report at all for some files, for example when a representation map lacks its representation. The single-check programs then decide the remaining checks if they are installed too.

The proofs cover the libraries that interpret and check the file, against our own written specifications. They do not cover the main programs around them, which read the input, call the libraries, and write the report and the exit code. Some also contain tables of schema rules, which a script generated from the schema. For complex `WHERE` rules, the proof does not show that the compiled rule means what the schema says; that is only tested. Starting the programs, mapping rule numbers to names and naming the record behind a placement error is ordinary TypeScript. `compareWithJsValidator` tests that mapping against the generated validator.

## Regenerate

```bash
pnpm --filter @ifc-lite/codegen build
pnpm --filter @ifc-lite/validate generate
```

`src/generated` is committed; a test fails when it drifts from the generator.

## Parity with ifcopenshell.validate

The package test checks the committed report against cached IfcOpenShell findings. Local runs skip missing third-party models and report the skip. Run `pnpm fixtures` to fetch them. CI sets `IFC_LITE_REQUIRE_FIXTURES=1` so a missing model fails the check. To refresh the oracle, install `ifcopenshell==0.9.0.post1` and `pytest` in the Python environment used below. IfcOpenShell uses pytest to evaluate EXPRESS rules.

The crafted corpus contains 58 IFC4 mutations covering 50 distinct targets, including EXPRESS rules, schema checks and a header check. IFC4X3 has 57 mutations, of which 54 name a target applicable to that release. The authoring compilation counts measure how many rules the generator compiled. For IFC4 these are 95 entity WHERE rules, 13 type WHERE rules and 2 global rules. See `parity/REPORT.md` for results by file and for each applicable target, and `parity/explanations.json` for known disagreements with IfcOpenShell.

```bash
pnpm --filter @ifc-lite/validate parity            # oracle findings from parity/oracle-cache.json
IFCOPENSHELL_PYTHON=/path/to/python pnpm --filter @ifc-lite/validate parity --oracle
```

## License

MPL-2.0
