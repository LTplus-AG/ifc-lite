// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::{BTreeMap, BTreeSet};

use ifc_lite_core::{
    slot::{IfcOpeningElement, IfcRelFillsElement, IfcRelSpaceBoundary, IfcRelVoidsElement},
    AttributeValue, EntityDecoder, IfcType,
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

    pub(crate) fn collect_curtain_panels(
        &mut self,
        aggregate_spans: &[(u32, usize, usize)],
        decoder: &mut EntityDecoder<'_>,
    ) {
        if self.spaces.is_empty() {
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
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((relationship, keyword, start, end)) = scanner.next_entity() {
            if !is_space_boundary(keyword) {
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
                self.authored
                    .entry(door)
                    .or_default()
                    .push(AuthoredBoundary {
                        relationship,
                        space,
                    });
            }
        }
        for boundaries in self.authored.values_mut() {
            boundaries.sort_unstable_by_key(|boundary| boundary.relationship);
        }
    }

    /// A probe lies within the fitted opening's diagonal plus its reach
    /// beyond the host. Keep unknown bodies rather than guessing their extent.
    pub(crate) fn keep_nearby_separators(
        &mut self,
        router: &ifc_lite_geometry::GeometryRouter,
        frame: MeshFrame,
        decoder: &mut EntityDecoder<'_>,
    ) {
        if self.spaces.is_empty() {
            self.separators.clear();
            return;
        }
        let openings: Option<Vec<_>> = self.openings.iter().filter(|id| {
            self.hosts.get(id).and_then(unique_id).is_some() && !self.recesses.contains(id)
        }).map(|&id| {
            let product = decoder.decode_by_id(id).ok()?;
            let world = router.topology_extrusion_bounds(&product, decoder)?;
            let mut bounds = bounds_in_probe_frame(world, frame)?;
            extend_door_reach(&mut bounds);
            Some(bounds)
        }).collect();
        let Some(openings) = openings else { return };
        if openings.is_empty() {
            self.separators.clear();
            return;
        }
        const MAX_BOUNDS_COMPARISONS: usize = 4_000_000;
        if openings.len().saturating_mul(self.separators.len()) > MAX_BOUNDS_COMPARISONS {
            return;
        }
        self.separators.retain(|id| {
            self.host_mesh_ids.contains(id) || decoder.decode_by_id(*id).ok()
                .and_then(|product| router.topology_extrusion_bounds(&product, decoder))
                .and_then(|world| bounds_in_probe_frame(world, frame))
                .is_none_or(|wall| openings.iter().any(|opening| opening.overlaps(&wall)))
        });
    }

    pub(crate) fn needs_mesh(&self, id: u32) -> bool {
        self.spaces.contains(&id) || self.openings.contains(&id) || self.host_mesh_ids.contains(&id)
            || self.products.contains_key(&id)
            // Spatial runs mesh every separator as a product. Door runs need
            // them only for a probe from a door into a room.
            || (!self.doors.is_empty() && !self.spaces.is_empty() && self.separators.contains(&id))
    }
}

/// Enclose the world bounds in the frame where the published meshes are
/// probed. The RTC subtraction can increase the values cast to f32. Site
/// rotation can add a second cast, including for vertices with mesh origins.
fn bounds_in_probe_frame(world: Aabb3, frame: MeshFrame) -> Option<Aabb3> {
    if frame == MeshFrame::RawIfc {
        return Some(world);
    }
    let (x, y, z) = frame.rtc_offset();
    let anchor = [x, y, z];
    let lo: [f64; 3] = std::array::from_fn(|axis| world.min[axis] - anchor[axis]);
    let hi: [f64; 3] = std::array::from_fn(|axis| world.max[axis] - anchor[axis]);
    let mut bounds = Aabb3::EMPTY;
    let mut magnitude = 1.0_f64;
    for x in [lo[0], hi[0]] {
        for y in [lo[1], hi[1]] {
            for z in [lo[2], hi[2]] {
                let point = frame.rotate_into_frame([x, y, z]);
                if !point.iter().all(|coordinate| coordinate.is_finite()) {
                    return None;
                }
                bounds.extend(point);
                for coordinate in point.into_iter().chain([x, y, z]) {
                    magnitude = magnitude.max(coordinate.abs());
                }
            }
        }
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
mod tests {
    use super::*;

    #[test]
    fn nearby_walls_are_kept_and_distant_walls_are_not_meshed_12691() {
        let model = "ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCAXIS2PLACEMENT2D(#1,$);
#4=IFCLOCALPLACEMENT($,#2);
#5=IFCCARTESIANPOINT((25.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCLOCALPLACEMENT($,#6);
#8=IFCDIRECTION((0.,0.,1.));
#9=IFCRECTANGLEPROFILEDEF(.AREA.,$,#3,1.,0.20);
#10=IFCEXTRUDEDAREASOLID(#9,#2,#8,2.);
#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#12=IFCSHAPEREPRESENTATION(#11,'Body',$,(#10));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12,#30));
#14=IFCOPENINGELEMENT('0000000000000000000014',$,$,$,$,#4,#13,$,.OPENING.);
#15=IFCWALL('0000000000000000000015',$,$,$,$,#4,#13,$,.PARTITIONING.);
#16=IFCWALL('0000000000000000000016',$,$,$,$,#7,#13,$,.PARTITIONING.);
#17=IFCWALL('0000000000000000000017',$,$,$,$,#7,$,$,.PARTITIONING.);
#21=IFCEXTRUDEDAREASOLID(#9,#6,#8,2.);
#22=IFCBOOLEANRESULT(.DIFFERENCE.,#10,#21);
#23=IFCSHAPEREPRESENTATION(#11,'Body','CSG',(#22));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#25=IFCWALL('0000000000000000000025',$,$,$,$,#7,#24,$,.PARTITIONING.);
#26=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(@ITEMS@));
#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));
#28=IFCWALL('0000000000000000000028',$,$,$,$,#7,#27,$,.PARTITIONING.);
#30=IFCSHAPEREPRESENTATION(#11,'Clearance','CSG',(#22));
#31=IFCSHAPEREPRESENTATION(#11,'Body-FallBack','SweptSolid',(#35));
#32=IFCPRODUCTDEFINITIONSHAPE($,$,(#12,#31));
#33=IFCWALL('0000000000000000000033',$,$,$,$,#7,#32,$,.PARTITIONING.);
#34=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#9,#9),$);
#35=IFCEXTRUDEDAREASOLID(#34,#2,#8,2.);
ENDSEC;
END-ISO-10303-21;".replace("@ITEMS@", &["#10"; 65].join(","));
        let mut decoder = EntityDecoder::new(model.as_bytes());
        let mut inputs = DoorTopologyInputs {
            spaces: BTreeSet::from([18]),
            doors: BTreeMap::from([(19, BTreeSet::from([14]))]),
            openings: BTreeSet::from([14]),
            hosts: BTreeMap::from([(14, BTreeSet::from([20]))]),
            host_mesh_ids: BTreeSet::from([20]),
            separators: BTreeSet::from([15, 16, 17, 25, 28, 33]),
            ..DoorTopologyInputs::default()
        };
        let router = ifc_lite_geometry::GeometryRouter::new();
        inputs.keep_nearby_separators(&router, MeshFrame::RawIfc, &mut decoder);
        assert!(inputs.needs_mesh(15), "nearby wall");
        assert!(!inputs.needs_mesh(16), "distant wall with known bounds");
        assert!(inputs.needs_mesh(17), "wall whose bounds could not be read");
        assert!(inputs.needs_mesh(25), "wall whose boolean meshing can change its bounds");
        assert!(inputs.needs_mesh(28), "wall whose repeated items exceed the bounds work budget");
        assert!(inputs.needs_mesh(33), "wall whose fallback profile expansion was refused");
        assert!(inputs.needs_mesh(20), "door host");
    }

    #[test]
    fn reach_follows_the_horizontal_axes_of_a_tilted_site_12691() {
        let frame = MeshFrame::SiteLocal { placement: [
            1., 0., 0., 0.,
            0., 0., 1., 0.,
            0., -1., 0., 0.,
            1., 0., 10., 1.,
        ] };
        let opening = Aabb3 { min: [1.04, 0., 10.], max: [1.10, 1., 10.21] };
        let wall = Aabb3 { min: [1.04, 0., 10.23], max: [1.10, 1., 10.24] };
        let mut opening = bounds_in_probe_frame(opening, frame).unwrap();
        let wall = bounds_in_probe_frame(wall, frame).unwrap();
        // World Z becomes a horizontal probe axis after site rotation.
        extend_door_reach(&mut opening);
        assert!(opening.overlaps(&wall));
    }

    #[test]
    fn bounds_include_rounding_from_a_distant_rtc_anchor_12691() {
        let frame = MeshFrame::ModelRtc { anchor: (900_000., 0., 0.) };
        let wall = Aabb3 { min: [1.03, 0., 0.], max: [1.04, 1., 1.] };
        let wall = bounds_in_probe_frame(wall, frame).unwrap();
        let published = [f64::from((1.04_f64 - 900_000.0) as f32), 0., 0.];
        assert!(wall.overlaps(&Aabb3 { min: published, max: published }));
    }
}
