// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #15031: thin-triangle cleanup must not open a closed
//! solid where more than two triangles meet at an edge (for example four
//! triangles, two thin in one direction and two ordinary in the opposite
//! direction).

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use ifc_lite_testkit::step_file;

fn push_tri(mesh: &mut Mesh, a: [f32; 3], b: [f32; 3], c: [f32; 3]) {
    let base = mesh.vertex_count() as u32;
    for p in [a, b, c] {
        mesh.positions.extend_from_slice(&p);
        mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }
    mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
}

/// Outward-wound closed prism with a sub-grid thin bevel step along the
/// `6.0751 mm` vertical edge `(0,0,0)-(0,0,z_height)`. Every edge cancels
/// `(1, 1)` on a single copy and `(k, k)` when `k` copies are merged.
fn push_bevelled_prism(mesh: &mut Mesh, step: f32, z_height: f32, neg_zero: bool) {
    let z0 = if neg_zero { -0.0_f32 } else { 0.0_f32 };
    let y0 = if neg_zero { -0.0_f32 } else { 0.0_f32 };
    let pts = [
        [0.0, y0, z0],
        [step, y0, z0],
        [0.006, 0.001, z0],
        [0.0, 0.006, z0],
        [0.0, y0, z_height],
        [step, y0, z_height],
        [0.006, 0.001, z_height],
        [0.0, 0.006, z_height],
    ];
    let base = mesh.vertex_count() as u32;
    for p in pts {
        mesh.positions.extend_from_slice(&p);
        mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }
    let tris: [[u32; 3]; 12] = [
        [0, 3, 2], // bottom ordinary
        [0, 2, 1], // bottom thin
        [4, 6, 7], // top ordinary
        [4, 5, 6], // top thin
        [0, 1, 5], // bevel thin
        [0, 5, 4], // bevel thin
        [1, 2, 6], // side ordinary
        [1, 6, 5], // side ordinary
        [2, 3, 7], // side ordinary
        [2, 7, 6], // side ordinary
        [3, 0, 4], // side ordinary
        [3, 4, 7], // side ordinary
    ];
    for t in tris {
        mesh.indices.extend_from_slice(&t.map(|i| i + base));
    }
}

/// Outward-wound closed prism with a 3-segment thin strip (`3 µm` per step)
/// whose middle segment touches only other thin triangles.
fn push_three_step_strip_prism(mesh: &mut Mesh) {
    let base_ring: [[f32; 2]; 6] = [
        [0.0, 0.0],
        [3.0e-6, 0.0],
        [6.0e-6, 0.0],
        [9.0e-6, 0.0],
        [0.01, 0.002],
        [0.0, 0.01],
    ];
    let z = 0.01_f32;
    let base = mesh.vertex_count() as u32;
    for &[x, y] in &base_ring {
        mesh.positions.extend_from_slice(&[x, y, 0.0]);
        mesh.normals.extend_from_slice(&[0.0, 0.0, -1.0]);
    }
    for &[x, y] in &base_ring {
        mesh.positions.extend_from_slice(&[x, y, z]);
        mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }
    // Bottom cap fan from C (index 4), outward -Z:
    for [a, b, c] in [[0u32, 5, 4], [0, 4, 1], [1, 4, 2], [2, 4, 3]] {
        mesh.indices.extend_from_slice(&[base + a, base + b, base + c]);
    }
    // Top cap fan from C' (index 10), outward +Z:
    for [a, b, c] in [[6u32, 10, 11], [6, 7, 10], [7, 8, 10], [8, 9, 10]] {
        mesh.indices.extend_from_slice(&[base + a, base + b, base + c]);
    }
    // Six side quads, outward CCW:
    for i in 0..6u32 {
        let j = (i + 1) % 6;
        let (a, b, b1, a1) = (base + i, base + j, base + 6 + j, base + 6 + i);
        mesh.indices.extend_from_slice(&[a, b, b1, a, b1, a1]);
    }
}

