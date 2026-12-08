// SPDX-License-Identifier: MPL-2.0
//! The records a converted tessellated set leaves behind (#12565): its point
//! list, its polygonal face records, the colour and texture maps that map it
//! and what only those maps name (colour and texture vertex lists, texture
//! coordinate records). Twin of `schema-converter-tessellation-omit.ts`. Each is
//! omitted only when no record outside the conversion still names it, whatever
//! else the file says about it.

use ifc_lite_core::slot::{IfcTextureCoordinateIndices, IfcTextureCoordinateIndicesWithVoids};
use std::collections::{HashMap, HashSet};

use crate::schema_structural_axes::list_items;
use crate::schema_structural_links::{slot_ref, slot_unset};
use crate::schema_tessellation_read::Span;

pub(crate) const COLOUR_MAP: &str = "IFCINDEXEDCOLOURMAP";
pub(crate) const TEXTURE_MAP: &str = "IFCINDEXEDTRIANGLETEXTUREMAP";
pub(crate) const POLYGONAL_TEXTURE_MAP: &str = "IFCINDEXEDPOLYGONALTEXTUREMAP";
pub(crate) const TEXTURE_INDICES: &str = "IFCTEXTURECOORDINATEINDICES";
pub(crate) const TEXTURE_INDICES_WITH_VOIDS: &str = "IFCTEXTURECOORDINATEINDICESWITHVOIDS";

/// Per map type: the slot naming the set it maps, the slots naming records only the map uses, and its warning label.
pub(crate) const MAPS: [(&str, usize, &[usize], &str); 3] = [
    (COLOUR_MAP, 0, &[2], "IfcIndexedColourMap"),
    (TEXTURE_MAP, 1, &[2], "IfcIndexedTriangleTextureMap"),
    (
        POLYGONAL_TEXTURE_MAP,
        1,
        &[2, 3],
        "IfcIndexedPolygonalTextureMap",
    ),
];

/// A converted set, as far as the records it leaves behind are concerned.
pub(crate) struct Converted<'a> {
    pub(crate) id: u32,
    pub(crate) points: u32,
    /// The polygonal face records it names; empty for a triangulated set.
    pub(crate) faces: &'a [u32],
}

#[derive(Default)]
pub(crate) struct Omitted {
    pub(crate) ids: HashSet<u32>,
    /// Dropped maps, in the order of [`MAPS`].
    pub(crate) maps: [usize; 3],
    /// Omitted point lists that carried a `TagList`.
    pub(crate) tagged: usize,
}

/// The entities a slot names, whether it holds one reference or a list of them.
fn named(token: &str) -> Vec<u32> {
    match slot_ref(token) {
        Some(one) => vec![one],
        None => list_items(token)
            .map(|items| items.iter().filter_map(|i| slot_ref(i)).collect())
            .unwrap_or_default(),
    }
}

fn slots_of(content: &[u8], span: &Span) -> Option<Vec<String>> {
    crate::step_log::read_slots(&String::from_utf8_lossy(&content[span.start..span.end]))
        .map(|(_, slots)| slots)
}

/// Reference counts over every kept record, for the records in `wanted`.
fn count_uses(
    content: &[u8],
    kept: &dyn Fn(u32, usize) -> bool,
    wanted: &dyn Fn(u32) -> bool,
) -> HashMap<u32, usize> {
    let mut uses: HashMap<u32, usize> = HashMap::new();
    let mut scanner = ifc_lite_core::EntityScanner::new(content);
    let mut refs = Vec::new();
    while let Some((id, _, start, end)) = scanner.next_entity() {
        if !kept(id, start) {
            continue;
        }
        refs.clear();
        // Every `#n` outside strings and comments but the record's own id, even past a comment before its `(`.
        crate::step_text::refs_in_line(&content[start..end], &mut refs);
        refs.retain(|&r| r != id);
        refs.sort_unstable();
        refs.dedup();
        for r in refs.iter().filter(|r| wanted(**r)) {
            *uses.entry(*r).or_insert(0) += 1;
        }
    }
    uses
}

