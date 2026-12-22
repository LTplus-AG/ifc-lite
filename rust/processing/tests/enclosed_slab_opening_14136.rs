// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! An opening that stops short of both faces of a slab stays the closed cavity
//! it is modelled as (#14136). In a wall the same gap is read as a window
//! authored too short, and the opening is cut through.
//!
//! The host shapes are the ones where a slab used to be cut through as well:
//! axis-aligned, and no plain rectangular extrusion.

#[allow(dead_code)] // Shared with the shaft tests.
#[path = "common/enclosed_slab.rs"]
mod enclosed_slab;
use enclosed_slab::*;

/// Before #14136 both slabs were cut through: 0.1 m3 removed, a visible hole.
#[test]
fn a_slab_opening_short_of_both_faces_stays_a_cavity_14136() {
    for (body, what) in [(Body::LShaped, "L-shaped slab"), (Body::Brep, "BREP slab")] {
        let result = processed(&slab(body, 0.5), what);
        assert_volume(what, &result, outline_area(body) * THICKNESS - 0.5 * 0.5 * (THICKNESS - 2.0 * GAP));
        let (faces, uncut) = (face_area(&result, 2), 2.0 * outline_area(body));
        assert!((faces - uncut).abs() < 1.0e-3, "{what}: a hole in a face, area {faces}, expected {uncut}");
    }
}

/// The direction the slab's faces point in the file changes nothing: a cavity
/// is told from a solid by its winding against the slab's, so one that ignores
/// the slab adds its volume. The shaft makes another opening cut the same slab.
#[test]
fn a_cavity_is_removed_from_a_slab_whose_faces_all_point_inward_14136() {
    let enclosed = 0.5 * 0.5 * (THICKNESS - 2.0 * GAP);
    let shaft = Plan::Rect { at: [-1.2, -1.2], size: [0.4, 0.4] };
    for (body, what) in [(Body::Brep, "outward"), (Body::BrepReversed, "inward")] {
        let model = slab(body, 0.5);
        for (content, what, authored) in [
            (model.clone(), format!("{what} slab"), enclosed),
            (with_shafts(&model, &[shaft]), format!("{what} slab with a shaft"), enclosed + 0.4 * 0.4 * THICKNESS),
        ] {
            assert_volume(&what, &processed(&content, &what), outline_area(body) * THICKNESS - authored);
        }
    }
}

/// The control: a window that stops short of both wall faces is still opened.
#[test]
fn a_wall_opening_short_of_both_faces_is_still_cut_through_14136() {
    const THICKNESS: f64 = 0.2;
    for (body, what) in [(Body::LShaped, "L-shaped wall"), (Body::Brep, "BREP wall")] {
        let result = processed(&model(("IFCWALL", "$,$"), body, "(0.,1.,0.)", THICKNESS, 1.0), what);
        let removed = outline_area(body) * THICKNESS - volume(&result, HOST);
        // The cutter is padded past each face and the kernel snaps to 1/65536 m.
        assert!((removed - THICKNESS).abs() < 1.0e-3, "{what}: removed {removed}, a hole is {THICKNESS}");
        let faces = face_area(&result, 1);
        assert!((faces - 2.0 * (outline_area(body) - 1.0)).abs() < 1.0e-3, "{what}: open in both faces, area {faces}");
    }
}
