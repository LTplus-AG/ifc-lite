---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Authoring surfaces round-trip through the stored form

**Release:** v1.0 for the text form and the flex panel (M1d). Grips from datums with
v1.1; the node graph round trip and MCP tools ship in M5, after v1.0.

Decided in review rounds 1 to 3; awaiting owner review.

## Context and Problem Statement

PARAM-O compiles one way to GDL, so the graph and the script drift
([02](../research/02-gdl-pythonparts.md)). ifc-lite has a node graph (`@ifc-lite/flow`),
viewer grips, and MCP tools ([06](../research/06-ifclite-seams.md)). An agent tool that can
publish definitions is a write path into everyone's supply chain.

## Decision Outcome

Four surfaces, all reading and writing definition documents, none a source of truth. A
source document (`form: source`) holds expressions as `=`-prefixed text in the normative
grammar; a canonical document (`form: canonical`) holds the AST, and digests are over it
([0004](0004-expression-language.md)). Tools canonicalise on publish.

* **Text form** for expressions and whole definitions; it lowers to one AST and prints
  back from it.
* **Node graph** in `@ifc-lite/flow` with geometry nodes; round-trips, not compile-only.
* **Viewer**: flex panel (inputs, rows, checks) laid out by the `ui` block
  ([0024](0024-parameter-identity-labels-ui.md)). A table editor edits the rows of a
  definition's tables and of data packages. From v1.1, datums and labelled dimensions
  ([0023](0023-datums-authoring-without-solver.md)) give grips: a labelled dimension whose
  offset is a single input reference gets a grip that edits that input; there is no
  separate handle declaration.
* **MCP tools**: create, flex and validate definitions. Publishing through MCP is a
  separate tool call that stops until a person confirms it in the host application, with
  the definition id, version and document digest shown. An agent cannot confirm its own
  request. Once signing ships with the distribution work (M5), the same publish also needs
  the publisher's signature, like every other publish path; v1.0 has no signing
  ([0013](0013-versioning-and-distribution.md)).

### Consequences

* Good, because users pick a surface without locking content to it.
* Good, because no agent can publish without a person approving it.
* Bad, because every language feature needs a representation in all four. The graph may
  show some expressions as text nodes.

## Amendments

Round 1 (R1-4, R1-26): text is a view of the typed AST; flex panel uses the `ui` block
and datums; MCP publish needs human confirmation.

Round 2 (R2-2, R2-10): text is the authoring form and the AST the canonical form; grips
come from datum dimensions; table editor scope; MCP tools in M5.

Round 3 (R3-1, R3-6): release line; source and canonical forms named by `form`
(R3-CON-9); signing placed with M5 instead of a numbered release.
