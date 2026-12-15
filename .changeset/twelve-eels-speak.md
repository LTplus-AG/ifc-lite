---
"@ifc-lite/viewer": patch

---

Behaviour changes: native size proposals now require a string kind (wall, slab or linear). An invalid array kind such as size: { kind: ["linear"], length: 0.1 }, previously coerced to linear, is now rejected. Canonical string kinds retain their behavior.
