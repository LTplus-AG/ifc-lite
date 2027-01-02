// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #16016: openings of 128 corners are cut along the points in the file,
//! wherever they sit in the wall. Most are cut in one step: also slanted ones,
//! those that overlap or are written twice, and those over an edge. What that
//! step refuses (contact in one corner, a curved wall, a wall that already has a
//! hole there) still comes out as the file says, by the route it always took.
//!
//! Every wall here is swept upwards, so its openings run across the sweep.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use rustc_hash::FxHashMap;
use std::f64::consts::TAU;
use std::fmt::Write;

type P2 = [f64; 2];

const WALL: u32 = 40;
const LENGTH: f64 = 5.2;
const HEIGHT: f64 = 1.0;
const THICKNESS: f64 = 0.3;
const RADIUS: f64 = 0.2;
const CORNERS: usize = 128;
/// The engine's coordinate grid in metres.
const GRID: f64 = 1.0 / 65_536.0;

/// A round opening through the wall. It is swept from `y = from` against the
/// Y axis over `depth`, leaning by `lean` degrees along the wall.
#[derive(Clone, Copy)]
struct Opening {
    centre: P2,
    from: f64,
    depth: f64,
    lean: f64,
}

fn through(x: f64, z: f64) -> Opening {
    Opening { centre: [x, z], from: 0.4, depth: 0.8, lean: 0.0 }
}

/// The corners in the file: a circle in the plane of the wall.
fn circle([x, z]: P2) -> Vec<P2> {
    (0..CORNERS)
        .map(|i| {
            let (sin, cos) = (TAU * i as f64 / CORNERS as f64).sin_cos();
            [x + RADIUS * cos, z + RADIUS * sin]
        })
        .collect()
}

fn area(ring: &[P2]) -> f64 {
    (0..ring.len()).map(|i| (ring[i], ring[(i + 1) % ring.len()])).map(|(a, b)| a[0] * b[1] - b[0] * a[1]).sum::<f64>() / 2.0
}

