// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for `extrusion.rs` and `extrusion_loft.rs`, split out per the
//! house pattern (`AGENTS.md`).

use super::*;
use crate::extrusion_generic::is_approximately_circular_profile;
use crate::extrusion_loft::resample_loop;
use crate::profile::create_rectangle;
use nalgebra::Point2;

#[test]
fn test_extrude_rectangle() {
    let profile = create_rectangle(10.0, 5.0);
    let mesh = extrude_profile(&profile, 20.0, None).unwrap();

    // Should have vertices for top, bottom, and sides
    assert!(mesh.vertex_count() > 0);
    assert!(mesh.triangle_count() > 0);

    // Check bounds
    let (min, max) = mesh.bounds();
    assert!((min.x - -5.0).abs() < 0.01);
    assert!((max.x - 5.0).abs() < 0.01);
    assert!((min.y - -2.5).abs() < 0.01);
    assert!((max.y - 2.5).abs() < 0.01);
    assert!((min.z - 0.0).abs() < 0.01);
    assert!((max.z - 20.0).abs() < 0.01);
}

#[test]
fn test_extrude_with_transform() {
    let profile = create_rectangle(10.0, 5.0);

    // Translation transform
    let transform = Matrix4::new_translation(&Vector3::new(100.0, 200.0, 300.0));

    let mesh = extrude_profile(&profile, 20.0, Some(transform)).unwrap();

    // Check bounds are transformed
    let (min, max) = mesh.bounds();
    assert!((min.x - 95.0).abs() < 0.01); // -5 + 100
    assert!((max.x - 105.0).abs() < 0.01); // 5 + 100
    assert!((min.y - 197.5).abs() < 0.01); // -2.5 + 200
    assert!((max.y - 202.5).abs() < 0.01); // 2.5 + 200
    assert!((min.z - 300.0).abs() < 0.01); // 0 + 300
    assert!((max.z - 320.0).abs() < 0.01); // 20 + 300
}

/// Assert every flat (non-cap) side-wall normal points away from the mesh's
/// XY centroid — i.e. outward, not into the solid.
fn assert_side_walls_outward(mesh: &Mesh) {
    let vc = mesh.vertex_count();
    let (mut cx, mut cy) = (0.0f32, 0.0f32);
    for i in 0..vc {
        cx += mesh.positions[i * 3];
        cy += mesh.positions[i * 3 + 1];
    }
    cx /= vc as f32;
    cy /= vc as f32;

    let mut checked = 0;
    for i in 0..vc {
        let nz = mesh.normals[i * 3 + 2];
        if nz.abs() >= 0.5 {
            continue; // cap vertex (normal ~ ±Z), not a side wall
        }
        let nx = mesh.normals[i * 3];
        let ny = mesh.normals[i * 3 + 1];
        let rx = mesh.positions[i * 3] - cx;
        let ry = mesh.positions[i * 3 + 1] - cy;
        let dot = nx * rx + ny * ry;
        assert!(
            dot > 0.0,
            "side-wall normal points inward at vertex {i}: n=({nx},{ny}) r=({rx},{ry}) dot={dot}"
        );
        checked += 1;
    }
    assert!(checked > 0, "expected side-wall vertices to check");
}

#[test]
fn test_side_wall_normals_outward_ccw_profile() {
    // create_rectangle is CCW. Before #1006-follow-up these side-wall normals
    // pointed inward (the AC20-FZK-Haus roof slab shaded inside-out).
    let profile = create_rectangle(10.0, 6.0);
    let mesh = extrude_profile(&profile, 4.0, None).unwrap();
    assert_side_walls_outward(&mesh);
}

#[test]
fn test_side_wall_normals_outward_cw_profile() {
    // The same rectangle wound clockwise. This was the previously-correct
    // case; the fix must keep CW outer walls outward (no sign regression).
    let mut pts = create_rectangle(10.0, 6.0).outer;
    pts.reverse();
    let profile = Profile2D::new(pts);
    let mesh = extrude_profile(&profile, 4.0, None).unwrap();
    assert_side_walls_outward(&mesh);
}

#[test]
fn test_extrude_circle() {
    use crate::profile::create_circle;
    use crate::tessellation::TessellationQuality;

    let profile = create_circle(5.0, None, TessellationQuality::Medium);
    let mesh = extrude_profile(&profile, 10.0, None).unwrap();

    assert!(mesh.vertex_count() > 0);
    assert!(mesh.triangle_count() > 0);

    // Check it's roughly cylindrical
    let (min, max) = mesh.bounds();
    assert!((min.x - -5.0).abs() < 0.1);
    assert!((max.x - 5.0).abs() < 0.1);
    assert!((min.y - -5.0).abs() < 0.1);
    assert!((max.y - 5.0).abs() < 0.1);
}

