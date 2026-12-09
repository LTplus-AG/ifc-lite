// SPDX-License-Identifier: MPL-2.0
//! A repeated product's `ObjectPlacement` and `Representation`, and a type
//! product's `RepresentationMaps`, compared by the content of the records they
//! reach (#13040). The twin of `packages/export/src/merged-content-shape.ts`.
//!
//! [`content_key`](super::content_key::content_key_normalized) reads these slots as positions, so a later copy whose only
//! edit was a moved placement point or a deeper extrusion keyed equal and was
//! unified onto the earlier record: the edit was lost. Each slot is now a
//! digest of the record graph it names:
//!
//! - each record in the graph is normalised by [`record_key`] (the record's
//!   own key, with no size budget: a mesh's point list alone can pass it),
//!   then joined with what its references are, in order: the digest of a
//!   referenced record, or `$`;
//! - a reference to a rooted entity is a position, as in `content_key`. So is
//!   one to a representation context, which the merge reconciles on its own
//!   terms, and a placement's `PlacementRelTo` when a product of the model
//!   owns that parent (`$` still differs from a reference): the parent is
//!   compared with its product, and a container's (a moved storey) must not
//!   split its children. A parent no product owns is walked like any record;
//! - a digest depends only on the record, so it is memoised per model: a
//!   model's geometry is read at most once however many products share it.
//!   The walk is iterative, so a long chain needs no depth cap. A cycle, or a
//!   number [`record_key`] cannot verify, leaves the product unverified (also
//!   memoised), and an unverified product is kept apart, as in `content_key`.
//!
//! An unset slot (`$`) matches any digest, so a kept product without a shape
//! can still adopt the repeat's (#12265).

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;

use ifc_lite_core::guid::hash128;
use ifc_lite_core::parser::{parse_ref, skip_step_trivia, StepRecord};
use ifc_lite_core::step_encoding::step_string_literal_end;
use ifc_lite_core::{is_exporter_stratum_alias, slot, EntityDecoder, EntityScanner, IfcType};
use ifc_lite_geometry::placement::{chain, resolve_chain, Axis2Placement, LinkKind};
use nalgebra::{Matrix4, Vector3};

use super::content_key::record_key;

/// Digests by record id, for one model; `None` when the record's graph could
/// not be verified.
pub(super) type Digests = HashMap<u32, Option<u128>>;

/// The placement and representation digests; `None` for an unset slot.
pub(super) type Slots = [Option<u128>; 2];

const SLOTS: [usize; 2] = [slot::IfcProduct::OBJECT_PLACEMENT.index(), slot::IfcProduct::REPRESENTATION.index()];
/// What a reference the walk does not follow becomes (a hash is never this small in practice).
const POSITION: u128 = 0;
/// What a reference with no record becomes.
const MISSING: u128 = 1;

/// One model's records, as a digest reads them.
pub(super) struct Model<'a, 'm> {
    /// Resolves an id to its record.
    pub(super) line: &'a dyn Fn(u32) -> Option<&'m [u8]>,
    pub(super) normalize: &'a dyn Fn(&'m [u8]) -> Option<Cow<'m, [u8]>>,
    /// The placements a product owns ([`owned_placements`]).
    pub(super) owned: &'a HashSet<u32>,
    /// The model's digests so far.
    pub(super) memo: &'a mut Digests,
}

pub(super) fn is_product(keyword: &str) -> bool {
    let upper = if keyword.bytes().any(|b| b.is_ascii_lowercase()) { Cow::Owned(keyword.to_ascii_uppercase()) } else { Cow::Borrowed(keyword) };
    IfcType::from_str(&upper).is_subtype_of(IfcType::IfcProduct) || is_exporter_stratum_alias(&upper)
}

