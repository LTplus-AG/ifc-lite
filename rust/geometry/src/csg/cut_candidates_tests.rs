// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A refused cut of an opening leaves its second candidate to use (#14698).

use super::*;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

fn block() -> Mesh {
    tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]))
}

/// Refused by `validate_mesh` in every build, so no accept gate is needed.
fn refused_block() -> Mesh {
    let mut mesh = block();
    mesh.positions[0] = f32::NAN;
    mesh
}

/// The block without one of its triangles: torn, but accepted by every build
/// that has no topology gate.
#[cfg(not(feature = "csg_topology_gate"))]
fn torn_block() -> Mesh {
    let mut mesh = block();
    mesh.indices.truncate(mesh.indices.len() - 3);
    mesh
}

fn reasons(clipper: &ClippingProcessor) -> Vec<BoolFailureReason> {
    clipper.take_failures().into_iter().map(|failure| failure.reason).collect()
}

/// The records describe the cut that is kept: nothing of the refused one, and
/// the spare's own tear.
#[cfg(not(feature = "csg_topology_gate"))]
#[test]
fn a_refused_cut_gives_way_to_the_spare_and_leaves_no_record() {
    let clipper = ClippingProcessor::new();
    let earlier = BoolFailureReason::EmptyOperand;
    clipper.record_failure(BoolOp::Difference, earlier.clone());
    let candidates = CutCandidates { cut: refused_block(), closed: Some(true), spare: Some(torn_block()) };

    let Ok((cut, closed)) = clipper.first_accepted(candidates) else {
        panic!("the spare passes every check and must be taken");
    };
    assert_eq!(cut.indices, torn_block().indices);
    clipper.record_known_tear(BoolOp::Difference, &cut, closed);

    let torn = BoolFailureReason::KernelError(OPEN_TOPOLOGY_MESSAGE.to_string());
    assert_eq!(reasons(&clipper), vec![earlier, torn]);
}

/// A seam below the diagnostic grid can make a merged cut the spare
/// without making it a reportable tear (#15111).
#[test]
fn a_refused_cut_keeps_the_spares_own_closure_verdict() {
    let clipper = ClippingProcessor::new();
    let mut spare = block();
    spare.positions[0] += crate::kernel::mesh_bridge::SNAP_GRID as f32;
    assert!(!crate::mesh_check::directed_closed_exact(&spare));
    assert!(clipper.closed_or_hairline(&spare));
    let candidates = CutCandidates { cut: refused_block(), closed: Some(true), spare: Some(spare) };
    let Ok((cut, closed)) = clipper.first_accepted(candidates) else {
        panic!("the merged cut passes the accept gates");
    };
    clipper.record_known_tear(BoolOp::Difference, &cut, closed);
    assert!(reasons(&clipper).is_empty());
}

/// Nothing usable is left: the caller learns why and falls back as before.
#[test]
fn two_refused_candidates_are_one_refused_cut() {
    let clipper = ClippingProcessor::new();
    let candidates = CutCandidates { cut: refused_block(), closed: Some(true), spare: Some(refused_block()) };

    let refused = clipper.first_accepted(candidates);

    assert!(matches!(refused, Err(GroupReject::InvalidOutput)));
    assert_eq!(reasons(&clipper), vec![BoolFailureReason::KernelOutputInvalid]);
}

