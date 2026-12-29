// SPDX-License-Identifier: MPL-2.0
//! `UPDATE_ENTITY_TYPE` on a record (`retype.ts`): the class keyword swapped,
//! attribute values re-laid-out BY NAME against the target class's list, and
//! the requested `PredefinedType` validated against the target's enum domain
//! (an unknown one becomes `.USERDEFINED.` plus `ObjectType` / `ElementType`,
//! as IfcOpenShell's `reassign_class` does).

use std::borrow::Cow;

use serde_json::Value;

use crate::generated::step_log_tables::{NAME_LISTS, RETYPE_ROWS};
use crate::step_text::quoted;

use super::attrs::{attr_index, schema_names};
use super::base::BaseSets;
use super::lines::split_args;
use super::overlay::Overlay;
use super::pass::RecordEdits;
use crate::step_record_frame::record_frame;

type NamedEdits<'e> = Cow<'e, [(String, String)]>;
type PositionalEdits<'e> = Cow<'e, [(usize, Value)]>;

struct Info {
    attributes: &'static [&'static str],
    predefined: &'static [&'static str],
}

fn in_schema(schema: &str, upper: &str) -> Option<Info> {
    RETYPE_ROWS
        .binary_search_by(|r| (r.0, r.1).cmp(&(schema, upper)))
        .ok()
        .map(|i| Info { attributes: NAME_LISTS[usize::from(RETYPE_ROWS[i].2)], predefined: NAME_LISTS[usize::from(RETYPE_ROWS[i].3)] })
}

/// The `PredefinedType` members `class` (any case) declares in the table of
/// the `FILE_SCHEMA` label `schema` (`IFC4X3_ADD2` reads IFC4X3's). `None`,
/// so unchecked, for a schema with no enum table of its own (IFC4X1 and
/// IFC4X2 declare members IFC4's lacks, such as `PIERCAP`; IFC5) and when
/// the table has no row for the class; empty when the class has no such enum.
pub(crate) fn predefined_type_members(schema: &str, class: &str) -> Option<&'static [&'static str]> {
    use ifc_lite_core::{SchemaFamily, SchemaVersion};
    let version = SchemaVersion::from_file_schema(schema)?;
    if matches!(version, SchemaVersion::Ifc4x1 | SchemaVersion::Ifc4x2) {
        return None;
    }
    in_schema(SchemaFamily::of(version).as_str(), &class.to_uppercase()).map(|info| info.predefined)
}

/// `lookupEntityInfo`: the source schema's table (IFC5 reads IFC4X3's), then IFC4's.
fn lookup(schema: &str, name: &str) -> Option<Info> {
    let upper = name.to_uppercase();
    let table = if schema == "IFC5" { "IFC4X3" } else { schema };
    in_schema(table, &upper).or_else(|| in_schema("IFC4", &upper))
}

/// The attributes `lookup` lays a record of class `name` out by.
pub(crate) fn layout(schema: &str, name: &str) -> Option<&'static [&'static str]> {
    lookup(schema, name).map(|info| info.attributes)
}

fn enum_value(token: &str) -> Option<&str> {
    let t = token.trim();
    (t.len() >= 2 && t.starts_with('.') && t.ends_with('.')).then(|| &t[1..t.len() - 1])
}

fn canonical_class_name(name: &str) -> Cow<'_, str> {
    match ifc_lite_core::IfcType::from_str(name) {
        ifc_lite_core::IfcType::Unknown(_) => Cow::Borrowed(name),
        known => Cow::Owned(known.name().to_owned()),
    }
}