/// The placements some product of `content` names as its `ObjectPlacement`.
/// A repeated id is its last record, as in the model's index.
pub(super) fn owned_placements(content: &[u8]) -> HashSet<u32> {
    let mut scanner = EntityScanner::new(content);
    let mut by_product = HashMap::new();
    while let Some((id, keyword, start, end)) = scanner.next_entity() {
        match is_product(keyword).then(|| StepRecord::parse(&content[start..end]).and_then(|r| r.ref_at(SLOTS[0]))).flatten() {
            Some(placement) => by_product.insert(id, placement),
            None => by_product.remove(&id),
        };
    }
    by_product.into_values().collect()
}

/// `record`'s placement and representation digests (a type product's
/// representation maps in the second slot; both `None` for anything else), or
/// `None` when a graph could not be verified. `model` is the record's.
pub(super) fn shape_slots(record: &[u8], model: &mut Model) -> Option<Slots> {
    let mut slots: Slots = [None, None];
    let Some(parsed) = StepRecord::parse(record) else { return Some(slots) };
    let keyword = parsed.keyword().unwrap_or("");
    if is_product(keyword) {
        for (out, index) in slots.iter_mut().zip(SLOTS) {
            if let Some(id) = parsed.ref_at(index) {
                *out = Some(digest(id, model)?);
            }
        }
    } else if IfcType::from_str(keyword).is_subtype_of(IfcType::IfcTypeProduct) {
        let mut maps = Vec::new();
        if parsed.ref_list_at(slot::IfcTypeProduct::REPRESENTATION_MAPS.index(), &mut maps).is_some() {
            let mut parts = String::new();
            for id in maps {
                let _ = write!(parts, "{:x},", digest(id, model)?);
            }
            slots[1] = Some(hash128(&parts));
        }
    }
    Some(slots)
}

/// Whether every slot set on both sides has the same digest.
pub(super) fn slots_agree(a: &Slots, b: &Slots) -> bool {
    a.iter().zip(b).all(|(x, y)| x.is_none() || y.is_none() || x == y)
}

/// Fill unset placement / representation slots of `earlier` from an adopted
/// `later` product (#13132). Twin of `adoptShapeSlots` in `merged-content-shape.ts`.
pub(super) fn adopt_shape_slots(earlier: Slots, later: Slots, adopt_placement: bool) -> Slots {
    if earlier[1].is_some() || later[1].is_none() { return earlier; }
    [if adopt_placement && earlier[0].is_none() { later[0] } else { earlier[0] }, later[1]]
}

const WCS_TOLERANCE_M: f64 = 1e-6;
const AXIS_MIN_LEN: f64 = 1e-12;

enum PlacementSlot { Unset, Ref(u32), Invalid }

fn placement_slot(record: &[u8]) -> PlacementSlot {
    match StepRecord::parse(record).and_then(|parsed| parsed.attr(SLOTS[0])) {
        Some(b"$") => PlacementSlot::Unset,
        Some(raw) => parse_ref(raw).map_or(PlacementSlot::Invalid, PlacementSlot::Ref),
        None => PlacementSlot::Invalid,
    }
}

fn rep_is_adoptable<'a>(record: &[u8], line: &dyn Fn(u32) -> Option<&'a [u8]>) -> bool {
    let Some(rep_id) = StepRecord::parse(record).and_then(|parsed| parsed.ref_at(SLOTS[1])) else { return false };
    let Some(rep) = line(rep_id).and_then(StepRecord::parse) else { return false };
    let mut non_empty = false;
    rep.try_each_ref_at(slot::IfcProductRepresentation::REPRESENTATIONS.index(), |id| {
        non_empty = true;
        line(id).and_then(StepRecord::parse)
            .and_then(|r| r.ref_at(slot::IfcRepresentation::CONTEXT_OF_ITEMS.index())).is_some()
    }).is_some() && non_empty
}

