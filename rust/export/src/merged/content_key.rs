// SPDX-License-Identifier: MPL-2.0
//! A STEP record's content as a key, so the merge can tell whether a later
//! record that repeats an earlier model's GlobalId is the same record (#12648).
//! The twin of `packages/export/src/merged-content-key.ts`; both normalise the
//! same way:
//!
//! - outside string literals, comments and whitespace are dropped and ASCII
//!   letters upper-cased (the type name, enumerations, typed-value names);
//! - string literals are compared by their decoded text (core's
//!   [`decode_step_literal`]), so `\X2\00FC\X0\`, `\X\FC` and a raw `ü`
//!   match; the text itself is kept exactly, case included;
//! - every reference `#n` and every unset `$` become one placeholder, so
//!   references count as positions only. A `$` against a `#n` placement or
//!   representation still matches, which the TypeScript shape adoption of
//!   #12265 depends on;
//! - numbers are read by core's one STEP literal reader ([`read_step_number`])
//!   and compared by value, so `1.`, `1.0` and `1.E0` match, as do `.5` and
//!   `0.5`;
//! - one exception to positions only: in a property set definition
//!   ([`keyed_kind`]), a reference inside a list (`HasProperties`,
//!   `Quantities`, `ReinforcementSectionDefinitions`) is replaced by its
//!   member's own key. A set's own record does not change when a property value
//!   is edited; its members do. `SET` attributes (`IfcPropertySet.HasProperties`,
//!   `IfcElementQuantity.Quantities`, `IfcComplexProperty.HasProperties`,
//!   `IfcPhysicalComplexQuantity.HasQuantities`, `IfcTypeObject.HasPropertySets`)
//!   are sorted; `LIST` attributes (`IfcReinforcementDefinitionProperties`,
//!   `IfcSoundProperties`) preserve declared order. A compound member
//!   (`IfcComplexProperty`, `IfcPhysicalComplexQuantity`) recurses into its own
//!   member list (sorted, folded to a fixed-size digest and memoized with its
//!   subtree height per acyclic node so shared DAGs stay linear and depth
//!   checks stay member-order-independent, bounded by [`MAX_COMPOUND_DEPTH`]
//!   and [`MAX_COMPOUND_VISITS`]; exceeding either budget or encountering an
//!   unrepresentable REAL returns `None` so unverified records stay separate
//!   rather than unifying);
//! - the top-level `GlobalId` (attribute 0 of any `IfcRoot` subtype) is left
//!   out of the key because GlobalId lookup already matched the candidate and a
//!   re-stamped copy's source bytes still carry its original GlobalId;
//! - a type object's own property sets (`HasPropertySets`) are part of its
//!   content: each is replaced by the set's key, members (and any nested
//!   compound properties/quantities) included, and sorted. An edited type
//!   property set so keeps its type apart too, and the re-stamped type points
//!   at it rather than leaving it orphaned. The set's own GlobalId is left
//!   out, as some exporters mint a new one on every export; anything in that
//!   list but a property set definition is a position, so a type naming itself
//!   there cannot recurse.
//!
//! Known limitation: beyond those levels, references are positions only, so
//! an edit inside any other referenced record (a placement's point, a
//! representation's items) does not change the referencing record's key.
//!
//! The key is read from SOURCE bytes on both sides. The earlier record's
//! written text has been remapped, rescaled or converted, so it is never
//! compared.

use std::collections::HashMap;
use std::fmt::Write as _;

use ifc_lite_core::guid::deterministic;
use ifc_lite_core::parser::{read_step_number, skip_step_trivia, StepNumber, StepRecord};
use ifc_lite_core::step_encoding::{decode_step_literal, step_string_literal_end};
use ifc_lite_core::IfcType;

/// What a reference and an unset value both become.
const PLACEHOLDER: &str = "#";
/// What a member reference with no record becomes.
const MISSING_MEMBER: &str = "#?";
/// Maximum nesting depth for recursive compound properties/quantities.
const MAX_COMPOUND_DEPTH: usize = 32;
/// Maximum total compound member expansions per record key before keeping unverified records separate.
const MAX_COMPOUND_VISITS: usize = 512;

#[derive(Default)]
struct CompoundWalk {
    ancestors: Vec<u32>,
    memo: HashMap<u32, (String, usize)>,
    visits: usize,
    unverified: bool,
}

/// Resolves a local id to its record's source bytes, in the same model.
pub(super) type Members<'m> = &'m dyn Fn(u32) -> Option<&'m [u8]>;

