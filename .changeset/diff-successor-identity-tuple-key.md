---
"@ifc-lite/wasm": patch
"@ifc-lite/diff": patch
---

`identityMapFromSuccessors` now keeps every distinct accepted `(base, here)` pair. Before this fix, it deduplicated on a NUL-joined signature, so pairs such as `("a\0b", "c")` and `("a", "b\0c")` collided and the second was silently dropped (#14148). Repeated identical pairs still collapse to the first occurrence, and output order is unchanged.
