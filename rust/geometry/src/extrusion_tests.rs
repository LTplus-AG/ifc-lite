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

/// #14048. Every extrusion entry point refuses a NaN or infinite depth: `depth <= 0.0`
/// is false for both, so each returned `Ok` with NaN / infinite cap and
/// side-wall `z` coordinates.
#[test]
fn every_extrusion_entry_point_refuses_non_finite_depth() {
    let square = create_rectangle(2.0, 2.0);
    let with_voids = crate::profile::Profile2DWithVoids::from_profile(square.clone());
    for depth in [f64::NAN, f64::INFINITY] {
        assert!(extrude_profile(&square, depth, None).is_err(), "extrude_profile {depth}");
        assert!(extrude_profile_watertight(&square, depth, None).is_err(), "watertight {depth}");
        assert!(extrude_profile_with_voids(&with_voids, depth, None).is_err(), "with_voids {depth}");
        assert!(extrude_profile_lofted(&square, &square, depth, None).is_err(), "lofted {depth}");
    }
}

/// #14048. Side walls face outward at survey-scale profile coordinates too. A 0.1 m
/// CCW square at 1e8 m has `2·area = +0.02`, but the unanchored shoelace
/// `a.x·b.y − b.x·a.y` cancels to −4 there, so every wall faced into the solid.
#[test]
fn side_walls_face_outward_at_survey_scale_profile_coordinates() {
    let square_at = |o: f64| {
        Profile2D::new(vec![
            Point2::new(o, o),
            Point2::new(o + 0.1, o),
            Point2::new(o + 0.1, o + 0.1),
            Point2::new(o, o + 0.1),
        ])
    };
    // The f32 mesh cannot hold 0.1 m at 1e8 m, so compare the side-wall
    // normals (translation invariant) with the same square at the origin,
    // whose walls `assert_side_walls_outward` checks geometrically.
    let side_normals = |mesh: &Mesh| -> Vec<[f32; 3]> {
        mesh.normals.chunks_exact(3).filter(|n| n[2].abs() < 0.5).map(|n| [n[0], n[1], n[2]]).collect()
    };
    let near = extrude_profile(&square_at(0.0), 1.0, None).unwrap();
    assert_side_walls_outward(&near);
    let far = extrude_profile(&square_at(1.0e8), 1.0, None).unwrap();
    let lofted = extrude_profile_lofted(&square_at(1.0e8), &square_at(1.0e8), 1.0, None).unwrap();
    for (label, mesh) in [("extrude", &far), ("lofted", &lofted)] {
        let (want, got) = (side_normals(&near), side_normals(mesh));
        assert_eq!(want.len(), got.len(), "{label}: side-wall vertex count");
        for (w, g) in want.iter().zip(&got) {
            let dot = w[0] * g[0] + w[1] * g[1] + w[2] * g[2];
            assert!(dot > 0.99, "{label}: side normal {g:?} disagrees with {w:?}");
        }
    }
}

/// #14048. A zero-perimeter loop (one repeated point) still resamples to `target`
/// points: returning the short input made the lofted pair mismatch, tripping
/// the outer-loop length assertion and silently dropping every hole wall.
#[test]
fn resample_loop_of_a_repeated_point_returns_target_points() {
    let p = Point2::new(0.25, -0.5);
    assert_eq!(resample_loop(&[p, p, p], 4), vec![p; 4]);
}

/// #14048. Finite coordinates whose squared edge lengths overflow (above ~1e154)
/// resample to finite points; the `+inf` perimeter turned the first sample
/// into `0 · inf = NaN`.
#[test]
fn resample_loop_survives_squared_length_overflow() {
    let pts = [Point2::new(-1e200, 0.0), Point2::new(1e200, 0.0), Point2::new(0.0, 1e200)];
    let out = resample_loop(&pts, 6);
    assert_eq!(out.len(), 6);
    assert!(out.iter().all(|p| p.x.is_finite() && p.y.is_finite()), "{out:?}");
    assert_eq!(out[0], pts[0]);
}

