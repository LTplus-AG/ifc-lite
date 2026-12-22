// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! RTC (Relative-to-Center) offset detection: sampling element translations
//! and first geometry vertices to decide whether a model needs re-basing.

use super::GeometryRouter;
use crate::coord_is_large;
use crate::processors::{structural_edge, swept_frame::is_survey_coordinate, swept_vertex};
use crate::representation::{is_drawing_camera_annotation, product_shape, ProductShape, Select};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcType};

mod mapped_vote;
pub(in crate::router) mod raw_coordinate;
mod sample_window;

/// Where a sampled vertex comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum VertexSource {
    /// An item that lists its vertices: it votes wherever it is.
    Listed,
    /// A swept solid, CSG primitive or boolean, whose vertices are computed.
    /// It votes only with survey coordinates, see
    /// [`GeometryRouter::sample_element_translation`].
    Computed,
}

/// A sampled vertex in raw file units.
type SampledVertex = ((f64, f64, f64), VertexSource);

impl GeometryRouter {
    /// Compute median-based RTC offset from sampled translations.
    /// Returns `(0,0,0)` if the median is within
    /// [`LARGE_COORD_THRESHOLD_METERS`](crate::LARGE_COORD_THRESHOLD_METERS) of the origin.
    ///
    /// A translation too far out for an `f32` is no real place. It votes only
    /// when every sample is like that; otherwise an offset out there would put
    /// the elements at real places out of range.
    pub(super) fn rtc_offset_from_translations(translations: &[(f64, f64, f64)]) -> (f64, f64, f64) {
        let in_range = |v: f64| v.abs() <= f64::from(f32::MAX);
        let mut votes: Vec<(f64, f64, f64)> =
            translations.iter().copied().filter(|&(x, y, z)| in_range(x) && in_range(y) && in_range(z)).collect();
        if votes.is_empty() {
            votes = translations.to_vec();
        }
        let mut x: Vec<f64> = votes.iter().map(|(x, _, _)| *x).collect();
        let mut y: Vec<f64> = votes.iter().map(|(_, y, _)| *y).collect();
        let mut z: Vec<f64> = votes.iter().map(|(_, _, z)| *z).collect();

        // Every sample is finite (`sample_element_translation` returns `None`
        // otherwise); the NaN-last order keeps the sort total regardless (#7674).
        x.sort_by(|a, b| crate::cmp_f64_nan_last(*a, *b));
        y.sort_by(|a, b| crate::cmp_f64_nan_last(*a, *b));
        z.sort_by(|a, b| crate::cmp_f64_nan_last(*a, *b));

        let mid = x.len() / 2;
        let centroid = (
            *x.get(mid).unwrap_or(&0.0),
            *y.get(mid).unwrap_or(&0.0),
            *z.get(mid).unwrap_or(&0.0),
        );

        if coord_is_large(centroid) {
            return centroid;
        }

        (0.0, 0.0, 0.0)
    }