#[test]
fn test_extrude_hollow_circle() {
    use crate::profile::create_circle;
    use crate::tessellation::TessellationQuality;

    let profile = create_circle(10.0, Some(5.0), TessellationQuality::Medium);
    let mesh = extrude_profile(&profile, 15.0, None).unwrap();

    // Hollow circle should have more triangles than solid
    assert!(mesh.triangle_count() > 20);
}

#[test]
fn test_invalid_depth() {
    let profile = create_rectangle(10.0, 5.0);
    let result = extrude_profile(&profile, -1.0, None);
    assert!(result.is_err());
}

#[test]
fn test_circular_profile_detection() {
    use crate::profile::create_circle;
    use crate::tessellation::TessellationQuality;

    // Radius is chosen so `calculate_circle_segments` produces ≥20 points
    // (the threshold raised in #424 to stop 12-point I-beam profiles from
    // being smooth-shaded as circles). At r=10, segments = ceil(√10 * 8) = 26.
    let circle = create_circle(10.0, None, TessellationQuality::Medium);
    assert!(
        circle.outer.len() >= 20,
        "test setup expects ≥20 segments to pass the heuristic threshold; got {}",
        circle.outer.len()
    );
    let mut cx = 0.0;
    let mut cy = 0.0;
    for p in &circle.outer {
        cx += p.x;
        cy += p.y;
    }
    cx /= circle.outer.len() as f64;
    cy /= circle.outer.len() as f64;

    assert!(is_approximately_circular_profile(&circle.outer, cx, cy));
}

#[test]
fn test_rectangular_profile_not_detected_as_circular() {
    let rect = create_rectangle(10.0, 5.0);
    let mut cx = 0.0;
    let mut cy = 0.0;
    for p in &rect.outer {
        cx += p.x;
        cy += p.y;
    }
    cx /= rect.outer.len() as f64;
    cy /= rect.outer.len() as f64;

    assert!(!is_approximately_circular_profile(&rect.outer, cx, cy));
}

#[test]
fn test_lofted_extrusion_rectangle_to_rectangle() {
    // Start: 200x200 (centered at origin), End: 200x600 — matches the IFC
    // sample in issue #628. With Depth=2000 the bounds should be
    // (±100, -100..-100→±300, 0..2000). Caps differ in size so the side
    // walls slope outward in Y.
    let start = create_rectangle(200.0, 200.0);
    let end = create_rectangle(200.0, 600.0);
    let mesh = extrude_profile_lofted(&start, &end, 2000.0, None).unwrap();

    assert!(!mesh.is_empty());
    let (min, max) = mesh.bounds();
    assert!((min.x - -100.0).abs() < 0.01, "min.x = {}", min.x);
    assert!((max.x - 100.0).abs() < 0.01, "max.x = {}", max.x);
    // At the top the rectangle is 600 tall so reaches ±300
    assert!((min.y - -300.0).abs() < 0.01, "min.y = {}", min.y);
    assert!((max.y - 300.0).abs() < 0.01, "max.y = {}", max.y);
    assert!((min.z - 0.0).abs() < 0.01);
    assert!((max.z - 2000.0).abs() < 0.01);
}

#[test]
fn test_lofted_side_walls_not_vertical_when_profiles_differ() {
    // For a tapering quad, side normals must have a non-zero Z component
    // (otherwise the cap and side normals collide and shading goes wrong).
    let start = create_rectangle(200.0, 200.0);
    let end = create_rectangle(200.0, 600.0);
    let mesh = extrude_profile_lofted(&start, &end, 2000.0, None).unwrap();

    // Skip the cap normals (first start_tri + end_tri vertices). At least
    // one side-wall vertex must have |nz| > 0 because the wall is sloped.
    let mut has_sloped_normal = false;
    for chunk in mesh.normals.chunks_exact(3) {
        if chunk[2].abs() > 1e-3 && chunk[2].abs() < 0.9999 {
            has_sloped_normal = true;
            break;
        }
    }
    assert!(
        has_sloped_normal,
        "expected at least one side-wall normal with sloped Z component"
    );
}

