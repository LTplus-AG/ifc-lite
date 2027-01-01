// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The cut cache's pre-pass: the groups of voided hosts whose cuts are equal,
//! at least [`MIN_GROUP`] hosts each.
//!
//! Two hosts are equal when everything the cut reads that a copy could change
//! is equal by value: the host's IFC type and its whole
//! `IfcProductDefinitionShape`, and for each opening its IFC type, its
//! `PredefinedType`, its whole shape and its `RelativePlacement`. The openings
//! are taken in the order the cut takes them (the void index's id order,
//! whatever order the voids relations were written in): a cut whose CSG budget
//! runs out partway depends on that order. A host takes no part when any
//! opening is placed other than by an `IfcLocalPlacement` whose
//! `PlacementRelTo` is the host's own `ObjectPlacement`: only then is the
//! opening's frame in the host's frame the `RelativePlacement` alone. A
//! structural member takes no part: its body also reads the member's own
//! attributes.
//!
//! Most models have no copies, so the pre-pass must cost close to nothing
//! there: it reads raw records, never decodes one, and narrows in three
//! steps. A coarse key ([`coarse_key`]: the host's type, its opening count and
//! where its first opening sits) buckets every host; hosts in a bucket of at
//! least [`MIN_GROUP`] get a finer key ([`host_roots`]: every opening's type
//! and `PredefinedType`) and are then compared structure against structure
//! ([`same_structure`]), which stops at the first difference.

use super::stats::{collecting_groups, COUNTERS, GROUPS};
use super::{Cell, CutCache, Slot};
use ifc_lite_core::{express_id::parse_express_id, slot, step_encoding::step_string_literal_end, EntityDecoder, IfcType};
use rustc_hash::{FxHashMap, FxHasher};
use std::hash::Hasher;
use std::sync::atomic::Ordering;
use std::sync::Arc;

/// `IfcLocalPlacement.PlacementRelTo` and `.RelativePlacement`.
const PLACEMENT_REL_TO: usize = 0;
const RELATIVE_PLACEMENT: usize = 1;
/// `PredefinedType` of `IfcOpeningElement` (IFC4) and `IfcVoidingFeature`.
const OPENING_PREDEFINED_TYPE: usize = 8;
/// The fewest identical hosts that share one cut. A pair is cut twice, as
/// without the cache: a shared pair saves at most one cut, while look-alike
/// pairs (mirrored walls that differ only deep in their clipping) are common
/// in ordinary building models, and telling them apart costs a structural
/// comparison on every load. On AC20-FZK-Haus that comparison was most of the
/// cache's cost on a model with nothing to share (the native instruction-count
/// ratchet).
const MIN_GROUP: usize = 3;
/// Record pairs one structural comparison walks before it gives up (and the
/// hosts are not grouped), as `map::pair_ids` bounds its walk.
const COMPARE_BUDGET: usize = 4096;
/// Groups of one bucket a host is compared against before it starts its own,
/// so a bucket of many distinct hosts costs linear, not quadratic, time.
const COMPARED_GROUPS: usize = 16;

/// A voided host and its openings, in cut order.
type Host<'v> = (u32, &'v [u32]);

/// A record's text from its type keyword on, in runs that each end at a
/// reference's `#`, paired with the id that follows it (`None` for the last
/// run, and for a `#` without a valid id). Runs are equal for structurally
/// equal records however the file is numbered. String literals are kept whole
/// in a run and hold no references.
struct Runs<'a> {
    rest: Option<&'a [u8]>,
}

fn runs(bytes: &[u8]) -> Runs<'_> {
    Runs { rest: Some(&bytes[bytes.iter().position(|&b| b == b'=').map_or(0, |i| i + 1)..]) }
}

