---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Typed, total expression language with a JSON AST

## Context and Problem Statement

Formulas drive derived values, checks, geometry arguments and visibility. Revit's
formula language lacks strings, lists, `<=` and safe units
([01](../research/01-revit-families.md)). JSONLogic and JSONata are defined by their JS
reference implementations and drift between ports
([07](../research/07-ecosystem-runtime.md)).

## Decision Drivers

* Specifiable precisely, implementable twice.
* Always terminates with a cost known at load time.
* Familiar to people who write Revit or Excel formulas; readable by LLMs.

## Considered Options

* New language with CEL-like semantics, JSON AST canonical, formula-style text syntax
* CEL as-is
* JSONLogic or JSONata
* Revit formula grammar

## Decision Outcome

Chosen option: "CEL-like semantics, JSON AST canonical". Types: boolean, integer,
quantity (dimensioned, [0005](0005-units-in-type-system.md)), string, enum, list,
record. No user-defined functions, no recursion, no unbounded loops; list operations
take a declared maximum length. The stored form is a JSON AST; the text syntax
(`if(Width > 1200 mm, 2, 1)`) is a lossless view of it. `derived` expressions form a DAG;
cycles are a load error.

### Consequences

* Good, because termination and cost are checked before evaluation.
* Good, because the AST is what diffs, hashes and conformance cases use.
* Bad, because it is a new language: we own its spec, parser and suite. CEL's spec is the
  starting text to keep that work bounded.