#[test]
fn test_lofted_outer_normals_match_uniform_extrusion_convention() {
    // In the untapered limit (start == end), the lofted side-wall normals
    // must match the convention used by the uniform `extrude_profile`:
    // the radial component (in XY) points outward from the profile center.
    // Without this, tapered faces shade inverted vs regular extrusions.
    let rect = create_rectangle(200.0, 200.0);
    let lofted = extrude_profile_lofted(&rect, &rect, 1000.0, None).unwrap();
    let uniform = extrude_profile(&rect, 1000.0, None).unwrap();

    // Sample the bottom-left side-wall vertex (x = -100, y = -100, z = 0)
    // and check the XY normal sign on both meshes.
    fn radial_sign_at(mesh: &Mesh, x: f32, y: f32) -> Option<(f32, f32)> {
        for i in 0..mesh.vertex_count() {
            let px = mesh.positions[i * 3];
            let py = mesh.positions[i * 3 + 1];
            let pz = mesh.positions[i * 3 + 2];
            if (px - x).abs() < 0.5 && (py - y).abs() < 0.5 && pz < 0.5 {
                let nx = mesh.normals[i * 3];
                let ny = mesh.normals[i * 3 + 1];
                if nx.abs() > 0.1 || ny.abs() > 0.1 {
                    return Some((nx, ny));
                }
            }
        }
        None
    }
    let lofted_n = radial_sign_at(&lofted, -100.0, -100.0)
        .expect("lofted: no side-wall vertex at (-100, -100, 0)");
    let uniform_n = radial_sign_at(&uniform, -100.0, -100.0)
        .expect("uniform: no side-wall vertex at (-100, -100, 0)");
    assert!(
        lofted_n.0.signum() == uniform_n.0.signum()
            || lofted_n.1.signum() == uniform_n.1.signum(),
        "lofted normal {:?} disagrees with uniform normal {:?}",
        lofted_n,
        uniform_n,
    );
}

#[test]
fn test_lofted_extrusion_invalid_depth() {
    let start = create_rectangle(10.0, 10.0);
    let end = create_rectangle(10.0, 20.0);
    assert!(extrude_profile_lofted(&start, &end, 0.0, None).is_err());
    assert!(extrude_profile_lofted(&start, &end, -1.0, None).is_err());
}

#[test]
fn probe_lofted_hole_normal_vs_uniform_hole_normal() {
    // Untapered loft (start == end) with a hole must agree with uniform
    // extrusion's hole side-wall normal direction (into the void).
    let mut outer = create_rectangle(200.0, 200.0);
    let mut hole = vec![
        Point2::new(-50.0, -50.0),
        Point2::new(-50.0, 50.0),
        Point2::new(50.0, 50.0),
        Point2::new(50.0, -50.0),
    ];
    hole.reverse(); // CW per Profile2D::add_hole contract
    outer.add_hole(hole.clone());

    let uniform = extrude_profile(&outer, 1000.0, None).unwrap();
    let lofted = extrude_profile_lofted(&outer, &outer, 1000.0, None).unwrap();

    fn radial_sign_at(mesh: &Mesh, x: f32, y: f32) -> Option<(f32, f32)> {
        for i in 0..mesh.vertex_count() {
            let px = mesh.positions[i * 3];
            let py = mesh.positions[i * 3 + 1];
            let pz = mesh.positions[i * 3 + 2];
            if (px - x).abs() < 0.5 && (py - y).abs() < 0.5 && pz < 0.5 {
                let nx = mesh.normals[i * 3];
                let ny = mesh.normals[i * 3 + 1];
                if nx.abs() > 0.1 || ny.abs() > 0.1 {
                    return Some((nx, ny));
                }
            }
        }
        None
    }
    let u = radial_sign_at(&uniform, -50.0, -50.0).expect("uniform hole vertex");
    let l = radial_sign_at(&lofted, -50.0, -50.0).expect("lofted hole vertex");
    // Same physical construction (untapered loft == uniform extrusion), so
    // the two independently-computed normals must point the same way: a
    // positive dot product, not merely matching per-component signs (which
    // a harmless +0.0/-0.0 pair can fail spuriously).
    let dot = u.0 * l.0 + u.1 * l.1;
    assert!(
        dot > 0.0,
        "lofted hole normal {:?} disagrees with uniform hole normal {:?} (dot={dot})",
        l, u
    );
}

#[test]
fn test_resample_loop_preserves_total_length() {
    let rect = create_rectangle(10.0, 4.0);
    let resampled = resample_loop(&rect.outer, 16);
    assert_eq!(resampled.len(), 16);
    let total: f64 = (0..resampled.len())
        .map(|i| {
            let p0 = &resampled[i];
            let p1 = &resampled[(i + 1) % resampled.len()];
            ((p1.x - p0.x).powi(2) + (p1.y - p0.y).powi(2)).sqrt()
        })
        .sum();
    // Original perimeter is 28; resampled chord-perimeter is ≤ original
    // (chords cut corners). Allow up to 5% loss.
    assert!(total > 26.5 && total <= 28.0 + 1e-6, "resampled perimeter = {}", total);
}
