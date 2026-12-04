---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Optional IFCX extension "ifcx-param" under a provisional publisher prefix

**Release:** v1.0.


## Context and Problem Statement

Where does the standard live, who governs it, and what do its IFCX keys look like? IFCX is
alpha; its procedural geometry, units and override semantics are not settled. In an
individual comment on public issue #5 (2024-12-16), aothms describes IFCX as
"reliability/explicit first", with room for "embedding secondary schemas in the exchange
where much richer parametric intent can be encoded". Our own position, not a buildingSMART
one, is that parametrics fits best as an optional domain extension ([research 05](../research/05-ifcx-ifc-parametrics.md)). By code
reading at commit 1a63082, the reference validator rejects keys without a schema, keeps the
last schema per key when it federates, and loads `imports` over the network; a successful
load does not test conflicting schemas.

## Decision Drivers

* Do not block on, or block, IFCX core.
* Show an implementation outside ifc-lite before any formal submission.
* Readers that ignore the extension must still display the stored geometry.
* Files must pass the reference validator with nothing fetched at load.

## Considered Options

* Extension published from ifc-lite under its own prefix, proposed to buildingSMART once the evidence gate is met
* The `ifcx::param` prefix from day one
* Inside the buildingSMART IFC5 process from day one
* Independent foundation and spec, IFCX as one carrier

## Decision Outcome

Chosen option: "extension from ifc-lite under its own prefix". The standard is called
"ifcx-param". Its alpha examples use the provisional publisher prefix `ifclite::param::`.
If buildingSMART takes up the work, it would decide namespace ownership, registration,
compatibility and migration. The extension is optional: a reader that ignores it can display
the stored meshes.

Open, for the IFCX group: who is the authority for the core and generated schemas; how two
publishers' or two versions' claims on one key are resolved; who owns a key migration; and
whether a file may declare inline a stock-namespace property the stock schemas lack (the
elbow's `bsi::ifc::prop::NominalDiameter`).

Keys ([spec sketch](../spec-sketch.md#ifcx-carrier)):

* A definition id is `<dns-name>/<path>`. Its `definitionKey` is derived, never chosen:
  reversed DNS labels joined by `.`, then `::`, then the path segments joined by `.`
  (`example.org/windows/casement` gives `org.example::windows.casement`).
* Per-definition key families: `ifclite::param::value::<definitionKey>::<inputId>`,
  `ifclite::param::slot::<definitionKey>::<inputId>` and
  `ifclite::param::bind::<definitionKey>::<contextName>`.
* Fixed keys: `ifclite::param::ref`, `row`, `catalog`, `classification`, `derived`,
  `baked`, `bakeProfile`, `definition`, `stale`. The **core schema**, published once by
  ifcx-param, covers them. The **generated schema** covers one definition's value, slot
  and bind keys. Enum values are member ids typed `String`; membership is checked against
  the pinned definition. Since an input's type is fixed for its id, every version of a
  definition generates the same schema for a key, and appending enum members changes
  nothing in it.
* **Schemas in files.** A file inlines every schema it uses, the stock `bsi::` and `usd::`
  ones included, so a single-file load validates it with nothing fetched. A file lists no
  import whose URL does not serve content. A validator that knows ifcx-param regenerates
  the core and generated schemas from the pinned definitions and rejects a file whose
  inline copy differs. A loader follows no import URL unless its policy allows network
  access. Any `integrity` value is written `sha256-<hex>`.
* Values are plain SI numbers, booleans, strings, and alpha Object/Array encodings (a
  material is `{ref: <node path>}`), typed by the generated schema. Unit literals exist only
  in expression text and definition documents.

### Confirmation

Both illustrative files passed the pinned IFCX alpha validator's single-file schema check.
ifc-lite extracted their meshes but did not resolve the basin and elbow type links. An
unrelated reader has not tested display and composition
([what was run](../examples/README.md#what-was-run)).

### Consequences

* Work can start now and adapt to IFCX changes behind one adapter.
* Keys are scoped by a DNS name, so two publishers that each use their own
  name get different `Width` keys. The name is not authenticated in v1.0.
* A later submission can arrive with a spec, a conformance suite and two
  evaluators.
* A different namespace decided by buildingSMART would mean a key migration
  across existing files. Every value key carries the prefix, so every pilot file migrates.
* Inlining stock schemas makes small files larger.
* A DNS name in a definition id is a claim in v1.0, not a proof
  ([0011](0011-versioning-distribution-and-resolution.md)).

## More Information

The post-alpha IFCX form (IFC5-development PR #105, an open draft) moves component types to
JSON Schema, splits files into a zip and records provenance. The keys, inline-schema rules
and validator behaviour above are pinned to the alpha code; the carrier will be redone once
post-alpha settles, so the ask to the IFCX group is limited to the boundary questions.
