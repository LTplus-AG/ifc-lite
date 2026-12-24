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
use ifc_lite_processing::ProcessingResult;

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
fn host(entity: (&str, &str), axis: &str, holes: &[Ring], openings: &[(Ring, [f64; 2])], pose: Pose) -> String {
    host_of(entity, axis, (outline(Body::LShaped), holes), openings, pose)
}

/// [`host`] with any `outer` ring.
fn host_of(
    entity: (&str, &str), axis: &str, (outer, holes): (&[[f64; 2]], &[Ring]), openings: &[(Ring, [f64; 2])], (degrees, shift): Pose,
) -> String {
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
    let outer = polyline(&mut add, outer);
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
    let shape = match inner.join(",") {
        none if none.is_empty() => format!("IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{outer})"),
        holes => format!("IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#{outer},({holes}))"),
    };
    let model = model.replace(profile, &shape);
    model.replace("ENDSEC;\nEND-ISO", &format!("{lines}ENDSEC;\nEND-ISO"))
}

const SLAB: (&str, &str) = ("IFCSLAB", "$,.FLOOR.");
const WALL: (&str, &str) = ("IFCWALL", "$,$");
const UP: &str = "(0.,0.,1.)";
const THROUGH: [f64; 2] = [0.0, THICKNESS];
const POSES: [Pose; 4] = [(0.0, 0.0), (31.0, 40.0), (48.0, 40.0), (75.0, 0.0)];

fn triangles(result: &ProcessingResult) -> usize {
    result.meshes.iter().filter(|m| m.express_id == HOST).map(|m| m.indices.len() / 3).sum()
}

/// Left out, a duplicate also leaves the host's own faces as they were.
#[test]
fn an_opening_whose_hole_is_in_the_profile_changes_nothing_14136() {
    let holes = [STEPPED.to_vec(), second()];
    let duplicates = [(inner(0.0), THROUGH), (second(), THROUGH)];
    let solid = |n: usize| (outline_area(Body::LShaped) - STEPPED_AREA - if n == 2 { 0.56 } else { 0.0 }) * THICKNESS;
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

/// A wall whose profile already leaves out the door at its end, as Revit writes
/// it: the hole is open on that side, and the door reaches past the wall's end.
/// A door 1 mm lower or narrower than the hole has nothing to remove either.
#[test]
fn a_door_in_a_hole_open_at_the_end_of_the_wall_changes_nothing_14136() {
    // Heights from left to right, the wall's length upwards.
    let wall = [[-0.98, -0.75], [-0.88, -0.75], [-0.88, -0.69], [1.32, -0.69], [1.32, -0.75], [2.67, -0.75], [2.67, 1.16], [-0.98, 1.16]];
    let door = |lower: f64, narrower: f64| (rect([-0.88, -1.49], [1.32 - lower, -0.69 - narrower]), [-1.5, 1.5]);
    let built = |doors: &[(Ring, [f64; 2])], pose, what: &str| {
        let result = processed(&host_of(WALL, "(0.,-1.,0.)", (&wall, &[]), doors, pose), what);
        assert_volume(what, &result, (3.65 * 1.91 - 2.2 * 0.06) * THICKNESS);
        triangles(&result)
    };
    for pose in POSES {
        let plain = built(&[], pose, &format!("no door, at {pose:?}"));
        for (door, what) in [(door(0.0, 0.0), "as the hole"), (door(0.001, 0.0), "1 mm lower"), (door(0.0, 0.001), "1 mm narrower")] {
            let what = format!("{what}, at {pose:?}");
            assert_eq!(built(&[door], pose, &what), plain, "{what}: triangles");
        }
    }
}

/// Squares of 500 mm in `n` rows of `n`, 700 mm apart, and the slab around them.
fn grid(n: usize) -> (Ring, Vec<Ring>) {
    let at = |i: usize| 0.7 * i as f64 - 0.35 * (n - 1) as f64;
    let half = 0.35 * (n - 1) as f64 + 0.55;
    let square = |i: usize| rect([at(i % n) - 0.25, at(i / n) - 0.25], [at(i % n) + 0.25, at(i / n) + 0.25]);
    (rect([-half, -half], [half, half]), (0..n * n).map(square).collect())
}

/// Holes in a row leave small seams in the slab's surface. With this many the
/// slab counted as open: 34.89 m³ came out, and no failure was reported.
#[test]
fn formers_beside_many_holes_stay_cavities_14136() {
    let (outer, squares) = grid(12);
    let squares = || squares.iter().cloned().enumerate();
    let in_outline = |i: usize| (i % 12 + i / 12) % 5 == 0;
    let holes: Vec<Ring> = squares().filter(|(i, _)| in_outline(*i)).map(|(_, square)| square).collect();
    let formers: Vec<_> = squares().filter(|(i, _)| !in_outline(*i)).map(|(_, square)| (square, [0.1, 0.312])).collect();
    assert_eq!((holes.len(), formers.len()), (29, 115));
    for pose in [(0.0, 0.0), (33.0, 0.0)] {
        let what = format!("115 formers beside 29 holes, at {pose:?}");
        let result = processed(&host_of(SLAB, UP, (&outer, &holes), &formers, pose), &what);
        assert_volume(&what, &result, (8.8 * 8.8 - 29.0 * 0.25) * THICKNESS - 115.0 * 0.25 * 0.212);
    }
}

/// Every hole written a second time, as an opening. All 144 cuts failed in the
/// turned slab, 128 of them in the other.
#[test]
fn many_duplicate_openings_change_nothing_14136() {
    let (outer, holes) = grid(12);
    let duplicates: Vec<_> = holes.iter().map(|hole| (hole.clone(), THROUGH)).collect();
    for pose in [(0.0, 0.0), (33.0, 0.0)] {
        let what = format!("144 duplicates, at {pose:?}");
        let result = processed(&host_of(SLAB, UP, (&outer, &holes), &duplicates, pose), &what);
        assert_volume(&what, &result, (8.8 * 8.8 - 144.0 * 0.25) * THICKNESS);
    }
}
