---
"@ifc-lite/rules": patch
---

Preserve per-property units, SI scales, and physical dimensions through whole-subject reads so `sum`, `min`, `max`, and `avg` aggregate checks refuse mixed units (including mixing unitful and unitless values within a group), unreadable units, and incompatible dimensions, and numeric comparisons normalize compatible units to SI when both operands carry units while rejecting incompatible dimensions and preserving raw comparison when only one operand has a unit (such as comparing an IFC attribute against a quantity). Fail closed at runtime whenever a single-valued `aggregate` or `compare` subject matches multiple values on one entity, while continuing to allow saved regex selectors that resolve a single value.