/// A closed 8192 x 8192 x 0.5 mm plate. 25 squares in its top each have a
/// triangle 1/128 mm high along their lower edge, which the source cleanup drops
/// in metres without closing the gap it leaves.
fn plate_with_thin_triangles() -> Mesh {
    let mut mesh = Mesh::new();
    let mut add = |corners: [[f32; 3]; 3]| {
        let first = mesh.positions.len() as u32 / 3;
        let edge = |to: usize| nalgebra::Vector3::from(corners[to]) - nalgebra::Vector3::from(corners[0]);
        let normal = edge(1).cross(&edge(2)).normalize();
        for corner in corners {
            mesh.positions.extend(corner);
            mesh.normals.extend(normal.iter());
        }
        mesh.indices.extend(first..first + 3);
    };
    const SIZE: f32 = 8192.0;
    const TOP: f32 = 0.5;
    let outer = [[0.0, 0.0], [SIZE, 0.0], [SIZE, SIZE], [0.0, SIZE]];
    let at = |[x, y]: [f32; 2], z: f32| [x, y, z];
    add([at(outer[0], 0.0), at(outer[2], 0.0), at(outer[1], 0.0)]);
    add([at(outer[0], 0.0), at(outer[3], 0.0), at(outer[2], 0.0)]);
    let grid = |i: usize| 1536.0 + 1024.0 * i as f32;
    for side in 0..4 {
        let (a, b) = (outer[side], outer[(side + 1) % 4]);
        add([at(a, 0.0), at(b, 0.0), at(b, TOP)]);
        add([at(a, 0.0), at(b, TOP), at(a, TOP)]);
        let inner = |i: usize| match side {
            0 => [grid(i), grid(0)],
            1 => [grid(5), grid(i)],
            2 => [grid(5 - i), grid(5)],
            _ => [grid(0), grid(5 - i)],
        };
        add([at(a, TOP), at(b, TOP), at(inner(5), TOP)]);
        for i in 0..5 {
            add([at(a, TOP), at(inner(i + 1), TOP), at(inner(i), TOP)]);
        }
    }
    for (i, j) in (0..25).map(|n| (n % 5, n / 5)) {
        let ring = [[grid(i), grid(j)], [grid(i + 1), grid(j)], [grid(i + 1), grid(j + 1)], [grid(i), grid(j + 1)]];
        let apex = [grid(i) + 512.0, grid(j) + 1.0 / 128.0];
        for k in 0..4 {
            add([at(ring[k], TOP), at(ring[(k + 1) % 4], TOP), at(apex, TOP)]);
        }
    }
    mesh
}

/// #14933 may not go around #8051: a boolean step's cut that the source cleanup
/// opens is no better than a torn merged one, which stays with its record. An
/// opening's cut gets no such cleanup and is still preferred.
#[test]
fn a_boolean_cut_the_cleanup_would_open_is_not_preferred_14933() {
    let clipper = ClippingProcessor::with_unit_scale(0.001);
    let raw = plate_with_thin_triangles();
    assert!(clipper.closed_or_hairline(&raw), "the kernel's cut is closed");
    let mut torn = raw.clone();
    torn.indices.truncate(torn.indices.len() - 3);
    assert!(!clipper.closed_or_hairline(&torn), "the merged cut has a hole");
    let mut cleaned = raw.clone();
    crate::router::processing::scale_positions(&mut cleaned, 0.001);
    cleaned.clean_degenerate_exact_indexed();
    assert_eq!(cleaned.triangle_count(), raw.triangle_count() - 25);
    assert!(!ClosureVerdict::for_mesh(&cleaned).closed_enough_to_emit(), "the cleanup opens it");

    let step = clipper.raw_or_merged(raw.clone(), torn.clone(), false, false);
    assert_eq!(step.cut.indices, torn.indices);
    assert_eq!(step.closed, Some(false));
    assert!(step.spare.is_none());

    let opening = clipper.raw_or_merged(raw.clone(), torn, true, false);
    assert_eq!(opening.cut.indices, raw.indices);
    assert_eq!(opening.closed, Some(true));
    assert!(opening.spare.is_some());
}

/// #14933: compare the final beams against their pre-rescue boundaries.
/// Fewer unmatched uses cannot compensate for a new non-manifold edge.
#[cfg(not(any(feature = "csg_topology_gate", feature = "csg_manifold_gate")))]
#[test]
fn fine_arc_rescue_does_not_worsen_beam_edges() {
    assert_no_more_torn(&[
        ("S_Office_Integrated Design Archi", &[(510150, 110, 2), (796047, 85, 0)][..]),
        ("ISSUE_021_Mini Project", &[(21700, 184, 0)][..]),
    ]);
}

