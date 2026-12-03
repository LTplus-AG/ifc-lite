---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Authoring surfaces round-trip through the JSON AST

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

PARAM-O compiles one way to GDL, so the graph and the script drift
([02](../research/02-gdl-pythonparts.md)). ifc-lite has a node graph (`@ifc-lite/flow`),
viewer grips, and MCP tools ([06](../research/06-ifclite-seams.md)). An agent tool that can
publish definitions is a write path into everyone's supply chain.

## Decision Outcome

Four surfaces, all reading and writing the stored form, none a source of truth. The stored
form is typed JSON literals and AST nodes ([0004](0004-expression-language.md)); text is a
view of it.

* **Text view** for expressions and whole definitions; lossless with the AST.
* **Node graph** in `@ifc-lite/flow` with geometry nodes; round-trips, not compile-only.
* **Viewer**: flex panel (inputs, rows, checks) laid out by the `ui` block
  ([0024](0024-parameter-identity-labels-ui.md)), datums and labelled dimensions
  ([0023](0023-datums-authoring-without-solver.md)), grips bound to inputs through declared
  handles, variant-table editor.
* **MCP tools**: create, flex and validate definitions. Publishing through MCP needs a human
  confirmation and the same signing as every other publish path.

### Consequences

* Good, because users pick a surface without locking content to it.
* Good, because no agent can publish without a person approving it.
* Bad, because every language feature needs a representation in all four. The graph may
  show some expressions as text nodes.

## Amendments

Round 1 ([hillclimb](../hillclimb.md)): "text syntax" is a view of the typed AST (language
1); flex panel uses the `ui` block and datums (practitioner 4, 8); MCP publish needs human
confirmation (security 12).
