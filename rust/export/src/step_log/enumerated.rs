// SPDX-License-Identifier: MPL-2.0
//! An edited `IfcPropertyEnumeratedValue` written as members of its source
//! enumeration (#12552): the tokens it keeps, or `None` for a single value.
//! Twin of `enumeratedValueTokens` and `uniqueSplit` in
//! `step-property-set-generators.ts`.

use std::collections::{HashMap, HashSet};

use super::base::{pvt, Prop};
use super::cow::SourceEnumeration;
use super::pass::Pass;
use super::units::{find_length_unit_reference, normalize_map_unit_name};

/// `AMBIGUOUS_ENUM_MEMBER`: the token of a string that two members of an enumeration spell with different
/// wrappers. No real token is empty. `unique_split` still counts it as a member, so a value built from it
/// stays ambiguous, but a value written with it is a single value: nothing says which member it names.
pub(crate) const AMBIGUOUS_ENUM_MEMBER: &str = "";

/// `enumeratedValueTokens`: the reference and tokens an edited enumerated
/// value is written with, or `None` when it must be a single value. The value
/// is one member of the enumeration, or the display form of several
/// (`"A, B"`) with every part one. A member may itself contain the separator,
/// so the value is split at its separators in every way that names only
/// members: it is written as members when exactly one way does, and as a
/// single value when none does or several do.
pub(crate) fn enumerated_tokens(pass: &Pass<'_, '_>, source: Option<&SourceEnumeration>, prop: &Prop) -> Option<(u32, Vec<String>)> {
    let source = source?;
    let value = prop.value.as_str()?;
    if !pass.will_be_emitted(source.reference) || pass.skip.contains(&source.reference) {
        return None;
    }
    if let Some(unit) = prop.unit.as_deref().filter(|u| !u.is_empty()) {
        let preferred = normalize_map_unit_name(unit);
        let requested = find_length_unit_reference(&preferred, pass.src, &|id| pass.is_deleted(id))?;
        if source.unit_ref != Some(requested) || !pass.will_be_emitted(requested) || pass.skip.contains(&requested) {
            return None;
        }
    }
    let named = match prop.ty {
        pvt::STRING | pvt::ENUM => None,
        pvt::LABEL => Some("IFCLABEL("),
        pvt::IDENTIFIER => Some("IFCIDENTIFIER("),
        pvt::TEXT => Some("IFCTEXT("),
        _ => return None,
    };
    let declared = source.declared_data_type.as_ref().map_or(prop.data_type.as_deref(), Option::as_deref)
        .and_then(|s| Some(s.trim()).filter(|s| !s.is_empty()))
        .map(|s| format!("{}(", s.to_ascii_uppercase()));
    let tokens = unique_split(&source.tokens, &value.split(", ").collect::<Vec<_>>())?;
    if tokens.iter().any(|t| t == AMBIGUOUS_ENUM_MEMBER || named.is_some_and(|p| !t.starts_with(p)) || declared.as_deref().is_some_and(|p| !t.starts_with(p))) {
        return None;
    }
    Some((source.reference, tokens))
}

/// The longest value `unique_split` reads, in UTF-16 units: a longer one is written as a single value rather than scanned. An `IfcLabel` or `IfcIdentifier` holds at most 255. Twin of `MAX_SPLIT_VALUE_LENGTH`.
const MAX_SPLIT_VALUE_LENGTH: usize = 4096;

/// `uniqueSplit`: the tokens of `segments` joined back into members in the one way that names only members, else `None`.
fn unique_split(members: &HashMap<String, String>, segments: &[&str]) -> Option<Vec<String>> {
    let n = segments.len();
    // UTF-16 units, as the TypeScript twin counts them; the separators sit between segments only.
    let length = segments
        .iter()
        .map(|s| s.encode_utf16().count())
        .sum::<usize>()
        + 2 * n.saturating_sub(1);
    if length > MAX_SPLIT_VALUE_LENGTH {
        return None;
    }
    // Prefix sums of the segments' byte lengths: `prefix[to] - prefix[from] - 2` is the length of `segments[from..to]` joined by ", ".
    let mut prefix = vec![0usize];
    for s in segments {
        prefix.push(prefix[prefix.len() - 1] + s.len() + 2);
    }
    // A member spans as many segments as it has separators plus one, and is as long as it is: only spans of a member's width AND length are joined, so a long value of short segments costs no more than its few candidates.
    let mut widths: Vec<usize> = members.keys().map(|key| key.split(", ").count()).collect();
    widths.sort_unstable();
    widths.dedup();
    let lengths: HashSet<usize> = members.keys().map(String::len).collect();
    let member = |from: usize, to: usize| {
        if lengths.contains(&(prefix[to] - prefix[from] - 2)) {
            members.get(&segments[from..to].join(", "))
        } else {
            None
        }
    };
    // Splits are counted from the right, to two: more than one is already ambiguous.
    let mut ways = vec![0usize; n + 1];
    ways[n] = 1;
    for i in (0..n).rev() {
        for &width in widths.iter().take_while(|&&w| i + w <= n) {
            if member(i, i + width).is_some() {
                ways[i] = (ways[i] + ways[i + width]).min(2);
            }
        }
    }
    if ways[0] != 1 {
        return None;
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i < n {
        let width = *widths
            .iter()
            .take_while(|&&w| i + w <= n)
            .find(|&&w| member(i, i + w).is_some() && ways[i + w] > 0)?;
        out.push(member(i, i + width)?.clone());
        i += width;
    }
    Some(out)
}