/// A named choice must be a member of the new class's domain (#15380).
/// Keep the normal missing-attribute diagnostic for classes without this slot.
pub(crate) fn rejected_choice(schema: &str, name: &str, value: &str) -> Option<String> {
    let target = lookup(schema, name)?;
    let symbol = enum_value(value).unwrap_or(value).trim().to_uppercase();
    if target.predefined.is_empty() || matches!(symbol.as_str(), "" | "$" | "*") || target.predefined.contains(&symbol.as_str()) {
        return None;
    }
    let class_name = canonical_class_name(name);
    Some(format!("{} is not a PredefinedType of {class_name} in {schema}", serde_json::Value::from(value)))
}

/// An explicit class choice on a target class that has no `PredefinedType` attribute (#15380).
pub(crate) fn rejected_class_choice(schema: &str, name: &str, value: &str) -> Option<String> {
    let target = lookup(schema, name)?;
    let symbol = enum_value(value).unwrap_or(value).trim().to_uppercase();
    if target.attributes.contains(&"PredefinedType") || matches!(symbol.as_str(), "" | "$" | "*") {
        return None;
    }
    let class_name = canonical_class_name(name);
    Some(format!("{} cannot be written — {class_name} has no PredefinedType attribute in {schema}", serde_json::Value::from(value)))
}

/// `namedAfterRetype`: the named edits without a choice `class` cannot hold, and why it is left out.
pub(crate) fn named_after<'e>(schema: &str, class: &str, edits: &'e [(String, String)]) -> (NamedEdits<'e>, Option<String>) {
    let refused = edits.iter().find(|(name, _)| name == "PredefinedType").and_then(|(_, value)| rejected_choice(schema, class, value));
    match refused {
        Some(_) => (edits.iter().filter(|(name, _)| name != "PredefinedType").cloned().collect(), refused),
        None => (Cow::Borrowed(edits), None),
    }
}

/// `positionalsAfterRetype`: the same for a positional edit of the slot that is
/// `PredefinedType` in `class`. It is written by index and would put any token there (#15380).
/// An accepted value becomes the enum token, however it was spelled.
pub(crate) fn positionals_after<'e>(schema: &str, class: &str, edits: &'e [(usize, Value)]) -> (PositionalEdits<'e>, Vec<String>) {
    let Some(slot) = layout(schema, class).and_then(|names| names.iter().position(|name| *name == "PredefinedType")) else {
        return (Cow::Borrowed(edits), Vec::new());
    };
    if !edits.iter().any(|(index, _)| *index == slot) {
        return (Cow::Borrowed(edits), Vec::new());
    }
    let mut kept = Vec::with_capacity(edits.len());
    let mut refused = Vec::new();
    for (index, value) in edits {
        if *index != slot {
            kept.push((*index, value.clone()));
            continue;
        }
        let reason = match value {
            Value::Null => None,
            Value::String(text) => rejected_choice(schema, class, text),
            other => rejected_choice(schema, class, &other.to_string()),
        };
        if let Some(reason) = reason {
            refused.push(reason);
            continue;
        }
        let normalized = match slot_text(value).trim().to_uppercase() {
            symbol if symbol.is_empty() => Value::Null,
            symbol => Value::String(format!(".{symbol}.")),
        };
        kept.push((*index, normalized));
    }
    (Cow::Owned(kept), refused)
}

/// Filter named and positional edits against a record's retype target, reporting refused `PredefinedType` choices, its own too (#15380).
pub(crate) fn filter_after_retype<'e>(
    id: u32,
    schema: &str,
    edits: &RecordEdits<'e>,
    warnings: &mut Vec<String>,
) -> (NamedEdits<'e>, PositionalEdits<'e>) {
    let Some((class, choice)) = edits.retype else {
        return (Cow::Borrowed(edits.named), Cow::Borrowed(edits.positionals));
    };
    let class_refused = choice.as_deref().and_then(|value| rejected_class_choice(schema, class, value));
    let (named, name_refused) = named_after(schema, class, edits.named);
    let (positionals, slot_refused) = positionals_after(schema, class, edits.positionals);
    let refused = class_refused.into_iter().chain(name_refused).chain(slot_refused);
    warnings.extend(refused.map(|reason| format!("entity #{id}: attribute PredefinedType not written - {reason}")));
    (named, positionals)
}

