# ifcx-param review log

The reviews in this log were automated review passes run by the author, using reviewers from
two different toolchains. No person or organisation outside the project has reviewed this
work. The prototypes written during review were limited and are not published, apart from
the example tools in [examples/tools/](examples/tools/README.md). No external conformance
implementation exists. Each finding was graded blocker, major or minor, with evidence and a
proposed fix; an editor applied the accepted fixes, and every changed decision is a draft
for the owner ([ADRs](adr/README.md)).

Each round says what was established by reading (documents, this repository's code, public
sources) and what by running. Runs are labelled **ran natively**, **compiled only for
wasm32** or **not run**. A run by an unpublished prototype is a reported observation; it
cannot be reproduced from this folder.

## Round 1

Six reviews: language and specification design; practitioner (content author, BIM
manager); security, supply chain and licensing; geometry kernel and object modelling;
ifc-lite architecture; buildingSMART standards.
Findings: 20 blocker, 45 major, 19 minor.
Established by reading only. During editing, the ETIM MC entry count in bSDD was looked up
in the public bSDD API; the query and response were not recorded.

Main changes: the publisher prefix and a schema generated per definition; plain SI values in
IFCX and typed AST nodes in documents; nested definitions, child elements, materials,
authored 2D, datums, rigid frames and mirroring; three hashes on a derived record; a resource
profile; resolution by digest without network access; a licence and output grant; a vertical
slice before the core milestone.

## Round 2

Six reviews: security; cross-document consistency; a prototype implementer; authoring (five
definitions written against the documents); delivery; standards conformance.
Findings: 30 blocker, 55 major, 12 minor.
Ran natively, unpublished: a prototype evaluator written from the documents ran the worked
window (records, flex values, hashes); a GUID compression check of one hello-wall path
against its IFC GlobalId. During editing, example digests and child paths were recomputed
by script. The five authored definitions were drafting only.

Main changes: hash preimages and what a hash does and does not show; `definitionKey`
derived from the definition id; generated schemas inlined; owners rebake only their own
layers; `BodyBase`/`Body` host cutting; the IFC export mapping per schema; the evaluator
worker and the single evaluation seam.

## Round 3

Six reviews: security; cross-document consistency; a prototype implementer; validation;
strategy and adoption; delivery.
Findings: 18 blocker, 51 major, 16 minor.
Ran natively: ifc-lite's parser and the buildingSMART IFCX reference validator on the IFCX
example. Ran natively, unpublished: a prototype evaluator on the example definitions (scalar
flex expectations of the window, door, elbow and stair matched) and a canonicalisation check
of the IFCX example (101 comparisons).

Main changes: the release cut with catalog products first; mesh payloads hashed as ordinary
layer data and baked paths derived from the output digest; every schema inlined; one trust
policy with pins provisioned outside model data; geometry through the existing public API of
`rust/geometry` with no STEP fallback; potential pilot participants, outcomes, incumbents and
an evidence gate.

## Round 4

| Review | What it looked at | Blocker | Major | Minor |
|---|---|---|---|---|
| Standards reader | The package as a buildingSMART technical group would read it | 3 | 10 | 5 |
| Prototype | v1.0 rules, reimplemented from the documents and run on the examples | 2 | 5 | 0 |
| Startability | Whether M0 to M1d can start, with a probe against the geometry crate | 2 | 10 | 6 |
| Consistency and claims | v1.0 coherence across documents, and every claim of proof | 6 | 22 | 3 |
| Manufacturer | Two ETIM MC classes (MC000072, MC000287) drafted as definitions | 3 | 11 | 4 |
| **Total** | | **16** | **58** | **18** |

- Ran natively, unpublished: the prototype lowered 50 source expressions to the two embedded
  definitions byte for byte and reproduced their document digests, input and source hashes,
  baked markers, output digests, eight ports and the generated schemas. It also showed that a
  property column read by `lookup` could change output without changing the source hash.
  Three of four flex cases matched. In the fourth, basin flex case 1 (width 500 mm, depth
  400 mm), the document expected `tailBottom` as −460 mm (−0.46) and the prototype computed
  −0.45999999999999996, the double that −(0.16 + 0.3) gives. The expectation was wrong; the
  editor changed it to the computed double, and the example tool's later run passed all five
  v1.0 flex cases.
