// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::{BTreeMap, BTreeSet};

use ifc_lite_core::{
    slot::{IfcOpeningElement, IfcRelFillsElement, IfcRelSpaceBoundary, IfcRelVoidsElement},
    AttributeValue, EntityDecoder, IfcType, SchemaVersion,
};

use ifc_lite_geometry::math::{aabb::Aabb3, tol::SPATIAL_PROBE_FACE_OFFSET_M};

use super::AuthoredBoundary;
use crate::mesh_frame::MeshFrame;
use crate::spatial_topology::ProductKind;
use crate::ProcessingSink;

/// Wall bodies can obstruct a probe. Curtain-wall assemblies can also
/// contribute their panel triangles, collected from decomposition below.
fn is_separator(kind: &IfcType) -> bool {
    kind.is_subtype_of(IfcType::IfcWall) || kind.is_subtype_of(IfcType::IfcCurtainWall)
}

fn is_space_boundary(keyword: &str) -> bool {
    [
        "IFCRELSPACEBOUNDARY",
        "IFCRELSPACEBOUNDARY1STLEVEL",
        "IFCRELSPACEBOUNDARY2NDLEVEL",
    ]
    .iter()
    .any(|name| keyword.eq_ignore_ascii_case(name))
}

#[doc(hidden)]
#[derive(Default)]
pub struct DoorTopologyInputs {
    pub(super) spaces: BTreeSet<u32>,
    pub(super) doors: BTreeMap<u32, BTreeSet<u32>>,
    openings: BTreeSet<u32>,
    pub(super) hosts: BTreeMap<u32, BTreeSet<u32>>,
    host_mesh_ids: BTreeSet<u32>,
    pub(super) recesses: BTreeSet<u32>,
    /// Elements that can separate a face from a room, checked along probes.
    pub(super) separators: BTreeSet<u32>,
    pub(super) finish_walls: BTreeSet<u32>,
    pub(super) authored: BTreeMap<u32, Vec<AuthoredBoundary>>,
    pub(super) products: BTreeMap<u32, ProductKind>,
}