/// The records only the `converted` sets and the maps over them name.
pub(crate) fn omit_resources(
    content: &[u8],
    kinds: &HashMap<u32, String>,
    spans: &HashMap<u32, Span>,
    converted: &[Converted],
    kept: &dyn Fn(u32, usize) -> bool,
    extra_list_claims: &HashMap<u32, usize>,
) -> Omitted {
    let done: HashSet<u32> = converted.iter().map(|c| c.id).collect();
    let mut out = Omitted::default();
    let mut claims: HashMap<u32, usize> = HashMap::new();
    let mut faces: HashMap<u32, usize> = HashMap::new();
    for c in converted {
        *claims.entry(c.points).or_insert(0) += 1;
        for f in c.faces.iter().collect::<HashSet<_>>() {
            *faces.entry(*f).or_insert(0) += 1;
        }
    }
    for (&list, &n) in extra_list_claims {
        if let Some(count) = claims.get_mut(&list) {
            *count += n;
        }
    }
    // The maps over a converted set, with the records each one alone may name.
    let mut maps: Vec<(u32, usize, HashSet<u32>)> = Vec::new();
    for (&id, ty) in kinds {
        let Some(at) = MAPS.iter().position(|m| m.0 == ty) else {
            continue;
        };
        let (_, mapped, only, _) = MAPS[at];
        let Some(slots) = slots_of(content, &spans[&id]) else {
            continue;
        };
        if slots
            .get(mapped)
            .and_then(|s| slot_ref(s))
            .is_some_and(|t| done.contains(&t))
        {
            let refs = only
                .iter()
                .filter_map(|&n| slots.get(n))
                .flat_map(|s| named(s))
                .collect();
            maps.push((id, at, refs));
        }
    }
    // Everything the scan counts, in one set so each reference is looked up once.
    let wanted: HashSet<u32> = maps
        .iter()
        .flat_map(|(id, _, refs)| refs.iter().copied().chain([*id]))
        .chain(claims.keys().copied())
        .chain(faces.keys().copied())
        .collect();
    let uses = count_uses(content, kept, &|r| wanted.contains(&r));
    // A map another record names stays, and the export refuses it, rather than leave that name dangling.
    for (id, at, refs) in maps.into_iter().filter(|(id, _, _)| !uses.contains_key(id)) {
        out.ids.insert(id);
        out.maps[at] += 1;
        for r in refs {
            *claims.entry(r).or_insert(0) += 1;
        }
    }
    for (&id, n) in &claims {
        if uses.get(&id) == Some(n) {
            out.ids.insert(id);
        }
    }
    // A texture coordinate record names a face of its own, and holds it only while it stays.
    for &id in claims.keys() {
        if !out.ids.contains(&id) {
            continue;
        }
        let slot = match kinds.get(&id).map(String::as_str) {
            Some(TEXTURE_INDICES) => IfcTextureCoordinateIndices::TEX_COORDS_OF,
            Some(TEXTURE_INDICES_WITH_VOIDS) => IfcTextureCoordinateIndicesWithVoids::TEX_COORDS_OF,
            _ => continue,
        };
        let face = slots_of(content, &spans[&id])
            .and_then(|slots| slots.get(slot.index()).and_then(|value| slot_ref(value)));
        if let Some(count) = face.and_then(|f| faces.get_mut(&f)) {
            *count += 1;
        }
    }
    for (&id, n) in &faces {
        if uses.get(&id) == Some(n) {
            out.ids.insert(id);
        }
    }
    let lists: HashSet<u32> = converted.iter().map(|c| c.points).collect();
    out.tagged = lists
        .iter()
        .filter(|l| out.ids.contains(l))
        .filter_map(|l| spans.get(l).and_then(|s| slots_of(content, s)))
        .filter(|slots| slots.len() > 1 && !slot_unset(&slots[1]))
        .count();
    out
}
