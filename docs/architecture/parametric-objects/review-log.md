# ifcx-param change log

No person or organisation outside the project has reviewed this work.

Each round lists what was examined, what was run and what changed. Every changed decision
is a draft for the owner ([ADRs](adr/README.md)). Runs are labelled run natively, compiled
only for wasm32, or not run. A run marked "code not published" cannot be repeated from this
folder; the example tools in [examples/tools/](examples/tools/README.md) are the only
published code.
Current state: the [open points](examples/README.md#open-points) and
[what was run](examples/README.md#what-was-run).

## Round 1

Examined: language and specification design, content authoring, security and licensing,
geometry and object modelling, ifc-lite architecture, buildingSMART fit.
Findings: 20 blocker, 45 major, 19 minor.
Run: nothing; established by reading.
Changed: the publisher prefix and generated schemas; SI values in IFCX and AST nodes in
documents; nesting, child elements, materials, authored 2D, datums and mirroring; three
hashes on a derived record; a resource profile; offline resolution by digest; a licence and
output grant; a vertical slice before the core milestone.

## Round 2

Examined: security, cross-document consistency, the worked window evaluated from the
documents, five definitions drafted against the documents, delivery, standards fit.
Findings: 30 blocker, 55 major, 12 minor.
Run natively (code not published): the worked window's records, flex values and hashes; a
GUID compression check of one hello-wall path against its IFC GlobalId.
Changed: hash preimages and their limits; `definitionKey` from the definition id; inlined
schemas; owners rebake only their own layers; `BodyBase`/`Body` cutting; the IFC export
mapping per schema; the evaluator worker and one evaluation seam.

## Round 3

Examined: security, cross-document consistency, the example definitions evaluated from the
documents, validation, adoption, delivery.
Findings: 18 blocker, 51 major, 16 minor.
Run natively: ifc-lite's parser and the buildingSMART IFCX reference validator on the IFCX
example. Run natively (code not published): scalar flex expectations of the window, door,
elbow and stair, all matched; a canonicalisation check of the IFCX example.
Changed: the release cut, catalog products first; meshes hashed as layer data, baked paths
from the output digest; one trust policy with pins outside model data; geometry through the
public `rust/geometry` API, no STEP fallback; pilot participants, outcomes and an evidence
gate.

## Round 4

Examined: the package as a standards group would read it; the v1.0 rules reimplemented from
the documents; whether M0 to M1d can start; v1.0 coherence and every claim of proof; two
ETIM MC classes (MC000072, MC000287) drafted as definitions.
Findings: 16 blocker, 58 major, 18 minor.
Run natively (code not published): lowering of 50 source expressions to the two embedded
definitions byte for byte, with matching digests, hashes, markers, ports and schemas; three
of four flex cases matched, the fourth showed a wrong basin expectation, since corrected, and
a `lookup` property column changed output without changing the source hash. Calls into
`rust/geometry` from a separate crate, natively and compiled only for wasm32.
Changed: the document set and the ADRs; one output digest rule; masking a stale shared
node; the stamp's dependency list; `lookup` reads only `lookup` columns; ETIM fit
(classification, optional inputs, port codes, catalog roles, `Clearance` envelopes); the
reference math library as the first M0 task.

## Round 5

Examined: the package on first reading; the published tools in a standalone copy, with
mutation tests; the implementation plan against this repository; public sources on
ISO 16757 and VDI 3805 ([08](research/08-iso-16757-vdi-3805.md)).
Findings: 13 blocker, 34 major, 18 minor.
Run natively: the published tools in a standalone copy, where both validator commands failed
until an ESM marker was added; mutation tests on the catalog file, where the verifier missed
four changes and crashed on a fifth; the docs build, navigation and licence header checks.
Changed: the ask; an M0 comparison with ISO 16757; every ADR a draft; per-role
conformance; enums typed `String`; division keeps dimensions; keyed repeats around `use`
and `element`; one unset rule; deterministic limits fail, watchdogs leave pending; a pinned
lookup package for the elbow; more verifier checks; publishing and hashing steps.

## Round 6

Examined: the proposal with twelve claims checked against public sources; rules the example
tools apply that the sketch did not state; the first three planned pull requests against
this repository's files and gates.
Findings: 5 blocker, 32 major, 50 minor.
Run natively (code not published): a second program written from the sketch alone. It
matched every input hash, output digest and baked path in `catalog-products.ifcx` and all
five flex cases; two document digests and four source hashes matched only after it treated
IFC attribute values as expressions. After editing: the steps in
[what was run](examples/README.md#what-was-run).
Changed: one canonical list form; sketch tables for member kinds, precedence, builtins and
ops; derived values evaluated on demand; the ask cut to three questions; export acceptance
on the buildingSMART validation service and an IDS; the first milestone in five PRs.

## Round 7

Examined: the sketch alone as a basis for a second implementation; the expression language
by 164 probes, of which the sketch left 56 open; consistency across all documents.
Findings: 5 blocker, 21 major, 33 minor (expressions 4, 9, 7; documents 1, 12, 26).
Run natively (code not published): a second program written from the sketch alone, using the
platform math library. It matched every embedded document, pin, hash and baked path and all
ten flex cases embedded in the two example files. Run natively: the steps in
[what was run](examples/README.md#what-was-run).
Changed: a token grammar, an operand-type table and one-line definitions of the rounding and
lookup builtins; the `context` declaration shape and how context enters the hashes; one
release label per feature; the Wasm scope removed from M4; one licence statement; this log
reduced to a change log.

## Round 8

Examined: the carrier through the public reference loader and compositor, with layered probe
files; two new products authored from the documents alone; 23 hostile mutations of the examples.
Findings: 2 blocker, 28 major, 30 minor (carrier 1, 6, 2; authoring 0, 8, 16; mutations 1, 14, 12).
Run natively (code not published): the public IFCX alpha loader and compositor on both
examples and the probes; the example tools on the two products and the 23 mutations, all of
which passed the verifier before fixes.
Changed: one `derived` schema with per-role checks; empty imports; publisher keys for missing
stock properties; explicit layer order; stale and cut pending detection in the reader; an
attribute allowlist; strings as data; an `unverified` status; fetch locations from local
policy; new resource bounds; port `when`; one value-type table.

## Round 9

Examined: a structural edit of the sketch, which found 57 forward or undefined references and
27 pending v1.0 rules; a third independent implementation from the sketch alone; an IFC4
export written by hand from the documents alone.
Findings: structure 57 forward or undefined references and 27 pending rules; third
implementation 8 gaps; export 14 blocker, 11 major, 10 minor.
Run natively (code not published): the third implementation, which matched everything except
one source hash, caused by a sketch sentence since corrected; an IFC4 export of the catalog
example written before the mapping existed, 0 schema and rule issues in IfcOpenShell 0.8.2
after one fix, parsed in ifc-lite.
Changed: the sketch restructured into a v1.0 part in dependency order, later-release parts and
annexes with one open-items list; where an ADR and the sketch differ, the sketch governs; one
step rule for every stepped type; a stored key for evaluated IFC attributes; the
[export mapping](export-ifc4.md).

## Round 10

Examined: an IFC4 and IFC4.3 schema audit of the export page that built and validated files; a
cold read of Part 1 by a reader who recomputed the basin and elbow hashes from the text;
cross-document consistency; a fourth independent implementation from the sketch alone.
Findings: consistency 33; implementer 5 blocker, 16 major, 9 minor; export 3 blocker,
10 major, 12 minor.
Run natively (code not published): the fourth implementation, which matched every hash and
all 13 flex cases and, reading v1.0 literally, rejected the later-release previews; the
catalog example exported as IFC4 and IFC4X3_ADD2, which failed validation until two export
rows were fixed, then 0 issues in IfcOpenShell 0.8.2 ([what was run](export-ifc4.md)).
Changed: a language string per release; context in v1.0 limited to `handedness`; a meshes
paragraph marked placeholder; writer-chosen material node paths; a type-node step list;
member kinds moved; a consequence for every rule that lacked one; ADRs aligned with the
sketch; v1.0 export rows apart from hosted openings, catalog fields in their own set.