/// Outward-wound closed triangular prism with an exact-collinear corner `m_x`
/// on the `A(0,0)-C(0.01,0)` edge.
fn push_collinear_edge_prism(mesh: &mut Mesh, m_x: f32) {
    let pts = [
        [0.0, 0.0, 0.0],  // 0: A
        [m_x, 0.0, 0.0],  // 1: M (collinear on A-C)
        [0.01, 0.0, 0.0], // 2: C
        [0.0, 0.01, 0.0], // 3: D
        [0.0, 0.0, 0.01], // 4: A'
        [m_x, 0.0, 0.01], // 5: M'
        [0.01, 0.0, 0.01], // 6: C'
        [0.0, 0.01, 0.01], // 7: D'
    ];
    let base = mesh.vertex_count() as u32;
    for p in pts {
        mesh.positions.extend_from_slice(&p);
        mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }
    let tris: [[u32; 3]; 12] = [
        [0, 3, 2], // bottom ordinary
        [0, 2, 1], // bottom exact-collinear sliver
        [4, 6, 7], // top ordinary
        [4, 5, 6], // top exact-collinear sliver
        [0, 1, 5],
        [0, 5, 4],
        [1, 2, 6],
        [1, 6, 5],
        [2, 3, 7],
        [2, 7, 6],
        [3, 0, 4],
        [3, 4, 7],
    ];
    for t in tris {
        mesh.indices.extend_from_slice(&t.map(|i| i + base));
    }
}

fn exact_ledger(mesh: &Mesh) -> EdgeLedger {
    EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipEdge)
}

#[test]
fn issue_15031_four_triangles_at_edge_stays_closed() {
    for step in [5.0e-10_f32, 5.0e-6_f32] {
        let mut mesh = Mesh::new();
        push_bevelled_prism(&mut mesh, step, 0.006_075_1, false);
        push_bevelled_prism(&mut mesh, step, 0.006_075_1, false);
        let before = exact_ledger(&mesh);
        assert!(before.directed_closed(), "premise: closed before cleanup (step={step})");
        assert!(
            before.multiplicity_defects().over_used > 0,
            "premise: four triangles meet at shared edges (step={step})"
        );

        mesh.clean_degenerate_watertight();
        let after = exact_ledger(&mesh);
        assert!(
            after.directed_closed(),
            "cleanup opened {} edges on a closed four-triangle-per-edge solid (step={step})",
            after.unbalanced().count()
        );
        assert_eq!(mesh.triangle_count(), 24);
    }
}

#[test]
fn issue_15031_mixed_split_on_shared_tetrahedron_edge_stays_closed() {
    // ABM can split the faces across AB at M, but N lies too close to A.
    // Taking that split alone consumes AB and opens AM, BM, AV, BN and NV,
    // all of which already existed with one use in each direction.
    let a = [0.0, 0.0, 0.0];
    let b = [1.0, 0.0, 0.0];
    let m = [0.5, 5.0e-6, 0.0];
    let u = [0.0, 0.0, -1.0];
    let n = [5.0e-6, -5.0e-6, 0.0];
    let v = [0.0, 0.0, 1.0];
    let mut mesh = Mesh::new();
    for (c, d) in [(m, u), (n, v)] {
        push_tri(&mut mesh, a, b, c);
        push_tri(&mut mesh, b, a, d);
        push_tri(&mut mesh, c, b, d);
        push_tri(&mut mesh, a, c, d);
    }
    let before = exact_ledger(&mesh);
    assert!(before.directed_closed());
    assert_eq!(before.multiplicity_defects().over_used, 1, "only AB is shared");

    mesh.clean_degenerate_watertight();
    let after = exact_ledger(&mesh);
    assert!(mesh.triangle_count() > 0);
    assert!(
        after.directed_closed(),
        "mixed split opened {} sides of two closed tetrahedra",
        after.unbalanced().count()
    );
}

