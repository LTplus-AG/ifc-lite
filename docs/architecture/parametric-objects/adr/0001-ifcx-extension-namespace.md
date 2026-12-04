---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Optional IFCX extension "ifcx-param" under the publisher prefix `ifclite::param::`

**Release:** v1.0.

**Awaiting owner ratification:** the key prefix is the publisher prefix `ifclite::param::` instead of `ifcx::param`, and every file inlines the schemas it uses.

## Context and Problem Statement

Where does the standard live, who governs it, and what do its IFCX keys look like? IFCX is
alpha; its procedural geometry, units and override semantics are not settled. In public
issue #5, aothms describes IFCX as "reliability/explicit first", with room for "embedding
secondary schemas in the exchange where much richer parametric intent can be encoded". Our
own position, not a buildingSMART one, is that parametrics fits best as an optional domain
extension ([research 05](../research/05-ifcx-ifc-parametrics.md)). Every ifcx.dev namespace
matches its publisher (`bsi::`, `usd::`, `nlsfb::`). The buildingSMART reference validator
rejects keys without a schema, federates schemas last-wins per key, and loads `imports` over
the network.

## Decision Drivers

* Do not block on, or block, IFCX core.
* Earn legitimacy with a second implementation before asking buildingSMART to adopt.
* Readers that ignore the extension must still work.
* Files must pass the reference validator with nothing fetched at load.

## Considered Options

* Extension published from ifc-lite under its own prefix, proposed to buildingSMART once the evidence gate is met
* The `ifcx::param` prefix from day one
* Inside the buildingSMART IFC5 process from day one
* Independent foundation and spec, IFCX as one carrier

## Decision Outcome

Chosen option: "extension from ifc-lite under its own prefix". The standard is called
"ifcx-param". Its IFCX keys use the publisher prefix `ifclite::param::`. On adoption by
buildingSMART they will be renamed by a published key-rename migration. The extension is
optional: a reader that ignores it sees normal IFCX with baked geometry.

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
  and bind keys, with enum options as part of an input's type.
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

Both example files load with zero errors in the reference validator's single-file load,
and ifc-lite's parser reads them; [examples/README.md](../examples/README.md#what-was-run)
lists the commands and results.

### Consequences

* Good, because work can start now and adapt to IFCX changes behind one adapter.
* Good, because keys are scoped by a DNS name, so two publishers that each use their own
  name get different `Width` keys. The name is not authenticated in v1.0.
* Good, because a buildingSMART proposal can arrive with a spec, a conformance suite and two
  evaluators.
* Bad, because adoption means a key rename across existing files.
* Bad, because inlining stock schemas makes small files larger.
* Bad, because a DNS name in a definition id is a claim in v1.0, not a proof
  ([0011](0011-versioning-distribution-and-resolution.md)).

## More Information

The post-alpha IFCX form (IFC5-development PR #105, open and unmerged; JSON Schema
components) is a follow-up.
