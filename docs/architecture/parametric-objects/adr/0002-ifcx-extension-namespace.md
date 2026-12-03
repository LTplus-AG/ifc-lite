---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Optional IFCX extension `ifcx::param`, ifc-lite first, bSI later

## Context and Problem Statement

Where does the standard live and who governs it? IFCX is alpha; its procedural
geometry, units and override semantics are not settled. Parametrics has been described
in public IFC5 discussion as a domain-specific extension rather than core
([research 05](../research/05-ifcx-ifc-parametrics.md)). The bSI reference validator
rejects attributes without a published schema, so the namespace must resolve.

## Decision Drivers

* Do not block on, or block, IFCX core.
* Earn legitimacy with a second implementation before asking bSI to adopt.
* Readers that ignore the extension must still work.

## Considered Options

* Extension namespace published from ifc-lite, proposed to bSI after M5
* Inside the bSI IFC5 process from day one
* Independent foundation and spec, IFCX as one carrier

## Decision Outcome

Chosen option: "extension namespace from ifc-lite first". The namespace is `ifcx::param`,
its schema is published at a resolvable import URI with an integrity hash, and the whole
extension is optional: a reader that ignores it sees normal IFCX with baked geometry.

### Consequences

* Good, because work can start now and adapt to IFCX changes behind one adapter.
* Good, because the bSI proposal (M6) arrives with a spec, a suite and two evaluators.
* Bad, because the `ifcx::` prefix may read as bSI-owned before bSI agrees. Open question
  O1 in the [plan](../plan.md): confirm with bSI or publish under an ifc-lite prefix and
  rename on adoption.
