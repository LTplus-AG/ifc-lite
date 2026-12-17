---
"@ifc-lite/ids": major
---

Breaking: align IDS audit code prefixes (`E_*` / `W_*` / `I_*`) with `IDSAuditIssue.severity` and split property-set applicability from missing properties (#13919).

Callers dispatching on `IDSAuditIssue.code` should update the six remapped findings:

- `W_IFC_DATATYPE_MISMATCH` → `E_IFC_DATATYPE_MISMATCH` (`error`: declared `@dataType` disagrees with the standard property type; `W_IFC_DATATYPE_MISMATCH` remains in `IDSAuditCode` as a deprecated alias for type compatibility, but is no longer emitted).
- `E_IFC_PROP_NOT_IN_PSET` (at `*.propertySet`) → `E_IFC_PSET_NOT_APPLICABLE` (`error`: standard property set does not apply to the target entity). Missing properties in a standard property set (at `*.baseName`) continue to emit `E_IFC_PROP_NOT_IN_PSET`.
- `E_XSD_REQUIRED_ATTR` (at `info.title`, `warning`) → `W_XSD_MISSING_TITLE`.
- `E_XSD_STRUCTURE` (at `*.requirements`, `warning`) → `W_XSD_NO_REQUIREMENTS`.
- `E_RESTRICTION_EMPTY` (blank entry in `xs:enumeration`, `warning`) → `W_RESTRICTION_EMPTY_ENTRY`.
- `E_RESTRICTION_RANGE` (`xs:length` combined with `xs:minLength`/`xs:maxLength`, `warning`) → `W_RESTRICTION_LENGTH_CONFLICT`.

Every `IDSAuditCode` member now documents its severity alongside the type definition.
