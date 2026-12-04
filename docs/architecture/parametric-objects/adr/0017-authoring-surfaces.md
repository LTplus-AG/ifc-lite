---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Authoring surfaces round-trip through the stored form

Decided in hillclimb rounds 1 and 2; awaiting owner review.

## Context and Problem Statement

PARAM-O compiles one way to GDL, so the graph and the script drift
([02](../research/02-gdl-pythonparts.md)). ifc-lite has a node graph (`@ifc-lite/flow`),
viewer grips, and MCP tools ([06](../research/06-ifclite-seams.md)). An agent tool that can
publish definitions is a write path into everyone's supply chain.

## Decision Outcome

Four surfaces, all reading and writing definition documents, none a source of truth. In a
document, an expression field holds `=`-prefixed text in the normative grammar; the
canonical form used for digests is the AST ([0004](0004-expression-language.md)). Tools
canonicalise on publish.

* **Text form** for expressions and whole definitions; it lowers to one AST and prints
  back from it.
* **Node graph** in `@ifc-lite/flow` with geometry nodes; round-trips, not compile-only.
* **Viewer**: flex panel (inputs, rows, checks) laid out by the `ui` block
  ([0024](0024-parameter-identity-labels-ui.md)), datums and labelled dimensions
  ([0023](0023-datums-authoring-without-solver.md)). Grips come from datums: a labelled
  dimension whose offset is a single input reference gets a grip that edits that input;
  there is no separate handle declaration. A table editor edits the rows of a
  definition's tables and of data packages.
* **MCP tools**: create, flex and validate definitions. Publishing through MCP is a
  separate tool call that stops until a person confirms it in the host application, with
  the definition id, version and document digest shown. An agent cannot confirm its own
  request. In v1.1 the same publish also needs the publisher's signature, like every other
  publish path; v1 has no signing ([0013](0013-versioning-and-distribution.md)).

### Consequences

* Good, because users pick a surface without locking content to it.
* Good, because no agent can publish without a person approving it.
* Bad, because every language feature needs a representation in all four. The graph may
  show some expressions as text nodes.

## Amendments

Round 1 ([hillclimb](../hillclimb.md), R1-4, R1-26): "text syntax" is a view of the typed
AST (R1-LANG-1); flex panel uses the `ui` block and datums (R1-PRAC-4, R1-PRAC-8); MCP
publish needs human confirmation (R1-SEC-12).

Round 2 (R2-2, R2-10): text is the normative authoring form and the AST the canonical form;
grips come from datum dimensions, table editor scope stated, MCP confirmation defined for
v1 and signing placed in v1.1 (R2-CON-25). MCP tools ship in M5.
