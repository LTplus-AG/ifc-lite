# @ifc-lite/lca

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
