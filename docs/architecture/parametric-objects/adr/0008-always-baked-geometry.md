---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Every instance stores evaluated geometry with a `sourceHash`

## Context and Problem Statement

Readers without an evaluator must still show the object. Every system that survived
stores evaluated geometry next to the recipe: DWG dynamic blocks, PythonParts, NISTIR
7433's dual model; USD procedurals without baked fallbacks show nothing
([03](../research/03-bricscad-autocad.md), [04](../research/04-catia-mcad-codecad.md),
[07](../research/07-ecosystem-runtime.md)).

## Considered Options

* Always baked
* Baked optional
* Never baked

## Decision Outcome

Chosen option: "always baked". Each evaluated representation is stored as a child with
an `ifcx::param::derived` record: definition reference, `sourceHash`, evaluator id,
tolerance. `sourceHash` is SHA-256 over the RFC 8785 canonical form of definition digest,
resolved values, resolved context and language version.

Whoever writes a parameter writes the regenerated geometry in the same layer. When a
reader finds a stale hash:

* an evaluating reader regenerates and shows a provenance warning;
* a non-evaluating reader draws the stored mesh with a visible stale marker;
* a validator reports an error.

### Consequences

* Good, because every IFCX reader works on day one.
* Good, because a re-evaluating reader can check the sender's result.
* Bad, because files are larger. Instances whose resolved inputs hash equal share one
  baked body.