/// Which references a record keys by content: none, unordered SET members of
/// `IfcPropertySet`/`IfcQuantitySet`, ordered LIST members of other property
/// set definitions (`IfcReinforcementDefinitionProperties`, `IfcSoundProperties`),
/// a nested compound property/quantity's SET members, or a type object's
/// `HasPropertySets`.
#[derive(Clone, Copy, PartialEq)]
enum Keyed {
    None,
    Members,
    OrderedMembers,
    Compound,
    TypeSets,
}

/// `HasPropertySets`, IfcTypeObject's sixth attribute in every schema.
pub(in crate::merged) const HAS_PROPERTY_SETS: usize = 5;

/// TypeScript: `keyedKind`. Not cached, unlike the twin: `IfcType::from_str`
/// is a perfect-hash lookup and `is_subtype_of` an allocation-free walk of
/// the enum's parents.
fn keyed_kind(keyword: &str) -> Keyed {
    let ty = IfcType::from_str(keyword);
    if ty.is_subtype_of(IfcType::IfcPropertySet) || ty.is_subtype_of(IfcType::IfcQuantitySet) {
        Keyed::Members
    } else if ty.is_subtype_of(IfcType::IfcPropertySetDefinition) {
        Keyed::OrderedMembers
    } else if ty.is_subtype_of(IfcType::IfcComplexProperty) || ty.is_subtype_of(IfcType::IfcPhysicalComplexQuantity) {
        Keyed::Compound
    } else if ty.is_subtype_of(IfcType::IfcTypeObject) {
        Keyed::TypeSets
    } else {
        Keyed::None
    }
}

/// Whether a reference at `depth` in attribute `attribute` is keyed by content.
fn keys(keyed: Keyed, depth: i32, attribute: usize) -> bool {
    depth >= 2 && (matches!(keyed, Keyed::Members | Keyed::OrderedMembers | Keyed::Compound)
        || (keyed == Keyed::TypeSets && attribute == HAS_PROPERTY_SETS))
}

/// The content key of one STEP record (`#n=TYPE(...);`), normalised as the
/// module doc says, or `None` if a compound member graph exceeded the depth or
/// expansion budget (or held an unrepresentable REAL) and could not be verified.
/// `members` resolves the members a property set definition or a type keys, in
/// the same model.
pub(super) fn content_key(record: &[u8], members: Members<'_>) -> Option<String> {
    let parsed = StepRecord::parse(record);
    let keyword = parsed.as_ref().and_then(|r| r.keyword());
    let keyed = keyword.map_or(Keyed::None, keyed_kind);
    let without_global_id = keyword.is_some_and(|kw| super::is_rooted_entity_type(&kw.to_ascii_uppercase()));
    let mut walk = CompoundWalk::default();
    if keyed == Keyed::Compound {
        if let Some(id) = parsed.and_then(|r| r.id()) {
            walk.ancestors.push(id);
        }
    }
    let (key, _, _) = normalise_with(record, members, keyed, without_global_id, &mut walk);
    (!walk.unverified).then_some(key)
}

/// A property-set or compound member's key: recurses into compound
/// properties/quantities with height-checked memoized digests.
fn member_key(id: u32, record: &[u8], members: Members<'_>, walk: &mut CompoundWalk) -> (Option<String>, bool, usize) {
    let kind = StepRecord::parse(record).and_then(|r| r.keyword()).map_or(Keyed::None, keyed_kind);
    if kind != Keyed::Compound {
        return (Some(normalise_with(record, members, Keyed::None, false, walk).0), false, 0);
    }
    if walk.ancestors.contains(&id) {
        return (None, true, 0);
    }
    if let Some((cached, height)) = walk.memo.get(&id) {
        if walk.ancestors.len() + *height > MAX_COMPOUND_DEPTH {
            walk.unverified = true;
            return (None, false, 0);
        }
        return (Some(cached.clone()), false, *height);
    }
    if walk.ancestors.len() >= MAX_COMPOUND_DEPTH || walk.visits >= MAX_COMPOUND_VISITS {
        walk.unverified = true;
        return (None, false, 0);
    }
    walk.visits += 1;
    walk.ancestors.push(id);
    let (raw, child_cyclic, max_child_height) = normalise_with(record, members, Keyed::Compound, false, walk);
    walk.ancestors.pop();
    if walk.unverified {
        return (None, child_cyclic, 0);
    }
    let height = 1 + max_child_height;
    let digest = format!("~{}", deterministic(&raw));
    if !child_cyclic {
        walk.memo.insert(id, (digest.clone(), height));
    }
    (Some(digest), child_cyclic, height)
}

