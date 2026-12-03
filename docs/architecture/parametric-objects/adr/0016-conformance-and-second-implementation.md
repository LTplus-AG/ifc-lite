---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Conformance suite; Rust reference plus independent TypeScript evaluator

## Context and Problem Statement

GDL was declared open in 1999 but one closed interpreter remained the spec; JSONLogic
drifted because no shared suite existed ([02](../research/02-gdl-pythonparts.md),
[07](../research/07-ecosystem-runtime.md)).

## Considered Options

* Rust reference + independent TS evaluator (expressions, units, tables)
* Rust reference + Python
* Reference only; recruit a third party

## Decision Outcome

Chosen option: "Rust + independent TS". The suite is data: definitions, inputs, expected
scalar outputs (bit-exact), expected check results, expected geometry within tolerance,
and expected errors. Flex cases in published definitions join the suite. `packages/param-ts`
is written from the spec by a different author than `rust/param` and covers expressions,
units and tables. Geometry conformance uses volume, area, bounding box and Hausdorff
distance within tolerance.

### Consequences

* Good, because spec ambiguities surface as disagreements between the two evaluators.
* Bad, because independence needs a second author (plan O3).