fn valid_axis_frame(rel_id: u32, decoder: &mut EntityDecoder) -> bool {
    let Ok(rel) = decoder.decode_by_id(rel_id) else { return false };
    let Ok(frame) = Axis2Placement::read(&rel, decoder) else { return false };
    let axis_vec = |raw: Option<[f64; 3]>, fallback: Vector3<f64>| -> Option<Vector3<f64>> {
        match raw {
            Some(v) => {
                let vec = Vector3::from(v);
                let len = vec.norm();
                (len.is_finite() && len > AXIS_MIN_LEN).then(|| vec / len)
            }
            None => Some(fallback),
        }
    };
    let Some(z) = axis_vec(frame.axis, Vector3::new(0.0, 0.0, 1.0)) else { return false };
    let Some(r) = axis_vec(frame.ref_direction, Vector3::new(1.0, 0.0, 0.0)) else { return false };
    let proj_len = (r - r.dot(&z) * z).norm();
    proj_len.is_finite() && proj_len > AXIS_MIN_LEN
}

/// World transform of an `IfcLocalPlacement` chain in metres, or `None` when
/// any link is not `IfcLocalPlacement` or has a degenerate/unreadable frame
/// (matching TypeScript's `slotFrame`).
pub(super) fn local_placement_frame(id: u32, scale: f64, decoder: &mut EntityDecoder) -> Option<Matrix4<f64>> {
    let placement = decoder.decode_by_id(id).ok()?;
    let links = chain(&placement, decoder).ok()?;
    for link in &links {
        if link.kind != LinkKind::Local { return None; }
        let lp = decoder.decode_by_id(link.id).ok()?;
        let rel_id = lp.ref_at(slot::IfcLocalPlacement::RELATIVE_PLACEMENT)?;
        if !valid_axis_frame(rel_id, decoder) { return None; }
    }
    let mut matrix = resolve_chain(&placement, decoder).ok()?;
    for row in 0..3 { matrix[(row, 3)] *= scale; }
    Some(matrix)
}

fn same_world_frame(a: &Matrix4<f64>, b: &Matrix4<f64>) -> bool {
    // Compare normalized X, Z axes (cols 0, 2; Y follows) and scaled origin (col 3) in metres.
    [0, 2, 3].into_iter().all(|col| {
        (0..3).all(|row| a[(row, col)].is_finite() && b[(row, col)].is_finite() && (a[(row, col)] - b[(row, col)]).abs() <= WCS_TOLERANCE_M)
    })
}

/// Whether `earlier` can adopt `later`'s representation (and placement if
/// unset), matching TypeScript `SharedProductShapes.canAdopt` (#13132).
pub(super) fn can_adopt_shape<'a>(
    earlier_line: &[u8],
    later_line: &[u8],
    later_records: &dyn Fn(u32) -> Option<&'a [u8]>,
    earlier_frame: &mut dyn FnMut(u32) -> Option<Matrix4<f64>>,
    later_frame: &mut dyn FnMut(u32) -> Option<Matrix4<f64>>,
) -> bool {
    if !rep_is_adoptable(later_line, later_records) { return false; }
    match placement_slot(earlier_line) {
        PlacementSlot::Unset => true,
        PlacementSlot::Invalid => false,
        PlacementSlot::Ref(a_id) => {
            // Resolve `earlier` before `later` so same-Origin self-merges never double-borrow `RefCell`.
            let Some(a) = earlier_frame(a_id) else { return false };
            let b = match placement_slot(later_line) {
                PlacementSlot::Unset => Matrix4::identity(),
                PlacementSlot::Ref(b_id) => match later_frame(b_id) {
                    Some(frame) => frame,
                    None => return false,
                },
                PlacementSlot::Invalid => return false,
            };
            same_world_frame(&a, &b)
        }
    }
}

/// A record being digested: its own key, what it references in order (`None`
/// for `$`), how many of those are read, and what they read as.
struct Frame {
    id: u32,
    text: String,
    refs: Vec<Option<u32>>,
    next: usize,
    parts: String,
}

