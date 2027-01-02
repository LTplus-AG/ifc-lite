# @ifc-lite/lca

## 0.4.0

### Minor Changes

- [#16174](https://github.com/LTplus-AG/ifc-lite/pull/16174) [`c6f277e`](https://github.com/LTplus-AG/ifc-lite/commit/c6f277ece83576de7f0a52d3efc4252495947c86) Thanks [@louistrue](https://github.com/louistrue)! - Life cycle assessments now flag conflicting material assignments as unresolved. Matching assignments still count once.
  
  The viewer and CLI flag assumed equal splits without changing totals. LCA rows can report `fractionSource`. CLI reports include `summary.assumedEqualShares` in JSON and `AssumedEqualShares` in CSV.

## 0.3.2

### Patch Changes

- [#14291](https://github.com/LTplus-AG/ifc-lite/pull/14291) [`dfb7eb3`](https://github.com/LTplus-AG/ifc-lite/commit/dfb7eb3dcc21e72ed16d8081bff304cb85bb1d6f) Thanks [@louistrue](https://github.com/louistrue)! - Pin the model matcher to published @ifc-lite/ai 0.2.4 so LCA can install from npm while the next AI release and its export dependency are unavailable.
- Updated dependencies []:
  - @ifc-lite/ai@0.2.6

## 0.3.1

### Patch Changes

- [#13834](https://github.com/LTplus-AG/ifc-lite/pull/13834) [`fde1d5d`](https://github.com/LTplus-AG/ifc-lite/commit/fde1d5d8767e75b89a90249cc8e39b3eb874381b) Thanks [@louistrue](https://github.com/louistrue)! - Leave lexical LCA matches unassigned when a stone slab measurement conflicts with the dataset thickness, a stone worktop is paired with a roof, ceiling or floor, or a masonry name names another material after a negation.

## 0.3.0

### Minor Changes

- [#13785](https://github.com/LTplus-AG/ifc-lite/pull/13785) [`38738d6`](https://github.com/LTplus-AG/ifc-lite/commit/38738d6117a7676dd06592a6c9006671ef074f30) Thanks [@louistrue](https://github.com/louistrue)! - `lcadataSource` puts the dataset path before a base URL's query or fragment, so a proxy base such as `https://proxy.example/kbob?key=K` requests `/kbob/api/kbob/datasets/<edition>?key=K` instead of burying the path in the query. A proxy that took the whole upstream URL in its query must now be set up to take the path. For `current`, the served `version` must be a full KBOB edition key (such as `2009-1-2022-v9.0`), and `matchesEdition('current', version)` is now false for anything else, so callers never print whatever a server put there. `ifc-lite lca` no longer names a cached dataset's version unless it is such a key.

### Patch Changes

- [#13717](https://github.com/LTplus-AG/ifc-lite/pull/13717) [`ad84fd5`](https://github.com/LTplus-AG/ifc-lite/commit/ad84fd53540df9bdefde1b442cab7a33b0bcadaa) Thanks [@louistrue](https://github.com/louistrue)! - Fix wrong automatic KBOB matches for sand-lime, natural stone and MDF names. Sand-lime and calcium silicate named as brick, block, stone or masonry, in either order (`stone_sand-lime`, `brick sand lime`, `Silico-calcaire brique`), now match Kalksandstein instead of Sand, Backstein or Silikatputz. Granite and natural stone match the natural stone slab or worktop when named as a slab, tile, paving or worktop, also as one German word (`Granitplatte`) or a French phrase (`dalles en pierre naturelle`); otherwise the lexical matcher no longer lets the other words pick a product (`Granite façade`, `stone_granite_masonry`). The lexical matcher leaves a stone-look product unassigned (`Ceramic tiles granite`, `Arbeitsplatte Granit Dekor`, `Quarz Arbeitsplatte Granit`), unless the look word is negated (`Natursteinplatte ohne Dekor`). MDF with a wood word anywhere in the name (`wood_mdf_plate`, `MDF Platte Holz`) matches MDF instead of Brettschichtholz. The lexical matcher assigns a sand-lime, stone or MDF key only when every other word is a known form, finish, colour, size or connective (`Granitplatte poliert grau 30 mm`, `Sand lime brick 115 mm`); any other word, such as a second material, a binder or a look (`Sand lime brick Porenbeton`, `Bonding agent for granite tiles`, `Artificial granite worktop`), leaves the name unassigned. KBOB masonry named next to a binder (mortar, adhesive, glue, Klebemörtel, Putz, colle, Fuge as a whole word, …) stays unassigned too, but not a treated or laid unit (`Kalksandstein vermörtelt`, `Mortar-free sand lime masonry`). Beside a sand-lime, stone or MDF key, the name is also left unassigned when it holds a character outside plain text in German, French, Italian, Spanish, Danish, Norwegian and Swedish (`M̶D̶F̶ Holz`, `🅟🅤 MDF Platte`), a stray letter or spelled code (`Granitplatte x`, `Typ P U`, `Granite tiles 2K`), or a rough stone finish beside a stone slab (`Granite slab flamed`); names without such a key read as before (`Beton ΔT 20`). A `:` part without the key may hold only an id, a level (`EG`, `1. Obergeschoss`, `Rez-de-chaussée`), a Revit category or family, an IFC layer function or known words (`Casework:MDF board:123456`, `Doors:MDF board`, `Core:MDF board`); anything else leaves the name unassigned (`Basic Wall:Granite slab:Marble`). Type marks (`T-01`, `IW 175`), treated MDF (`MDF Platte lackiert`) and trademark signs (`MDF™`) no longer block a pick. These vetoes read only the lexical matcher's pick; another matcher's pick stands. The lexical ranking itself changes for no-entry stems and stone looks, and the model matcher shortlists from it: for `Granite façade` or `Pierre naturelle steel` its shortlist is empty, and for a stone look it ranks without the stone.

## 0.2.0

### Minor Changes

- [#13621](https://github.com/LTplus-AG/ifc-lite/pull/13621) [`facc72e`](https://github.com/LTplus-AG/ifc-lite/commit/facc72e5ce62a1b352378a7b706b96d214f6d652) Thanks [@louistrue](https://github.com/louistrue)! - Publish `@ifc-lite/lca` and add `ifc-lite lca <file>` to calculate per-material and total GWP, UBP, and primary energy impacts against KBOB data with text, JSON, and CSV output. The package ships no KBOB data: `lcadataSource` reads an edition from lcadata.ch (`/api/kbob/datasets/<edition>`, by full key such as `2009-1-2022-v9.0`, KBOB label such as `9.0`, or `current`, over https). The CLI uses KBOB 2009/1:2022 v9.0 (`2009-1-2022-v9.0`) by default, caches it in the user cache directory, and takes `--edition` for another edition and `--dataset <file>` for offline use. Automatic KBOB matches are marked `auto` with their score, and `--assign MATERIAL=CODE` and `--min-score N` override them.

- [#13368](https://github.com/LTplus-AG/ifc-lite/pull/13368) [`40725da`](https://github.com/LTplus-AG/ifc-lite/commit/40725daf19908d9a11f1a84ad682c292207bddf8) Thanks [@louistrue](https://github.com/louistrue)! - The lexical matcher now treats synonym terms as alternatives, weighs every synonym key the same, ignores grade and product ids, and uses the element type as a soft hint, not a filter. On the new matching benchmark it scores 56/56 on the tuned cases and 14/20 on held-out names (none tuned on them).

- [#13551](https://github.com/LTplus-AG/ifc-lite/pull/13551) [`0805bb5`](https://github.com/LTplus-AG/ifc-lite/commit/0805bb548717dcbdf14766af84af5ad06631856c) Thanks [@louistrue](https://github.com/louistrue)! - Add `@ifc-lite/lca/model-matcher`: retrieve-and-rerank matching on `@ifc-lite/ai`. The lexical matcher shortlists KBOB entries, widening to the element type's groups when it finds nothing good, and a language model ranks the shortlist. Model failures throw `ModelMatchError` instead of falling back to the lexical order. `scripts/bench-matcher.mjs --model` measures it on the matching benchmark. Reranking lifted holdout top-1 from 11/20 to 15/20, measured before later lexical fixes brought the lexical matcher to 14/20.

- [#13361](https://github.com/LTplus-AG/ifc-lite/pull/13361) [`6188b1d`](https://github.com/LTplus-AG/ifc-lite/commit/6188b1d4dd813d7871dfc2cedf1739f9500584b5) Thanks [@louistrue](https://github.com/louistrue)! - New package for life cycle assessment. It reads a KBOB edition from lcadata.ch (or a bundled copy), matches authored material names to KBOB entries, and calculates GWP, UBP and primary energy per element and material. What-if overrides swap a material's factor and scale its quantity. Shares that cannot be quantified are reported, never counted as zero.
  
  An override that swaps a material's code is a what-if: a supplied `kg` is the old material's mass, so the row uses geometry times the new material's mass basis, or reports `unit-mismatch` when there is no geometry. To fix a wrong match, edit the base assignments instead. The element type ranks candidates; it does not filter them.

### Patch Changes

- [#13592](https://github.com/LTplus-AG/ifc-lite/pull/13592) [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses. The public API surface is unchanged.

- [#13582](https://github.com/LTplus-AG/ifc-lite/pull/13582) [`bfa1229`](https://github.com/LTplus-AG/ifc-lite/commit/bfa122902574f42915c084c5dedd782b07c8002f) Thanks [@louistrue](https://github.com/louistrue)! - Add a life cycle assessment panel. It prices the loaded models' material volumes, unsaved edits included, from the bundled KBOB 2009/1:2022 v9.0 edition and names that edition. It has what-if overrides with undo and redo, colour by impact, and lists every share it could not calculate by reason. In `@ifc-lite/lca`, an element with an unresolved material association reads as unresolved rather than incomplete.
- Updated dependencies [[`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196)]:
  - @ifc-lite/ai@0.2.5