#[test]
fn issue_15031_two_items_sharing_faces_via_router_stays_closed() {
    let pts: [[f64; 3]; 8] = [
        [0.0, 0.0, 0.0],
        [5.0e-6, 0.0, 0.0],
        [0.006, 0.001, 0.0],
        [0.0, 0.006, 0.0],
        [0.0, 0.0, 0.006_075_1],
        [5.0e-6, 0.0, 0.006_075_1],
        [0.006, 0.001, 0.006_075_1],
        [0.0, 0.006, 0.006_075_1],
    ];
    let tris: [[usize; 3]; 12] = [
        [0, 3, 2],
        [0, 2, 1],
        [4, 6, 7],
        [4, 5, 6],
        [0, 1, 5],
        [0, 5, 4],
        [1, 2, 6],
        [1, 6, 5],
        [2, 3, 7],
        [2, 7, 6],
        [3, 0, 4],
        [3, 4, 7],
    ];
    let mut lines: Vec<String> = vec![
        "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#2=IFCUNITASSIGNMENT((#1));".into(),
        "#3=IFCCARTESIANPOINT((0.,0.,0.));".into(),
        "#4=IFCAXIS2PLACEMENT3D(#3,$,$);".into(),
        "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-9,#4,$);".into(),
        "#6=IFCPROJECT('0000000000000000000006',$,'p',$,$,$,$,(#5),#2);".into(),
    ];
    for (idx, p) in pts.iter().enumerate() {
        lines.push(format!("#{}=IFCCARTESIANPOINT(({:?},{:?},{:?}));", 10 + idx, p[0], p[1], p[2]));
    }
    let mut brep_ids = Vec::new();
    let mut next_id = 100usize;
    for _ in 0..2 {
        let mut face_ids = Vec::new();
        for t in tris {
            let loop_id = next_id;
            let bound_id = next_id + 1;
            let face_id = next_id + 2;
            next_id += 3;
            lines.push(format!(
                "#{loop_id}=IFCPOLYLOOP((#{},#{},#{}));",
                10 + t[0],
                10 + t[1],
                10 + t[2]
            ));
            lines.push(format!("#{bound_id}=IFCFACEOUTERBOUND(#{loop_id},.T.);"));
            lines.push(format!("#{face_id}=IFCFACE((#{bound_id}));"));
            face_ids.push(format!("#{face_id}"));
        }
        let shell_id = next_id;
        let brep_id = next_id + 1;
        next_id += 2;
        lines.push(format!("#{shell_id}=IFCCLOSEDSHELL(({}));", face_ids.join(",")));
        lines.push(format!("#{brep_id}=IFCFACETEDBREP(#{shell_id});"));
        brep_ids.push(format!("#{brep_id}"));
    }
    let rep_id = next_id;
    let shape_id = next_id + 1;
    let place_id = next_id + 2;
    let fitting_id = next_id + 3;
    lines.push(format!("#{rep_id}=IFCSHAPEREPRESENTATION(#5,'Body','Brep',({}));", brep_ids.join(",")));
    lines.push(format!("#{shape_id}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{rep_id}));"));
    lines.push(format!("#{place_id}=IFCLOCALPLACEMENT($,#4);"));
    lines.push(format!(
        "#{fitting_id}=IFCFLOWFITTING('0000000000000000001503',$,'Fitting',$,$,#{place_id},#{shape_id},$);"
    ));

    let content = step_file("IFC4", &lines);
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    let router = GeometryRouter::with_units(&content, &mut decoder);
    let fitting = decoder.decode_by_id(fitting_id as u32).expect("decode fitting");
    let mesh = router.process_element(&fitting, &mut decoder).expect("mesh fitting");
    assert_eq!(mesh.triangle_count(), 24, "both items keep their thin bevel faces");
    let after = exact_ledger(&mesh);
    assert!(
        after.directed_closed(),
        "two shared-face brep items in one IfcFlowFitting opened {} edges",
        after.unbalanced().count()
    );
}

#[test]
fn issue_15031_six_triangles_strip_and_neg_zero_stay_closed() {
    // 6 triangles per edge: (3, 3)
    let mut tripled = Mesh::new();
    for _ in 0..3 {
        push_bevelled_prism(&mut tripled, 5.0e-6, 0.006_075_1, false);
    }
    assert!(exact_ledger(&tripled).directed_closed());
    tripled.clean_degenerate_watertight();
    assert!(
        exact_ledger(&tripled).directed_closed(),
        "six-triangle-per-edge closed solid must stay closed"
    );

    // 3-step thin strip on a doubled closed prism (multi-round propagation)
    let mut strip = Mesh::new();
    push_three_step_strip_prism(&mut strip);
    push_three_step_strip_prism(&mut strip);
    assert!(exact_ledger(&strip).directed_closed());
    strip.clean_degenerate_watertight();
    assert!(
        exact_ledger(&strip).directed_closed(),
        "multi-sliver thin strip on a doubled closed prism must stay closed"
    );

    // Mirrored -0.0 / +0.0 vertex spelling across the two copies
    let mut signed_zero = Mesh::new();
    push_bevelled_prism(&mut signed_zero, 5.0e-6, 0.006_075_1, false);
    push_bevelled_prism(&mut signed_zero, 5.0e-6, 0.006_075_1, true);
    assert!(exact_ledger(&signed_zero).directed_closed());
    signed_zero.clean_degenerate_watertight();
    assert!(
        exact_ledger(&signed_zero).directed_closed(),
        "negative-zero coordinate spelling must still pair four-triangle edges"
    );
}

