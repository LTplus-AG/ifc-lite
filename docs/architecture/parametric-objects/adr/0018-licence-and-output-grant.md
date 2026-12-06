---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Licences, output grant and disclaimer

**Release:** v1.0.

The specification text is licensed CC BY 4.0 and reference code MPL-2.0; both are decided. Every
other default below is a recommendation, not yet decided. None of this has had legal review. We
have not established contributor rights, the grant's effect or compatibility with buildingSMART
contribution terms.

## Context and Problem Statement

A definition may carry a licence, but the licence of its evaluated output was undefined. Whether a
definition's licence terms reach the geometry evaluated from it is a legal question this draft does
not answer. Designers need to embed, edit and hand over geometry without tracking licences per
object. Manufacturers need to limit their liability for planning geometry. The specification text
and the reference code also need licences before the text goes to buildingSMART.

## Considered Options

* SPDX licence per document, a recommended output grant tied to index listing
* SPDX licence plus an output grant required for format conformance
* SPDX licence only; output follows the definition licence
* CC0 for everything

## Decision Outcome

Chosen option: "SPDX licence per document, a recommended output grant tied to index
listing". The grant is recommended on a definition and required on a data package.

* `licence` is an SPDX expression for the document itself. A definition may omit it, and when
  present it is an identity member
  ([Definition documents](../spec-sketch.md#definition-documents)).
* `outputGrant` names a grant text. The string `"ifcx-param-output-1.0"` in the examples is
  illustrative until its terms are written and cleared. The proposed clause would let
  evaluated geometry and parameter values be embedded, modified and redistributed in
  project deliverables without attribution, provided as is. It would not cover commercial
  catalog columns such as article numbers, GTINs or texts.
* A data package without `licence` or `outputGrant`, or a document in which either is `null`, is a
  load error
  ([Definition documents](../spec-sketch.md#definition-documents)). For a definition the grant is
  not a condition of format conformance: a definition without it is valid. A future reference
  index could adopt a listing policy that lists a definition only if it and everything it
  reaches through `use`, slots and `lookup` carry the grant.
* Declaring the grant is the publisher's statement that it holds the rights to give it.
  No v1.x release can check that. An index records the dependency pins and the publisher's rights
  evidence; a project team keeps the output and dependency pins of a deliverable.
* A definition may carry `disclaimer`, a localised text such as "Planning geometry. Check
  the product data sheet before ordering." Readers show it with the catalog fields.
* Catalog fields follow the requiredness rule in
  [0007](0007-types-instances-variant-tables-and-parameter-identity.md). Nothing prevents a
  third party from stripping them.
* `licence`, `outputGrant` and `disclaimer` stay out of the evaluation digest.
* The specification text is CC BY 4.0. Reference code, the example tools included, is MPL-2.0
  like the rest of the repository, subject to dependency review. The repository's MPL-2.0
  `LICENSE` does not decide third-party fixtures or dependencies. Rights to redistribute the
  examples and the inlined copies of the stock schemas, and the contribution route, still need
  confirming. A formal
  submission would require the relevant buildingSMART IPR participation arrangements.

We do not define an encrypted definition format. Reading stored geometry when evaluation
is unavailable remains required.

### Consequences

* If the grant holds up in legal review, project teams could use granted output without
  per-object licence tracking, provided every grant in the dependency chain came from
  someone with the rights to give it.
* A definition without the grant still loads. Loading says nothing about permission to use
  the output.
* Output from definitions without a grant may carry no grant, and readers have to check.
* Anyone can copy the grant string; it is a declaration, not proof of rights.
* The grant text, the disclaimer and the choice of CC BY 4.0 for the specification text have no
  legal review yet.

### More Information

Field shapes are in the [spec sketch](../spec-sketch.md#definition-documents).
v1.0 is unsigned: a publisher name is a claim, and only locally provisioned digest pins
authorise evaluation ([0011](0011-versioning-distribution-and-resolution.md)).
