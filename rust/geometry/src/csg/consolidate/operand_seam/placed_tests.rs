// SPDX-License-Identifier: MPL-2.0

use super::coarse::{tests::plate, FINE, MILLIMETRE};
use super::{shell_count, signed_volume, strict_closed_mesh, surface_area, Mesh};
use crate::csg::ClippingProcessor;

// At 0.1 mm the two skins are distinct, but at 1 mm their diagonals
// coincide. Keep a corner in the centre cell so a midpoint cannot work.
fn board(offset: f32) -> Mesh {
    let mut part = plate(false, false);
    for p in part.positions.as_chunks_mut::<3>().0 {
        *p = p.map(|x| x * 0.001);
        p[0] += offset;
    }
    part.positions.extend([offset + 0.05, 0.05, 0.11]);
    part.normals.extend([0.0; 3]);
    part
}

#[test]
fn four_balanced_millimetre_aliases_keep_the_fine_mesh_and_all_shells_14671() {
    let mut mesh = board(0.0);
    for offset in [1.0, 2.0, 3.0] {
        let part = board(offset);
        let base = mesh.vertex_count() as u32;
        mesh.positions.extend(part.positions);
        mesh.normals.extend(part.normals);
        mesh.indices
            .extend(part.indices.into_iter().map(|v| v + base));
    }
    let coarse = MILLIMETRE.ledger(&mesh, 1.0);
    assert!(coarse.directed_closed());
    assert_eq!(coarse.multiplicity_defects().over_used, 4);
    assert!(strict_closed_mesh(&mesh) && FINE.ledger(&mesh, 1.0).strictly_paired());
    let before = mesh.clone();
    ClippingProcessor::separate_uncut_skin_edges(&mut mesh);
    assert_eq!(shell_count(&mesh), 4);
    assert!(mesh.positions.starts_with(&before.positions));
    assert_eq!(mesh.triangle_count(), before.triangle_count() + 8);
    assert!(strict_closed_mesh(&mesh));
    for grid in [FINE, MILLIMETRE] {
        let edges = grid.ledger(&mesh, 1.0);
        assert!(!edges.is_empty() && edges.strictly_paired());
    }
    let area = surface_area(&before).unwrap();
    let volume = signed_volume(&before);
    assert!((surface_area(&mesh).unwrap() - area).abs() <= area * f64::from(f32::EPSILON));
    assert!((signed_volume(&mesh) - volume).abs() <= volume * f64::from(f32::EPSILON));
    let indices = mesh.indices.clone();
    ClippingProcessor::separate_uncut_skin_edges(&mut mesh);
    assert_eq!(mesh.indices, indices);
}

#[test]
fn a_protected_face_keeps_its_index_and_each_side_keeps_its_normals_14671() {
    let mut mesh = board(0.0);
    mesh.restored_needles.push(0);
    let protected = mesh.indices[..3].to_vec();
    mesh.normals[12..15].copy_from_slice(&[1., 0., 0.]);
    mesh.normals[18..21].copy_from_slice(&[0., 1., 0.]);
    let old_len = mesh.normals.len();
    ClippingProcessor::separate_uncut_skin_edges(&mut mesh);
    assert!(MILLIMETRE.ledger(&mesh, 1.0).strictly_paired());
    assert_eq!(mesh.restored_needles, [0]);
    assert_eq!(mesh.indices[..3], protected);
    assert_eq!(mesh.normals.len(), old_len + 6);
    for n in mesh.normals[old_len..].chunks_exact(3) {
        assert!(n[0] > 0.0 && n[1] > 0.0 && n[2] == 0.0);
        assert!((n[0].hypot(n[1]) - 1.0).abs() <= f32::EPSILON);
    }
    let mut blocked = board(0.0);
    blocked.instance_meta = Some(crate::InstanceMeta::instanceable(17, None));
    blocked.restored_needles.extend([0, 2]);
    let indices = blocked.indices.clone();
    ClippingProcessor::separate_uncut_skin_edges(&mut blocked);
    assert_eq!(blocked.indices, indices);
    assert_eq!(blocked.instance_meta.unwrap().rep_identity, 17);
}

// Three corners in one millimetre cell. Only the last two are within 0.1 mm
// of each other. The skin test must see them whichever corner is stored first.
#[test]
fn a_close_pair_is_seen_in_every_storage_order_14671() {
    let corners = [0.11001_f32, 0.11041, 0.11047].map(|x| [x, 0.0, 0.0]);
    let skins = |order: &[usize]| {
        let mut mesh = Mesh::new();
        for &i in order {
            mesh.positions.extend(corners[i]);
        }
        ClippingProcessor::has_close_skins(&mesh)
    };
    for i in [1, 2] {
        assert_eq!(MILLIMETRE.point(corners[0]), MILLIMETRE.point(corners[i]));
        assert_ne!(FINE.point(corners[0]), FINE.point(corners[i]));
        assert!(!skins(&[0, i]) && !skins(&[i, 0]));
    }
    assert_ne!(FINE.point(corners[1]), FINE.point(corners[2]));
    for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
        assert!(skins(&order), "{order:?}");
    }
    // A repeated corner, as every hard edge has, is not a second skin.
    assert!(!skins(&[0, 1, 0, 1, 1]));
}
