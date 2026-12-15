# @ifc-lite/lca

Life cycle assessment for building models: material quantities matched to
KBOB factors, with what-if overrides. Headless and IFC-free at its core; the
caller supplies material shares (one row per element and material layer).

The package ships no KBOB data. Load an edition from
[lcadata.ch](https://www.lcadata.ch) with `lcadataSource`, or from a
`lcadata/dataset@1` file with `staticSource`.

```ts
import { calculate, lcadataSource, matchMaterials, applyOverrides, type MaterialQuantity } from '@ifc-lite/lca';

declare const shares: MaterialQuantity[]; // one row per element and material layer
// `version` defaults to 'current', which moves when KBOB publishes; the CLI pins '2009-1-2022-v9.0'.
const dataset = await lcadataSource({ version: '2009-1-2022-v9.0' }).load(); // or a label such as '9.0' (any v9.0)
const { matches, assignments } = await matchMaterials(shares, dataset);
const base = calculate(shares, dataset, assignments);
const whatIf = calculate(shares, dataset, applyOverrides(assignments, [
  { materialName: 'Stahl', code: '07.003', quantityFactor: 1.4 },
]));
```

## Pieces

- **Dataset** (`parseDataset`, `LcaDataSource`): one immutable edition in the
  `lcadata/dataset@1` JSON contract. `lcadataSource` reads it from
  [lcadata.ch](https://www.lcadata.ch) (`/api/kbob/datasets/<edition>`, no key
  needed); `staticSource` wraps a document you already have.
  Record `result.datasetVersion` with every assessment.
- **Matching** (`Matcher`, `lexicalMatcher`, `matchMaterials`): authored
  material name plus element type to ranked dataset codes. The built-in
  matcher cleans authoring-tool noise, folds umlauts and expands EN/NL/FR
  terms to KBOB German. A negated descriptor (`Polystyrol (ohne XPS)`) rules
  out every entry it names. The lexical matcher leaves the assignment for
  review when a negation is unclear or the name points to conflicting
  materials, forms or slab thicknesses. A model-backed matcher plugs in
  behind `Matcher`.
- **Calculation** (`calculate`): quantity in the declared unit times one
  published factor. Mass conversions use the dataset's `massPer`; a published
  range needs `massRange`. Nothing is estimated: a share that cannot be
  quantified or converted is a row with an `issue`, and `incompleteRows > 0`
  marks the totals as partial. They are not a lower bound: factors can be
  negative.
- **Overrides** (`applyOverrides`): swap a material's factor and scale its
  quantity. Undo and redo belong to the caller's state.

## KBOB data in this repository

`datasets/kbob-2009-1-2022-v9.0.json` (KBOB/ecobau-Liste 2022, Version 9.0)
is kept in the repository for tests and the matcher benchmark only. It is not
part of the npm package. To regenerate it, download the workbook from the URL
pinned in `scripts/kbob-to-dataset.mjs`, then run, from the repository root,
`pnpm --filter @ifc-lite/lca dataset:kbob <workbook.xlsx> 2009-1-2022-v9.0 datasets/kbob-2009-1-2022-v9.0.json`.
Paths are relative to `packages/lca`. It refuses a workbook whose SHA-256
differs from the pinned one.

## Matching accuracy

`test/fixtures/match-benchmark.json` holds authored names from IFC-Bench
models and one Swiss Revit model, labelled with acceptable KBOB 9.0 codes.
The lexical matcher was tuned on its 56 `cases` (top-1 56/56). It scored
11/20 top-1 on the 20 `holdout` names, which were labelled before it first
ran on them, 13/20 after later review fixes and 14/20 with the final
negation reading, none tuned on them. Treat the holdout number as the
realistic one.

## Model reranking

`@ifc-lite/lca/model-matcher` keeps the lexical matcher as stage one and lets
a language model rank its shortlist for the element type. A weak shortlist
widens to the element type's KBOB groups, so a name the lexical stage cannot
read still reaches the model. Every model failure (spent budget, timeout,
provider error, unreadable output) throws `ModelMatchError`; it never falls
back to the lexical order silently.

```ts
import { createRootBudget } from '@ifc-lite/ai';
import { chatCompletionsTransport } from '@ifc-lite/ai/chat-completions';
import { matchMaterials, type LcaDataset, type MaterialQuantity } from '@ifc-lite/lca';
import { modelMatcher } from '@ifc-lite/lca/model-matcher';

declare const shares: MaterialQuantity[];
declare const dataset: LcaDataset;
declare const apiKey: string;

const model = 'your-model-id';
const matcher = modelMatcher({
  model,
  transport: chatCompletionsTransport({ model, apiKey, baseUrl: 'https://openrouter.ai/api/v1' }),
  budget: createRootBudget({ maxRequests: 200, maxOutputTokens: 200_000 }),
});
const { assignments } = await matchMaterials(shares, dataset, { matcher, concurrency: 2 });
```

`node scripts/bench-matcher.mjs --model` scores it on the benchmark with the
CLI's `IFC_LITE_AI_*` variables. Measured on 2026-12-13 through OpenRouter,
`openai/gpt-6.2-sol` and `openai/gpt-6-luna` both score 56/56 on `cases` and
15/20 top-1 on `holdout`, against a lexical shortlist that then scored 11/20.
The lexical matcher now scores 14/20 and the model run has not been repeated
on it. The five misses were the same for both models: the accepted code was
not in the 15-entry shortlist, so better retrieval, not a stronger model, is
the next gain.

KBOB data: Koordinationskonferenz der Bau- und Liegenschaftsorgane der
öffentlichen Bauherren. Credit `dataset.attribution` in reports.
