// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Opening merge/extend and cutter-mesh synthesis. Classification is the
//! owned opening program (`crate::program::openings`).

mod cap_shape;
mod exit_cap;
mod exit_cap_far_field;
mod extend;
pub(super) mod host_vertices;
mod kept;
mod membrane;

pub(super) use extend::SKIN_MAX;
pub(super) use kept::unmarked;

use super::{CutterKind, GeometryRouter, NORMALIZE_EPSILON};
use crate::math::aabb::Aabb3;
use crate::{Mesh, Point3, Vector3};

impl GeometryRouter {
    /// Merge adjacent/overlapping rectangular openings into larger boxes.
    /// This prevents exponential triangle growth when many small openings
    /// tile a wall surface — each clip creates boundary triangles that get
    /// re-split by the next clip, causing O(2^N) growth.
    ///
    /// Which boxes join, and in which order they are listed, doesn't depend on
    /// which are kept as drawn. A joined box is kept only if all its parts are.
    pub(crate) fn merge_rectangular_openings(openings: &[CutterKind]) -> Vec<CutterKind> {
        const MERGE_TOLERANCE: f64 = 0.01; // Broad phase only; never credit filled volume

        // Separate rectangular and non-rectangular openings
        let mut rects: Vec<(Point3<f64>, Point3<f64>, Option<Vector3<f64>>, bool)> = Vec::new();
        let mut others: Vec<CutterKind> = Vec::new();

        for opening in openings {
            match opening {
                CutterKind::Rectangular(min, max, dir) | CutterKind::Cavity(min, max, dir) => {
                    rects.push((*min, *max, *dir, opening.cutter().kept()));
                }
                other => others.push(other.clone()),
            }
        }

        // Iteratively merge overlapping/adjacent rectangles
        let mut merged = true;
        while merged {
            merged = false;
            let mut i = 0;
            while i < rects.len() {
                let mut j = i + 1;
                while j < rects.len() {
                    let (a_min, a_max, _, a_kept) = &rects[i];
                    let (b_min, b_max, _, b_kept) = &rects[j];

                    // Check if boxes overlap or are adjacent (within tolerance)
                    let overlaps_x = a_min.x <= b_max.x + MERGE_TOLERANCE
                        && a_max.x >= b_min.x - MERGE_TOLERANCE;
                    let overlaps_y = a_min.y <= b_max.y + MERGE_TOLERANCE
                        && a_max.y >= b_min.y - MERGE_TOLERANCE;
                    let overlaps_z = a_min.z <= b_max.z + MERGE_TOLERANCE
                        && a_max.z >= b_min.z - MERGE_TOLERANCE;

                    // PHANTOM-VOLUME GUARD (issue #1337): collapsing two AABBs into
                    // their bounding box is only over-cut-free when the boxes already
                    // coincide on at least two axes — then the merge merely extends the
                    // third (overlapping) axis and `bbox(A,B) == A ∪ B`. Two boxes that
                    // overlap on all three axes but coincide on none (a window on one
                    // wall and a door on the perpendicular wall whose AABBs cross at the
                    // building corner) expand into a bounding box that punches a hole
                    // through BOTH walls. This still collapses the O(2^N) case the merge
                    // exists for — a wall tiled with aligned openings coincides on two
                    // axes per pair and folds row-by-row, then column-by-column.
                    let coincides_x = a_min.x == b_min.x && a_max.x == b_max.x;
                    let coincides_y = a_min.y == b_min.y && a_max.y == b_max.y;
                    let coincides_z = a_min.z == b_min.z && a_max.z == b_max.z;
                    let coincident_axes =
                        coincides_x as u8 + coincides_y as u8 + coincides_z as u8;
                    let phantom_free = coincident_axes >= 2
                        && a_min.x <= b_max.x && a_max.x >= b_min.x
                        && a_min.y <= b_max.y && a_max.y >= b_min.y
                        && a_min.z <= b_max.z && a_max.z >= b_min.z;

                    // Check direction compatibility before merging
                    let dirs_compatible = match (&rects[i].2, &rects[j].2) {
                        (Some(a), Some(b)) => {
                            let dot = a.x * b.x + a.y * b.y + a.z * b.z;
                            dot.abs() > 0.99 // Nearly parallel directions
                        }
                        (None, None) => true,
                        _ => false, // One has direction, other doesn't
                    };

                    if overlaps_x && overlaps_y && overlaps_z && dirs_compatible && phantom_free {
                        // Merge into box i
                        let (dir, kept) = (rects[i].2, *a_kept && *b_kept);
                        let bounds = Aabb3 {
                            min: (*a_min).into(),
                            max: (*a_max).into(),
                        }
                        .union(&Aabb3 {
                            min: (*b_min).into(),
                            max: (*b_max).into(),
                        });
                        rects[i] = (bounds.min.into(), bounds.max.into(), dir, kept);
                        rects.remove(j);
                        merged = true;
                    } else {
                        j += 1;
                    }
                }
                i += 1;
            }
        }

        // Reconstruct the opening list
        let mut result: Vec<CutterKind> = rects
            .into_iter()
            .map(|(min, max, dir, kept)| CutterKind::boxed(min, max, dir, kept))
            .collect();
        result.extend(others);
        result
    }
}

