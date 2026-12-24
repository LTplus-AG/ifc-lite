// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A closed operand is still closed when it is cut (#14763).

use super::{array_bits, collinear_cap_prism, SourceHygiene};

/// The ears have an area here, and the walls need their edges (#14763).
#[test]
fn issue_14763_boolean_operand_keeps_thin_faces_that_close_it() {
    for copied_cap_edge in [false, true] {
        let original = collinear_cap_prism(2.0f32.powi(-20), copied_cap_edge);
        assert!(crate::exact_topology::strict_closed_mesh(&original), "premise: the prism is closed");
        let mut legacy = original.clone(); legacy.clean_degenerate();
        assert!(!crate::exact_topology::strict_closed_mesh(&legacy), "premise: without its ears it is open");
        let mut mesh = original.clone();
        SourceHygiene::BooleanOperand.apply(&mut mesh);
        assert_eq!(mesh.indices, original.indices, "copied edge {copied_cap_edge}: every triangle stays");
        assert_eq!(array_bits(&mesh.positions), array_bits(&original.positions));
        assert_eq!(array_bits(&mesh.normals), array_bits(&original.normals));
    }
}

/// A flat ear nobody can be split for goes, and with it every sliver of the
/// mesh: it is open either way, so each body gets the cleanup from before
/// #14763. For one whose flat ears are split off that is still the split.
#[test]
fn issue_14763_boolean_operand_with_a_hole_it_cannot_close_keeps_legacy_cleanup() {
    let thin = 2.0f32.powi(-20);
    let mut mesh = crate::Mesh::new();
    let mut expected: Vec<u32> = Vec::new();
    let bodies = [collinear_cap_prism(0.0, true), collinear_cap_prism(thin, false), collinear_cap_prism(0.0, false)];
    for (k, body) in bodies.into_iter().enumerate() {
        let mut alone = body.clone();
        if k == 2 { SourceHygiene::BooleanOperand.apply(&mut alone) } else { alone.clean_degenerate() }
        assert_eq!(alone.indices.len(), [30, 30, 36][k], "premise: body {k} on its own");
        let base = mesh.vertex_count() as u32;
        expected.extend(alone.indices.iter().map(|i| i + base));
        mesh.indices.extend(body.indices.iter().map(|i| i + base));
        mesh.positions.extend(body.positions.chunks_exact(3).flat_map(|p| [p[0] + 5.0 * k as f32, p[1], p[2]]));
        mesh.normals.extend(&body.normals);
    }
    let vertices = mesh.vertex_count();
    SourceHygiene::BooleanOperand.apply(&mut mesh);
    assert_eq!(mesh.indices, expected);
    assert_eq!(mesh.vertex_count(), vertices, "no vertex is added");
}
