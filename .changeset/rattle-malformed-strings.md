---
"@ifc-lite/validate": patch
---

Report the check as not evaluated when `ifc-certify` refuses a file without naming the violation. Such a file no longer looks fully checked. A malformed STEP string that `ifc-certify` names is a confirmed finding: `validate --verified` exits with `1`, unless its only fault is a character written directly in UTF-8. Without `--verified` nothing changes.