/// A lofted hole whose loop collapses to a point at either end (fewer
/// vertices than its partner, or the same count) still gets its side walls,
/// facing into the cavity (#14048). With the apex at the BOTTOM the
/// zero-area bottom loop read as CCW and turned every wall inside out.
#[test]
fn lofted_hole_collapsing_to_a_point_keeps_outward_walls_14048() {
    let square = vec![
        Point2::new(-1.0, -1.0),
        Point2::new(-1.0, 1.0),
        Point2::new(1.0, 1.0),
        Point2::new(1.0, -1.0),
    ];
    let apex = Point2::new(0.0, 0.0);
    let with_hole = |hole: Vec<Point2<f64>>| {
        let mut p = create_rectangle(10.0, 10.0);
        p.add_hole(hole);
        p
    };
    let depth = 2.0f32;
    let cases = [
        ("top apex, 3 points", with_hole(square.clone()), with_hole(vec![apex; 3]), depth),
        ("bottom apex, 4 points", with_hole(vec![apex; 4]), with_hole(square.clone()), 0.0),
        ("bottom apex, 3 points", with_hole(vec![apex; 3]), with_hole(square.clone()), 0.0),
    ];
    for (label, start, end, apex_z) in cases {
        let mesh = extrude_profile_lofted(&start, &end, f64::from(depth), None).unwrap();
        let at = |i: u32| {
            let b = i as usize * 3;
            nalgebra::Vector3::new(mesh.positions[b], mesh.positions[b + 1], mesh.positions[b + 2])
        };
        let is_apex = |i: u32| at(i) == nalgebra::Vector3::new(0.0, 0.0, apex_z);
        let mut walls = 0;
        for t in mesh.indices.chunks_exact(3) {
            // A wall spans the depth and touches the apex; caps lie flat.
            let spans = t.iter().any(|&i| at(i).z == 0.0) && t.iter().any(|&i| at(i).z == depth);
            if !(spans && t.iter().any(|&i| is_apex(i))) {
                continue;
            }
            walls += 1;
            let normal = (at(t[1]) - at(t[0])).cross(&(at(t[2]) - at(t[0])));
            let centroid = (at(t[0]) + at(t[1]) + at(t[2])) / 3.0;
            // The cavity is around the axis, so its walls face toward it.
            assert!(
                normal.x * centroid.x + normal.y * centroid.y < 0.0,
                "{label}: wall {t:?} faces into the solid (normal {normal:?})"
            );
            let shaded = nalgebra::Vector3::new(
                mesh.normals[t[0] as usize * 3],
                mesh.normals[t[0] as usize * 3 + 1],
                mesh.normals[t[0] as usize * 3 + 2],
            );
            assert!(shaded.dot(&normal) > 0.0, "{label}: shading normal {shaded:?} opposes winding");
        }
        assert_eq!(walls, 4, "{label}: one wall triangle per hole edge up to the apex");
    }
}

/// #14048: the LONGER loop (the one that is not resampled) is checked too. Its
/// ±5e307 span overflows the perimeter, which was only checked on the
/// shorter, resampled loop, so the loft returned non-finite geometry.
#[test]
fn lofted_longer_loop_with_an_overflowing_perimeter_is_refused_14048() {
    let huge = Profile2D::new(vec![
        Point2::new(-5e307, 0.0),
        Point2::new(5e307, 0.0),
        Point2::new(5e307, 1.0),
        Point2::new(-5e307, 1.0),
    ]);
    let small = Profile2D::new(vec![Point2::new(0.0, 0.0), Point2::new(1.0, 0.0), Point2::new(0.0, 1.0)]);
    for (start, end) in [(&huge, &small), (&small, &huge)] {
        let result = extrude_profile_lofted(start, end, 2.0, None);
        assert!(matches!(result, Err(Error::InvalidProfile(_))), "{result:?}");
    }
}

/// #14048: finite f64 loops whose coordinates leave the f32 mesh range
/// (|x| > ~3.4e38) are refused rather than stored as infinities.
#[test]
fn lofted_output_beyond_the_f32_range_is_refused_14048() {
    let square = |s: f64| create_rectangle(s, s);
    let result = extrude_profile_lofted(&square(1e39), &square(2e39), 2.0, None);
    assert!(matches!(result, Err(Error::InvalidProfile(_))), "{result:?}");
}

