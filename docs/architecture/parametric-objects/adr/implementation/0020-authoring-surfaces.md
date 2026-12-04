---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Authoring surfaces round-trip through the stored form

**Release:** v1.0 for the text form and the flex panel (M1d). Grips from datums with
v1.1. The node graph round trip, MCP tools and the table editor ship in M5, after v1.0.


## Context and Problem Statement

PARAM-O compiles one way to GDL, so the graph and the script drift
([research 02](../../research/02-gdl-pythonparts.md)). ifc-lite has a node graph
(`@ifc-lite/flow`) and viewer grips ([research 06](../../research/06-ifclite-seams.md)), and
MCP tools (`packages/mcp`). An automated MCP client that can
publish definitions is a write path into everyone's supply chain.

## Considered Options

* Several surfaces that all read and write the stored definition document
* One primary surface that compiles to the stored form

## Decision Outcome

Chosen option: "several surfaces over the stored form", none a source of truth. A source
document (`form: source`) holds expressions as `=`-prefixed text in the normative grammar.
A canonical document (`form: canonical`) holds the AST, and digests are over it
([0003](../0003-expression-language-units-and-geometric-types.md),
[lowering](../../spec-sketch.md#lowering)). Tools canonicalise on publish.

* **Text form** for expressions and whole definitions. It lowers to one AST and prints
  back from it.
* **Node graph** in `@ifc-lite/flow` with geometry nodes. It round-trips; it is not
  compile-only.
* **Viewer**: a flex panel (inputs, rows, checks) laid out by the `ui` block
  ([0007](../0007-types-instances-variant-tables-and-parameter-identity.md)). A table
  editor (M5) edits the rows of a definition's tables and of data packages. From v1.1, datums
  and labelled dimensions ([0002](../0002-declarative-core-and-datums.md)) give grips: a
  labelled dimension whose offset is a single input reference gets a grip that edits that
  input. There is no separate handle declaration.
* **MCP tools**: create, flex and validate definitions. The proposed MCP publish call requires human
  confirmation in the host application, with the definition id, version and document digest shown,
  and an automated MCP client could not confirm its own request. The runtime that would enforce this
  is unbuilt. Once signing ships with the distribution work (M5), the same publish also needs the
  publisher's signature, like every other publish path. v1.0 has no signing
  ([0011](../0011-versioning-distribution-and-resolution.md)).

### Consequences

* Users pick a surface without locking content to it.
* Once the confirmation step is built and tested, an MCP publish would need a person's
  approval.
* Every language feature needs a representation on every surface. The graph may show some
  expressions as text nodes.
