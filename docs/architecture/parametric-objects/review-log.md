# ifcx-param review log

The proposal, spec sketch, ADRs and examples were reviewed in four rounds by independent
reviewers, including two outside the authoring toolchain. Each round used reviewers who had
not seen earlier findings. Each finding was graded blocker, major or minor, with evidence
and a proposed fix. Editors applied the accepted fixes; parts of the design changed in
review await owner ratification ([ADRs](adr/README.md)). This log separates what was established by running code from what was established by
reading documents, this repository's code and public sources.

## Round 1

Six reviews: language and specification design; practitioner (content author, BIM
manager); security, supply chain and licensing; geometry kernel and object modelling;
ifc-lite architecture; buildingSMART standards.
Findings: 20 blocker, 45 major, 19 minor.
Established by reading only; nothing was built or run. During editing, the ETIM MC entry
count in bSDD was checked against the public bSDD API.

Main changes: the publisher prefix `ifclite::param::` and a schema generated per
definition; plain SI values in IFCX and typed AST nodes in documents; nested definitions,
child elements, materials, authored 2D, datums, rigid frames and mirroring; three hashes on
a derived record; a normative resource profile; offline-first resolution by digest; a
licence and output grant; a vertical slice before the core milestone.

## Round 2

Six reviews: security; cross-document consistency; second implementer; authoring (five
definitions written against the documents); delivery; standards conformance.
Findings: 30 blocker, 55 major, 12 minor.
Established by running: the second implementer built a provisional evaluator from the
documents and ran the worked window through it (records, flex values, hashes); a GUID
compression check of a hello-wall path against its IFC GlobalId; during editing, example
digests and child paths were recomputed from the files. The five authored definitions were
a drafting test, not an execution.

Main changes: hash preimages and what a hash does and does not show; `definitionKey`
derived from the definition id; generated schemas inlined; owners rebake only their own
layers; `BodyBase`/`Body` host cutting; the IFC export mapping per schema; the evaluator
worker and the single evaluation seam.

## Round 3

Six reviews: security; cross-document consistency; second implementer; validation;
strategy and adoption; delivery.
Findings: 18 blocker, 51 major, 16 minor.
Established by running: ifc-lite's parser and the buildingSMART IFCX reference validator
on the IFCX example; a prototype evaluator, written from the documents, on the example
definitions (scalar flex expectations of the window, door, elbow and stair matched); a
canonicalisation check of the IFCX example (101 comparisons). After editing, both IFCX
examples were validated again and their digests and paths recomputed by script.

Main changes: the release cut with v1.0 catalog products first; mesh payloads hashed as
ordinary layer data and baked paths derived from `outputDigest`; every schema inlined;
one trust policy with pins provisioned outside model data; geometry through the existing
public API of `rust/geometry` with no STEP fallback; adopters, outcomes, incumbents and an
evidence gate.

## Round 4

Five reviews:

| Review | What it looked at | Blocker | Major | Minor |
|---|---|---|---|---|
| Standards reader | The package as a buildingSMART technical group would read it | 3 | 10 | 5 |
| Independent prototype | v1.0 rules, reimplemented from the documents and run on the examples | 2 | 5 | 0 |
| Startability | Whether M0 to M1d can start, with a compile probe against the geometry crate | 2 | 10 | 6 |
| Consistency and claims | v1.0 coherence across documents, and every claim of proof | 6 | 22 | 3 |
| Manufacturer | Two real ETIM MC classes (MC000072, MC000287) drafted as definitions | 3 | 11 | 4 |
| **Total** | | **16** | **58** | **18** |

Established by running:

- The independent prototype (Node 22) lowered 50 source expressions to the two embedded
  definitions byte for byte and reproduced their document digests, `inputsHash`,
  `sourceHash`, baked markers, output digests, eight ports and the generated schemas. Three
  of four flex cases matched exactly; the fourth was one ULP off and was corrected. Probes
  showed that a property column read by `lookup` could change output without changing
  `sourceHash`, and that a metadata-only repin of a nested definition leaves `sourceHash`
  unchanged.
- A probe crate outside the workspace called `extrude_profile`, `subtract_mesh`, the
  kernel `subtract` and `clip_mesh`: native `cargo test` passed and
  `cargo check --target wasm32-unknown-unknown` was clean. Nothing ran on wasm32.
- The consistency review parsed all 12 structured example files, reproduced mesh extents
  and volumes, and recomputed the canonical form of five embedded documents, ten output
  digests and seven input hashes.
- The manufacturer review drafted its definitions from public bSDD data: a drafting
  test, not an execution.
- After editing, the example tools in [examples/tools/](examples/tools/README.md) were run:
  `catalog-products.ifcx` 140 recomputation checks and `casement-in-wall.ifcx` 58, with 0
  failures; reference validator single-file load with 0 errors for both; ifc-lite's parser
  read 11 entities and 4 meshes, and 10 entities and 5 meshes; the five v1.0 flex cases
  matched bit for bit with the example tool
  ([what was run](examples/README.md#what-was-run)).

Main changes: the documents became a README, a proposal for standards readers, an ifc-lite
implementation plan, and 18 standard ADRs plus 3 for ifc-lite. Claims now say what ran;
planned work is in the future tense. v1.0 fixes: one output
digest rule over a baked node's own attributes; re-evaluation masks a stale shared node
instead of removing it; the stamp records its dependencies; `lookup` reads only `lookup`
columns; one identity rule for every document kind. ETIM fit: classification, optional
inputs, port codes and connection types, catalog roles without prices, envelopes baked as
`Clearance`, an MC importer and batch CLI in M1b. Licence and output grant are now
recommendations awaiting the owner; the grant is no longer a condition of format
conformance. M0 starts by choosing one reference math library that every evaluator runs.

## State after round 4

Demonstrated by running: both example IFCX files load with zero errors in the reference
validator's single-file load; their digests, content paths, stamps and generated child
paths are recomputed from the files alone; an independent prototype reproduced the
embedded canonical documents and their hashes; the scalar flex cases pass with the example
tool; the public geometry calls compile outside the workspace and run natively.

Not demonstrated: no evaluator exists, so no definition has been evaluated by `rust/param`;
the example meshes are an illustrative bake computed with JavaScript's `Math`; revolve
tessellation and wasm32 output are unrun; no IFC export exists; the MEP type link in
`catalog-products.ifcx` does not resolve in ifc-lite; no performance has been measured; the
ETIM MC importer's exchange format is unverified; the output grant has no legal review. The
release cut and the parts of the ADRs changed in review await owner ratification.