impl GeometryRouter {
    /// An axis-aligned box `[min,max]` as a closed 12-triangle outward-wound mesh —
    /// the cutter solid for a RECTANGULAR opening routed through the exact subtract
    /// (PART B). 24 verts (4 per face) so each face carries its own outward normal.
    pub(super) fn make_box_mesh(min: Point3<f64>, max: Point3<f64>) -> Mesh {
        let mut m = Mesh::with_capacity(24, 36);
        let corners = [
            Point3::new(min.x, min.y, min.z),
            Point3::new(max.x, min.y, min.z),
            Point3::new(max.x, max.y, min.z),
            Point3::new(min.x, max.y, min.z),
            Point3::new(min.x, min.y, max.z),
            Point3::new(max.x, min.y, max.z),
            Point3::new(max.x, max.y, max.z),
            Point3::new(min.x, max.y, max.z),
        ];
        let faces: [(Vector3<f64>, [usize; 4]); 6] = [
            // Parity-sweep fix: the -Z cap was [0, 2, 1, 3] — a CROSSED
            // (bowtie) quad whose two triangles overlap with opposite
            // orientation, making every synthesized rectangular cutter a
            // self-intersecting solid. The exact kernel then emits
            // orientation-corrupted results (volume > un-cut host) and
            // Manifold silently under-cuts. [0, 3, 2, 1] is the proper
            // outward (-Z) winding, mirroring the +Z face reversed.
            (Vector3::new(0.0, 0.0, -1.0), [0, 3, 2, 1]),
            (Vector3::new(0.0, 0.0, 1.0), [4, 5, 6, 7]),
            (Vector3::new(0.0, -1.0, 0.0), [0, 1, 5, 4]),
            (Vector3::new(0.0, 1.0, 0.0), [2, 3, 7, 6]),
            (Vector3::new(-1.0, 0.0, 0.0), [0, 4, 7, 3]),
            (Vector3::new(1.0, 0.0, 0.0), [1, 2, 6, 5]),
        ];
        for (n, idx) in &faces {
            let b = m.vertex_count() as u32;
            m.add_vertex(corners[idx[0]], *n);
            m.add_vertex(corners[idx[1]], *n);
            m.add_vertex(corners[idx[2]], *n);
            m.add_vertex(corners[idx[3]], *n);
            m.add_triangle(b, b + 1, b + 2);
            m.add_triangle(b, b + 2, b + 3);
        }
        m
    }

    /// [`Self::extend_or_keep_opening_mesh`] for a cutter that isn't kept as drawn.
    #[cfg(test)]
    pub(super) fn extend_opening_mesh_through_host(
        opening_mesh: &Mesh,
        host_mesh: &Mesh,
        dir: Vector3<f64>,
    ) -> Mesh {
        Self::extend_or_keep_opening_mesh(opening_mesh, host_mesh, dir, false)
    }

