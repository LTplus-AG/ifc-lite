---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# SPDX licence plus a mandatory fixed output grant

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

A definition carries a licence, but the licence of its evaluated output was undefined. With
CC-BY-4.0 on the definition, attribution would follow every baked mesh into every
deliverable, and CC-BY's "no additional restrictions" clause conflicts with typical
manufacturer terms. Designers need to embed, edit and hand over geometry without tracking
licences per object. Formulas are fully visible, so manufacturers with confidential sizing
logic may not publish.

## Considered Options

* SPDX licence for the definition plus one fixed grant for evaluated output
* SPDX licence only; output follows the definition licence
* CC0 for everything
* Per-definition custom output terms

## Decision Outcome

Chosen option: "SPDX licence plus fixed output grant". Every published definition declares:

* `licence`: an SPDX expression for the definition document itself.
* The fixed output grant, which is mandatory and not editable: *evaluated output of this
  definition (geometry, properties and records) may be embedded, modified and redistributed
  in project deliverables, in any format, without attribution.*

A definition without the grant is not conformant and is not listed in an index. Confidential
logic is out of scope in v1: definitions are public by design, and an encrypted or baked-only
mode is a non-goal.

The grant text needs legal review before M1b (plan Q4). The licence of the spec text itself
and the IPR route for buildingSMART are separate owner questions (plan Q1).

### Consequences

* Good, because project teams can use output with no per-object licence tracking.
* Good, because one fixed text is easy to check by machine.
* Bad, because manufacturers with confidential logic will ship tables only or stay out.
* Bad, because the grant is unproven until legal review.

## More Information

Sources: security finding 7 in [hillclimb round 1](../hillclimb.md). Closes plan O5.