/// A value from a slot as the text of a named edit (`slotText`): an enum
/// token without its dots, an unset one empty (#15380).
fn slot_text(value: &Value) -> String {
    let Value::String(text) = value else {
        return if value.is_null() { String::new() } else { value.to_string() };
    };
    let text = text.trim();
    if matches!(text, "$" | "*") { String::new() } else { enum_value(text).unwrap_or(text).to_string() }
}

/// Match setEntityType before normalization. Whitespace is an explicit clear,
/// so it must displace the previous slot before positional edits run (#15380).
pub(super) fn has_class_choice(value: &str) -> bool {
    !value.is_empty()
}

/// The class change `to`, or `choice` with it, takes the `PredefinedType` out of
/// the slot it has in the class before (`supersededSlot`, `nextClass`): a choice
/// replaces it, and a class that keeps the attribute elsewhere carries it by
/// name. That slot is another attribute in the new class (#15380).
pub(super) fn leave_slot(o: &mut Overlay, base: &BaseSets<'_, '_>, e: u32, to: &str, choice: Option<&str>) {
    if !o.positional.contains_key(&e) { return; }
    let Some((from, schema)) = base.attribute_class(o, e) else { return };
    let Some(slot) = attr_index(&from, "PredefinedType", schema) else { return };
    let chosen = choice.is_some_and(has_class_choice);
    let to = to.to_ascii_uppercase();
    if !chosen && (schema_names(&to, schema).is_empty() || attr_index(&to, "PredefinedType", schema) == Some(slot)) { return; }
    let Some(value) = o.remove_positional(e, slot) else { return };
    if !chosen { o.set_attribute(e, "PredefinedType", slot_text(&value)); }
}

/// `retypeArgTokens`: `(tokens, resolved)`.
pub(crate) fn retype_tokens(
    tokens: &[String],
    source_type: &str,
    new_type: &str,
    predefined: Option<&str>,
    schema: &str,
) -> (Vec<String>, bool) {
    let (Some(source), Some(target)) = (lookup(schema, source_type), lookup(schema, new_type)) else {
        return (tokens.to_vec(), false);
    };
    let mut by_name: Vec<(&str, &String)> = Vec::new();
    for (i, token) in tokens.iter().enumerate().take(source.attributes.len()) {
        let name = source.attributes[i];
        match by_name.iter_mut().find(|(n, _)| *n == name) {
            Some(entry) => entry.1 = token,
            None => by_name.push((name, token)),
        }
    }
    let get = |name: &str| by_name.iter().find(|(n, _)| *n == name).map(|(_, t)| (*t).clone());
    let mut out: Vec<String> = target.attributes.iter().map(|n| get(n).unwrap_or_else(|| "$".to_string())).collect();
    if let Some(slot) = target.attributes.iter().position(|n| *n == "PredefinedType") {
        match predefined.filter(|p| has_class_choice(p)) {
            Some(requested) => {
                let symbol = enum_value(requested).unwrap_or(requested).trim().to_uppercase();
                if matches!(symbol.as_str(), "" | "$" | "*") {
                    out[slot] = "$".to_string();
                } else if target.predefined.contains(&symbol.as_str()) {
                    out[slot] = format!(".{symbol}.");
                } else {
                    out[slot] = ".USERDEFINED.".to_string();
                    let label = target
                        .attributes
                        .iter()
                        .position(|n| *n == "ObjectType")
                        .or_else(|| target.attributes.iter().position(|n| *n == "ElementType"));
                    if let Some(label) = label {
                        out[label] = quoted(requested);
                    }
                }
            }
            None => {
                if let Some(carried) = enum_value(&out[slot]) {
                    if !target.predefined.contains(&carried) {
                        out[slot] = "$".to_string();
                    }
                }
            }
        }
    }
    (out, true)
}