    /// Sample a building element's world-space position for RTC offset detection.
    ///
    /// First checks the placement transform translation. If the placement
    /// alone is not already [`coord_is_large`], also probes the first
    /// geometry vertex — infrastructure models (12d Model, Civil 3D) embed
    /// large world coordinates directly in Brep/tessellated geometry with an
    /// identity placement.
    // Keep geometry probing out of the RTC record scan: refusal diagnostics in
    // the probe must not enlarge the loop that filters every model record.
    #[inline(never)]
    pub(super) fn sample_element_translation(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let has_rep = entity.get(6).map(|a| !a.is_null()).unwrap_or(false);
        // A drawing camera is never meshed, so its placement is no evidence of
        // where the model's geometry sits (#8211).
        if !has_rep || is_drawing_camera_annotation(entity) {
            return None;
        }
        let mut transform = self
            .get_placement_transform_from_element(entity, decoder)
            .ok()?;
        self.scale_transform(&mut transform);
        let tx = transform[(0, 3)];
        let ty = transform[(1, 3)];
        let tz = transform[(2, 3)];
        if !tx.is_finite() || !ty.is_finite() || !tz.is_finite() {
            return None;
        }

        // If the placement alone would not already answer "large", also check
        // actual geometry vertex coordinates. Infrastructure models embed world
        // coords (e.g. 280 000, 6 214 000) directly in geometry vertices with
        // identity placement — placement-only sampling would miss the large
        // coordinates and fail to detect the need for RTC.
        //
        // Gated on `!coord_is_large`, the SAME predicate the median vote below
        // is judged by (not a separate `< NEAR_ORIGIN` cutoff): a placement
        // exactly AT the threshold used to read as "not near origin" (skip the
        // probe) under a strict `<` comparison, fall through unprobed, and
        // then read as "not large" under `coord_is_large`'s strict `>` — one
        // coordinate, one comparison direction wrong, but disagreeing on
        // whether the probe should have run at all (#4934 review).
        if !coord_is_large((tx, ty, tz)) {
            // Transform vertex by placement to get world-space position.
            // The vertex is in raw file units but the placement transform is
            // already unit-scaled, so we must scale the vertex first.
            let world = |(vx, vy, vz): (f64, f64, f64)| {
                let unit = self.unit_scale();
                let p = transform.transform_point(&nalgebra::Point3::new(vx * unit, vy * unit, vz * unit));
                (p.x.is_finite() && p.y.is_finite() && p.z.is_finite()).then_some((p.x, p.y, p.z))
            };
            let shape = product_shape(entity, decoder).ok()??;
            // A swept solid carries survey coordinates in its Position, its
            // profile or its directrix. It votes with them only when they are
            // that: any other keeps the placement vote below, so the anchor
            // of a model that has no such solid is what it always was.
            let vote = self.sample_vertex(&shape, entity, decoder).and_then(|(vertex, source)| {
                world(vertex).filter(|vertex| source == VertexSource::Listed || is_survey_coordinate(*vertex))
            });
            if vote.is_some() {
                return vote;
            }
            // Placement sits at the origin and we could not cheaply read a body
            // vertex. If this element has NO meshable body/surface representation
            // at all — only a curve/axis (e.g. an IfcAlignmentSegment carrying just
            // its 'Axis'/'Segment' curve) — it carries no reliable world position
            // and must NOT vote (0,0,0) into the RTC sample set. Infrastructure
            // files pair a handful of large-coordinate solids with many
            // origin-placed alignment segments, and those spurious origin votes
            // would drag the median back to zero and suppress the re-basing the
            // solids actually need. Report "no evidence" instead.
            //
            // A body element with no far vertex to read (e.g. a swept solid
            // near the origin) still votes (0,0,0): its geometry genuinely
            // sits at the origin, and that "no shift" vote is what keeps
            // origin-local building models with a far georef datum from falling
            // through to the placement-bounds fallback (which would re-base
            // them off-screen).
            if !self.element_has_body_representation(&shape, entity, decoder) {
                return None;
            }
        }

        Some((tx, ty, tz))
    }

