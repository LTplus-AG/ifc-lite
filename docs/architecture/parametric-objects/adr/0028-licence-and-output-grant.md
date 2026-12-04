---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# SPDX licence plus a mandatory fixed output grant

**Release:** v1.0.

Decided in review rounds 1 to 3; awaiting owner review. Plan question O5: ruled, awaiting
owner review.

## Context and Problem Statement

A definition carries a licence, but the licence of its evaluated output was undefined. With
CC-BY-4.0 on the definition, attribution would follow every baked mesh into every
deliverable, and CC-BY's "no additional restrictions" clause conflicts with typical
manufacturer terms. Designers need to embed, edit and hand over geometry without tracking
licences per object. A nested part under a share-alike or non-commercial licence could
carry those terms into a commercial deliverable through the parent.

## Considered Options

* SPDX licence for the definition plus one fixed grant for evaluated output
* SPDX licence only; output follows the definition licence
* CC0 for everything
* Per-definition custom output terms

## Decision Outcome

Chosen option: "SPDX licence plus fixed output grant". Every published definition and data
package declares two fields:

* `licence`: an SPDX expression for the document itself.
* `outputGrant`: the fixed string `"ifcx-param-output-1.0"`, naming this grant text:
  *evaluated output of this definition (geometry, properties and records) may be embedded,
  modified and redistributed in project deliverables, in any format, without attribution.
  The grant is irrevocable.*

A definition or package without the grant is not conformant and is not listed in an index.
The grant must hold across dependencies: every definition and package reachable through
`use`, slots and `lookup` carries it, or the parent is not conformant. Declaring the grant
is the publisher's statement that it holds the rights to give it; v1 cannot check that,
and the spec says so. An index or deployment that admits a definition records its actual
dependency pins and the publisher's rights evidence for them; a project team keeps the
output and dependency pins of a deliverable as its audit trail. Both fields are metadata and stay out of the evaluation digest.

Confidential logic is out of scope in v1: definitions are public by design, and an
encrypted or baked-only mode is a non-goal. The grant text needs legal review before M1b.
The licence of the spec text and the IPR route for buildingSMART are separate owner
questions in the [plan](../plan.md).

### Consequences

* Good, because project teams can use output without per-object licence tracking, as long
  as every grant in the dependency chain came from someone with the rights to give it.
* Good, because one fixed string is easy to check by machine.
* Bad, because manufacturers with confidential logic will ship tables only or stay out.
* Bad, because anyone can copy the grant string; it is a declaration, not proof of rights.
* Bad, because the grant is unproven until legal review.

## Amendments

Round 2 (R2-4, R2-10): field shape `licence` + `outputGrant`; grant required across
dependencies and irrevocable; packages carry it too; "closes O5" becomes "ruled, awaiting
owner review".

Round 3 (R3-5): rights evidence recorded for actual dependencies; the no-tracking claim
is qualified.