/// #14475: cut by solids with flush faces. The limits are the edges these had
/// when single corners were moved. Whole faces alone make the first five worse.
/// They close the last, a column of the kind the change is for (40 before).
#[cfg(not(any(feature = "csg_topology_gate", feature = "csg_manifold_gate")))]
#[test]
fn whole_flush_faces_do_not_worsen_steel_and_plasterboard() {
    assert_no_more_torn(&[("S_Office_Integrated Design Archi", &[
        (796047, 76, 0), (796414, 25, 0), (797639, 31, 4), (472469, 0, 0), (931749, 7, 0), (483899, 0, 0),
    ][..])]);
}

/// Panics if an element has more unmatched edge uses, or more edges with over
/// two uses, than its two limits.
#[cfg(not(any(feature = "csg_topology_gate", feature = "csg_manifold_gate")))]
fn assert_no_more_torn(files: &[(&str, &[(u32, i64, usize)])]) {
    use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
    use ifc_lite_core::{build_entity_index, EntityDecoder};

    let mut worse = Vec::new();
    for &(file, beams) in files {
        let Some(data) = ifc_lite_testkit::fixture_bytes(&format!("ara3d/{file}.ifc")) else { continue };
        let mut decoder = EntityDecoder::with_index(&data, build_entity_index(&data));
        let router = crate::GeometryRouter::with_units(&data, &mut decoder);
        for &(id, max_open, max_over) in beams {
            let beam = decoder.decode_by_id(id).unwrap();
            let mesh = router.process_element(&beam, &mut decoder).unwrap();
            let ledger = EdgeLedger::build(&mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
            assert!(!ledger.is_empty(), "#{id} lost its mesh");
            let open = ledger.unbalanced().map(|(_, _, n)| n).sum::<i64>();
            let over = ledger.multiplicity_defects().over_used;
            println!("#{id}: {open} open, {over} over-used");
            if open > max_open || over > max_over {
                worse.push((id, open, over));
            }
        }
    }
    assert!(worse.is_empty(), "{worse:?}");
}

/// #14933: two blocks touch along one edge. Its four uses cancel, but
/// passing this mesh to the next subtraction would give it a non-manifold host.
#[test]
fn a_balanced_four_use_edge_is_not_a_closed_rescue() {
    let clipper = ClippingProcessor::new();
    let mut mesh = block();
    mesh.merge(&tris_to_mesh(&box_mesh([1., 1., 0.], [2., 2., 1.])));
    assert!(clipper.closed_or_hairline(&mesh));
    assert_eq!(crate::mesh_check::edge_multiplicity_defects(&mesh).over_used, 1);
    assert!(!clipper.stays_closed(&mesh, &mesh));
}

/// #14933. Each of the sixteen strips along a side is thinner than the
/// cleanup grid. Together they span a real 0.125 mm gap between two caps.
#[test]
fn the_hairline_budget_does_not_certify_a_missing_band_14933() {
    use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};

    for unit in [1.0, 0.001] {
        let clipper = ClippingProcessor::with_unit_scale(unit);
        let mut plate = Mesh::new();
        for level in 0..=16 {
            for [x, y] in [[0., 0.], [1., 0.], [1., 1.], [0., 1.]] {
                let z = f64::from(level) / 128000.;
                plate.positions.extend([x, y, z].map(|v| (v / unit) as f32));
            }
        }
        plate.indices.extend([0, 2, 1, 0, 3, 2, 64, 65, 66, 64, 66, 67]);
        for ring in 0..16 {
            for corner in 0..4 {
                let a = 4 * ring + corner;
                let b = 4 * ring + (corner + 1) % 4;
                plate.indices.extend([a, b, b + 4, a, b + 4, a + 4]);
            }
        }
        let exact = |m: &Mesh| EdgeLedger::build(m, VertexKey::BitsZeroFolded, Degenerate::Reject);
        assert!(exact(&plate).strictly_paired());
        let mut caps = plate.clone();
        caps.indices.truncate(12);
        let mut cleaned = plate.clone();
        crate::router::processing::scale_positions(&mut cleaned, unit);
        cleaned.clean_degenerate_exact_indexed();
        assert_eq!(cleaned.indices, caps.indices);
        assert_eq!(exact(&cleaned).unbalanced().count(), 8);
        assert!(ClosureVerdict::for_mesh(&cleaned).closed_enough_to_emit());
        // The baseline is genuinely torn even on the closure grid.
        for xyz in caps.positions.chunks_exact_mut(3) {
            xyz[2] *= 16.;
        }
        assert!(!clipper.closed_or_hairline(&caps));
        assert!(!clipper.stays_closed(&plate, &caps), "unit {unit}");
    }
}