/// #14048. Depth and profile points must fit the f32 mesh. A unit square at
/// depth 1e39 came back `Ok` with 12 infinite position components, and a NaN
/// outer corner, which the aspect-ratio bounding box ignores, skipped the caps
/// and came back with 4 NaN positions and 24 NaN normals.
#[test]
fn extrusion_beyond_the_f32_range_is_refused_14048() {
    let with_voids = |p: &Profile2D| crate::profile::Profile2DWithVoids::from_profile(p.clone());
    let square = create_rectangle(1.0, 1.0);
    assert!(extrude_profile(&square, 1e39, None).is_err(), "extrude_profile");
    assert!(extrude_profile_watertight(&square, 1e39, None).is_err(), "watertight");
    assert!(extrude_profile_with_voids(&with_voids(&square), 1e39, None).is_err(), "with_voids");
    assert!(extrude_profile_lofted(&square, &square, 1e39, None).is_err(), "lofted");

    let nan_corner = Profile2D::new(vec![
        Point2::new(0.0, 0.0),
        Point2::new(100000.0, 0.0),
        Point2::new(100000.0, 1.0),
        Point2::new(f64::NAN, 1.0),
    ]);
    let result = extrude_profile(&nan_corner, 2.0, None);
    assert!(matches!(result, Err(Error::InvalidProfile(_))), "extrude_profile: {result:?}");
    let result = extrude_profile_with_voids(&with_voids(&nan_corner), 2.0, None);
    assert!(matches!(result, Err(Error::InvalidProfile(_))), "with_voids: {result:?}");
}

/// #14048. Lofting a unit square up to a point given as five copies keeps the
/// whole square as its base: the collapsed loop takes the square's vertex
/// count. The square was resampled by arc length up to five points instead,
/// which cut three of its corners and left a base of area 0.8.
#[test]
fn lofted_square_to_a_longer_collapsed_loop_keeps_its_corners_14048() {
    let square = Profile2D::new(vec![
        Point2::new(0.0, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(1.0, 1.0),
        Point2::new(0.0, 1.0),
    ]);
    let apex = Profile2D::new(vec![Point2::new(0.5, 0.5); 5]);
    let mesh = extrude_profile_lofted(&square, &apex, 1.0, None).unwrap();
    let on_base = |i: u32| mesh.positions[i as usize * 3 + 2] == 0.0;
    let base_area2: f32 = mesh
        .indices
        .chunks_exact(3)
        .zip(triangle_area2s(&mesh))
        .filter(|(t, _)| t.iter().all(|&i| on_base(i)))
        .map(|(_, a)| a)
        .sum();
    assert!((base_area2 - 2.0).abs() < 1e-5, "base area {}", base_area2 / 2.0);
}

/// Twice the area of each triangle, from the mesh's f32 positions.
fn triangle_area2s(mesh: &Mesh) -> Vec<f32> {
    let v = |i: u32| {
        let b = i as usize * 3;
        nalgebra::Vector3::new(mesh.positions[b], mesh.positions[b + 1], mesh.positions[b + 2])
    };
    mesh.indices
        .chunks_exact(3)
        .map(|t| (v(t[1]) - v(t[0])).cross(&(v(t[2]) - v(t[0]))).norm())
        .collect()
}

/// #14048. A lofted quad pinched on its bottom edge (`v0 == v1`) still emits its one
/// real triangle, and one pinched on its top edge emits no zero-area triangle.
/// The quad normal came from `(v1 − v0) × (v3 − v0)` alone, so the bottom
/// pinch skipped the whole quad (a crack) and the top pinch kept a collapsed
/// half.
#[test]
fn lofted_pinched_quads_keep_their_real_triangle_only() {
    let pinched = Profile2D::new(vec![
        Point2::new(0.0, 0.0),
        Point2::new(0.0, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(0.0, 1.0),
    ]);
    let open = Profile2D::new(vec![
        Point2::new(0.0, 0.0),
        Point2::new(0.5, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(0.0, 1.0),
    ]);
    let side_area2 = |mesh: &Mesh| -> f32 {
        let caps = |t: &[u32]| t.iter().all(|&i| mesh.positions[i as usize * 3 + 2] == 0.0)
            || t.iter().all(|&i| mesh.positions[i as usize * 3 + 2] == 1.0);
        mesh.indices
            .chunks_exact(3)
            .zip(triangle_area2s(mesh))
            .filter(|(t, _)| !caps(t))
            .map(|(_, a)| a)
            .sum()
    };
    // Lateral surface of the prism over the right triangle (0,0)-(1,0)-(0,1),
    // depth 1: legs 1 + 1, hypotenuse √2. Twice that area is 2·(2 + √2).
    let want = 2.0 * (2.0 + std::f32::consts::SQRT_2);
    for (bottom, top) in [(&pinched, &open), (&open, &pinched)] {
        let mesh = extrude_profile_lofted(bottom, top, 1.0, None).unwrap();
        let got = side_area2(&mesh);
        assert!((got - want).abs() < 1e-5, "side area2 {got} != {want}");
        let collapsed = triangle_area2s(&mesh).into_iter().filter(|&a| a == 0.0).count();
        assert_eq!(collapsed, 0, "zero-area triangles emitted");
    }
}
