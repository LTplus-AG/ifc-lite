---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Record ifcx-param decisions as MADR 4

**Release:** all releases (a process decision).

## Context and Problem Statement

ifcx-param will be proposed to buildingSMART later. Reviewers there need to see why each
choice was made, which options were rejected, and what research backed it.

## Considered Options

* MADR 4 files in `docs/architecture/parametric-objects/adr/`
* Nygard-style short ADRs
* Decisions inside the plan document only

## Decision Outcome

Chosen option: "MADR 4", because it records considered options and consequences, which
a standards body will ask for. One decision per file, numbered, never renumbered. A
superseded ADR keeps its file and gets `status: superseded by NNNN`.

### Consequences

* Good, because the bSI proposal (M6) can link each decision to its evidence.
* Bad, because one file per decision is more upkeep than one document. The [plan](../plan.md) keeps a
  one-line index so readers do not need to open them all.