impl DoorTopologyInputs {
    pub(crate) fn collect<'a>(
        &mut self,
        jobs: impl Iterator<Item = (u32, &'a IfcType)>,
        fills: &[(u32, usize, usize)],
        voids: &[(u32, usize, usize)],
        decoder: &mut EntityDecoder<'_>,
        spatial: bool,
    ) {
        let mut opening_jobs = BTreeSet::new();
        for (id, kind) in jobs {
            if kind.is_subtype_of(IfcType::IfcSpace) {
                self.spaces.insert(id);
            } else if kind.is_subtype_of(IfcType::IfcDoor) {
                self.doors.entry(id).or_default();
            } else if kind.is_subtype_of(IfcType::IfcOpeningElement) {
                opening_jobs.insert(id);
            } else {
                if is_separator(kind) {
                    self.separators.insert(id);
                }
                if spatial {
                    if let Some(product) = ProductKind::from_ifc_type(kind) {
                        self.products.insert(id, product);
                    }
                }
            }
        }
        for &(id, start, end) in fills {
            if let Ok(relation) = decoder.decode_at_with_id(id, start, end) {
                if let (Some(opening), Some(door)) = (
                    relation.ref_at(IfcRelFillsElement::RELATING_OPENING_ELEMENT),
                    relation.ref_at(IfcRelFillsElement::RELATED_BUILDING_ELEMENT),
                ) {
                    if let Some(openings) = self.doors.get_mut(&door) {
                        openings.insert(opening);
                    }
                }
            }
        }
        self.openings.extend(
            self.doors
                .values()
                .filter_map(unique_id)
                .filter(|id| opening_jobs.contains(id)),
        );
        let predefined_type = decoder.attribute_index("IfcOpeningElement", "PredefinedType");
        for &id in &self.openings {
            if decoder.decode_by_id(id).is_ok_and(|opening| match predefined_type {
                Some(index) => opening
                    .get(index)
                    .and_then(AttributeValue::as_enum)
                    .is_some_and(|kind| kind.eq_ignore_ascii_case("RECESS")),
                // IFC2X3 uses ObjectType for this designation.
                None => opening
                    .string_at(IfcOpeningElement::OBJECT_TYPE)
                    .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("Recess")),
            }) {
                self.recesses.insert(id);
            }
        }
        for &(id, start, end) in voids {
            if let Ok(relation) = decoder.decode_at_with_id(id, start, end) {
                if let (Some(host), Some(opening)) = (
                    relation.ref_at(IfcRelVoidsElement::RELATING_BUILDING_ELEMENT),
                    relation.ref_at(IfcRelVoidsElement::RELATED_OPENING_ELEMENT),
                ) {
                    if self.openings.contains(&opening)
                        && decoder.decode_by_id(host).is_ok_and(|entity| {
                            entity.ifc_type.is_subtype_of(IfcType::IfcElement)
                                && !entity.ifc_type.is_subtype_of(IfcType::IfcFeatureElement)
                        })
                    {
                        self.hosts.entry(opening).or_default().insert(host);
                    }
                }
            }
        }
        self.host_mesh_ids.extend(self.hosts.values().filter_map(unique_id));
    }

    pub(crate) fn collect_finish_walls(&mut self, content: &[u8], defines_by_type: &[(u32, usize, usize)], decoder: &mut EntityDecoder<'_>) {
        let schema = ifc_lite_core::parser::header::first_declared_schema(content, SchemaVersion::from_file_schema);
        let ifc2x3 = schema == Some(SchemaVersion::Ifc2x3);
        self.finish_walls.extend(self.separators.iter().copied().filter(|&id| {
            declares_wall_finish(id, decoder, ifc2x3)
        }));
        if self.finish_walls.is_empty() || defines_by_type.is_empty() {
            return;
        }
        use ifc_lite_core::slot::IfcRelDefinesByType;
        for &(id, start, end) in defines_by_type {
            let Ok(relation) = decoder.decode_at_with_id(id, start, end) else { continue };
            let Some(objects) = relation.ref_list_at(IfcRelDefinesByType::RELATED_OBJECTS) else { continue };
            if objects.iter().any(|id| self.finish_walls.contains(id))
                && !relation.ref_at(IfcRelDefinesByType::RELATING_TYPE)
                    .is_some_and(|id| permits_wall_finish(id, decoder))
            {
                for id in objects {
                    self.finish_walls.remove(&id);
                }
            }
        }
    }

    pub(crate) fn collect_curtain_panels(
        &mut self,
        aggregate_spans: &[(u32, usize, usize)],
        decoder: &mut EntityDecoder<'_>,
    ) {
        if self.spaces.is_empty() || aggregate_spans.is_empty() {
            return;
        }
        let children = ifc_lite_geometry::fold_aggregate_rels(aggregate_spans, decoder);
        let mut pending: Vec<_> = children.keys().copied().filter(|&id| {
            decoder.decode_by_id(id).is_ok_and(|parent| parent.ifc_type.is_subtype_of(IfcType::IfcCurtainWall))
        }).collect();
        let mut visited = BTreeSet::new();
        while let Some(id) = pending.pop() {
            if !visited.insert(id) {
                continue;
            }
            if decoder.decode_by_id(id).is_ok_and(|child| child.ifc_type.is_subtype_of(IfcType::IfcPlate)) {
                self.separators.insert(id);
            }
            if let Some(parts) = children.get(&id) {
                pending.extend(parts);
            }
        }
    }

    /// Scans for space boundaries in a separate pass, run only for topology
    /// requests so the shared entity scan does no topology work.
    pub(crate) fn collect_boundaries(&mut self, content: &[u8], decoder: &mut EntityDecoder<'_>) {
        if ifc_lite_core::find_keyword(content, b"IFCRELSPACEBOUNDARY").is_none() {
            return;
        }
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((relationship, keyword, start, end)) = scanner.next_entity() {
            if !is_space_boundary(keyword) {
                continue;
            }
            if self.doors.is_empty() {
                decoder.check_span_refusal(relationship, start, end);
                continue;
            }
            let Ok(boundary) = decoder.decode_at_with_id(relationship, start, end) else {
                continue;
            };
            let (Some(space), Some(door)) = (
                boundary.ref_at(IfcRelSpaceBoundary::RELATING_SPACE),
                boundary.ref_at(IfcRelSpaceBoundary::RELATED_BUILDING_ELEMENT),
            ) else {
                continue;
            };
            // Dangling and non-space references carry no adjacency evidence.
            // RelatingSpace accepts IfcSpace in IFC2X3 and also
            // IfcExternalSpatialElement in IFC4.
            if self.doors.contains_key(&door)
                && decoder.decode_by_id(space).is_ok_and(|entity| {
                    entity.ifc_type.is_subtype_of(IfcType::IfcSpace)
                        || entity.ifc_type.is_subtype_of(IfcType::IfcExternalSpatialElement)
                })
            {
                self.authored.entry(door).or_default().push(AuthoredBoundary { relationship, space });
            }
        }
        for boundaries in self.authored.values_mut() {
            boundaries.sort_unstable_by_key(|boundary| boundary.relationship);
        }
    }

    /// A probe lies within the fitted opening's diagonal plus its reach
    /// beyond the host. Keep unknown bodies rather than guessing their extent.
    #[inline(never)]
    pub(crate) fn keep_nearby_separators(
        &mut self,
        router: &ifc_lite_geometry::GeometryRouter,
        frame: &MeshFrame,
        decoder: &mut EntityDecoder<'_>,
    ) {
        if self.spaces.is_empty() {
            self.separators.clear();
            return;
        }
        let mut openings = Vec::new();
        for &id in &self.openings {
            if self.hosts.get(&id).and_then(unique_id).is_none() || self.recesses.contains(&id) {
                continue;
            }
            let Some(mut bounds) = product_probe_bounds(router, frame, id, decoder) else {
                return;
            };
            extend_door_reach(&mut bounds);
            openings.push(bounds);
        }
        if openings.is_empty() {
            self.separators.clear();
            return;
        }
        const MAX_BOUNDS_COMPARISONS: usize = 4_000_000;
        if openings.len().saturating_mul(self.separators.len()) > MAX_BOUNDS_COMPARISONS {
            return;
        }
        let mut kept = BTreeSet::new();
        for &id in &self.separators {
            if self.host_mesh_ids.contains(&id)
                || product_probe_bounds(router, frame, id, decoder)
                    .is_none_or(|wall| openings.iter().any(|opening| opening.overlaps(&wall)))
            {
                kept.insert(id);
            }
        }
        self.separators = kept;
    }

    pub(crate) fn needs_mesh(&self, id: u32) -> bool {
        self.spaces.contains(&id) || self.openings.contains(&id) || self.host_mesh_ids.contains(&id)
            || self.products.contains_key(&id)
            // Spatial runs mesh every separator as a product. Door runs need
            // them only for a probe from a door into a room.
            || (!self.doors.is_empty() && !self.spaces.is_empty() && self.separators.contains(&id)
                && !self.finish_walls.contains(&id))
    }
}

