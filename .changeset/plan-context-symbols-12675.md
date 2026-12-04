---
"@ifc-lite/wasm": patch
---

Extract plan symbols that Bonsai writes as a 'Body' representation of type 'Annotation2D' in a Plan context. The symbolic walk accepted a representation by its identifier alone, so window and door symbols were never drawn. A representation is now also accepted when its type is exactly 'Annotation2D', or when its context (or a parent context) has ContextType 'Plan' and its type is not a 3D body type. 3D 'Body' representations of the Model context stay excluded.
