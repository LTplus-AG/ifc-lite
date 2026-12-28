---
"@ifc-lite/mutations": patch
"@ifc-lite/viewer": patch
---

A CSV import that matches rows by a number property now compares integers beyond 2^53 digit by digit. Before, a row could match an element with a neighbouring number and overwrite its values. A saved change set also keeps quantities that are infinite or not a number, and the viewer imports them. Older files lost these values; loading one skips those quantities with a console warning instead of setting them to 0.
