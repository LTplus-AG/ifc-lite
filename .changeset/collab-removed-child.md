---
"@ifc-lite/collab": minor
---

A child removed with a `null` edge now stays removed in a collaboration document. `seedFromIfcx` ignored the `null` and kept the child under its parent; `applyIfcxOverlay` and the MCP draft layers dropped the edge without a trace, so the next snapshot listed the child as a root. A snapshot now has the same children removed as the layers and edits it came from, also after it is written and read again. `removeChild` counts as such a removal, and undoing it undoes that too. The child's data stays in the document: if another user edits it meanwhile, the edit is kept and comes back with the child when a new edge holds it.

What changes for callers:

- **Snapshots:** `snapshotToIfcx` and `extractMinimalLayer` can write more than one node for a path, when it lost a child edge. The first node carries everything else; the ones after it change only its `children`. An entity that removed a child and was then deleted can appear as a node marked `ifclite::deleted`. Read all nodes of a path in order, as composition does. `seedFromIfcx` now also reads all of them, where it used only the first.
- **Branches:** `mergeBranch` with the `layer` strategy now carries over child edges that the branch removed. They used to stay in the parent. Removals from before the fork are not repeated.
- **History:** `diff` of the history sidecars compares everything a snapshot says about a path, not only its last node.
- **Document:** a new root map `children.history` notes what became of an edge. Changing a child edge adds to it, so documents grow a little with such edits. Older clients keep working with it: they ignore it and show a child removed by others as a root in their own snapshots. They write no notes, so a child they remove is a root for everyone, unless a newer client had removed it from another parent before.

Not covered: a child named by an alias (`template/part`) that led through a template the entity no longer inherits. After such an edge is removed, the child can be missing from the model, although its data stays in the document.