/// `retypeStepLine`: the keyword swapped and, when both classes are known,
/// the argument list re-laid-out; every other byte of the record is kept.
pub(crate) fn retype_line(text: &str, source_type: &str, new_type: &str, predefined: Option<&str>, schema: &str) -> String {
    let Some(frame) = record_frame(text) else { return text.to_string() };
    let head = frame.head;
    let upper = new_type.to_uppercase();
    let Some(tokens) = split_args(frame.args(text)) else { return text.to_string() };
    let (tokens, resolved) = retype_tokens(&tokens, source_type, new_type, predefined, schema);
    let retyped = format!("{}{upper}{}", &text[..head.type_start], &text[head.type_end..]);
    if !resolved {
        return retyped;
    }
    // The keyword's length changed; the frame's offsets past it move with it.
    let shift = |at: usize| at + upper.len() - (head.type_end - head.type_start);
    format!("{}{}{}", &retyped[..=shift(head.open)], tokens.join(","), &retyped[shift(frame.close)..])
}

#[cfg(test)]
mod tests {
    use super::*;

    /// (#8142) A schema with no enum table of its own is not checked against
    /// another's: IFC4X1 and IFC4X2 declare members IFC4 lacks.
    #[test]
    fn predefined_type_members_reads_only_a_schemas_own_table_8142() {
        assert!(predefined_type_members("IFC4", "IfcWall").is_some_and(|m| m.contains(&"SOLIDWALL")));
        assert!(predefined_type_members("IFC4X3_ADD2", "IfcWall").is_some());
        assert_eq!(predefined_type_members("IFC4X1", "IfcWall"), None);
        assert_eq!(predefined_type_members("IFC4X2", "IfcWall"), None);
        assert_eq!(predefined_type_members("IFC5", "IfcWall"), None);
        assert_eq!(predefined_type_members("IFC9", "IfcWall"), None);
    }

    #[test]
    fn positionals_after_filters_per_entry_on_predefined_slot_15380() {
        let edits = vec![
            (2, serde_json::json!("Column")),
            (8, serde_json::json!("column")),
            (8, serde_json::json!(".ROOF.")),
        ];
        let (kept, refused) = positionals_after("IFC4", "IfcColumn", &edits);
        assert_eq!(kept.as_ref(), &[(2, serde_json::json!("Column")), (8, serde_json::json!(".COLUMN."))]);
        assert_eq!(refused, vec![r#"".ROOF." is not a PredefinedType of IfcColumn in IFC4"#.to_string()]);

        let reversed = vec![
            (8, serde_json::json!(".ROOF.")),
            (8, serde_json::json!(".COLUMN.")),
        ];
        let (kept_rev, refused_rev) = positionals_after("IFC4", "IfcColumn", &reversed);
        assert_eq!(kept_rev.as_ref(), &[(8, serde_json::json!(".COLUMN."))]);
        assert_eq!(refused_rev, vec![r#"".ROOF." is not a PredefinedType of IfcColumn in IFC4"#.to_string()]);
    }

    #[test]
    fn rejected_choices_format_canonical_express_class_name_15380() {
        assert_eq!(
            rejected_choice("IFC4", "IFCCOLUMN", ".ROOF."),
            Some(r#"".ROOF." is not a PredefinedType of IfcColumn in IFC4"#.to_string()),
        );
        assert_eq!(
            rejected_choice("IFC4", "ifcwallstandardcase", ".ROOF."),
            Some(r#"".ROOF." is not a PredefinedType of IfcWallStandardCase in IFC4"#.to_string()),
        );
        assert_eq!(
            rejected_class_choice("IFC2X3", "IFCCOLUMN", "COLUMN"),
            Some(r#""COLUMN" cannot be written — IfcColumn has no PredefinedType attribute in IFC2X3"#.to_string()),
        );
    }
}
