// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! An opening whose hole is already in the host's profile has nothing left to
//! remove (#14136, #964). Cutting it anyway lays its walls into the hole's own
//! walls, and left hosts open, whose cavities were then counted as solids.
//!
//! Every expected volume is the authored outline less the authored holes.

#[allow(dead_code)] // Shared with the other tests of #14136.
#[path = "common/enclosed_slab.rs"]
mod enclosed_slab;
use enclosed_slab::*;

type Ring = Vec<[f64; 2]>;

/// A hole of 1.2 x 2 m with a step outwards on two of its sides: the plain
/// rectangle was cut once more, and something else beside it.
const STEPPED: &[[f64; 2]] = &[
    [-1.6, -1.2], [-1.3, -1.2], [-1.3, -1.4], [-0.8, -1.4], [-0.8, -1.2], [-0.4, -1.2],
    [-0.4, -0.7], [-0.2, -0.7], [-0.2, 0.1], [-0.4, 0.1], [-0.4, 0.8], [-1.6, 0.8],
];
const STEPPED_AREA: f64 = 1.2 * 2.0 + 0.5 * 0.2 + 0.2 * 0.8;

fn rect([x0, y0]: [f64; 2], [x1, y1]: [f64; 2]) -> Ring {
    vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
}

/// The rectangle of [`STEPPED`], its right side moved by `wider`.
fn inner(wider: f64) -> Ring {
    rect([-1.6, -1.2], [-0.4 + wider, 0.8])
}

fn second() -> Ring {
    rect([0.7, -1.0], [1.5, -0.3])
}

/// Where a host stands: a turn within its profile, and a shift.
type Pose = (f64, f64);

/// The L-shaped `host` with `holes` in its profile, voided by `openings`, each
/// a ring and its span through the thickness.
fn host(entity: (&str, &str), axis: &str, holes: &[Ring], openings: &[(Ring, [f64; 2])], (degrees, shift): Pose) -> String {
    let (sin, cos) = degrees.to_radians().sin_cos();
    let mut next = 1_000;
    let mut lines = String::new();
    let mut add = |entity: String| {
        next += 1;
        lines += &format!("#{next}={entity};\n");
        next
    };
    let polyline = |add: &mut dyn FnMut(String) -> usize, ring: &[[f64; 2]]| {
        let place = |[x, y]: [f64; 2]| [cos * x - sin * y + shift, sin * x + cos * y - shift];
        let points: Vec<usize> = ring.iter().map(|&p| place(p)).map(|[x, y]| add(format!("IFCCARTESIANPOINT(({x:?},{y:?}))"))).collect();
        let closed: Vec<String> = points.iter().chain(&points[..1]).map(|id| format!("#{id}")).collect();
        add(format!("IFCPOLYLINE(({}))", closed.join(",")))
    };
    let outer = polyline(&mut add, outline(Body::LShaped));
    let inner: Vec<String> = holes.iter().map(|ring| format!("#{}", polyline(&mut add, ring))).collect();
    for (i, (ring, [lo, hi])) in openings.iter().enumerate() {
        let ring = polyline(&mut add, ring);
        let profile = add(format!("IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{ring})"));
        let start = add(format!("IFCCARTESIANPOINT((0.,0.,{lo:?}))"));
        let at = add(format!("IFCAXIS2PLACEMENT3D(#{start},$,$)"));
        let solid = add(format!("IFCEXTRUDEDAREASOLID(#{profile},#{at},#3,{:?})", hi - lo));
        let body = add(format!("IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#{solid}))"));
        let shape = add(format!("IFCPRODUCTDEFINITIONSHAPE($,$,(#{body}))"));
        let opening = add(format!("IFCOPENINGELEMENT('{:022}',$,'Opening',$,$,#7,#{shape},$,$)", 100 + 2 * i));
        add(format!("IFCRELVOIDSELEMENT('{:022}',$,$,$,#{HOST},#{opening})", 101 + 2 * i));
    }
    let model = without_the_middle_opening(&model(entity, Body::LShaped, axis, THICKNESS, 0.5));
    let profile = "IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#200)";
    assert!(model.contains(profile));
    let model = model.replace(profile, &format!("IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#{outer},({}))", inner.join(",")));
    model.replace("ENDSEC;\nEND-ISO", &format!("{lines}ENDSEC;\nEND-ISO"))
}