#[inline(never)]
fn product_probe_bounds(
    router: &ifc_lite_geometry::GeometryRouter,
    frame: &MeshFrame,
    id: u32,
    decoder: &mut EntityDecoder<'_>,
) -> Option<Aabb3> {
    let product = decoder.decode_by_id(id).ok()?;
    let world = router.topology_extrusion_bounds(&product, decoder)?;
    bounds_in_probe_frame(world, frame)
}

/// Enclose the world bounds in the frame where the published meshes are
/// probed. The RTC subtraction can increase the values cast to f32. Site
/// rotation can add a second cast, including for vertices with mesh origins.
#[inline(never)]
fn bounds_in_probe_frame(world: Aabb3, frame: &MeshFrame) -> Option<Aabb3> {
    if *frame == MeshFrame::RawIfc {
        return Some(world);
    }
    let (ax, ay, az) = frame.rtc_offset();
    let lo = [world.min[0] - ax, world.min[1] - ay, world.min[2] - az];
    let hi = [world.max[0] - ax, world.max[1] - ay, world.max[2] - az];
    let mut bounds = Aabb3 { min: lo, max: hi };
    let mut magnitude = 1.0_f64;
    for axis in 0..3 {
        magnitude = magnitude.max(lo[axis].abs()).max(hi[axis].abs());
    }
    if let Some(p) = frame.site_placement() {
        for r in 0..3 {
            let (mut bmin, mut bmax) = (0.0, 0.0);
            for c in 0..3 {
                let m = p[r * 4 + c];
                let (a, b) = (m * lo[c], m * hi[c]);
                if !a.is_finite() || !b.is_finite() {
                    return None;
                }
                bmin += a.min(b);
                bmax += a.max(b);
            }
            bounds.min[r] = bmin;
            bounds.max[r] = bmax;
        }
    }
    for axis in 0..3 {
        if !bounds.min[axis].is_finite() || !bounds.max[axis].is_finite() {
            return None;
        }
        magnitude = magnitude.max(bounds.min[axis].abs()).max(bounds.max[axis].abs());
    }
    // Also covers the f32 cast of a vertex expressed relative to the mesh
    // origin, which may span the full width of the object.
    let pad = 8.0 * f64::from(f32::EPSILON) * magnitude;
    for axis in 0..3 {
        bounds.min[axis] -= pad;
        bounds.max[axis] += pad;
    }
    bounds.is_well_formed().then_some(bounds)
}