#[test]
fn issue_15031_exact_collinear_non_splittable_four_triangle_edge_stays_closed() {
    let mut mesh = Mesh::new();
    push_collinear_edge_prism(&mut mesh, 5.0e-6);
    push_collinear_edge_prism(&mut mesh, 5.0e-6);
    assert!(exact_ledger(&mesh).directed_closed());

    mesh.clean_degenerate_watertight();
    let after = exact_ledger(&mesh);
    assert!(
        after.directed_closed(),
        "non-splittable exact-collinear slivers on four-triangle edges opened {} edges",
        after.unbalanced().count()
    );
}

#[test]
fn issue_15031_controls_loose_flap_opposing_pair_and_tjunction_still_cleaned() {
    // Control A: opposing thin pair on a closed box ((2, 2) -> (1, 1)) stays dropped.
    let mut with_pair = Mesh::new();
    let corners = [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [1.0, 1.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 1.0],
        [1.0, 1.0, 1.0],
        [0.0, 1.0, 1.0],
    ];
    let cube_tris = [
        [0, 3, 2], [0, 2, 1],
        [4, 5, 6], [4, 6, 7],
        [0, 1, 5], [0, 5, 4],
        [1, 2, 6], [1, 6, 5],
        [2, 3, 7], [2, 7, 6],
        [3, 0, 4], [3, 4, 7],
    ];
    for t in cube_tris {
        push_tri(&mut with_pair, corners[t[0]], corners[t[1]], corners[t[2]]);
    }
    push_tri(&mut with_pair, [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.5, 5.0e-6, 0.0]);
    push_tri(&mut with_pair, [1.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.5, 5.0e-6, 0.0]);
    assert!(exact_ledger(&with_pair).directed_closed());
    with_pair.clean_degenerate_watertight();
    assert_eq!(with_pair.triangle_count(), 12, "opposing thin pair must still be dropped");
    assert!(exact_ledger(&with_pair).directed_closed());

    // Control B: loose doubled thin border strip on an open doubled sheet stays dropped.
    let mut sheet = Mesh::new();
    for _ in 0..2 {
        push_tri(&mut sheet, [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.5, 1.0, 0.0]);
        push_tri(&mut sheet, [1.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.5, -5.0e-6, 0.0]);
    }
    let open_before = exact_ledger(&sheet).unbalanced().count();
    assert_eq!(open_before, 4);
    sheet.clean_degenerate_watertight();
    assert_eq!(sheet.triangle_count(), 2, "loose doubled border strip must still be dropped");
    assert_eq!(exact_ledger(&sheet).unbalanced().count(), 3);

    // Control C: splittable collinear T-junction on a doubled closed prism still splits cleanly.
    let mut tj = Mesh::new();
    push_collinear_edge_prism(&mut tj, 0.005);
    push_collinear_edge_prism(&mut tj, 0.005);
    assert!(exact_ledger(&tj).directed_closed());
    tj.clean_degenerate_watertight();
    assert!(exact_ledger(&tj).directed_closed());
    for tri in tj.indices.chunks_exact(3) {
        let p = [tri[0], tri[1], tri[2]].map(|i| {
            let b = i as usize * 3;
            [
                f64::from(tj.positions[b]),
                f64::from(tj.positions[b + 1]),
                f64::from(tj.positions[b + 2]),
            ]
        });
        let ab = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
        let ac = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
        let cross = [
            ab[1] * ac[2] - ab[2] * ac[1],
            ab[2] * ac[0] - ab[0] * ac[2],
            ab[0] * ac[1] - ab[1] * ac[0],
        ];
        let area2 = (cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2]).sqrt();
        assert!(area2 > 1.0e-7, "splittable collinear slivers must be replaced by positive splits");
    }

    // Control D: #15102 restores the four unsplittable faces on a single prism.
    let mut single = Mesh::new();
    push_bevelled_prism(&mut single, 5.0e-6, 0.006_075_1, false);
    assert_eq!(exact_ledger(&single).multiplicity_defects().over_used, 0);
    single.clean_degenerate_watertight();
    assert_eq!(single.triangle_count(), 12, "the narrow step must stay intact");
    assert!(exact_ledger(&single).directed_closed());
}
