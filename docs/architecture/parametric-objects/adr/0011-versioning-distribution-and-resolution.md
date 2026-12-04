---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Exact versions and digests, offline-first resolution, explicit upgrades

**Release:** v1.0 for pins, resolution, data packages and migrations. The static index,
yanks, the upgrade tool and signing ship with the distribution work (M5), after v1.0.

**Awaiting owner ratification:** review added offline-first resolution by digest, locally
provisioned pin lists, and catalog packages pinned by the type node.

## Context and Problem Statement

Revit copies content into each project with no link back; Onshape FeatureScript pins
library versions so old models keep evaluating; crates.io makes releases immutable
([01](../research/01-revit-families.md), [04](../research/04-catia-mcad-codecad.md),
[07](../research/07-ecosystem-runtime.md)). Manufacturers change article data more
often than geometry. An evaluator that follows a URI from a file is open to SSRF, redirects
and parse-before-verify bugs.

## Considered Options

* Pin exact version and digest; offline-first resolution; explicit upgrade with migrations
* Fetch by URI during load and float within a SemVer range
* Embed every definition in every file

## Decision Outcome

Chosen option: "pin, resolve offline, upgrade explicitly".

* **Identity.** Every document kind, definition or data package, is identified by `id`
  (`<dns-name>/<path>`, [0001](0001-ifcx-extension-namespace.md)) and `version`. A
  reference is `id@version` plus the document digest, SHA-256 over the RFC 8785 bytes,
  written `sha256-<hex>`. An evaluator checks that the resolved document's `id` and
  `version` equal the reference; a mismatch is not evaluated.
* **Two digests.** `sourceHash` uses the evaluation digest, which leaves out labels, `ui`,
  messages, licence fields, migrations and flex cases
  ([spec sketch](../spec-sketch.md#hashes)). A metadata-only release changes the document
  digest and `inputsHash`, not `sourceHash`; an evaluating writer then refreshes the stamp
  without re-meshing ([0006](0006-always-baked-geometry.md)).
* **Data packages.** A definition pins only packages its evaluation reads. A catalog package
  (article numbers, GTIN, status, texts) is pinned by the type node in
  `ifclite::param::catalog`, so a catalog change never changes a definition pin or
  `sourceHash` ([spec sketch](../spec-sketch.md#tables-and-data-packages)).
* **Resolution.** The file bundle first, then a content-addressed cache. A loader never
  follows an import URL unless policy allows network. A network fetch is a separate step:
  https only, no private or link-local ranges, no redirects off the origin, size cap before
  hashing, digest checked on raw bytes before parsing, cycles rejected. `parseIfcx` does no
  network I/O. A missing or unpinned definition shows the baked geometry with a diagnostic.
* **Pins.** A deployment's pin list holds exact digests, covering every resolved dependency.
  An administrator provisions it by hand or from an index the administrator chose; nothing
  in a file selects it. Every evaluator defaults to baked only for unpinned digests.
* **Upgrades.** Releases are immutable as index policy. A change to output geometry for an
  existing flex case is a major version. Upgrading runs declarative migrations (rename, map
  value, default, drop, `renameRow`, `removeRow` with `mapTo`) and is written as a new IFCX
  layer.
* **Distribution** is a static HTTPS index (M5); definitions also travel embedded in IFCX
  files. The standard defines no telemetry.

**v1.0 is unsigned.** A publisher name is a claim: anyone can publish a definition under any
name, and only locally provisioned digest pins authorise evaluation. A digest shows that bytes
match it, not who wrote them. v1.0 has no yank mechanism; yanks arrive with the index.

### Consequences

* Good, because stored geometry never changes on reload, and loading works offline.
* Good, because an article data update or a translation fix does not force a project-wide
  upgrade.
* Bad, because projects accumulate old versions; tooling must report outdated instances.
* Bad, because v1.0 cannot prove who wrote a definition or withdraw a bad release; signing
  and the index (M5) close that.
