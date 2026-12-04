---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Licences, output grant and disclaimer

**Release:** v1.0.

Every default below is a recommendation awaiting the owner and legal review.

## Context and Problem Statement

A definition carries a licence, but the licence of its evaluated output was undefined.
With CC-BY-4.0 on a definition, attribution would follow every baked mesh into every
deliverable, and CC-BY's "no additional restrictions" clause conflicts with typical
manufacturer terms. Designers need to embed, edit and hand over geometry without tracking
licences per object. Manufacturers need to limit their liability for planning geometry.
The specification text and the reference code also need licences before the text goes to
buildingSMART.

## Considered Options

* SPDX licence per document, a recommended output grant tied to index listing
* SPDX licence plus an output grant required for format conformance
* SPDX licence only; output follows the definition licence
* CC0 for everything

## Decision Outcome

Chosen option: "SPDX licence per document, a recommended output grant tied to index
listing".

* Every definition and data package declares `licence`, an SPDX expression for the
  document itself.
* `outputGrant` names a fixed grant text, `"ifcx-param-output-1.0"`: *evaluated geometry
  and parameter values of this definition may be embedded, modified and redistributed in
  project deliverables, in any format, without attribution. The grant is irrevocable. The
  output is provided AS IS, without warranty of any kind.* It does not cover commercial
  catalog columns such as article numbers, GTINs or texts.
* The grant is not a condition of format conformance. A document without it is valid. It
  is the listing policy of the reference index: the index lists a definition only if it
  and everything it reaches through `use`, slots and `lookup` carry the grant. Publishers
  outside the index are recommended to use it.
* Declaring the grant is the publisher's statement that it holds the rights to give it.
  v1 cannot check that. An index records the dependency pins and the publisher's rights
  evidence; a project team keeps the output and dependency pins of a deliverable.
* A definition may carry `disclaimer`, a localised text such as "Planning geometry. Check
  the product data sheet before ordering." Readers show it with the catalog fields.
* Catalog fields (manufacturer, `uri`, article data) are mandatory in the format and
  conformant exporters keep them. Nothing prevents a third party from stripping them.
* `licence`, `outputGrant` and `disclaimer` are metadata and stay out of the evaluation
  digest.
* Specification text: CC-BY-4.0. Reference code: the repository's licence, MPL-2.0 (as in
  its `LICENSE` file). The text is written so it can be contributed to buildingSMART under
  its IPR policy.

Confidential logic is out of scope in v1: definitions are public by design, and an
encrypted or baked-only mode is a non-goal.

### Consequences

* Good, because project teams can use listed output without per-object licence tracking,
  as long as every grant in the dependency chain came from someone with the rights to
  give it.
* Good, because a document without the grant still loads, so licensing never breaks a
  file.
* Bad, because output from unlisted definitions may carry no grant, and readers have to
  check.
* Bad, because anyone can copy the grant string; it is a declaration, not proof of rights.
* Bad, because the grant text and the disclaimer have no legal review yet.

### More Information

Field shapes are in the [spec sketch](../spec-sketch.md#tables-and-data-packages).
v1.0 is unsigned: a publisher name is a claim, and only locally provisioned digest pins
authorise evaluation ([0011](0011-versioning-distribution-and-resolution.md)).
