# @ifc-lite/lca

Life cycle assessment for building models: material quantities matched to
KBOB or ÖKOBAUDAT factors, with what-if overrides. Headless and IFC-free at its core; the
caller supplies material shares (one row per element and material layer).
The optional `fractionSource` on a share and its result row records how the
volume was divided. The value `equal` flags an assumed split between two or
more different materials with no usable proportions. Conflicting material assignments
produce one uncalculated row with the reason `unresolved`.

The package ships no database content. Load a KBOB edition from
[lcadata.ch](https://www.lcadata.ch) with `lcadataSource`, a pinned
ÖKOBAUDAT release (converted client-side from the unmodified official BMWSB/BBSR
CSV) with `oekobaudatSource` / `oekobaudatFileSource`, user-supplied openEPD
JSON files with `parseOpenEpdFiles` / `openEpdFilesSource`, or a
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

- **Dataset** (`parseDataset`, `LcaDataSource`, `datasetCapabilities`): one
  immutable edition in the `lcadata/dataset@1` JSON contract. Each source
  declares its life-cycle system (`kbob` vs `en15804`), available indicators,
  EN 15804 modules (`A1-A3`, `C3`, `C4`, `D`), and biogenic carbon unit
  (`kg C` for KBOB; `kg CO2-eq` for ÖKOBAUDAT). Missing indicators are
  unavailable, never `0`. `lcadataSource` reads KBOB from
  [lcadata.ch](https://www.lcadata.ch) (`/api/kbob/datasets/<edition>`, no key
  needed); `oekobaudatSource` fetches the unmodified official ÖKOBAUDAT CSV
  (default host `lcadata.ch`, or direct `oekobaudat.de` in Node/CLI), checks
  its pinned SHA-256, and converts it client-side; `oekobaudatFileSource`
  reads a local CSV; `staticSource` wraps a document you already have.
  Record `result.datasetVersion` with every assessment.
- **Comparison** (`compareAssessments`): pairs separate results from different
  sources with each source's system and version named, never mixing or
  converting totals between KBOB and EN 15804.
- **Matching** (`Matcher`, `lexicalMatcher`, `matchMaterials`): authored
  material name plus element type to ranked dataset codes. Vocabulary and
  element-type hints belong to the loaded source (`kbob` vs `oekobaudat` /
  EN 15804). Uncertain, negated, or multi-material names stay unassigned for
  review. A model-backed matcher plugs in behind `Matcher`.
- **Calculation** (`calculate`): quantity in the declared unit times one
  published factor. Mass conversions use the dataset's `massPer`; a published
  range needs `massRange`. Nothing is estimated: a share that cannot be
  quantified or converted is a row with an `issue`, and `incompleteRows > 0`
  marks the totals as partial. They are not a lower bound: factors can be
  negative.
- **Overrides** (`applyOverrides`): swap a material's factor and scale its
  quantity. Undo and redo belong to the caller's state.

## Obtaining an edition

The repository uses synthetic data for tests. For an assessment, load
the KBOB edition from lcadata.ch or supply an edition file through the
CLI's `--dataset` option.

To convert a workbook obtained separately, run the converter from the
repository root. Use a destination outside the checkout.

```sh
pnpm --filter @ifc-lite/lca dataset:kbob /path/to/workbook.xlsx 2009-1-2022-v9.0 /path/to/edition.json
```

The converter verifies the workbook SHA-256 pinned in
`scripts/kbob-to-dataset.mjs`.

## Matching accuracy

`test/fixtures/match-benchmark.json` holds authored names from IFC-Bench
models and one Swiss Revit model, labelled with acceptable KBOB 9.0 codes.
CI scores the same cases offline against a synthetic catalogue. To score
against the pinned lcadata.ch edition after building the workspace, run
`node packages/lca/scripts/bench-matcher.mjs` from the repository root.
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

`node packages/lca/scripts/bench-matcher.mjs --model` scores it on the benchmark with the
CLI's `IFC_LITE_AI_*` variables. Measured on 2026-12-13 through OpenRouter,
`openai/gpt-6.2-sol` and `openai/gpt-6-luna` both score 56/56 on `cases` and
15/20 top-1 on `holdout`, against a lexical shortlist that then scored 11/20.
The lexical matcher now scores 14/20 and the model run has not been repeated
on it. The five misses were the same for both models: the accepted code was
not in the 15-entry shortlist, so better retrieval, not a stronger model, is
the next gain.

KBOB data: Koordinationskonferenz der Bau- und Liegenschaftsorgane der
öffentlichen Bauherren. ÖKOBAUDAT data: BMWSB / BBSR (intended for whole-building
LCA only, not individual building products; dataset owners remain responsible for
values). Credit `dataset.attribution` in reports.
