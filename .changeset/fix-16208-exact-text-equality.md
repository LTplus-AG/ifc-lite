---
"@ifc-lite/ids": patch
---

Compare text values and labels exactly in IDS validation instead of silently coercing leading-zero strings to numbers (for example, `Name = "001"` no longer matches required value `"1"`). Numeric comparisons (such as `IFCINTEGER`/`IFCREAL` values or restrictions with an explicit numeric base like `xs:integer` or `xs:decimal`) are unaffected.

Note for release notes: because text values and labels are now compared strictly as text (`"001"` != `"1"`), some models whose string attributes or labels previously passed through implicit numeric coercion may fail after the next release.
