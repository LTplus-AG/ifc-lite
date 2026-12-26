---
"@ifc-lite/mcp": patch
---

Tools that read a file check it again with the current token. `model_delivery`, `check_rules`, `describe_flow` and the IDS tools check every file they have read right before they return, and `ids_validate` and `check_rules` keep their report for `review_findings` only after that check. `run_flow`, `propose_flow` and `resume_flow` check the flow file right after they have read it. The check is about the file that was opened, also when another one is at its path by then. Tokens without `modelIds` are not affected.