/// #14933: losing a whole solid leaves the other one perfectly closed.
#[test]
fn a_boolean_cut_cannot_lose_a_disconnected_cube_to_cleanup_14933() {
    use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};

    // Fan each triangle of a second 1 mm cube from its centroid. Even
    // along a face diagonal the base is only sqrt(2) / 128 mm (< 12 µm).
    let mut fan = Vec::new();
    for [a, b, c] in box_mesh([2.; 3], [3.; 3]) {
        let center = std::array::from_fn(|i| (a[i] + b[i] + c[i]) / 3.);
        for (p, q) in [(a, b), (b, c), (c, a)] {
            let point = |k| std::array::from_fn(|i| p[i] + (q[i] - p[i]) * f64::from(k) / 128.);
            for k in 0..128 {
                fan.push([center, point(k), point(k + 1)]);
            }
        }
    }
    let clipper = ClippingProcessor::with_unit_scale(0.001);
    let mut raw = block();
    raw.merge(&tris_to_mesh(&fan));
    let exact = |m: &Mesh| EdgeLedger::build(m, VertexKey::BitsZeroFolded, Degenerate::Reject);
    assert!(exact(&raw).strictly_paired());
    assert!(clipper.closed_or_hairline(&raw));

    let mut cleaned = raw.clone();
    crate::router::processing::scale_positions(&mut cleaned, 0.001);
    assert!(cleaned.needs_degenerate_cleanup());
    cleaned.clean_degenerate_exact_indexed();
    assert_eq!(cleaned.indices, block().indices);
    assert!(exact(&cleaned).strictly_paired());
    assert!(ClosureVerdict::for_mesh(&cleaned).closed_enough_to_emit());

    let mut merged = block();
    merged.merge(&tris_to_mesh(&box_mesh([2.; 3], [3.; 3])));
    assert!(clipper.stays_closed(&merged, &merged));
    merged.indices.truncate(merged.indices.len() - 3);
    assert!(!clipper.closed_or_hairline(&merged));
    let step = clipper.raw_or_merged(raw, merged, false, false);
    assert_eq!(step.closed, Some(false));
    assert!(step.spare.is_none());
}

