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
record naming its candidate stays a merge record. `readProvenance` returns
the fields the v1 schema declares, and only those: a valid manifest's
declared fields read back unchanged, and a key the schema does not declare
(such as an extra author key) is not returned. `getProvenance` is unchanged
and now deprecated: it returns the stored value unchecked, including any
undeclared key. Stored files are not rewritten. No existing exported type
changes shape, so this is a minor bump.

Readers moved to `readProvenance`:
- CLI `layer log` keeps its output from #12390 and reads through
  `readProvenance`. `layer rebase` authors the rebased layer as the rebaser
  when the stored principal names nobody, and as `agent` when the stored kind
  is unreadable, so the approval gate still applies. When rebase keeps the
  stored principal, it copies the raw author record, including undeclared keys.
- `@ifc-lite/merge`: a candidate with no readable author kind or with a
  missing, empty, or whitespace-only author principal needs approval on a
  `requireHumanApproval` ref, like a manifest-less one.
- MCP `add_review_feedback` and `respond_to_review` work on such a layer.
- Collab server: an authenticated push of a manifest with no author is
  refused with 403, and review approval and merge of a stored author-less
  layer answer 200 / 403 instead of 500. The push gate still validates the
  manifest as pushed. At the protected-ref merge gate and the self-approval
  check, a blank or whitespace principal counts as no author, so such a
  layer is refused at merge like an author-less one (before, it merged).
- Viewer provenance panel shows such a layer with an unknown author instead
  of a "malformed manifest" notice.
