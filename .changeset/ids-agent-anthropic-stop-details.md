---
"@ifc-lite/ids-agent": patch
---

The Anthropic adapter now type-checks against `@anthropic-ai/sdk` 1.25.0, where `stop_details` covers more stop reasons than a refusal. A refusal whose category or explanation is missing or not a string reports `null` for it.
