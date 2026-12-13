# @ifc-lite/lca

Life cycle assessment for building models: material quantities matched to
KBOB factors, with what-if overrides. Headless and IFC-free at its core; the
caller supplies material shares (one row per element and material layer).

```ts
import { calculate, lcadataSource, matchMaterials, applyOverrides, type MaterialQuantity } from '@ifc-lite/lca';

declare const shares: MaterialQuantity[]; // one row per element and material layer
declare const proxyUrl: string; // keeps the lcadata.ch key out of browser code

const dataset = await lcadataSource({ version: '2009-1-2022-v8.02', baseUrl: proxyUrl }).load();
const { matches, assignments } = await matchMaterials(shares, dataset);
const base = calculate(shares, dataset, assignments);
const whatIf = calculate(shares, dataset, applyOverrides(assignments, [
  { materialName: 'Stahl', code: '07.003', quantityFactor: 1.4 },
]));
```

## Pieces

- **Dataset** (`parseDataset`, `LcaDataSource`): one immutable edition in the
  `lcadata/dataset@1` JSON contract. `lcadataSource` reads it from
  [lcadata.ch](https://www.lcadata.ch); `staticSource` wraps a bundled copy.
  Record `result.datasetVersion` with every assessment.
- **Matching** (`Matcher`, `lexicalMatcher`, `matchMaterials`): authored
  material name plus element type to ranked dataset codes. The built-in
  matcher cleans authoring-tool noise, folds umlauts and expands EN/NL/FR
  terms to KBOB German. A negated descriptor (`Polystyrol (ohne XPS)`) rules
  out every entry it names; when a negation's scope is unclear the name is
  listed but not auto-assigned. A model-backed matcher plugs in behind `Matcher`.
- **Calculation** (`calculate`): quantity in the declared unit times one
  published factor. Mass conversions use the dataset's `massPer`; a published
  range needs `massRange`. Nothing is estimated: a share that cannot be
  quantified or converted is a row with an `issue`, and `incompleteRows > 0`
  marks the totals as partial. They are not a lower bound: factors can be
  negative.
- **Overrides** (`applyOverrides`): swap a material's factor and scale its
  quantity. Undo and redo belong to the caller's state.

KBOB data: Koordinationskonferenz der Bau- und Liegenschaftsorgane der
öffentlichen Bauherren. Credit `dataset.attribution` in reports.