/// The part of `ring` inside the convex, counter-clockwise `other`.
fn common(ring: &[P2], other: &[P2]) -> Vec<P2> {
    let mut kept = ring.to_vec();
    for k in 0..other.len() {
        let (a, b) = (other[k], other[(k + 1) % other.len()]);
        let side = |p: P2| (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
        let from = std::mem::take(&mut kept);
        for i in 0..from.len() {
            let (p, q) = (from[i], from[(i + 1) % from.len()]);
            let (sp, sq) = (side(p), side(q));
            if sp >= 0.0 {
                kept.push(p);
            }
            if (sp > 0.0 && sq < 0.0) || (sp < 0.0 && sq > 0.0) {
                let t = sp / (sp - sq);
                kept.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
            }
        }
    }
    kept
}

const HEAD: &str = r"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#7),#8);
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCDIRECTION((1.,0.,0.));
#5=IFCDIRECTION((0.,-1.,0.));
#6=IFCAXIS2PLACEMENT3D(#2,#3,#4);
#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);
#8=IFCUNITASSIGNMENT((#9));
#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCLOCALPLACEMENT($,#6);
";

/// `ring`, swept over `depth` along `sweep` from the placement `frame`.
fn solid(ifc: &mut String, id: u32, ring: &[P2], frame: &str, sweep: &str, depth: f64) -> u32 {
    let mut refs = String::new();
    for (i, [x, y]) in ring.iter().enumerate() {
        writeln!(ifc, "#{}=IFCCARTESIANPOINT(({x:.12},{y:.12}));", id + 10 + i as u32).unwrap();
        write!(refs, "#{},", id + 10 + i as u32).unwrap();
    }
    write!(
        ifc,
        "#{}=IFCPOLYLINE(({refs}#{}));
#{}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{});
#{}=IFCCARTESIANPOINT(({frame}));
#{}=IFCDIRECTION(({sweep}));
",
        id + 1, id + 10, id + 2, id + 1, id + 3, id + 4
    )
    .unwrap();
    let axis = if frame.ends_with("0.0") { "#3" } else { "#5" };
    write!(
        ifc,
        "#{}=IFCAXIS2PLACEMENT3D(#{},{axis},#4);
#{id}=IFCEXTRUDEDAREASOLID(#{},#{},#{},{depth:.12});
",
        id + 5, id + 3, id + 2, id + 5, id + 4
    )
    .unwrap();
    id
}

fn rect(lo: P2, hi: P2) -> Vec<P2> {
    vec![lo, [hi[0], lo[1]], hi, [lo[0], hi[1]]]
}

/// The wall's mesh. `layers` are its bodies across the thickness; `own` is a
/// hole its body already has.
fn cut(layers: &[P2], own: Option<Opening>, openings: &[Opening]) -> Mesh {
    let plans: Vec<_> = layers.iter().map(|&[y0, y1]| rect([0.0, y0], [LENGTH, y1])).collect();
    let openings: Vec<_> = openings.iter().map(|&o| (o, circle(o.centre))).collect();
    cut_plans(&plans, own, &openings)
}

/// A wall over any plans, with openings of any outline.
fn cut_plans(plans: &[Vec<P2>], own: Option<Opening>, openings: &[(Opening, Vec<P2>)]) -> Mesh {
    let mut ifc = String::from(HEAD);
    let mut bodies = Vec::new();
    for (i, plan) in plans.iter().enumerate() {
        bodies.push(solid(&mut ifc, 1_000 + 200 * i as u32, plan, "0.0,0.0,0.0", "0.,0.,1.", HEIGHT));
    }
    let opening = |ifc: &mut String, id: u32, o: Opening, ring: &[P2]| {
        let (sin, cos) = o.lean.to_radians().sin_cos();
        let frame = format!("0.0,{:.12},0.", o.from);
        solid(ifc, id, ring, &frame, &format!("{sin:.15},0.,{cos:.15}"), o.depth / cos)
    };
    let mut kind = "SweptSolid";
    if let Some(own) = own {
        let tool = opening(&mut ifc, 2_000, own, &circle(own.centre));
        writeln!(ifc, "#2500=IFCBOOLEANRESULT(.DIFFERENCE.,#{},#{tool});", bodies[0]).unwrap();
        (bodies, kind) = (vec![2_500], "CSG");
    }
    let bodies: Vec<String> = bodies.iter().map(|id| format!("#{id}")).collect();
    write!(
        ifc,
        "#20=IFCSHAPEREPRESENTATION(#7,'Body','{kind}',({}));
#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#20));
#{WALL}=IFCWALL('0000000000000000000002',$,'W',$,$,#10,#21,$,$);
",
        bodies.join(",")
    )
    .unwrap();
    let mut ids = Vec::new();
    for (i, (o, ring)) in openings.iter().enumerate() {
        let id = 10_000 + 1_000 * i as u32;
        let body = opening(&mut ifc, id, *o, ring);
        let [shape, product, element, relation] = [500, 501, 502, 503].map(|k| id + k);
        write!(
            ifc,
            "#{shape}=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#{body}));
#{product}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{shape}));
#{element}=IFCOPENINGELEMENT('{element:022}',$,'O',$,$,#10,#{product},$,$);
#{relation}=IFCRELVOIDSELEMENT('{relation:022}',$,$,$,#{WALL},#{element});
"
        )
        .unwrap();
        ids.push(element);
    }
    ifc += "ENDSEC;\nEND-ISO-10303-21;\n";
    mesh_of(&ifc, ids)
}

/// The mesh of the element [`WALL`] with the openings `ids`.
fn mesh_of(ifc: &str, ids: Vec<u32>) -> Mesh {
    let mut decoder = EntityDecoder::with_index(ifc, build_entity_index(ifc));
    let router = GeometryRouter::with_units(ifc, &mut decoder);
    let wall = decoder.decode_by_id(WALL).expect("wall");
    router
        .process_element_with_voids(&wall, &mut decoder, &FxHashMap::from_iter([(WALL, ids)]))
        .expect("cut wall")
}

fn triangles(mesh: &Mesh) -> Vec<[[f64; 3]; 3]> {
    let at = |i: u32| std::array::from_fn(|k| f64::from(mesh.positions[i as usize * 3 + k]) + mesh.origin[k]);
    mesh.indices.chunks_exact(3).map(|t| [at(t[0]), at(t[1]), at(t[2])]).collect()
}

/// Edges whose directed uses do not cancel, on a grid of 0.01 mm.
fn open_edges(mesh: &Mesh) -> usize {
    EdgeLedger::build(mesh, VertexKey::GridMul(1e5), Degenerate::SkipEdge).unbalanced().count()
}

/// The corners of the wall's face at `y`, without those on its rectangle.
fn hole_corners(tris: &[[[f64; 3]; 3]], y: f64) -> Vec<P2> {
    let on_rectangle = |[x, z]: P2| {
        [x, x - LENGTH, z, z - HEIGHT].iter().any(|d| d.abs() < 1e-6)
    };
    tris.iter()
        .filter(|t| t.iter().all(|v| (v[1] - y).abs() < 1e-5))
        .flatten()
        .map(|v| [v[0], v[2]])
        .filter(|&p| !on_rectangle(p))
        .collect()
}

fn distance(p: P2, a: P2, b: P2) -> f64 {
    let (d, w) = ([b[0] - a[0], b[1] - a[1]], [p[0] - a[0], p[1] - a[1]]);
    let t = ((w[0] * d[0] + w[1] * d[1]) / (d[0] * d[0] + d[1] * d[1])).clamp(0.0, 1.0);
    (w[0] - t * d[0]).hypot(w[1] - t * d[1])
}

/// The wall is closed, has lost `removed`, and every corner of the holes on the
/// faces at `ys` lies on an outline of the file.
#[track_caller]
fn check(what: &str, mesh: &Mesh, removed: f64, ys: &[f64], outlines: &[Vec<P2>]) {
    check_within(GRID, what, mesh, removed, ys, outlines);
}

#[track_caller]
fn check_within(limit: f64, what: &str, mesh: &Mesh, removed: f64, ys: &[f64], outlines: &[Vec<P2>]) {
    let tris = triangles(mesh);
    assert_eq!(open_edges(mesh), 0, "{what}: open edges");
    let (got, expected) = (signed_volume(mesh), LENGTH * HEIGHT * THICKNESS - removed);
    // An outline that moves by GRID changes the volume by its length times
    // GRID times the thickness. Leave room for the wall's own six faces.
    let room = GRID * (THICKNESS * outlines.len() as f64 * TAU * RADIUS + 2.0 * LENGTH * HEIGHT);
    assert!((got - expected).abs() <= room, "{what}: {got} m3, the file says {expected} m3");
    for &y in ys {
        let corners = hole_corners(&tris, y);
        assert!(corners.len() >= CORNERS, "{what}: {} corners at y = {y}", corners.len());
        for p in &corners {
            let off = outlines
                .iter()
                .flat_map(|o| (0..CORNERS).map(move |i| distance(*p, o[i], o[(i + 1) % CORNERS])))
                .fold(f64::INFINITY, f64::min);
            assert!(off <= limit, "{what}: a corner at {p:?} is {off} m off the file");
        }
        // And the other way round: no corner of a whole outline is lost.
        if outlines.len() == 1 {
            for c in &outlines[0] {
                let off = corners.iter().map(|p| (p[0] - c[0]).hypot(p[1] - c[1])).fold(f64::INFINITY, f64::min);
                assert!(off <= limit, "{what}: the file's corner {c:?} is {off} m from the nearest");
            }
        }
    }
}

const WHOLE: [P2; 1] = [[0.0, THICKNESS]];
const FACES: [f64; 2] = [0.0, THICKNESS];

fn disc() -> f64 {
    area(&circle([0.0, 0.0]))
}

/// One step for all: no triangle more than the outlines need. One opening
/// after the other left almost twice as many, in quadratic time.
#[test]
fn a_row_of_round_openings_leaves_no_triangle_more_than_its_outlines_need() {
    let row: Vec<Opening> = (0..8).map(|i| through(0.5 + 0.6 * i as f64, 0.5)).collect();
    let mesh = cut(&WHOLE, None, &row);
    let outlines: Vec<_> = row.iter().map(|o| circle(o.centre)).collect();
    check("a row", &mesh, 8.0 * THICKNESS * disc(), &FACES, &outlines);
    // Two faces of `corners + 2 * holes - 2`, the openings' walls, four sides.
    let face = 4 + CORNERS * 8 + 2 * 8 - 2;
    assert_eq!(mesh.indices.len() / 3, 2 * face + 2 * CORNERS * 8 + 8);
}

#[test]
fn a_round_recess_keeps_its_outline_and_its_depth() {
    let recess = Opening { centre: [2.0, 0.5], from: 0.4, depth: 0.3, lean: 0.0 };
    let mesh = cut(&WHOLE, None, &[recess]);
    check("a recess", &mesh, 0.2 * disc(), &[THICKNESS], &[circle(recess.centre)]);
}

#[test]
fn touching_and_overlapping_round_openings_follow_the_file() {
    for (what, apart) in [("touching", 2.0 * RADIUS), ("0.5 mm apart", 2.0 * RADIUS + 0.0005), ("overlapping", 0.25)] {
        let pair = [through(2.0, 0.5), through(2.0 + apart, 0.5)];
        let [a, b] = pair.map(|o| circle(o.centre));
        let removed = THICKNESS * (2.0 * disc() - area(&common(&a, &b)));
        check(what, &cut(&WHOLE, None, &pair), removed, &FACES, &[a, b]);
    }
}

#[test]
fn a_round_opening_over_the_end_of_the_wall_follows_the_file() {
    let opening = through(0.05, 0.5);
    let ring = circle(opening.centre);
    let removed = THICKNESS * area(&common(&ring, &rect([0.0, 0.0], [LENGTH, HEIGHT])));
    let tris = cut(&WHOLE, None, &[opening]);
    // Both directions cannot hold: a part of the outline is beyond the wall.
    check("over the end", &tris, removed, &[], &[ring]);
}

/// The outline is swept at an angle: on each face it is the same disc, moved
/// along the wall.
#[test]
fn a_slanted_round_opening_follows_the_file() {
    let opening = Opening { lean: 20.0, ..through(2.0, 0.5) };
    let mesh = cut(&WHOLE, None, &[opening]);
    for y in FACES {
        let x = opening.centre[0] + (opening.from - y) * opening.lean.to_radians().tan();
        check("slanted", &mesh, THICKNESS * disc(), &[y], &[circle([x, 0.5])]);
    }
}

#[test]
fn a_round_opening_goes_through_every_layer_of_a_wall() {
    let opening = through(2.0, 0.5);
    let layers = [[0.0, 0.1], [0.1, 0.25], [0.25, THICKNESS]];
    let mesh = cut(&layers, None, &[opening]);
    check("layers", &mesh, THICKNESS * disc(), &FACES, &[circle(opening.centre)]);
}

#[test]
fn a_round_opening_in_a_wall_with_a_hole_of_its_own_follows_the_file() {
    // Across its own hole the exact kernel cuts twice. Each cut stores its new
    // points on the grid, and the second one starts from the edges the first
    // one moved.
    for (what, x, steps) in [("beside its own hole", 3.0, 1.0), ("across its own hole", 2.25, 3.0)] {
        let (own, opening) = (through(2.0, 0.5), through(x, 0.5));
        let [a, b] = [own, opening].map(|o| circle(o.centre));
        let removed = THICKNESS * (2.0 * disc() - area(&common(&a, &b)));
        check_within(steps * GRID, what, &cut(&WHOLE, Some(own), &[opening]), removed, &FACES, &[a, b]);
    }
}

#[test]
fn a_round_opening_written_twice_is_cut_once() {
    let opening = through(2.0, 0.5);
    let mesh = cut(&WHOLE, None, &[opening, opening]);
    check("twice", &mesh, THICKNESS * disc(), &FACES, &[circle(opening.centre)]);
}

/// An arched door stands on the base of the wall, so its outline changes the
/// wall's own.
#[test]
fn an_arched_door_on_the_base_follows_the_file() {
    let mut door = vec![[1.0, 0.0], [1.8, 0.0]];
    door.extend((0..=CORNERS / 2).map(|i| {
        let (sin, cos) = (TAU * i as f64 / CORNERS as f64).sin_cos();
        [1.4 + 0.4 * cos, 0.4 + 0.4 * sin]
    }));
    let mesh = cut_plans(&[rect([0.0, 0.0], [LENGTH, THICKNESS])], None, &[(through(0.0, 0.0), door.clone())]);
    check("a door", &mesh, THICKNESS * area(&door), &[], &[door.clone()]);
    let tris = triangles(&mesh);
    for y in FACES {
        for c in &door[2..] {
            let near = |p: &P2| (p[0] - c[0]).hypot(p[1] - c[1]) <= GRID;
            assert!(hole_corners(&tris, y).iter().any(near), "the door's corner {c:?} is gone at y = {y}");
        }
    }
    // The wall is a straight sweep of its new outline, with no corner to spare.
    let corners = 4 + door.len();
    assert_eq!(tris.len(), 4 * corners - 4);
}

/// Along the sweep, as a shaft runs through a slab: this is cut in the profile.
#[test]
fn a_round_shaft_along_the_sweep_follows_the_file() {
    let (centre, mut ifc) = ([2.0, 0.6], String::from(HEAD));
    let slab = solid(&mut ifc, 1_000, &rect([0.0, 0.0], [LENGTH, 1.2]), "0.0,0.0,0.0", "0.,0.,1.", THICKNESS);
    let shaft = solid(&mut ifc, 2_000, &circle(centre), "0.0,0.0,0.0", "0.,0.,1.", HEIGHT);
    write!(
        ifc,
        "#20=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#{slab}));
#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#20));
#{WALL}=IFCSLAB('0000000000000000000002',$,'S',$,$,#10,#21,$,$);
#22=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#{shaft}));
#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#24=IFCOPENINGELEMENT('0000000000000000000003',$,'O',$,$,#10,#23,$,$);
#25=IFCRELVOIDSELEMENT('0000000000000000000004',$,$,$,#{WALL},#24);
ENDSEC;
END-ISO-10303-21;
"
    )
    .unwrap();
    let mesh = mesh_of(&ifc, vec![24]);
    assert_eq!(open_edges(&mesh), 0);
    let expected = THICKNESS * (1.2 * LENGTH - disc());
    let room = GRID * (THICKNESS * TAU * RADIUS + 2.4 * LENGTH);
    let got = signed_volume(&mesh);
    assert!((got - expected).abs() <= room, "{got} m3, the file says {expected} m3");
    let tris = triangles(&mesh);
    for c in circle(centre) {
        for z in [0.0, THICKNESS] {
            let near = |v: &[f64; 3]| (v[0] - c[0]).hypot(v[1] - c[1]) <= GRID && (v[2] - z).abs() <= GRID;
            assert!(tris.iter().flatten().any(near), "the shaft's corner {c:?} is gone at z = {z}");
        }
    }
}

/// A curved wall has no flat face for the opening, so it keeps the slower route.
#[test]
fn a_round_opening_in_a_curved_wall_removes_what_the_file_says() {
    // Two arcs of 24 chords over the length of the wall, 0.3 m apart.
    let arc = |radius: f64| {
        (0..=24).map(move |i| {
            let (sin, cos) = (TAU / 6.0 * (i as f64 / 24.0 - 0.5)).sin_cos();
            [2.6 + radius * sin, 5.0 - radius * cos]
        })
    };
    let plan: Vec<P2> = arc(5.0).chain(arc(5.0 - THICKNESS).rev().collect::<Vec<_>>()).collect();
    let centre = [2.4, 0.5];
    let opening = Opening { centre, from: 0.6, depth: 0.8, lean: 0.0 };
    let whole = signed_volume(&cut_plans(std::slice::from_ref(&plan), None, &[]));
    let mesh = cut_plans(std::slice::from_ref(&plan), None, &[(opening, circle(centre))]);
    assert_eq!(open_edges(&mesh), 0);
    // The length of a line inside a polygon, for lines along y or z.
    let inside = |ring: &[P2], x: f64| {
        let hit = |(a, b): (P2, P2)| ((a[0] > x) != (b[0] > x)).then(|| a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]));
        let hits: Vec<f64> = (0..ring.len()).filter_map(|i| hit((ring[i], ring[(i + 1) % ring.len()]))).collect();
        hits.iter().fold(0.0f64, |m, h| m.max(*h)) - hits.iter().fold(f64::INFINITY, |m, h| m.min(*h))
    };
    let (steps, ring) = (20_000, circle(centre));
    let dx = 2.0 * RADIUS / steps as f64;
    let removed: f64 = (0..steps)
        .map(|i| centre[0] - RADIUS + (i as f64 + 0.5) * dx)
        .map(|x| inside(&ring, x) * inside(&plan, x) * dx)
        .sum();
    // A grid step on the walls of the opening, and on both sides of the three
    // facets it runs through: their new corners lie on the grid too.
    let facets = 2.0 * 3.0 * (5.0 * TAU / 6.0 / 24.0) * HEIGHT;
    let (got, room) = (whole - signed_volume(&mesh), GRID * (THICKNESS * TAU * RADIUS + facets));
    assert!(room < 1e-3 * removed, "thinned to 16 corners, the opening is 2 % too small");
    assert!((got - removed).abs() <= room, "{got} m3 are gone, the file says {removed} m3");
}

/// Far from the origin the steps between coordinates are as wide as a small gap
/// between two layers. Joining the seams of the wall must not close the gap.
#[test]
fn a_gap_between_layers_stays_open_far_from_the_origin() {
    let (near, far) = (0.1, 0.1003);
    for x in [0.0, 900.0] {
        let layer = |y0, y1| rect([x, y0], [x + LENGTH, y1]);
        let centre = [x + 2.0, 0.5];
        let mesh = cut_plans(&[layer(0.0, near), layer(far, THICKNESS)], None, &[(through(0.0, 0.0), circle(centre))]);
        let tris = triangles(&mesh);
        for y in [0.0, near, far, THICKNESS] {
            for corner in [[x, 0.0], [x + LENGTH, 0.0], [x + LENGTH, HEIGHT], [x, HEIGHT]] {
                let same = |v: &[f64; 3]| (v[0] - corner[0]).hypot(v[2] - corner[1]) < 1e-3 && (v[1] - y).abs() < 1e-6;
                assert!(tris.iter().flatten().any(same), "the layer's corner {corner:?} has left y = {y}");
            }
        }
        assert!(mesh.triangle_count() > 2 * 4 * CORNERS, "the opening is not cut at x = {x}");
    }
}