/// #14763: dropping a 180 um end-stub leaves four to six open edges
/// that still pass hairline closure in wall-local frame yet lose measurable
/// volume and area; prefer the closed raw kernel cut while keeping a benign
/// collinear T-junction merged mesh untouched.
#[test]
fn raw_or_merged_recovers_raw_when_hairline_drops_thin_strip() {
    let clipper = ClippingProcessor::new();
    let v = [[0.0, 1.8e-4], [0.0, 0.0], [3.0, 0.0], [3.0, 0.125], [0.0, 0.125]];
    let b = v.map(|[x, y]| [x, y, 0.0]);
    let t = v.map(|[x, y]| [x, y, 3.0]);
    let mut raw_tris = vec![
        [b[0], b[2], b[1]], [b[0], b[3], b[2]], [b[0], b[4], b[3]],
        [t[0], t[1], t[2]], [t[0], t[2], t[3]], [t[0], t[3], t[4]],
    ];
    for i in 0..5 {
        let j = (i + 1) % 5;
        raw_tris.push([b[i], b[j], t[j]]);
        raw_tris.push([b[i], t[j], t[i]]);
    }
    let raw = tris_to_mesh(&raw_tris);
    // Losing the top sliver and half the side (3, 7) mimics the four-edge
    // mitre seam (#4692), but cuts two planes. Also lose the whole side
    // (6, 7), then the bottom sliver (0), leaving only long edges.
    for dropped in [&[3, 7][..], &[3, 6, 7], &[0, 3, 6, 7]] {
        let merged_tris: Vec<_> = raw_tris
            .iter()
            .enumerate()
            .filter(|(idx, _)| !dropped.contains(idx))
            .map(|(_, &tri)| tri)
            .collect();
        let merged = tris_to_mesh(&merged_tris);
        let merged_verdict = ClosureVerdict::for_mesh(&merged);
        assert!(!merged_verdict.is_directed_closed());
        assert!(merged_verdict.closed_enough_to_emit());

        let chosen = clipper.raw_or_merged(raw.clone(), merged, true, false);
        assert_eq!(chosen.cut.triangle_count(), raw.triangle_count(), "lost {dropped:?}");
        assert!(chosen.spare.is_some());
    }

    // Negative control: a collinear T-junction loses no area or volume and stays merged.
    let box_tris = box_mesh([0.0; 3], [3.0, 0.125, 3.0]);
    let mut tj_tris = box_tris.clone();
    let [p4, p5, p6] = tj_tris.remove(2);
    let mid = [1.5, 0.0, 3.0];
    tj_tris.push([p4, mid, p6]);
    tj_tris.push([mid, p5, p6]);
    let raw_box = tris_to_mesh(&box_tris);
    let tj = tris_to_mesh(&tj_tris);
    let tj_verdict = ClosureVerdict::for_mesh(&tj);
    assert!(!tj_verdict.is_directed_closed());
    assert!(tj_verdict.closed_enough_to_emit());

    let kept = clipper.raw_or_merged(raw_box, tj.clone(), true, false);
    assert_eq!(kept.cut.triangle_count(), tj.triangle_count());
    assert!(kept.spare.is_none());
}

/// #14763: retriangulating the cap can leave a planar slit with the same
/// four-edge imbalance as a shifted mitre corner. Keep the closed cut.
#[test]
fn raw_or_merged_recovers_a_retriangulated_planar_slit_14763() {
    let a = [1.5, 0.00018, 3.0];
    let c = [1.5, 0.0, 3.0];
    let mut sides = box_mesh([0.0; 3], [3.0, 0.125, 3.0]);
    let [b, d, e] = sides[2];
    let f = sides[3][2];
    // Split the front face's top edge D-B at C in both meshes.
    let [lo, _, _] = sides.remove(9);
    sides.extend([[lo, d, c], [lo, c, b]]);
    sides.drain(2..4);
    let mut raw = sides.clone();
    raw.extend([[b, c, f], [c, d, e], [c, e, a], [e, f, a], [f, c, a]]);
    sides.extend([[b, a, f], [a, d, e], [e, f, a]]);
    let raw = tris_to_mesh(&raw);
    let merged = tris_to_mesh(&sides);
    assert!(crate::mesh_check::directed_closed_exact(&raw));
    let verdict = ClosureVerdict::for_mesh(&merged);
    assert!(!verdict.is_directed_closed() && verdict.closed_enough_to_emit());
    let chosen = ClippingProcessor::new().raw_or_merged(raw, merged, true, false);
    assert!(crate::mesh_check::directed_closed_exact(&chosen.cut));
    assert!(chosen.spare.is_some());
}
