---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Authoring surfaces round-trip through the JSON AST

## Context and Problem Statement

PARAM-O compiles one way to GDL, so the graph and the script drift
([02](../research/02-gdl-pythonparts.md)). ifc-lite has a node graph (`@ifc-lite/flow`),
viewer grips, and MCP tools ([06](../research/06-ifclite-seams.md)).

## Decision Outcome

Four surfaces, all reading and writing the JSON AST, none a source of truth:

* **Text syntax** for expressions and whole definitions; lossless with the AST.
* **Node graph** in `@ifc-lite/flow` with geometry nodes; round-trips, not compile-only.
* **Viewer**: flex panel (inputs, rows, checks), grips bound to inputs through declared
  handles, variant-table editor.
* **MCP tools**: create, flex, validate and publish definitions.

### Consequences

* Good, because users pick a surface without locking content to it.
* Bad, because every language feature needs a representation in all four. The graph may
  show some expressions as text nodes.