fn extend_door_reach(bounds: &mut Aabb3) {
    let pad = (bounds.max[0] - bounds.min[0]).hypot(bounds.max[1] - bounds.min[1])
        + SPATIAL_PROBE_FACE_OFFSET_M;
    for axis in 0..2 {
        bounds.min[axis] -= pad;
        bounds.max[axis] += pad;
    }
}

impl ProcessingSink for DoorTopologyInputs {
    fn on_door_topology_inputs(&mut self, inputs: Self) {
        *self = inputs;
    }
}

pub(super) fn unique_id(ids: &BTreeSet<u32>) -> Option<u32> {
    if ids.len() == 1 {
        ids.first().copied()
    } else {
        None
    }
}

#[cfg(test)]
#[path = "door_topology_inputs_tests.rs"]
mod tests;

/// A separate wall can be explicitly classified as an applied finish.
/// Unclassified walls and walls designated as partitions still obstruct probes.
fn declares_wall_finish(id: u32, decoder: &mut EntityDecoder<'_>, ifc2x3: bool) -> bool {
    let Ok(wall) = decoder.decode_by_id(id) else { return false };
    wall.ifc_type.is_subtype_of(IfcType::IfcWall)
        && wall.string_at(ifc_lite_core::slot::IfcObject::OBJECT_TYPE).is_some_and(is_finish_label)
        && (ifc2x3 || decoder.attribute_index(wall.ifc_type.as_str(), "PredefinedType").is_some_and(|index| {
            wall.get(index).and_then(AttributeValue::as_enum)
                .is_some_and(|kind| kind.eq_ignore_ascii_case("USERDEFINED"))
        }))
}

fn permits_wall_finish(id: u32, decoder: &mut EntityDecoder<'_>) -> bool {
    let Ok(wall_type) = decoder.decode_by_id(id) else { return false };
    if !wall_type.ifc_type.is_subtype_of(IfcType::IfcWallType) {
        return false;
    }
    let kind = wall_type.enum_at(ifc_lite_core::slot::IfcWallType::PREDEFINED_TYPE);
    match kind {
        Some("NOTDEFINED") => true,
        Some("USERDEFINED") => wall_type
            .string_at(ifc_lite_core::slot::IfcElementType::ELEMENT_TYPE)
            .is_some_and(is_finish_label),
        _ => false,
    }
}

fn is_finish_label(value: &str) -> bool {
    ["finish", "lining", "cladding"]
        .iter()
        .any(|kind| value.trim().eq_ignore_ascii_case(kind))
}
