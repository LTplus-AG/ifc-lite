---
"@ifc-lite/export": patch
---

Changing one property in an IFC file with `preserveSource` now also repairs empty header lists. If the source has `()` for the author, the organization or the file description, the saved file has `('')` there, because the STEP standard asks for at least one entry. Each repaired list adds two bytes (`''`), so up to six bytes in the header differ from the source in addition to the new time stamp. Until now these exports kept the empty lists. Everything else stays byte for byte as it was, and an export without a change is still an exact copy.
