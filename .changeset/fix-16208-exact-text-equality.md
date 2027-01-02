---
"@ifc-lite/ids": minor
---

Compare text values and labels strictly as exact text in IDS validation instead of silently coercing leading-zero strings to numbers (`"001"` != `"1"`).

- Text attributes, labels, and untyped/`xs:string` constraints compare as exact text (`Name = "001"` and `IFCLABEL('001')` no longer match `"1"`).
- Restrictions declaring an explicit numeric XSD base (`xs:integer`, `xs:decimal`, `xs:double`, `xs:float`) still compare numerically, including against string/label properties and attributes.
- Floating-point / real datatypes (`IFCREAL`, `xs:double`, `xs:float`, `xs:decimal`, and real IFC measures) preserve standard IDS floating-point tolerance regardless of literal form (`"1000000"` vs `"1000000.0"`), while integer datatypes (`IFCINTEGER`, `xs:integer`, etc.) compare with exact `BigInt` integer equality.

Note for release notes: because text values and labels are now compared strictly as text (`"001"` != `"1"`), models whose string attributes or labels previously passed only through implicit numeric coercion may fail after the next release.
