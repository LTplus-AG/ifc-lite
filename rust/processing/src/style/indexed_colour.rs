// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcIndexedColourMap` resolution (issue #913, Phase 2).
//!
//! Ported from the browser pipeline so the backend resolves the same authored
//! colors. CATIA / 3DEXPERIENCE exports color tessellated geometry through
//! `IFCINDEXEDCOLOURMAP` + `IFCCOLOURRGBLIST` with no `IFCSTYLEDITEM` chain;
//! pre-fix the backend ignored them and fell back to the default type color
//! (issue #663).
//!
//! Two levels of fidelity:
//! - [`FullIndexedColourMap::dominant`] — one colour per face set, used to fill
//!   the element style index (#663, the common single-colour case).
//! - [`split_mesh_by_indexed_colour`] — one sub-mesh per palette group, so a
//!   face set whose `ColourIndex` assigns different colours to different
//!   triangles renders correctly (issue #858).

use super::Rgba;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};
use ifc_lite_geometry::Mesh;

/// A fully resolved `IfcIndexedColourMap`: the palette plus a per-triangle
/// index into it (in `CoordIndex` order, which the triangulated-face-set
/// processor preserves 1:1).
#[derive(Debug, Clone)]
pub struct FullIndexedColourMap {
    /// Express id of the `IfcIndexedColourMap` itself (#7955 J5 palette
    /// binding). 0 for maps not read from a file.
    pub map_id: u32,
    /// The face set this map colours (`MappedTo`).
    pub geometry_id: u32,
    /// The colour palette (`IfcColourRgbList.ColourList`).
    pub colours: Vec<Rgba>,
    /// Per-triangle 0-based index into `colours`, one entry per triangle.
    pub triangle_palette: Vec<usize>,
    /// Whether `colours` and `triangle_palette` are the source verbatim. False
    /// when the resolver had to repair the map so it would still render: a
    /// colour row that did not parse or lay outside `0..=1` (dropping it
    /// shifts every later entry down by one), or a `ColourIndex` entry that was
    /// not an INTEGER (an integral REAL such as `2.` still displays, as before),
    /// was below 1, or was past the end of the list (each clamped). Display is unchanged either way; only an authentic map may
    /// back a source palette binding.
    pub authentic: bool,
}

impl FullIndexedColourMap {
    /// Whether >=2 distinct palette entries are referenced by triangles — the
    /// split threshold. Zero-alloc with an early exit: true as soon as any triangle
    /// differs from the first, so a uniform (single-colour) map costs one scan with
    /// no heap work.
    pub(crate) fn has_multiple_colours(&self) -> bool {
        self.triangle_palette
            .first()
            .is_some_and(|&first| self.triangle_palette.iter().any(|&c| c != first))
    }

    /// The most-frequently-referenced colour (single-colour maps return their
    /// only colour). Used to fill the element style index.
    ///
    /// A tie goes to the LOWEST palette index, so the result never depends on
    /// `FxHashMap` order, which differs between 64-bit (server) and wasm32
    /// (browser) builds.
    pub fn dominant(&self) -> Rgba {
        let mut counts: rustc_hash::FxHashMap<usize, u32> = rustc_hash::FxHashMap::default();
        for &p in &self.triangle_palette {
            *counts.entry(p).or_insert(0) += 1;
        }
        let idx = counts
            .iter()
            .max_by_key(|(&i, &c)| (c, std::cmp::Reverse(i)))
            .map(|(&i, _)| i)
            .unwrap_or(0);
        self.colours.get(idx).copied().unwrap_or(Rgba::new(0.8, 0.8, 0.8, 1.0))
    }
}