/// The digest of `id`'s record graph, walked depth-first with an explicit
/// stack; `None` as soon as any record in it is unverified.
fn digest(root: u32, model: &mut Model) -> Option<u128> {
    let mut stack: Vec<Frame> = Vec::new();
    let mut on_path: HashSet<u32> = HashSet::new();
    let mut last = enter(root, model, &mut stack, &mut on_path)?;
    while let Some(top) = stack.last_mut() {
        if let Some(part) = last.take() {
            let _ = write!(top.parts, "{part:x},");
            top.next += 1;
        }
        match top.refs.get(top.next).copied() {
            Some(None) => {
                top.parts.push_str("$,");
                top.next += 1;
            }
            Some(Some(id)) => match enter(id, model, &mut stack, &mut on_path) {
                Some(part) => last = part,
                None => {
                    // Every record on the path reaches the unverified one.
                    model.memo.extend(stack.iter().map(|frame| (frame.id, None)));
                    return None;
                }
            },
            None => {
                if let Some(frame) = stack.pop() {
                    on_path.remove(&frame.id);
                    let value = hash128(&format!("{}|{}", frame.text, frame.parts));
                    model.memo.insert(frame.id, Some(value));
                    last = Some(value);
                }
            }
        }
    }
    last
}

/// `None` when `id` is unverified (it, or a record it reaches, or a cycle);
/// `Some(Some(digest))` when settled without a walk (memoised, missing, a
/// position); `Some(None)` when its frame was pushed.
fn enter(id: u32, model: &mut Model, stack: &mut Vec<Frame>, on_path: &mut HashSet<u32>) -> Option<Option<u128>> {
    if let Some(&known) = model.memo.get(&id) {
        return known.map(Some);
    }
    if on_path.contains(&id) {
        return None; // a cycle
    }
    let Some(bytes) = (model.line)(id) else {
        return Some(Some(MISSING));
    };
    let keyword = StepRecord::parse(bytes).and_then(|r| r.keyword()).unwrap_or("");
    let ty = IfcType::from_str(keyword);
    if super::is_rooted_entity_type(keyword) || ty.is_subtype_of(IfcType::IfcRepresentationContext) {
        return Some(Some(POSITION));
    }
    let Some((normalized, text)) = (model.normalize)(bytes).and_then(|normalized| {
        let key = record_key(&normalized)?;
        Some((normalized, key))
    }) else {
        model.memo.insert(id, None);
        return None;
    };
    let refs = refs_of(&normalized);
    let mut frame = Frame { id, text, refs, next: 0, parts: String::new() };
    // `PlacementRelTo`, a placement's first attribute, when a product owns it.
    // An IFC2X3 or IFC4 grid placement's first is its location, which no product owns.
    if ty.is_subtype_of(IfcType::IfcObjectPlacement) && matches!(frame.refs.first(), Some(Some(p)) if model.owned.contains(p)) {
        frame.parts.push_str("#,");
        frame.next = 1;
    }
    on_path.insert(id);
    stack.push(frame);
    Some(None)
}

/// The references and unset values inside a record's attribute list, in
/// order: the positions [`record_key`] writes as placeholders.
fn refs_of(record: &[u8]) -> Vec<Option<u32>> {
    let (mut refs, mut depth, mut i) = (Vec::new(), 0usize, 0usize);
    while i < record.len() {
        let past = skip_step_trivia(record, i).unwrap_or(record.len());
        if past != i {
            i = past;
            continue;
        }
        match record[i] {
            b'\'' => {
                i = step_string_literal_end(record, i).unwrap_or(record.len());
                continue;
            }
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            b'$' if depth > 0 => refs.push(None),
            b'#' if depth > 0 => {
                let digits = record[i + 1..].iter().take_while(|b| b.is_ascii_digit()).count();
                if digits > 0 {
                    // An id past u32 names no record.
                    refs.push(Some(std::str::from_utf8(&record[i + 1..i + 1 + digits]).ok().and_then(|d| d.parse().ok()).unwrap_or(u32::MAX)));
                    i += digits;
                }
            }
            _ => {}
        }
        i += 1;
    }
    refs
}

#[cfg(test)]
#[path = "content_shape_tests.rs"]
mod content_shape_tests;
