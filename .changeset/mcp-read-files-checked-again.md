---
"@ifc-lite/mcp": patch
---

Tools that read a file check it again with the current token. `model_delivery`, `check_rules`, `describe_flow` and the IDS tools check every file they have read right before they return. `run_flow`, `propose_flow` and `resume_flow` check the flow file right after they have read it. Tokens without `modelIds` are not affected.