    /// Push the opening MESH's caps a hair PAST the host along `dir` so a FLUSH
    /// cap interface becomes a clean TRANSVERSAL crossing before the exact-kernel
    /// subtract. Returns the mesh UNCHANGED unless a real flush-cap condition is
    /// present — the conservative default, so a normal through-opening, an
    /// off-axis `dir`, a recess, or an already-poking-through opening is untouched.
    ///
    /// WHY (the #1007 flush roof-opening sliver, PART A): an opening solid whose
    /// cap is authored EXACTLY flush with a host surface meets that surface as a
    /// near-coplanar interface, not a crossing. On a TILTED, f32-imported, faceted
    /// BREP roof the host facets under the cap each sit a fraction of a degree off
    /// the cap plane (~0.1° measured on #1112), so the exact kernel neither sees a
    /// clean transversal crossing NOR an exactly-coplanar pair — it leaves a sliver
    /// bridging the hole. Pushing the flush cap a hair past the surface makes EVERY
    /// host facet under the footprint a genuine transversal crossing, which the
    /// exact kernel cuts cleanly and deterministically (0% footprint coverage on
    /// both #1112 openings; plain f32 vertex translation ⇒ native==wasm).
    ///
    /// FLUSH DETECTION is against the host SURFACE, not its AABB: a cap is extended
    /// only when a host TRIANGLE parallel to it (`|n·dir| ≈ 1`) lies ON the cap's
    /// plane. That is what separates the #1112 roof cap (flush with a roof facet
    /// INTERIOR to the host's projected extent) from a wall #552611 horizontal slot
    /// whose caps float inside the wall with no host facet there — extending the
    /// latter along its authored +Z extrusion would cut the wall in half. A
    /// non-flush cap (a recess inner cap, a clean transversal cap) is left in place,
    /// so a pocket is never converted to a through-hole.
    ///
    /// Neither cap of a cutter that is `kept` as drawn is moved (#16102). It needs no
    /// pull-in off the floor of another opening either: each one that touches it
    /// passes both faces of the host, so none leaves a floor there.
    pub(super) fn extend_or_keep_opening_mesh(
        opening_mesh: &Mesh,
        host_mesh: &Mesh,
        dir: Vector3<f64>,
        kept: bool,
    ) -> Mesh {
        // Validate raw buffers before `remove_internal_membrane` so an
        // out-of-bounds index cannot panic during deseaming and a trailing
        // partial triplet cannot be silently stripped before cap checks (#15465).
        let Some((positions, tris)) = cap_shape::raw_mesh_valid(opening_mesh) else {
            return opening_mesh.clone();
        };
        // Weld out any internal cap membrane FIRST: an opening authored as two (or
        // more) extrusions glued cap-to-cap inside the host (e.g. the AC20 round
        // windows) leaves a back-to-back cap pair mid-cutter that the exact subtract
        // treats as a real boundary, leaving a solid plug at the seam. Deseaming here,
        // inside the one helper every void path funnels through, means no current or
        // future call site can forget it. No-op for ordinary single-solid openings.
        let mut deseamed = Self::remove_internal_membrane(opening_mesh, dir);

        let len = dir.norm();
        if len < NORMALIZE_EPSILON {
            return deseamed;
        }
        let d = dir / len;
        // #6940: a corner the file authored once for the host and once for the
        // opening can reach this point one snap step apart. Make them one
        // vertex again before anything is pushed along `d`.
        let moved =
            host_vertices::reconcile_positions_with_host_vertices(&mut deseamed, host_mesh, d);

        if kept {
            return deseamed;
        }

        // Cutter extents in the penetration frame, and which caps the opening
        // actually EXITS through. Growing a cap the opening does not exit
        // through removes host material no authored opening occupied (#3219),
        // so the decision lives behind one call in `exit_cap`.
        let Some(frame) = exit_cap::CutterFrame::new(&deseamed, d) else {
            return deseamed;
        };
        // Use the frame's own normalized axis for classification and vertex
        // movement alike so a 1-ULP re-normalization gap cannot move a vertex
        // that `shape_preserving_caps` treated as outside the ring (#15465).
        let d = frame.depth();
        let open_span = frame.span();
        if open_span < NORMALIZE_EPSILON {
            return deseamed;
        }
        let (omn, omx) = frame.caps();
        // `pad` is needed by the gate: the veto probes the interval the push
        // would sweep, which is pad-sized.
        let pad = (open_span * 0.30).max(0.01);
        let caps = exit_cap::detect(host_mesh, &deseamed, &frame, pad);
        if !caps.any_moves() {
            return deseamed; // no coincident cap => already transversal
        }

        // Push each EXIT cap a clearance margin PAST its coincident host facet, so
        // the interface becomes a transversal crossing. The margin is NOT a hairline
        // pad: a near-grazing exit (cap a few µm past a TILTED faceted surface)
        // re-creates a coarse T-junction at the facet seam — two rim vertices a few
        // mm apart spanned to a far roof corner, i.e. a high-aspect sliver (the
        // issue #1007 rim-corner CHAMFER on the roof slope, a thin visible flap).
        //
        // The exit must clear the host's FACET VERTICES, not just the surface: on a
        // faceted-BREP roof slope the seam crossing's aspect is set by how close the
        // pushed exit lands to the next facet vertex along the cut. Empirically (host
        // #1112, openings #2150/#2154) the worst rim-incident aspect vs the pad as a
        // fraction of the opening depth is non-monotonic and only settles into the
        // genuine-geometry floor (≈25:1, no >30:1 rim sliver) once the cap clears the
        // surface by ≳ 30 % of the opening's own depth: 5 % → 74:1 (the residual
        // chamfer), 15 % → a near-grazing 1250:1 resonance, 30–40 % → ~25:1 clean.
        // 30 % is the conservative floor of that clean band; it is still small in
        // absolute terms (a few cm on a ~1 m-deep opening, ~9 cm on a 0.3 m window),
        // fires ONLY on a detected exit cap (a floating wall-slot cap is untouched),
        // pushes INTO the host away from neighbouring elements, and stays well short
        // of the engulf guard. Verified: the whole rect-opening + #1007 + #960 suite
        // stays green and `issue_1007_real_opening_no_bridge`'s footprint coverage
        // stays 0 (no bridge).
        // A jamb is pulled off its plane by one coincidence band, or a quarter
        // of the cutter where that is smaller. See `CutterFrame::shrink`.
        let shrink = frame.shrink();
        let push_back = caps.push_back(omn, pad, shrink);
        let push_fwd = caps.push_fwd(omx, pad, shrink);
        // Only cap rings move, exit and jamb alike; interior loops stay put.
        // Named for contrast with `CutterFrame::cap_band`, a different quantity.
        // The floor never reaches half the span: past it the two bands overlap
        // and the first arm below shifts the far cap's ring the wrong way.
        let ring_band = (open_span * exit_cap::RING_BAND_FRACTION).max(1e-6_f64.min(open_span * 0.5));
        // Reuse the checked slices unless that buffer changed. Reconciliation
        // only copies finite host coordinates into existing vertex slots.
        let positions = if moved {
            deseamed.positions.as_chunks::<3>().0
        } else {
            positions
        };
        // Deseaming only removes complete triangles, so the survivors still
        // index the same vertices. An empty remainder cannot move either cap.
        let tris = if deseamed.indices.len() == opening_mesh.indices.len() {
            tris
        } else {
            deseamed.indices.as_chunks::<3>().0
        };
        let (back, front) =
            cap_shape::shape_preserving_caps(positions, tris, &frame, ring_band, &caps);
        if !back && !front {
            return deseamed;
        }
        let mut out = deseamed;
        for c in out.positions.chunks_exact_mut(3) {
            let p = Point3::new(c[0] as f64, c[1] as f64, c[2] as f64);
            let s = p.coords.dot(&d);
            let shift = if back && s <= omn + ring_band {
                -push_back
            } else if front && s >= omx - ring_band {
                push_fwd
            } else {
                0.0
            };
            if shift != 0.0 {
                c[0] = (p.x + d.x * shift) as f32;
                c[1] = (p.y + d.y * shift) as f32;
                c[2] = (p.z + d.z * shift) as f32;
            }
        }
        out
    }
}

#[cfg(test)]
#[path = "synthesis_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "synthesis/cap_shape_tests.rs"]
mod cap_shape_tests;