/// The geometry ids a don't-bake router must keep flat (#858): face sets whose
/// `IfcIndexedColourMap` paints MORE THAN ONE colour. Arm the result with
/// `GeometryRouter::enable_indexed_colour_split_guard` whenever instancing is
/// armed. The flat path splits such a face set into one mesh per palette
/// group, but an instance placeholder resolves ONE colour and collapses the
/// palette. `maps` is keyed by the same face-set id the router resolves as a
/// mapped source's single solid, so the ids line up 1:1.
///
/// Uniform maps are left out (#1807): they never split
/// ([`split_mesh_by_indexed_colour`] returns `None` below two distinct
/// entries), so an instance carries them losslessly, and excluding them
/// disabled don't-bake wholesale on models that colour shared face sets per
/// triangle. `None` when nothing qualifies, so the caller leaves the guard
/// unarmed instead of paying a lookup against an empty set.
///
/// The one derivation both the native orchestrator and the browser batch
/// (`processGeometryBatchPartitioned`) arm from (EDGE-WASM-5, #7691).
pub fn indexed_colour_split_guard_ids(
    maps: &rustc_hash::FxHashMap<u32, FullIndexedColourMap>,
) -> Option<std::sync::Arc<rustc_hash::FxHashSet<u32>>> {
    let ids: rustc_hash::FxHashSet<u32> = maps
        .iter()
        .filter(|(_, m)| m.has_multiple_colours())
        .map(|(&id, _)| id)
        .collect();
    (!ids.is_empty()).then(|| std::sync::Arc::new(ids))
}

/// Every `IfcIndexedColourMap` in `content`, resolved to its full palette and
/// keyed by face-set id. The first map per face set in file order wins, the
/// same rule [`crate::prepass::resolve_prepass`] applies.
///
/// Only the browser batch runs this. The native orchestrator collects the
/// same maps from the spans its single model-wide scan already stashed, so it
/// never pays a second scan. The browser prepass does not ship full palettes
/// over the JS boundary, so each batch worker rebuilds them from the source
/// once, here (EDGE-WASM-7, #8341). A file with no map pays one substring
/// search and no entity scan.
pub fn collect_full_indexed_colour_maps(
    content: &[u8],
    decoder: &mut EntityDecoder,
) -> rustc_hash::FxHashMap<u32, FullIndexedColourMap> {
    let mut maps = rustc_hash::FxHashMap::default();
    if ifc_lite_core::find_keyword(content, b"IFCINDEXEDCOLOURMAP").is_none() {
        return maps;
    }
    let mut scanner = ifc_lite_core::EntityScanner::new(content);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        if !ifc_lite_core::keyword_eq(type_name, "IFCINDEXEDCOLOURMAP") {
            continue;
        }
        let Ok(icm) = decoder.decode_scanned(id, start, end) else { continue };
        if let Some(full) = resolve_indexed_colour_map_full(&icm, decoder) {
            maps.entry(full.geometry_id).or_insert(full);
        }
    }
    maps
}

