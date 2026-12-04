---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Exact versions and digests, resolution without network by default, explicit upgrades

**Release:** v1.0 for pins, resolution, data packages and migrations. The static index,
yanks, the upgrade tool and signing ship with the distribution work (M5), after v1.0.


## Context and Problem Statement

Revit copies content into each project with no link back; Onshape FeatureScript pins
library versions so old models keep evaluating; crates.io makes releases immutable
([01](../research/01-revit-families.md), [04](../research/04-catia-mcad-codecad.md),
[07](../research/07-ecosystem-runtime.md)). Manufacturers change article data more
often than geometry. An evaluator that follows a URI from a file is open to SSRF, redirects
and parse-before-verify bugs.

## Considered Options

* Pin exact version and digest; resolve without network by default; explicit upgrade with migrations
* Fetch by URI during load and float within a SemVer range
* Embed every definition in every file

## Decision Outcome

Chosen option: "pin, resolve offline, upgrade explicitly".

* **Identity.** Every document kind, definition or data package, is identified by `id` and
  `version`, with the grammar the [spec sketch](../spec-sketch.md#definition-documents)
  states. URI members are absolute `https` URIs. A
  reference is `id@version` plus the document digest, SHA-256 over the RFC 8785 bytes,
  written `sha256-<hex>`. An evaluator checks that the resolved document's `id` and
  `version` equal the reference; a mismatch is not evaluated.
* **Language.** A document declares its release in `language`: `ifcx-param/1.0`, `1.1`, `1.2`
  or `1.3`; declaring a later release than its constructs need gets a lint warning. A loader that implements release N rejects a
  document that declares a later language (a load error) and applies its own release's rules
  to one that declares N or earlier
  ([spec sketch](../spec-sketch.md#definition-documents)).
* **Two digests.** `sourceHash` uses the evaluation digest, which leaves out the metadata the
  sketch lists (top-level, input and enum member labels, `ui`, check messages, licence fields,
  migrations, flex cases); labels elsewhere stay in it
  ([Hashes](../spec-sketch.md#hashes), [Annex C](../spec-sketch.md#annex-c-open-items) item 45). A metadata-only release changes the document
  digest and `inputsHash`, not `sourceHash`; an evaluating writer then refreshes the stamp
  without re-meshing ([0006](0006-always-baked-geometry.md)).
* **Data packages.** A definition pins only packages its evaluation reads (lookup packages).
  A catalog package (article numbers, GTIN, status, texts) is pinned by the type node in
  `ifclite::param::catalog`. A change to its commercial cells only leaves the definition pin
  and `sourceHash` unchanged; the package gets a new document digest
  ([spec sketch](../spec-sketch.md#tables-and-data-packages)).
* **Resolution.** The file bundle first, then a content-addressed cache. A loader fetches a missing
  document only when the deployment's policy allows network access, as a separate step, from a
  location built from local policy, never taken from model data: https only, no private or
  link-local ranges, no redirects off the origin, size cap before hashing, digest checked on raw
  bytes before parsing, cycles rejected. An instance whose definition is missing or unpinned is
  [not evaluable](../spec-sketch.md#instance-status): its stored geometry is shown with a
  diagnostic. These are requirements and security test targets, not tested properties.
* **Pins.** A deployment's pin list holds exact digests, covering every resolved dependency.
  An administrator provisions it by hand or from an index the administrator chose; nothing
  in a file selects it. Every evaluator defaults to stored geometry only for unpinned
  digests. Pinning is an authorisation policy; it does not verify identity, rights, safety
  or freshness.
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

* A reader can display stored meshes offline when the file contains their
  data. Evaluating readers may compute a different display result.
* An article data update or a translation fix does not force a project-wide
  upgrade.
* Projects accumulate old versions; tooling must report outdated instances.
* V1.0 cannot prove who wrote a definition or withdraw a bad release. M5
  proposes signatures and index withdrawals; signer identity needs a trust policy, and files
  already distributed stay available.
