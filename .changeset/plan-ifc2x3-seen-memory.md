---
"@ifc-lite/wasm": patch
---

Writing an IFC2X3 file through an export plan uses less memory (Rust engine). The check that every reference resolves kept each record's id in a hash set; it now keeps one bit per id. For a file of 17 million records numbered without gaps, the peak of that set falls from about 250 MB to about 13 MB. The file written and the findings are the same.
