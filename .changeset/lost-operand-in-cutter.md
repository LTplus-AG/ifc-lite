---
"@ifc-lite/wasm": patch
---

A cutter whose own hole is missing no longer cuts too much. When an operand inside a nested cutter gives no solid (a reference that is not in the file, a type that cannot be meshed, an empty profile, a half-space without a readable plane or with a boundary over the 256-vertex limit), enough of that cutter is skipped that it never cuts away more than the file does. Before, only the operand itself was left out: `DIFFERENCE(host, DIFFERENCE(A, missing))` cut all of A. A nested cutter whose first operand is not in the file no longer removes the host with it. Operands united with the incomplete part still cut: `DIFFERENCE(host, UNION(DIFFERENCE(B, missing), A))` cuts A. A polygonal half-space whose boundary cannot be read no longer clips the hole of a cutter by its whole plane. A cutter that such a half-space removes completely by its plane is left out and cuts nothing. Each part that is left out is recorded once as a CSG failure.
