---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# IFCX-native authoring in ifc-lite

## Context and Problem Statement

Every ifc-lite authoring path writes IFC STEP into an overlay and re-meshes a STEP
subgraph; IFC5 models are refused for parametric edits
(`apps/viewer/src/store/slices/mutation-wall-joins.ts:42` and similar slices)
([06](../research/06-ifclite-seams.md)). IFCX is ifc-lite's native standard.

## Considered Options

* Author parametric instances directly into IFCX layers; STEP becomes an export adapter
* Compile through the existing STEP overlay for v1, IFCX later

## Decision Outcome

Chosen option: "IFCX-native". New modules:

* `rust/param`: reference evaluator. Interface: load, evaluate, migrate.
* A public, decoder-free recipe entry in `rust/geometry` taking procedural records and
  returning meshes, built on the existing owned plans.
* An adapter hook in `packages/ifcx` after composition that evaluates or flags
  `ifcx::param` instances, plus writer support.
* Viewer edits on IFCX models write layers through that adapter; the IFC5 refusals are
  lifted for `ifcx::param` instances.

### Consequences

* Good, because callers learn one data shape and never touch STEP.
* Good, because live grip drags avoid the STEP serialise-and-prepass detour.
* Bad, because the recipe entry opens deliberately private, performance-sensitive code.
  Every PR there needs the perf verdict and determinism re-pins AGENTS.md requires.