/// Resolve an `IfcIndexedColourMap` to its palette + per-triangle indices.
///
/// Schema (IFC4):
/// - attr 0: `MappedTo` → `IfcTessellatedFaceSet`
/// - attr 1: `Opacity` (optional `0..=1`, `1.0` when omitted)
/// - attr 2: `Colours` → `IfcColourRgbList` (attr 0 = `ColourList`)
/// - attr 3: `ColourIndex` → 1-based palette index per triangle
pub fn resolve_indexed_colour_map_full(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<FullIndexedColourMap> {
    let geometry_id = entity.get_ref(slot::IfcIndexedColourMap::MAPPED_TO.index())?;
    let opacity = entity
        .get(slot::IfcIndexedColourMap::OPACITY.index())
        .and_then(|a| a.as_float())
        .map(|v| v as f32)
        .unwrap_or(1.0)
        .clamp(0.0, 1.0);
    let colours_id = entity.get_ref(slot::IfcIndexedColourMap::COLOURS.index())?;
    let index_attr = entity.get(slot::IfcIndexedColourMap::COLOUR_INDEX.index())?;
    let index_list = index_attr.as_list()?;
    if index_list.is_empty() {
        return None;
    }

    let colours_entity = decoder.decode_by_id(colours_id).ok()?;
    let colour_list = colours_entity.get(slot::IfcColourRgbList::COLOUR_LIST.index())?.as_list()?;
    let mut authentic = true;
    let colours: Vec<Rgba> = colour_list
        .iter()
        .filter_map(|c| {
            // A row that is not a list (e.g. `$`) is dropped from the display
            // palette, shifting every later entry: the map is not authentic.
            let Some(rgb) = c.as_list() else {
                authentic = false;
                return None;
            };
            let channel = |i: usize| rgb.get(i).and_then(|v| v.as_float());
            let parsed = (|| Some((channel(0)?, channel(1)?, channel(2)?)))();
            authentic &= parsed.is_some_and(|(r, g, b)| [r, g, b].iter().all(|v| (0.0..=1.0).contains(v)));
            let (r, g, b) = parsed?;
            // Displayed at the nearer end of 0..1, as `read_colour_rgb` does.
            let [r, g, b] = [r, g, b].map(|v| v.clamp(0.0, 1.0) as f32);
            Some(Rgba::new(r, g, b, opacity))
        })
        .collect();
    if colours.is_empty() {
        return None;
    }

    let max_idx = colours.len() - 1;
    let triangle_palette: Vec<usize> = index_list
        .iter()
        .map(|v| {
            // Authentic only under the one IFC index rule CoordIndex uses
            // (an INTEGER, #7689); display still reads an integral REAL.
            authentic &= v.as_ifc_index().is_some_and(|i| (i as usize) < colours.len());
            let one_based = v.as_int().unwrap_or(1).max(1) as usize;
            (one_based - 1).min(max_idx)
        })
        .collect();

    Some(FullIndexedColourMap {
        map_id: entity.id,
        geometry_id,
        colours,
        triangle_palette,
        authentic,
    })
}

/// Split a flat-shaded mesh into one sub-mesh per palette group, each tagged
/// with its 0-based palette index (the source binding #7955 J5 reports).
///
/// Returns `None` (caller keeps the single dominant-coloured mesh) unless the
/// mesh triangle count matches `map.triangle_palette` exactly — a mismatch
/// means CSG/void cutting changed the topology, so the per-triangle mapping no
/// longer applies. Triangle `i` of the mesh corresponds to `CoordIndex[i]`
/// because the triangulated-face-set processor preserves triangle order.
pub fn split_mesh_by_indexed_colour(
    mesh: &Mesh,
    map: &FullIndexedColourMap,
) -> Option<Vec<(usize, Rgba, Mesh)>> {
    let tri_count = mesh.indices.len() / 3;
    if tri_count == 0 || tri_count != map.triangle_palette.len() {
        return None;
    }
    if !map.has_multiple_colours() {
        return None; // single colour — nothing to split
    }

    let has_normals = mesh.normals.len() == mesh.positions.len();
    let rtc_applied = mesh.rtc_applied;
    let origin = mesh.origin;
    let local_bounds = mesh.local_bounds;
    let local_to_world = mesh.local_to_world;

    // One accumulator per palette entry; built lazily so empty groups vanish.
    #[derive(Default)]
    struct Group {
        positions: Vec<f32>,
        normals: Vec<f32>,
        indices: Vec<u32>,
    }
    let mut groups: Vec<Option<Group>> = (0..map.colours.len()).map(|_| None).collect();

    for (tri, &palette) in map.triangle_palette.iter().enumerate() {
        // Defensive: drop the *whole* triangle if any of its three vertices is
        // out of range — skipping a single vertex would emit a malformed
        // 1- or 2-vertex triangle.
        let tri_in_range = (0..3).all(|k| {
            let vi = mesh.indices[tri * 3 + k] as usize;
            vi * 3 + 2 < mesh.positions.len()
        });
        if !tri_in_range {
            continue;
        }

        let group = groups[palette].get_or_insert_with(Group::default);
        for k in 0..3 {
            let vi = mesh.indices[tri * 3 + k] as usize;
            let base = vi * 3;
            let new_index = (group.positions.len() / 3) as u32;
            group.positions.push(mesh.positions[base]);
            group.positions.push(mesh.positions[base + 1]);
            group.positions.push(mesh.positions[base + 2]);
            if has_normals {
                group.normals.push(mesh.normals[base]);
                group.normals.push(mesh.normals[base + 1]);
                group.normals.push(mesh.normals[base + 2]);
            }
            group.indices.push(new_index);
        }
    }

    let out: Vec<(usize, Rgba, Mesh)> = groups
        .into_iter()
        .enumerate()
        .filter_map(|(palette, group)| {
            let group = group?;
            if group.indices.is_empty() {
                return None;
            }
            let mesh = Mesh {
                positions: group.positions,
                normals: group.normals,
                indices: group.indices,
                rtc_applied,
                origin,
                instance_meta: None,
                // Every split group shares the parent's placement (same element,
                // just partitioned by colour), so both carry over unchanged. The
                // parent's local_bounds is a superset of this group's actual
                // extent, but that's fine — Scene.getEntityLocalBounds unions
                // across an entity's pieces, and a union of identical supersets
                // still yields the correct entity-level box. See issue #1474.
                local_bounds,
                local_to_world,
                welded_in_object_frame: false,
                plane_tags: None,
            };
            Some((palette, map.colours[palette], mesh))
        })
        .collect();

    (out.len() >= 2).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::{split_mesh_by_indexed_colour, FullIndexedColourMap};
    use crate::style::Rgba;
    use ifc_lite_geometry::Mesh;

    #[test]
    fn split_drops_out_of_range_triangle_without_partial_geometry() {
        // 6 in-range vertices (0..=5); the third triangle references vertex 99,
        // which is out of range. The split must drop that whole triangle, never
        // emit a 1- or 2-vertex fragment.
        let positions: Vec<f32> = (0..6).flat_map(|i| [i as f32, 0.0, 0.0]).collect();
        let mesh = Mesh {
            positions,
            normals: Vec::new(),
            indices: vec![0, 1, 2, 3, 4, 5, 0, 1, 99],
            rtc_applied: false,
            origin: [0.0; 3],
            instance_meta: None,
            local_bounds: None,
            local_to_world: None,
            welded_in_object_frame: false,
            plane_tags: None,
        };
        let map = FullIndexedColourMap {
            map_id: 0,
            authentic: true,
            geometry_id: 1,
            colours: vec![Rgba::new(1.0, 0.0, 0.0, 1.0), Rgba::new(0.0, 1.0, 0.0, 1.0)],
            // tri0 → red, tri1 → green, tri2 (out of range) → red
            triangle_palette: vec![0, 1, 0],
        };

        let parts = split_mesh_by_indexed_colour(&mesh, &map)
            .expect("two valid palette groups survive after dropping the OOB triangle");

        let total_tris: usize = parts
            .iter()
            .map(|(_, _, m)| {
                assert_eq!(m.indices.len() % 3, 0, "index buffer must be whole triangles");
                assert_eq!(m.positions.len() % 3, 0, "positions must be whole vertices");
                m.indices.len() / 3
            })
            .sum();
        assert_eq!(
            total_tris, 2,
            "the out-of-range triangle must be dropped, not partially emitted"
        );
    }

    /// `dominant()` must pick the colour referenced by the MOST triangles, not
    /// the fewest. Every fixture elsewhere in this crate either has a single
    /// palette entry (so any selection rule trivially "wins") or an exactly
    /// balanced split (6 vs. 6), so a `max_by_key` → `min_by_key` flip
    /// (picking the least-referenced colour instead) previously passed the
    /// full suite untouched — a real gap, since `resolve_prepass_with_style_seeds`
    /// always calls `dominant()` to seed the element style index even when the
    /// mesh is later split, and falls back to it whole when triangle counts
    /// don't line up with the palette (CSG/void cutting changed the topology).
    #[test]
    fn dominant_picks_the_majority_colour_not_the_minority() {
        let map = FullIndexedColourMap {
            map_id: 0,
            authentic: true,
            geometry_id: 1,
            colours: vec![Rgba::new(1.0, 0.0, 0.0, 1.0), Rgba::new(0.0, 1.0, 0.0, 1.0)],
            // Palette entry 0 (red) referenced once, entry 1 (green) referenced
            // three times — green is unambiguously the majority colour.
            triangle_palette: vec![0, 1, 1, 1],
        };
        assert_eq!(
            map.dominant(),
            Rgba::new(0.0, 1.0, 0.0, 1.0),
            "dominant() must return the majority-referenced colour (green), not the minority (red)"
        );
    }
}