/// A type's property set as its key, GlobalId left out, members included;
/// `None` for anything else.
fn type_set_key(record: &[u8], members: Members<'_>, walk: &mut CompoundWalk) -> Option<String> {
    let keyed = StepRecord::parse(record).and_then(|r| r.keyword()).map_or(Keyed::None, keyed_kind);
    matches!(keyed, Keyed::Members | Keyed::OrderedMembers)
        .then(|| normalise_with(record, members, keyed, true, walk).0)
}

fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn normalise_with(record: &[u8], members: Members<'_>, keyed: Keyed, without_global_id: bool, walk: &mut CompoundWalk) -> (String, bool, usize) {
    // Lossy, as the TypeScript twin decodes the source as UTF-8.
    let text = String::from_utf8_lossy(record);
    let bytes = text.as_bytes();
    let (mut out, mut depth, mut i, mut cyclic, mut max_child_height) = (String::with_capacity(bytes.len()), 0i32, 0usize, false, 0usize);
    // A keyed SET member list, sorted when it closes.
    let (mut set, mut set_start, mut attribute): (Option<Vec<String>>, usize, usize) = (None, 0, 0);
    while i < bytes.len() && !walk.unverified {
        let byte = bytes[i];
        let past = skip_step_trivia(bytes, i).unwrap_or(bytes.len()); // an unclosed comment runs to the end
        if past != i {
            i = past;
        } else if byte == b'\'' {
            let stop = step_string_literal_end(bytes, i).unwrap_or(bytes.len());
            match decode_step_literal(&bytes[i..stop]) {
                _ if without_global_id && depth == 1 && attribute == 0 => out.push_str(PLACEHOLDER),
                Some(decoded) => {
                    let _ = write!(out, "'{}'", decoded.replace('\'', "''"));
                }
                None => out.push_str(&text[i..stop]), // unclosed: runs to the end
            }
            i = stop;
        } else if byte == b'$' {
            out.push_str(PLACEHOLDER);
            i += 1;
        } else if byte == b'#' && bytes.get(i + 1).is_some_and(u8::is_ascii_digit) {
            let start = i + 1;
            i = start + bytes[start..].iter().take_while(|b| b.is_ascii_digit()).count();
            if !keys(keyed, depth, attribute) {
                out.push_str(PLACEHOLDER);
            } else if let Some((id, member)) = text[start..i].parse::<u32>().ok().and_then(|id| members(id).map(|m| (id, m))) {
                // A set's member recurses into compound properties/quantities (memoized and bounded);
                // a type's set keys its own members, anything else a type names there is a position.
                let key = if keyed == Keyed::TypeSets {
                    type_set_key(member, members, walk)
                } else {
                    let (resolved, child_cyclic, height) = member_key(id, member, members, walk);
                    cyclic |= child_cyclic;
                    max_child_height = max_child_height.max(height);
                    resolved
                };
                match key {
                    Some(key) => {
                        let _ = write!(out, "#{{{key}}}");
                    }
                    None => out.push_str(PLACEHOLDER),
                }
            } else {
                out.push_str(MISSING_MEMBER);
            }
        } else if let Some((number, len)) = (i == 0 || !is_word(bytes[i - 1])).then(|| read_step_number(&bytes[i..])).flatten() {
            match number {
                StepNumber::Integer(n) => { let _ = write!(out, "{n}"); }
                StepNumber::Real(0.0) => out.push('0'),
                StepNumber::Real(r) if !r.is_finite() => { walk.unverified = true; }
                // A shortest float spelling can differ from the exact integer it represents.
                StepNumber::Real(r) if r.abs() >= (1_u64 << 53) as f64 => { let _ = write!(out, "{r:.0}"); }
                StepNumber::Real(r) => { let _ = write!(out, "{r}"); }
                StepNumber::Unrepresentable(_) => { walk.unverified = true; }
            }
            i += len;
        } else if let Some(items) = set.as_mut().filter(|_| depth == 2 && matches!(byte, b',' | b')')) {
            // A SET member ends.
            items.push(out.split_off(set_start));
            if byte == b')' {
                items.sort_unstable();
                out.push_str(&items.join(","));
                out.push(')');
                set = None;
                depth -= 1;
            }
            i += 1;
        } else {
            match byte {
                b'(' => {
                    depth += 1;
                    if depth == 2 && keys(keyed, depth, attribute) && keyed != Keyed::OrderedMembers {
                        set = Some(Vec::new());
                        set_start = out.len() + 1;
                    }
                }
                b')' => depth -= 1,
                b',' if depth == 1 => attribute += 1,
                _ => {}
            }
            let ch = text[i..].chars().next().unwrap_or('\u{fffd}');
            out.push(ch.to_ascii_uppercase());
            i += ch.len_utf8();
        }
    }
    (out, cyclic, max_child_height)
}

#[cfg(test)]
#[path = "content_key_tests.rs"]
mod content_key_tests;
