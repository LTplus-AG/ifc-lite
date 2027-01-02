---
"@ifc-lite/mcp": minor
---

Improve MCP diagnostics reporting, audit geometry coverage, and tool input contracts:

- `model_diagnose_geometry`: surface aggregate `totalCsgFailures` and `failuresByReason` ahead of filtered `worstHosts` counts in both text and structured output, and distinguish a verified completed pass with an omitted report from unavailable or failed diagnostics.
- `model_audit`: explicitly report geometry coverage in text and structured output (noting when geometry was unchecked and pointing to `model_diagnose_geometry`, or surfacing cached geometry diagnostics from the current source revision).
- `geometry_get` and `raycast`: hide these unavailable tools from `tools/list` and the server manifest until the mesh/ray geometry pipeline is available (nothing working today is lost; direct calls still return `UNSUPPORTED_OPERATION`), and remove obsolete `planned for v0.2` guidance.
- `ids_read`, `check_rules`, and `model_load`: enforce and document source requirements (`ids_xml`/`ids_path`, `rules_json`/`rules_path`) with inline-over-path precedence while keeping root schema compatibility, include a valid version 1 `.rules.json` example in `check_rules`, distinguish `ids_read`/`ids_validate`/`check_rules`, document `model_load` working-directory resolution, allowed paths, and supported formats, and reject empty `file_path` via `minLength: 1`.