    /// True when the element carries at least one RTC-votable body shape or
    /// structural Face or Edge topology representation, as opposed to only
    /// curve/axis/footprint reps (e.g. an IfcAlignmentSegment) or surface
    /// reps or surface items whose coordinates the vertex probe cannot read. Used to decide
    /// whether an origin-placed element with no cheaply-samplable vertex may
    /// still cast a "no shift" (0,0,0) vote during RTC detection.
    ///
    /// NOTE: this selects [`Select::RtcVotable`], NOT
    /// [`is_body_representation`](super::is_body_representation) — the two
    /// differ for meshable surfaces such as `Surface3D` (#1526).
    fn element_has_body_representation(
        &self,
        shape: &ProductShape,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> bool {
        let mut votable = shape.select(entity, Select::RtcVotable);
        votable.any(|rep| crate::representation::casts_origin_vote(rep, decoder))
    }

    /// Read the first geometry vertex (f64) from an element's representation.
    ///
    /// Navigates the IFC representation hierarchy to extract a single vertex
    /// coordinate without processing the full geometry. Handles the two most
    /// common representation types:
    /// - **Brep**: element → IfcProductDefinitionShape → IfcShapeRepresentation
    ///   → IfcFacetedBrep → IfcClosedShell → IfcFace → IfcFaceBound → IfcPolyLoop
    ///   → first IfcCartesianPoint
    /// - **Tessellated**: element → IfcProductDefinitionShape → IfcShapeRepresentation
    ///   → IfcTriangulatedFaceSet/IfcPolygonalFaceSet → IfcCartesianPointList3D
    ///   → first coordinate triple
    /// - **Mapped** (#7690 ROUTER-27): an `IfcMappedItem` votes its source's
    ///   first vertex carried through the map, see `mapped_vote.rs`.
    ///
    /// The first listed vertex wins over every computed one, wherever its item
    /// stands; without one the first computed vertex answers.
    fn sample_vertex(
        &self,
        shape: &ProductShape,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<SampledVertex> {
        let mut computed = None;
        // The drawn tier's body and surface reps (not the annotation shapes beside
        // them) first: a terrain's `Surface3D` vertex votes, unlike (0,0,0).
        let drawn: smallvec::SmallVec<[&DecodedEntity; 2]> = shape.drawn_body(entity).collect();
        let later = shape.select(entity, Select::RtcVotable).filter(|rep| drawn.iter().all(|d| d.id != rep.id));
        for shape_rep in drawn.iter().copied().chain(later) {
            for item_id in crate::representation::structural::rep_item_ids(shape_rep) {
                // Try fast CartesianPoint extraction (if item itself is a point)
                if let Some(coords) = decoder.get_cartesian_point_fast(item_id) {
                    return Some((coords, VertexSource::Listed));
                }

                let item = match decoder.decode_by_id(item_id) {
                    Ok(e) => e,
                    Err(_) => continue,
                };
                let vertex = if item.ifc_type == IfcType::IfcMappedItem {
                    self.mapped_item_first_vertex(&item, entity, decoder)
                } else {
                    self.item_vertex(&item, entity, decoder)
                };
                match vertex {
                    Some((_, VertexSource::Listed)) => return vertex,
                    _ => computed = computed.or(vertex),
                }
            }
        }
        computed
    }

    /// [`Self::sample_vertex`] of an element, whatever the vertex comes from.
    #[cfg(test)]
    fn sample_first_geometry_vertex(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let shape = product_shape(entity, decoder).ok()??;
        self.sample_vertex(&shape, entity, decoder).map(|(vertex, _)| vertex)
    }

    /// One non-mapped item's vertex. A boolean answers with the solid it cuts,
    /// whichever way that one's vertices are read.
    fn item_vertex(
        &self,
        item: &DecodedEntity,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<SampledVertex> {
        // A structural member's bare IfcFace meshes (#9668), so it votes like a
        // face surface; elsewhere it stays unread. The type compare is on
        // purpose: face surfaces already vote through `item_first_vertex` for
        // every product, as on main.
        let listed = if item.ifc_type == IfcType::IfcFace && self.member_face_selected(item, element) {
            self.face_first_vertex(item, decoder)
        } else {
            self.item_first_vertex(item, decoder)
        };
        if let Some(vertex) = listed {
            return Some((vertex, VertexSource::Listed));
        }
        let base = swept_vertex::boolean_base(item, decoder)?;
        swept_vertex::first_vertex(&base, decoder)
            .or_else(|| self.item_first_vertex(&base, decoder))
            .map(|vertex| (vertex, VertexSource::Computed))
    }

    /// First vertex (raw file units, the item's own frame) of one non-mapped
    /// representation item, for the item kinds that list their vertices.
    /// `None` for anything else, including `Surface3D` surfaces (#1526).
    fn item_first_vertex(
        &self,
        item: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        match item.ifc_type {
            // A point item (the top-level loop's fast path; reached here only
            // inside a mapped source).
            IfcType::IfcCartesianPoint => decoder.get_cartesian_point_fast(item.id),
            // Brep: attr 0 = Outer (IfcClosedShell)
            IfcType::IfcFacetedBrep
            | IfcType::IfcFacetedBrepWithVoids
            | IfcType::IfcAdvancedBrep
            | IfcType::IfcAdvancedBrepWithVoids => self.brep_first_vertex(item, decoder),
            // Tessellated: attr 0 = Coordinates (IfcCartesianPointList3D)
            IfcType::IfcTriangulatedFaceSet
            | IfcType::IfcTriangulatedIrregularNetwork
            | IfcType::IfcPolygonalFaceSet => self.tessellated_first_vertex(item, decoder),
            // Surface model: attr 0 = FbsmFaces / SbsmBoundary (set of shells)
            IfcType::IfcFaceBasedSurfaceModel | IfcType::IfcShellBasedSurfaceModel => {
                let shell_id = item.get(0)?.as_list()?.first()?.as_entity_ref()?;
                let shell = decoder.decode_by_id(shell_id).ok()?;
                self.shell_first_vertex(&shell, decoder)
            }
            // Structural topology: faces, and a member's edges (#12087).
            IfcType::IfcFaceSurface | IfcType::IfcAdvancedFace => self.face_first_vertex(item, decoder),
            IfcType::IfcEdge | IfcType::IfcEdgeCurve | IfcType::IfcOrientedEdge => structural_edge::first_vertex(item, decoder),
            _ => None,
        }
    }

    /// Extract first vertex from a Brep entity (IfcFacetedBrep).
    /// Navigates: Brep → ClosedShell → Face → FaceBound → PolyLoop → CartesianPoint
    fn brep_first_vertex(
        &self,
        brep: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let shell_id = brep.get_ref(0)?;
        let shell = decoder.decode_by_id(shell_id).ok()?;
        self.shell_first_vertex(&shell, decoder)
    }

    /// Extract first vertex from a shell entity (IfcClosedShell / IfcOpenShell).
    fn shell_first_vertex(
        &self,
        shell: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let faces = shell.get(0)?.as_list()?;
        let face_id = faces.first()?.as_entity_ref()?;
        let face = decoder.decode_by_id(face_id).ok()?;
        self.face_first_vertex(&face, decoder)
    }

    fn face_first_vertex(
        &self,
        face: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let bounds = face.get(0)?.as_list()?;
        let bound_id = bounds.first()?.as_entity_ref()?;
        let bound = decoder.decode_by_id(bound_id).ok()?;
        let loop_id = bound.get_ref(0)?;
        // Try fast cartesian point extraction from polyloop
        if let Some(coords) = decoder.get_polyloop_coords_cached(loop_id) {
            if let Some(&(x, y, z)) = coords.first() {
                return Some((x, y, z));
            }
        }
        // Fallback: decode the loop and get first point
        let loop_entity = decoder.decode_by_id(loop_id).ok()?;
        if loop_entity.ifc_type == IfcType::IfcPolyLoop {
            let polygon = loop_entity.get(0)?.as_list()?;
            let pt_id = polygon.first()?.as_entity_ref()?;
            return decoder.get_cartesian_point_fast(pt_id);
        }
        if loop_entity.ifc_type == IfcType::IfcEdgeLoop {
            let edge_id = loop_entity.get(0)?.as_list()?.first()?.as_entity_ref()?;
            let oriented = decoder.decode_by_id(edge_id).ok()?;
            let edge = oriented
                .get(2)
                .and_then(|attr| decoder.resolve_ref(attr).ok().flatten())?;
            let vertex = edge
                .get(0)
                .and_then(|attr| decoder.resolve_ref(attr).ok().flatten())?;
            let point_id = vertex.get_ref(0)?;
            return decoder.get_cartesian_point_fast(point_id);
        }
        None
    }

    /// Extract first vertex from a tessellated entity.
    /// Navigates: FaceSet → CartesianPointList3D → first coordinate triple
    fn tessellated_first_vertex(
        &self,
        faceset: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let coord_id = faceset.get_ref(0)?;
        let coord_entity = decoder.decode_by_id(coord_id).ok()?;
        let coord_list = coord_entity.get(0)?.as_list()?;
        let first_triple = coord_list.first()?.as_list()?;
        let x = first_triple.first()?.as_float()?;
        let y = first_triple.get(1)?.as_float()?;
        let z = first_triple.get(2)?.as_float()?;
        Some((x, y, z))
    }
}

#[cfg(test)]
#[path = "rtc_offset/structural_tests.rs"]
mod structural_tests;
