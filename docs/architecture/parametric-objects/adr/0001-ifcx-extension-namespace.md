---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Optional IFCX extension "ifcx-param" under the neutral prefix `ifcxparam::`

**Release:** v1.0.


## Context and Problem Statement

Where does the standard live, who governs it, and what do its IFCX keys look like? IFCX is alpha and
its public repository holds preliminary examples; its procedural geometry, units and override
semantics are not settled; the related IFC5 drafts are listed in the
[proposal](../proposal.md#relation-to-existing-work). Our own position, not a buildingSMART one, is
that parametrics fits best as an optional domain extension ([research
05](../research/05-ifcx-ifc-parametrics.md)). By code reading at commit 1a63082, the reference
validator rejects keys without a schema, keeps the last schema per key when it federates, and does
not check integers, array bounds or references; the alpha reference viewer fetches import URLs
without integrity checks. A successful load does not test conflicting schemas. As an IFCX contributor, my position is that
"the last layer wins" for two schemas of one key, and that a property the stock schemas lack takes
a publisher key. Neither is a decision of the IFCX group, and the group has published no statement of either;
the validator behaviour above is observed in code, not documented as intended.

## Decision Drivers

* Do not block on, or block, IFCX core.
* Show an implementation outside ifc-lite before any formal submission.
* Readers that ignore the extension must still display the stored geometry.
* Files must pass the reference validator with nothing fetched at load.

## Considered Options

* Extension published from ifc-lite under the neutral prefix `ifcxparam::`, proposed to buildingSMART once the
  conditions [before a formal submission](../proposal.md#before-a-formal-submission) are met
* The `ifcx::param` prefix from day one
* Inside the buildingSMART IFC5 process from day one
* Independent foundation and spec, IFCX as one carrier

## Decision Outcome

Chosen option: "extension from ifc-lite under the neutral prefix `ifcxparam::`". The standard is
called "ifcx-param", and every key uses `ifcxparam::`. Who controls that namespace, registration,
compatibility and migration is still to be decided with buildingSMART. The extension is optional: a reader that ignores it can display
the stored meshes.

Open, to decide with buildingSMART: who is the authority for the core and generated schemas; how
two publishers' or two versions' claims on one key are resolved beyond "the last layer wins"; who
owns a key migration; and how a property the stock schemas lack, keyed under a publisher prefix
(the elbow's nominal diameter), would enter the stock schemas.

Keys ([spec sketch](../spec-sketch.md#ifcx-carrier)):

* A definition id is `<dns-name>/<path>`. Its `definitionKey` is derived, never chosen:
  reversed DNS labels joined by `.`, then `::`, then the path segments joined by `.`
  (`example.org/windows/casement` gives `org.example::windows.casement`).
* Per-definition key families: `ifcxparam::value::<definitionKey>::<inputId>`,
  `ifcxparam::slot::<definitionKey>::<inputId>` and, from v1.1,
  `ifcxparam::bind::<definitionKey>::<contextName>`.
* Fixed keys: `ifcxparam::ref`, `row`, `catalog`, `classification`, `ifc`, `derived`, `baked`,
  `bakeProfile`, `definition`, `mesh`, `stale`. The **core schema**, published once by ifcx-param, covers
  them; every file carries the same `derived` schema, with role-specific members optional and
  per-role requirements checked by the extension. The **generated schema** covers one definition's
  value, slot and bind keys. Enum values are member ids typed `String`; membership is checked
  against the pinned definition. Since an input's type is fixed for its id, every version of a
  definition generates the same schema for a key, and appending enum members changes nothing in it.
* **Schemas in files.** A file inlines every schema it uses, the stock `bsi::` and `usd::` ones
  included, so a single-file load validates it with nothing fetched. A file's `imports` is empty;
  a non-empty `imports` is a validation error, and an offline or pinned loader never follows an
  import URL ([IFCX carrier](../spec-sketch.md#ifcx-carrier)). When two layers inline different
  schemas for one key, the last layer wins. A property the stock schemas lack takes a publisher
  key, never `bsi::`. A validator that knows ifcx-param regenerates the core
  and generated schemas from the pinned definitions and rejects a file whose inline copy differs.
* **Extension validation** does its own shape checks (integers, array bounds, enum
  membership, reference resolution) and rejects duplicate JSON member names in definitions,
  packages and extension attributes
  ([trust and strings](../spec-sketch.md#trust-and-strings)).
* Values are plain SI numbers, booleans, strings, and alpha Object/Array encodings (a
  material is `{ref: <node path>}`), typed by the generated schema. Unit literals exist only
  in expression text and definition documents.

### Confirmation

Both example files load in the IFC5 reference validator at commit 1a63082 with no errors and
federate in either order. ifc-lite's parser extracted their meshes but did not resolve the
basin and elbow type links. No other IFCX viewer has displayed them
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

The keys, inline-schema rules and validator behaviour above are pinned to the alpha code and
will be redone for the post-alpha form
([PR #105](https://github.com/buildingSMART/IFC5-development/pull/105),
[proposal](../proposal.md#relation-to-existing-work)). Nothing about keys is asked of the IFCX
group; its one open question is procedural geometry ([0005](0005-geometry-ops-emit-procedural-tier.md)).
