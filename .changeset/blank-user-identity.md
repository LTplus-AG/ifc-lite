---
"@ifc-lite/bcf": minor
"@ifc-lite/ifcx": minor
"@ifc-lite/mcp": minor
"@ifc-lite/cli": patch
"@ifc-lite/viewer": patch
---

A blank user ('' or whitespace only) is no longer treated as a person.

- `@ifc-lite/mcp`: `MCPServer` drops a blank `AuthScope.user`, so the caller is anonymous. Remote BCF publication refuses it (`PERMISSION_DENIED`) instead of opening a journal for it, it cannot own or read a layer review, and layer provenance records `mcp-agent` instead of the blank name. `request_review` refuses a blank reviewer, and the BCF tools refuse a blank `author` / `modified_by` (`INVALID_INPUT`).
- `@ifc-lite/bcf`: `createBCFTopic`, `createBCFComment` and `updateTopicStatus` throw on a blank author. `createBCFFromIDSReport` treats a blank `author` like a missing one. New export `namesAuthor(author)` is that rule. Reading an archive is unchanged: a BCF 2.1 file's own blank author is still kept as written.
- `@ifc-lite/ifcx`: `createProvenanceManifest` rejects a whitespace-only `author.principal`, as it already did an empty one. `validateProvenance` still accepts one in a stored manifest, so existing layers load; publishing a new manifest from one (for example a rebase) is refused.
- `@ifc-lite/cli`: `bcf create` and `bcf add-comment` exit with a usage error on a blank `--author`.
- `@ifc-lite/viewer`: the `bcf.author` operation and the MCP playground's BCF tools refuse a blank author, Flow publish treats a stored blank layer author as absent, a blank author saved earlier falls back to the default, and a layer review exported with a blank topic author is written as `anonymous`.
