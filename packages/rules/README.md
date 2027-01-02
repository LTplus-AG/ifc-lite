# @ifc-lite/rules

Install this package to run custom IFC rules in your own host. On the command line, use `ifc-lite check`. The filter-rule vocabulary, the Path-B rule evaluator, and the `.rules.json` information-validation engine for IFC-Lite. This is the shared core behind the viewer's Advanced Filter / Data Validation panel and the `ifc-lite check` CLI command (#5138) — one evaluator, one `.rules.json` format, run identically in the browser and on the command line.

## Install

```bash
npm install @ifc-lite/rules
```

## IFC format, IDS or custom rules?

| Package | CLI | Job |
|---|---|---|
| [`@ifc-lite/validate`](https://www.npmjs.com/package/@ifc-lite/validate) | `ifc-lite validate model.ifc --express` | Run structural checks and compiled EXPRESS checks, including WHERE, UNIQUE, INVERSE and global rules. Omit `--express` for structural checks alone. |
| [`@ifc-lite/ids`](https://www.npmjs.com/package/@ifc-lite/ids) | `ifc-lite ids model.ifc rules.ids` or `ifc-lite ids audit rules.ids` | Check a model against IDS or audit the IDS XML itself. |
| [`@ifc-lite/rules`](https://www.npmjs.com/package/@ifc-lite/rules) | `ifc-lite check model.ifc --rules checks.rules.json` | Run custom rules. The library also filters elements. |
| [`@ifc-lite/ids-authoring`](https://www.npmjs.com/package/@ifc-lite/ids-authoring) | `ifc-lite ids lint rules.ids` | Lint the specification. The library also edits, compares and merges IDS documents. |

For specialist checks, use [`@ifc-lite/georef-check`](https://www.npmjs.com/package/@ifc-lite/georef-check) for georeferencing or [`@ifc-lite/flood-check`](https://www.npmjs.com/package/@ifc-lite/flood-check) for surface-runoff screening.

## Usage

```ts
import { Rule, evaluateFilterRules, parseRuleSetFile, runRuleSet } from '@ifc-lite/rules';
import { expandTypes, type IfcDataStore } from '@ifc-lite/parser';

declare const store: IfcDataStore;
declare const ruleSetJson: string; // the text of a saved `<name>.rules.json`

// Evaluate an ad-hoc filter against one model (expandTypes adds subtypes such as IfcWallStandardCase).
const matches = evaluateFilterRules(
  'model-1',
  store,
  [Rule.ifcType(expandTypes(['IfcWall'], store.schemaVersion))],
  'AND',
);

// Parse and run a saved `.rules.json` rule set against every loaded model.
const parsed = parseRuleSetFile(JSON.parse(ruleSetJson));
if (parsed.ok) {
  const report = await runRuleSet({
    ruleSet: parsed.file,
    models: [{ id: 'model-1', store }],
  });
}
```

## Filtering reopened IFCX files

Use `Rule.attribute('Name', 'isNull', '')` to find elements without a name.
Use `Rule.name('eq', '')` or `Rule.attribute('Name', 'eq', '')` to find
explicitly empty names. Both cases display as blank. A readable containment
label can supply a missing name. A link keyed by its own target path cannot.

`Rule.attribute('Description', 'eq', 'North wall')` reads the IFCX description.
The entity table represents empty and absent descriptions identically, so
both match `isNull`.

## Features

- `isFilterRule` validates mandatory names, operands and operators at JSON boundaries; text operands remain strings and quantity/elevation operands remain finite numbers. `parseFilterGroups` refuses an entire unreadable query, while `parseFilterRules` retains its per-rule filtering behavior. Missing comparison operands are rejected rather than coerced to empty strings.
- `FilterRule` / `FilterGroup` vocabulary (`ifcType`, `name`, `property`, `quantity`, `material`, `classification`, `storey`, `model`, `modelTag`, `parent`, `group`, `modelFact`, `elevation`, `type`, `predefinedType`, `attribute`, `globalId`) plus the `Rule` builder helpers.
- `listCondition`: a saved Lists value predicate (zone, spatial level, model file, quantity/material presence, Lists attributes, inherited properties) inside a `FilterGroup`. The Lists engine answers it through `EvaluatorModel.listConditions` (`listConditionMatcher(provider)` from `@ifc-lite/lists`); a model without one throws, and rule-set files refuse the kind.
- `customGrouping` (#8425): membership in a named group of a user-authored grouping, so a classification authored once is reused by every `FilterGroup` consumer. A grouping is an ordered list of named members (`FilterGroup[]` each); an element belongs to the first enabled member it matches, so groups never overlap. The host supplies definitions on `EvaluatorModel.customGroupings` (the viewer feeds its rule-based Lenses); a model without them throws. A rule stores the grouping id and name (an existing id wins, otherwise the name must match exactly one definition), and an unknown grouping or group matches nothing (`unresolvedCustomGrouping` says which). A grouping reaching itself through its own members throws. `customGroupOf` returns an element's group name.
- `legacyLensOperatorToFilterRule` and `legacyListOperatorToFilterRule` convert saved viewer comparisons to this vocabulary. Each returns `{ status: 'readable', value: rule }` or an explicit `{ status: 'unreadable', vocabulary, operator }`; the corresponding `filterRuleToLegacy*Operator` functions convert supported rules back for export. Pass the target property or attribute as the rule template.
- `evaluateFilterRules` / `evaluateFilterRulesFederated` (sync + async chunked, cancellable, multi-model) — the same Path-B evaluator the viewer's Advanced Filter and Data Validation panel use, with index prefiltering and cheap-first rule ordering for large models.
- `evaluateFilterGroups` / `evaluateFilterGroupsFederated` — evaluate a `FilterGroup[]`: groups are ORed, and each group's own `combinator` applies inside it (the selector's `+`). Each group runs through the same evaluator as above and the results are unioned by (modelId, expressId).
- `parseRuleSetFile` / `serializeRuleSet` — round-trip a `<name>.rules.json` file. `parseRuleSetFile` validates an already parsed JSON value (call `JSON.parse` first) and never throws: failures come back as `{ ok: false, error }`. `serializeRuleSet` is a plain pretty-printed `JSON.stringify`.
- `ruleSetToIds` / `idsToRuleSet` — export the IDS-expressible rules of a rule set as IDS 1.0 XML, and import the simple specifications of an IDS as rules. Each rule or specification that has no exact equivalent is refused with its reasons (see the [IDS guide](https://ifclite.dev/docs/guide/ids/#converting-between-rule-sets-and-ids)).
- `runRuleSet` / `resolveTargetModels` — the information-validation engine: resolve applicability, check cardinality, dispatch `element` / `unique` / `aggregate` / `compare` / `unit` requirements, and fold the result into a `@ifc-lite/ids`-shaped `ValidationReport`.

No React, no store, no DOM — every export takes plain data (`IfcDataStore`, `EvaluatorModel[]`) in and returns plain data out, so it runs the same in a browser tab and a Node CLI process.

## License

MPL-2.0