- Ran natively, unpublished: a probe crate outside the workspace ran native tests of
  `extrude_profile`, `subtract_mesh`, the kernel `subtract` and `clip_mesh`. Compiled only for
  wasm32: the same crate. Not run: `subtract_operand`, `union`, revolve, and anything on wasm32.
- Ran natively, unpublished: the consistency review parsed the 12 structured example files,
  reproduced mesh extents and volumes, and recomputed five embedded documents, ten output
  digests and seven input hashes.
- Drafting only: the manufacturer review's two definitions.

Main changes: the document set (README, proposal, implementation plan, 18 standard ADRs and
3 for ifc-lite); one output digest rule; masking instead of removing a stale shared node; the
stamp's dependency list; `lookup` reads only `lookup` columns; ETIM fit (classification,
optional inputs, port codes, catalog roles, envelopes as `Clearance`); licence and grant as
recommendations; the reference math library as the first M0 task.

## Round 5

| Review | What it looked at | Blocker | Major | Minor |
|---|---|---|---|---|
| Cold read | The package as a buildingSMART group would first read it | 4 | 15 | 10 |
| Outsider rerun | The published tools in a standalone copy, with mutation tests | 6 | 13 | 1 |
| Implementation plan | The plan against this repository's code and gates | 3 | 6 | 7 |
| ISO 16757 research | Public sources on ISO 16757 and VDI 3805 ([08](research/08-iso-16757-vdi-3805.md)) | | | |
| **Total** | | **13** | **34** | **18** |

- Ran natively by the reviewers: the two offline recomputations; the published tools in a
  standalone copy, where both validator commands failed until an ESM marker was added;
  mutation tests on the catalog file, where the verifier missed four changes and crashed on a
  fifth; the docs site build, the navigation check and the licence header check.
- Ran natively after editing, from this folder: the steps in
  [what was run](examples/README.md#what-was-run), including the new mutation test.

Main changes: the ask is one question for the IFCX group; the position against ISO 16757
with an M0 comparison; every ADR a draft; per-role conformance criteria; enum values typed
`String`; division keeps dimensions; keyed repeats for `use` and `element`; one unset rule;
envelopes baked only under `Clearance`; deterministic limits fail, watchdogs leave pending;
the elbow reads a pinned lookup package; the verifier checks package stamps, both directions
of baked edges, embedded document names, requiredness and `mustMatchRow`; publishing and
hashing steps in the implementation plan.

## Round 6

| Review | What it looked at | Blocker | Major | Minor |
|---|---|---|---|---|
| Standards cold read | The proposal as a standards group member, with twelve claims checked against public sources | 2 | 9 | 25 |
| Sketch against tools | Rules the example tools apply that the sketch did not state | 1 | 15 | 15 |
| First pull requests | The first three planned pull requests against this repository's files and gates | 2 | 8 | 10 |
| **Total** | | **5** | **32** | **50** |

- Second implementation, not counted above: lowering, hashes and flex cases rebuilt from the
  sketch alone, outside the authoring toolchain. Ran natively by the reviewers: a Python
  program written from the sketch without reading the example tools. It reproduced every input hash, output digest and baked path in
  `catalog-products.ifcx` and all five flex cases bit for bit. Two document digests and four
  source hashes matched only after it guessed that IFC attribute values are expressions.
  That program predates this round's change to the `list` form and was not rerun.
- Checked against public sources: nine of twelve claims were correct as written; the
  descriptions of IFC5 PR #93 and of ISO 16757 were not and are corrected. The ETIM MC
  guideline and CADENAS claims could not be reached and are marked unverified.
- Read, not run: the implementation plan corrections.
- Ran natively after editing: the steps in [what was run](examples/README.md#what-was-run).

Main changes: one canonical form for lists; tables in the sketch for member kinds, operator
precedence, builtins and ops; derived values evaluated on demand; a baked node no record
lists is a note, not a failure; the ask is three questions only the IFCX group can answer;
export acceptance rests on the buildingSMART validation service and a published IDS;
ISO 16757 named as a possible competing standard; the first milestone split into five pull
requests with the gates each must pass. Still open and blocking circulation: the licence.

## State after round 6

What ran is in [what was run](examples/README.md#what-was-run).

Not run: any evaluator other than the example tools' scalar evaluator using JavaScript's
`Math`; revolve tessellation and wasm32 output; IFC export; performance; the ETIM MC
importer. Not established: the MEP type link in `catalog-products.ifcx` (ifc-lite does not
resolve it), the output grant's legal effect, and every decision changed in review.
