---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Bounded iteration and key-derived identity for generated children

## Context and Problem Statement

Curtain walls, stairs and stud frames generate many children. Downstream data (panel
numbers, rebar marks, issues) attaches to them and must survive regeneration. CATIA
knowledge patterns and PythonParts lose data when counts change because identity is a
list position ([02](../research/02-gdl-pythonparts.md), [04](../research/04-catia-mcad-codecad.md)).

## Decision Outcome

`repeat` takes a `count` expression and a literal `max`. The static cost bound multiplies
nested `max` values; a definition above the language's limit fails to load. Each iteration
declares a `key` expression (grid coordinates, a stable label). A generated child's IFCX
path is derived from the instance path, the op id and the key, so a count change keeps
existing keys. Two iterations with the same key are an evaluation error.

### Consequences

* Good, because data attached by other layers to a generated child survives regeneration.
* Bad, because authors must pick meaningful keys; defaulting to the index is allowed but
  produces a lint warning.
