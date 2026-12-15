---
"@ifc-lite/geometry": patch
---

Replace the package's last five `as unknown as` casts with checked reads and real types: host broadcasts check for `dispatchEvent` and `CustomEvent` in one shared helper, worker posts go through one `self.postMessage` helper, and the flat-batch packer clears packed meshes through a type that admits the cleared arrays. Successful posts and broadcasts are unchanged. A worker realm without `self.postMessage` now fails with one named error instead of a native TypeError.
