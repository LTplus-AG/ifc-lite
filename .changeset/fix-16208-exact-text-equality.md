---
"@ifc-lite/ids": minor
---

Compare EXPRESS text values, labels, and explicit `xs:string` restrictions strictly as exact text in IDS validation, and stop coercing leading-zero plain strings to numbers (`"001"` != `"1"`).

- EXPRESS text types (string attributes, `IFCLABEL`, `IFCTEXT`, `IFCIDENTIFIER`) and explicit `xs:string` restrictions compare strictly as exact text (`Name = "001"` and `IFCLABEL('001')` no longer match `"1"`).
- Untyped plain-string comparisons block leading-zero numeric coercion (`"001"` != `"1"`) while preserving standard IDS numeric tolerance for untyped numeric strings (`"42"` vs `"42.0000005"`).
- Restrictions declaring an explicit numeric XSD base (`xs:integer`, `xs:decimal`, `xs:double`, `xs:float`) still compare numerically, including against string/label properties and attributes.
- Floating-point / real datatypes (`IFCREAL`, `xs:double`, `xs:float`, `xs:decimal`, and real IFC measures) preserve standard IDS floating-point tolerance regardless of literal form (`"1000000"` vs `"1000000.0"`), while integer datatypes (`IFCINTEGER`, `xs:integer`, etc.) compare with exact `BigInt` integer equality and non-finite numeric values/overflow literals fail closed.

Note for release notes: because EXPRESS text values, labels, and leading-zero plain strings no longer pass through implicit leading-zero numeric coercion (`"001"` != `"1"`), models whose string attributes or labels previously passed only through implicit numeric coercion may fail after the next release.
