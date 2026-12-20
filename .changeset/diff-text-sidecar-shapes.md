---
"@ifc-lite/wasm": major
---

`diffCreateSidecar` (the JSON-text sidecar creator in `@ifc-lite/wasm/diff`) now handles malformed input the same way as `diffCreateSidecarValue` and the TypeScript creators. Each change below can make a call that used to return a sidecar throw, so this is a major bump:

- Duplicate claims are now detected by the `JSON.stringify` of the claim tuple. A non-string key (a number, `null`, a missing field or a list) no longer counts as a duplicate of an empty-string key, so it is no longer dropped. It now reaches validation and throws.
- A non-iterable lineage `deleted` (an object, number or boolean) throws instead of being treated as `[]`. A string `deleted` is spread into its code points, as `[...deleted]` does.

Two other changes accept input that used to throw:

- A falsy lineage `shares` (`null`, `false`, `0`, `""`) is dropped instead of being rejected.
- A string `base` or `head` list is spread into its code points.
