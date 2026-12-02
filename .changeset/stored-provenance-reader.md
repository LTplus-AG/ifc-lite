---
"@ifc-lite/ifcx": minor
"@ifc-lite/cli": patch
"@ifc-lite/merge": patch
"@ifc-lite/mcp": patch
"@ifc-lite/collab-server": patch
"@ifc-lite/viewer": patch
---

New `readProvenance` returns a `StoredProvenance`: the stored manifest as
it can actually be read. A layer from another tool or older history could
lack an author, store a principal that is not a string, or omit `created`
or `intent`, and every reader crashed with `Cannot read properties of
undefined`. With `readProvenance`, `author` is always present with `kind`
and `principal` set to `undefined` when unreadable, `created` and `intent`
are optional, and a `null` or non-object manifest reads as no manifest.
Fields that gate merges read fail-closed: an unreadable check reads as
failing, a declared base never reads as baseless (an id with no readable
kind is kept as a layer base, an unreadable id matches nothing), an
unreadable scope claim is kept as text that matches nothing, and a merge
record naming its candidate stays a merge record. A valid manifest reads
back unchanged; stored files are not rewritten. `getProvenance` is
unchanged and now deprecated: it returns the stored value unchecked.

Readers moved to `readProvenance`:
- CLI `layer log` lists such a layer with author `unknown` and `-` for a
  missing `created` or `intent`; `layer rebase` authors the rebased layer as
  the rebaser when the stored principal names nobody, and as `agent` when the
  stored kind is unreadable, so the approval gate still applies.
- `@ifc-lite/merge`: a candidate with no readable author kind needs approval
  on a `requireHumanApproval` ref, like a manifest-less one.
- MCP `add_review_feedback` and `respond_to_review` work on such a layer.
- Collab server: an authenticated push of a manifest with no author is
  refused with 403, and review approval and merge of a stored author-less
  layer answer 200 / 403 instead of 500. The push gate still validates the
  manifest as pushed.
- Viewer provenance panel shows such a layer with an unknown author instead
  of a "malformed manifest" notice.
