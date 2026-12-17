---
"@ifc-lite/ids": minor
---

Localise IDS document audit messages via `IDSAuditOptions.translator` and `IDSAuditOptions.locale` (`en`, `de`, `fr`, `it`, `ru`). Every `IDSAuditIssue` now carries a stable `detail.key` (`IDSAuditMessageKey`) along with every interpolated parameter in `detail`, and the built-in locale catalogues include the `audit` message table so callers can localise audit findings through the same translation service used for IDS validation.