const SLAB: (&str, &str) = ("IFCSLAB", "$,.FLOOR.");
const WALL: (&str, &str) = ("IFCWALL", "$,$");
const UP: &str = "(0.,0.,1.)";
const THROUGH: [f64; 2] = [0.0, THICKNESS];
const POSES: [Pose; 4] = [(0.0, 0.0), (31.0, 40.0), (48.0, 40.0), (75.0, 0.0)];

/// Left out, a duplicate also leaves the host's own faces as they were.
#[test]
fn an_opening_whose_hole_is_in_the_profile_changes_nothing_14136() {
    let holes = [STEPPED.to_vec(), second()];
    let duplicates = [(inner(0.0), THROUGH), (second(), THROUGH)];
    let solid = |n: usize| (outline_area(Body::LShaped) - STEPPED_AREA - if n == 2 { 0.56 } else { 0.0 }) * THICKNESS;
    let triangles = |r: &ifc_lite_processing::ProcessingResult| -> usize {
        r.meshes.iter().filter(|m| m.express_id == HOST).map(|m| m.indices.len() / 3).sum()
    };
    for (entity, axis, what) in [(SLAB, UP, "slab"), (WALL, "(0.,-1.,0.)", "wall")] {
        for (n, pose) in (1..=2).flat_map(|n| POSES.map(|pose| (n, pose))) {
            let what = format!("{what}, {n} duplicates, at {pose:?}");
            let plain = processed(&host(entity, axis, &holes[..n], &[], pose), &what);
            let result = processed(&host(entity, axis, &holes[..n], &duplicates[..n], pose), &what);
            assert_volume(&what, &result, solid(n));
            assert_eq!(triangles(&result), triangles(&plain), "{what}: triangles");
        }
    }
}

/// A void former in the same slab stays a cavity. It was counted as a solid
/// where the duplicate had left the slab open.
#[test]
fn a_former_beside_duplicate_openings_stays_a_cavity_14136() {
    let holes = [STEPPED.to_vec(), second()];
    let former = (rect([0.4, 0.3], [0.9, 0.8]), [0.1, 0.3]);
    let all = [former, (inner(0.0), THROUGH), (second(), THROUGH)];
    for (n, pose) in (1..=2).flat_map(|n| POSES.map(|pose| (n, pose))) {
        let what = format!("{n} duplicates, at {pose:?}");
        let result = processed(&host(SLAB, UP, &holes[..n], &all[..=n], pose), &what);
        let area = outline_area(Body::LShaped) - STEPPED_AREA - if n == 2 { 0.56 } else { 0.0 };
        assert_volume(&what, &result, area * THICKNESS - 0.25 * 0.2);
    }
}

/// An opening that takes 1 mm of material beside the hole is not a duplicate,
/// nor is one that lies half in the hole.
#[test]
fn an_opening_that_reaches_past_the_hole_is_cut_14136() {
    let hole = rect([-1.6, -1.2], [-0.4, 0.8]);
    let area = outline_area(Body::LShaped) - 1.2 * 2.0;
    let half_out = rect([-0.8, -0.5], [0.4, 0.5]);
    for (opening, removed, what) in [(inner(0.001), 0.002, "1 mm wider"), (half_out, 0.8, "half in the hole")] {
        for pose in POSES {
            let what = format!("{what}, at {pose:?}");
            let openings = [(opening.clone(), THROUGH)];
            let result = processed(&host(SLAB, UP, std::slice::from_ref(&hole), &openings, pose), &what);
            assert_volume(&what, &result, (area - removed) * THICKNESS);
        }
    }
}