impl<'a> Iterator for Runs<'a> {
    type Item = (&'a [u8], Option<u32>);

    fn next(&mut self) -> Option<Self::Item> {
        let rest = self.rest?;
        let mut from = 0;
        let at = loop {
            let Some(at) = rest[from..].iter().position(|&b| b == b'#' || b == b'\'').map(|i| from + i) else {
                self.rest = None;
                return Some((rest, None));
            };
            if rest[at] == b'#' {
                break at;
            }
            from = step_string_literal_end(rest, at).unwrap_or(rest.len());
        };
        let digits = rest[at + 1..].iter().take_while(|b| b.is_ascii_digit()).count();
        self.rest = Some(&rest[at + 1 + digits..]);
        let id = (digits > 0).then(|| parse_express_id(&rest[at + 1..at + 1 + digits])).flatten();
        Some((&rest[..=at], id))
    }
}

/// The first `N` top-level attributes of a STEP record (`#id=TYPE(a0,...)`),
/// empty where the record has fewer; string literals skipped over.
fn fields<const N: usize>(bytes: &[u8]) -> [&[u8]; N] {
    let mut out = [&bytes[..0]; N];
    let Some(open) = bytes.iter().position(|&b| b == b'(') else { return out };
    let (mut depth, mut field, mut start, mut i) = (0usize, 0usize, open + 1, open + 1);
    while i < bytes.len() && field < N {
        match bytes[i] {
            b'\'' => {
                i = step_string_literal_end(bytes, i).unwrap_or(bytes.len());
                continue;
            }
            b'(' => depth += 1,
            b')' if depth == 0 => {
                out[field] = &bytes[start..i];
                break;
            }
            b')' => depth -= 1,
            b',' if depth == 0 => {
                out[field] = &bytes[start..i];
                field += 1;
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    out
}

/// The entity a reference attribute (`#id`) names.
fn reference(field: &[u8]) -> Option<u32> {
    let digits = field.trim_ascii().strip_prefix(b"#")?;
    (!digits.is_empty() && digits.iter().all(u8::is_ascii_digit)).then(|| parse_express_id(digits)).flatten()
}

/// A record's type keyword (`IFCWALL` in `#1=IFCWALL(...)`).
fn keyword(bytes: &[u8]) -> &[u8] {
    let start = bytes.iter().position(|&b| b == b'=').map_or(0, |i| i + 1);
    let end = bytes.iter().position(|&b| b == b'(').unwrap_or(bytes.len()).max(start);
    bytes[start..end].trim_ascii()
}

/// Per-pass scratch for keying and comparing hosts.
#[derive(Default)]
pub(super) struct Scratch {
    stack: Vec<(u32, u32)>,
    pairs: FxHashMap<u32, u32>,
}

/// Hash a relative placement and its first reference, the point in a
/// well-formed axis placement. Following any other refs cannot affect this
/// two-record key. Preserve the same record text for malformed inputs.
fn hash_placement(decoder: &mut EntityDecoder, relative: u32, key: &mut FxHasher) {
    let Some(placement) = decoder.get_raw_bytes(relative) else { return };
    let mut first_ref = None;
    for (run, id) in runs(placement) {
        key.write(run);
        first_ref = first_ref.or(id);
    }
    let Some(point) = first_ref.and_then(|id| decoder.get_raw_bytes(id)) else { return };
    let mut point_runs = runs(point);
    // The normal point record has no references. Hash it as one run without
    // invoking the reference/string parser; other record kinds keep that parser.
    if let Some(record) = point_runs.rest.filter(|record| !record.contains(&b'#')) {
        key.write(record);
    } else {
        for (run, _) in &mut point_runs {
            key.write(run);
        }
    }
}

/// The coarse key of host `host_id` voided by `openings`: its type, its
/// opening count and the first two records of its first
/// opening's `RelativePlacement`. `None` for a malformed record (the finer
/// steps decide the rest).
pub(super) fn coarse_key(decoder: &mut EntityDecoder, host_id: u32, openings: &[u32])
    -> Option<u64> {
    let mut key = FxHasher::default();
    key.write(keyword(decoder.get_raw_bytes(host_id)?));
    key.write_usize(openings.len());
    let opening = decoder.get_raw_bytes(*openings.first()?)?;
    let placement = fields::<{ slot::IfcProduct::OBJECT_PLACEMENT.index() + 1 }>(opening)[slot::IfcProduct::OBJECT_PLACEMENT.index()];
    let placement = decoder.get_raw_bytes(reference(placement)?)?;
    let relative = reference(fields::<{ RELATIVE_PLACEMENT + 1 }>(placement)[RELATIVE_PLACEMENT])?;
    hash_placement(decoder, relative, &mut key);
    Some(key.finish())
}

const PRODUCT_FIELDS: usize = slot::IfcProduct::REPRESENTATION.index() + 1;
const OPENING_FIELDS: usize = OPENING_PREDEFINED_TYPE + 1;

/// What a host's cut reads, as entities to compare: the host's shape, then
/// each opening's shape and `RelativePlacement`; and a finer key over the
/// host's type and each opening's type and `PredefinedType`, which the
/// compared trees do not hold. `None` when the host cannot share its cut (see
/// the module doc).
pub(super) fn host_roots(decoder: &mut EntityDecoder, host_id: u32, openings: &[u32])
    -> Option<(u64, Vec<u32>)> {
    let host = decoder.get_raw_bytes(host_id)?;
    let host_type = keyword(host);
    // A structural member's body is meshed from its own attributes too (a
    // surface member's `Thickness`, a curve member's `Axis`), which no root
    // holds.
    if IfcType::from_str(std::str::from_utf8(host_type).ok()?).is_subtype_of(IfcType::IfcStructuralMember) {
        return None;
    }
    let host_fields = fields::<PRODUCT_FIELDS>(host);
    let host_placement = reference(host_fields[slot::IfcProduct::OBJECT_PLACEMENT.index()])?;
    let mut key = FxHasher::default();
    key.write(host_type);
    key.write_usize(openings.len());
    let mut roots = Vec::with_capacity(1 + 2 * openings.len());
    roots.push(reference(host_fields[slot::IfcProduct::REPRESENTATION.index()])?);
    for &id in openings {
        let opening = decoder.get_raw_bytes(id)?;
        let opening_fields = fields::<OPENING_FIELDS>(opening);
        let placement = decoder.get_raw_bytes(reference(opening_fields[slot::IfcProduct::OBJECT_PLACEMENT.index()])?)?;
        let placement_fields = fields::<{ RELATIVE_PLACEMENT + 1 }>(placement);
        if !keyword(placement).eq_ignore_ascii_case(b"IFCLOCALPLACEMENT")
            || reference(placement_fields[PLACEMENT_REL_TO])? != host_placement
        {
            return None;
        }
        let relative = reference(placement_fields[RELATIVE_PLACEMENT])?;
        key.write(keyword(opening));
        key.write(opening_fields[OPENING_PREDEFINED_TYPE]);
        roots.extend([reference(opening_fields[slot::IfcProduct::REPRESENTATION.index()])?, relative]);
    }
    Some((key.finish(), roots))
}

/// Whether the trees under `a` and `b`, root by root, are the same structure:
/// paired depth first, root by root in order and each record's last reference
/// first (a boolean's second operand, an extrusion's direction and position),
/// so two hosts that differ in one coordinate usually part ways after a few
/// records rather than after a whole level of every tree; each pair of records
/// equal but for reference numbers ([`runs`]), and no record of `a`'s trees paired with two of `b`'s (the
/// check is one-directional; records it lets share a partner have equal text).
/// Stops at the first difference, or `false` past [`COMPARE_BUDGET`] pairs.
pub(super) fn same_structure(decoder: &mut EntityDecoder, a: &[u32], b: &[u32], scratch: &mut Scratch) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let Scratch { stack, pairs, .. } = scratch;
    pairs.clear();
    stack.clear();
    stack.extend(a.iter().copied().zip(b.iter().copied()).rev());
    while let Some((x, y)) = stack.pop() {
        if let Some(&paired) = pairs.get(&x) {
            if paired != y {
                return false;
            }
            continue;
        }
        if pairs.len() >= COMPARE_BUDGET {
            return false;
        }
        pairs.insert(x, y);
        if x == y {
            continue;
        }
        let (Some(bx), Some(by)) = (decoder.get_raw_bytes(x), decoder.get_raw_bytes(y)) else { return false };
        let (mut rx, mut ry) = (runs(bx), runs(by));
        loop {
            match (rx.next(), ry.next()) {
                (None, None) => break,
                (Some((run_x, id_x)), Some((run_y, id_y))) if run_x == run_y => match (id_x, id_y) {
                    (Some(x), Some(y)) => stack.push((x, y)),
                    (None, None) => {}
                    _ => return false,
                },
                _ => return false,
            }
        }
    }
    true
}

impl CutCache {
    /// Group the hosts of `void_index` whose cuts are equal. `decoder` makes a
    /// decoder over the pass's source; `excluded` names hosts that must keep
    /// the uncached path (a material-layer host, whose sub-mesh ids are
    /// material ids chosen per element). `None` when the cache is off
    /// ([`super::cut_cache_enabled`]) or no [`MIN_GROUP`] hosts are equal.
    pub fn build<'a, D, X>(void_index: &FxHashMap<u32, Vec<u32>>, decoder: D, excluded: X) -> Option<Arc<Self>>
    where
        D: Fn() -> EntityDecoder<'a>,
        X: Fn(u32) -> bool,
    {
        if void_index.len() < MIN_GROUP || !super::cut_cache_enabled() {
            return None;
        }
        let mut hosts: Vec<Host> = void_index
            .iter()
            .filter(|(&id, openings)| !openings.is_empty() && !excluded(id))
            .map(|(&id, openings)| (id, openings.as_slice()))
            .collect();
        if hosts.len() < MIN_GROUP {
            return None;
        }
        crate::stable_sort_by(&mut hosts, |a, b| a.0.cmp(&b.0));
        let mut decoder = decoder();
        let mut scratch = Scratch::default();
        let mut coarse: FxHashMap<u64, Vec<Host>> = FxHashMap::default();
        let mut unkeyed = 0u64;
        for &(id, openings) in &hosts {
            match coarse_key(&mut decoder, id, openings) {
                Some(key) => coarse.entry(key).or_default().push((id, openings)),
                None => unkeyed += 1,
            }
        }
        let mut buckets: FxHashMap<u64, Vec<(u32, Vec<u32>)>> = FxHashMap::default();
        for &(id, openings) in coarse.values().filter(|bucket| bucket.len() >= MIN_GROUP).flatten() {
            match host_roots(&mut decoder, id, openings) {
                Some((key, roots)) => buckets.entry(key).or_default().push((id, roots)),
                None => unkeyed += 1,
            }
        }
        COUNTERS.unkeyed_hosts.fetch_add(unkeyed, Ordering::Relaxed);
        let mut groups: Vec<Vec<u32>> = Vec::new();
        for mut members in buckets.into_values().filter(|members| members.len() >= MIN_GROUP) {
            // Id order, so which hosts group does not depend on map order.
            crate::stable_sort_by(&mut members, |a, b| a.0.cmp(&b.0));
            // Each member joins the first of the first `COMPARED_GROUPS` groups
            // whose first member it equals, or starts its own.
            let mut split: Vec<(&[u32], Vec<u32>)> = Vec::new();
            for (id, roots) in &members {
                let mut candidates = split.iter_mut().take(COMPARED_GROUPS);
                match candidates.find(|(first, _)| same_structure(&mut decoder, first, roots, &mut scratch)) {
                    Some((_, ids)) => ids.push(*id),
                    None => split.push((roots, vec![*id])),
                }
            }
            groups.extend(split.into_iter().map(|(_, ids)| ids).filter(|ids| ids.len() >= MIN_GROUP));
        }
        Some(Arc::new(Self::from_groups(groups))).filter(|cache| !cache.slots.is_empty())
    }

    /// The cache over `groups` (from `build`, three or more hosts each; tests
    /// may pass pairs): the lowest id of a
    /// group is its representative.
    pub(super) fn from_groups(mut groups: Vec<Vec<u32>>) -> Self {
        groups.iter_mut().for_each(|ids| ids.sort_unstable());
        crate::stable_sort_by(&mut groups, |a, b| a[0].cmp(&b[0]));
        let mut cache = Self { slots: Vec::with_capacity(groups.len()), host_slot: FxHashMap::default() };
        if collecting_groups() {
            GROUPS.lock().unwrap_or_else(|e| e.into_inner()).extend(groups.iter().cloned());
        }
        for ids in groups {
            let index = cache.slots.len() as u32;
            cache.host_slot.extend(ids.iter().map(|&id| (id, index)));
            cache.slots.push(Slot { rep: ids[0], styled: Cell::new(), parts: Cell::new() });
        }
        COUNTERS.groups.fetch_add(cache.slots.len() as u64, Ordering::Relaxed);
        COUNTERS.grouped_hosts.fetch_add(cache.host_slot.len() as u64, Ordering::Relaxed);
        cache
    }
}
