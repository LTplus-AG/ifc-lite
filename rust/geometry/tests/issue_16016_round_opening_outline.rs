// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #16016: from `Medium` on, a densely sampled outline keeps the points
//! in the file. It used to lose up to 10 mm at every level, so the round
//! windows of AC20-FZK-Haus were cut with 16 of their 128 corners and the
//! walls reached into the window frames.

use ifc_lite_core::{build_entity_index, EntityDecoder, IfcSchema};
use ifc_lite_geometry::{
    void_index_from_content, GeometryRouter, Mesh, ProfileProcessor, TessellationQuality,
};
use std::fmt::Write;

type P2 = [f64; 2];
type Edge = [P2; 2];

/// The engine's coordinate grid in metres.
const GRID: f64 = 1.0 / 65_536.0;
/// What the preview levels may move an outline by, in metres.
const PREVIEW_LIMIT: f64 = 0.01;
const FULL: [TessellationQuality; 3] =
    [TessellationQuality::Medium, TessellationQuality::High, TessellationQuality::Highest];
const PREVIEW: [TessellationQuality; 2] = [TessellationQuality::Lowest, TessellationQuality::Low];

fn distance(p: P2, [a, b]: Edge) -> f64 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let len2 = dx * dx + dy * dy;
    let t = if len2 > 0.0 {
        (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    (p[0] - a[0] - t * dx).hypot(p[1] - a[1] - t * dy)
}

/// Largest distance from a corner of `from` to the outline `to`.
fn one_way(from: &[Edge], to: &[Edge]) -> f64 {
    from.iter()
        .flatten()
        .map(|p| to.iter().map(|e| distance(*p, *e)).fold(f64::INFINITY, f64::min))
        .fold(0.0, f64::max)
}

fn deviation(a: &[Edge], b: &[Edge]) -> f64 {
    one_way(a, b).max(one_way(b, a))
}

/// Needs no edge order: every directed edge adds its own part.
fn area(edges: &[Edge]) -> f64 {
    edges.iter().map(|[a, b]| a[0] * b[1] - b[0] * a[1]).sum::<f64>().abs() / 2.0
}

fn edges_of(points: &[P2]) -> Vec<Edge> {
    (0..points.len()).map(|i| [points[i], points[(i + 1) % points.len()]]).collect()
}

fn circle(radius: f64, corners: usize) -> Vec<P2> {
    (0..corners)
        .map(|i| {
            let a = std::f64::consts::TAU * i as f64 / corners as f64;
            [radius * a.cos(), radius * a.sin()]
        })
        .collect()
}

/// A profile with a 128-corner outline and a 128-corner hole, as polylines.
fn ring_profile() -> String {
    let mut ifc = String::new();
    for (base, radius) in [(100, 0.5), (300, 0.25)] {
        let mut refs = String::new();
        for (i, [x, y]) in circle(radius, 128).into_iter().enumerate() {
            writeln!(ifc, "#{}=IFCCARTESIANPOINT(({x:.15},{y:.15}));", base + i).unwrap();
            write!(refs, "#{},", base + i).unwrap();
        }
        writeln!(ifc, "#{}=IFCPOLYLINE(({refs}#{base}));", base + 150).unwrap();
    }
    ifc.push_str("#1=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#250,(#450));\n");
    ifc
}

/// Outline and hole of [`ring_profile`] at `quality`, without a repeated last point.
fn ring_loops(quality: TessellationQuality) -> [Vec<P2>; 2] {
    let ifc = ring_profile();
    let mut decoder = EntityDecoder::new(&ifc);
    let entity = decoder.decode_by_id(1).expect("profile");
    let profile = ProfileProcessor::new(IfcSchema::new())
        .process(&entity, &mut decoder, quality)
        .expect("outline");
    assert_eq!(profile.holes.len(), 1);
    [&profile.outer, &profile.holes[0]].map(|ring| {
        let mut points: Vec<P2> = ring.iter().map(|p| [p.x, p.y]).collect();
        if points.len() > 1 && points.first() == points.last() {
            points.pop();
        }
        points
    })
}

#[test]
fn dense_outlines_keep_the_points_of_the_file_from_medium_on() {
    for quality in FULL {
        for (points, radius) in ring_loops(quality).iter().zip([0.5, 0.25]) {
            let file = edges_of(&circle(radius, 128));
            let ours = edges_of(points);
            assert_eq!(points.len(), 128, "{quality:?}, radius {radius}");
            let off = deviation(&ours, &file);
            assert!(off < 1e-12, "{quality:?}, radius {radius}: {off} m off the file");
        }
    }
}

#[test]
fn preview_levels_still_thin_dense_outlines() {
    for quality in PREVIEW {
        for (points, radius) in ring_loops(quality).iter().zip([0.5, 0.25]) {
            assert!(
                (12..128).contains(&points.len()),
                "{quality:?}, radius {radius}: {} corners",
                points.len()
            );
            let off = deviation(&edges_of(points), &edges_of(&circle(radius, 128)));
            assert!(off <= PREVIEW_LIMIT, "{quality:?}, radius {radius}: {off} m off the file");
        }
    }
}

const FIXTURE: &str = "ara3d/AC20-FZK-Haus.ifc";

/// A gable wall, its round window, and one outline of the opening between them.
struct RoundWindow {
    wall: u32,
    window: u32,
    outline: u32,
    /// Direction of the outline's x axis along the wall (world Y).
    along: f64,
}

const WINDOWS: [RoundWindow; 2] = [
    RoundWindow { wall: 60012, window: 66459, outline: 60286, along: -1.0 },
    RoundWindow { wall: 67828, window: 74280, outline: 68107, along: 1.0 },
];

/// The opening's outline in the file, placed in world (Y, Z). Its placements
/// put the profile's origin at Y = 5, Z = 3.5, with the y axis pointing down.
fn file_outline(content: &str, window: &RoundWindow) -> Vec<Edge> {
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let line = decoder.decode_by_id(window.outline).expect("outline");
    let points = decoder
        .resolve_ref_list(line.get(0).expect("points of the outline"))
        .expect("points of the outline");
    let mut placed: Vec<P2> = points
        .iter()
        .map(|point| {
            let at = |i: usize| {
                point.get(0).and_then(|c| c.as_list()).and_then(|c| c[i].as_float()).expect("coordinate")
            };
            [5.0 + window.along * at(0), 3.5 - at(1)]
        })
        .collect();
    assert_eq!(placed.len(), 129, "128 corners, the first one repeated");
    placed.pop();
    edges_of(&placed)
}

fn world_triangles(mesh: &Mesh) -> Vec<[[f64; 3]; 3]> {
    let at = |i: u32| {
        let i = i as usize * 3;
        [0, 1, 2].map(|k| f64::from(mesh.positions[i + k]) + mesh.origin[k])
    };
    mesh.indices.chunks_exact(3).map(|t| [at(t[0]), at(t[1]), at(t[2])]).collect()
}

fn mesh_of(content: &str, id: u32, quality: TessellationQuality) -> Vec<[[f64; 3]; 3]> {
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let voids = void_index_from_content(content, &mut decoder);
    let entity = decoder.decode_by_id(id).expect("element");
    let mesh = GeometryRouter::with_scale_and_quality(1.0, quality)
        .process_element_with_voids(&entity, &mut decoder, &voids)
        .expect("mesh");
    world_triangles(&mesh)
}

/// The edge of the round hole on the wall face at `x`, in (Y, Z): the edges
/// near the opening that no second triangle of that face shares.
fn hole_on_face(wall: &[[[f64; 3]; 3]], x: f64) -> Vec<Edge> {
    let same = |a: P2, b: P2| (a[0] - b[0]).abs() < 1e-5 && (a[1] - b[1]).abs() < 1e-5;
    let mut open: Vec<Edge> = Vec::new();
    for t in wall.iter().filter(|t| t.iter().all(|v| (v[0] - x).abs() < 1e-4)) {
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            let edge = [[a[1], a[2]], [b[1], b[2]]];
            match open.iter().position(|e| same(e[0], edge[1]) && same(e[1], edge[0])) {
                Some(shared) => {
                    open.swap_remove(shared);
                }
                None => open.push(edge),
            }
        }
    }
    // The opening has radius 0.5 m around Y = 5, Z = 4.
    open.retain(|e| e.iter().all(|p| (p[0] - 5.0).hypot(p[1] - 4.0) < 0.6));
    open
}

fn faces(wall: &[[[f64; 3]; 3]]) -> [f64; 2] {
    let xs = || wall.iter().flatten().map(|v| v[0]);
    [xs().fold(f64::INFINITY, f64::min), xs().fold(f64::NEG_INFINITY, f64::max)]
}

#[test]
fn round_windows_of_the_fzk_house_follow_the_file_from_medium_on() {
    let content = ifc_lite_testkit::fixture_text_or_skip!(FIXTURE);
    for window in &WINDOWS {
        let file = file_outline(&content, window);
        for quality in FULL {
            let wall = mesh_of(&content, window.wall, quality);
            for x in faces(&wall) {
                let hole = hole_on_face(&wall, x);
                let what = format!("wall #{} at {quality:?}, face x = {x}", window.wall);
                assert!(hole.len() >= 128, "{what}: {} edges", hole.len());
                let off = deviation(&hole, &file);
                assert!(off <= GRID, "{what}: {off} m off the file");
                // An outline that moves by at most GRID changes the area by at
                // most its length (under 4 m) times GRID.
                let (ours, theirs) = (area(&hole), area(&file));
                assert!((ours - theirs).abs() <= 4.0 * GRID, "{what}: {ours} m2, file {theirs} m2");
            }
        }
    }
}

#[test]
fn round_windows_of_the_fzk_house_are_still_thinned_in_previews() {
    let content = ifc_lite_testkit::fixture_text_or_skip!(FIXTURE);
    for window in &WINDOWS {
        let file = file_outline(&content, window);
        for quality in PREVIEW {
            let wall = mesh_of(&content, window.wall, quality);
            for x in faces(&wall) {
                let hole = hole_on_face(&wall, x);
                let what = format!("wall #{} at {quality:?}, face x = {x}", window.wall);
                assert!((12..128).contains(&hole.len()), "{what}: {} edges", hole.len());
                let off = deviation(&hole, &file);
                assert!(off <= PREVIEW_LIMIT + GRID, "{what}: {off} m off the file");
            }
        }
    }
}

/// Even-odd test in (Y, Z).
fn inside(p: P2, outline: &[Edge]) -> bool {
    outline.iter().fold(false, |inside, [a, b]| {
        let crosses = (a[1] > p[1]) != (b[1] > p[1])
            && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0];
        inside != crosses
    })
}

#[test]
fn round_window_frames_of_the_fzk_house_do_not_reach_into_the_wall() {
    let content = ifc_lite_testkit::fixture_text_or_skip!(FIXTURE);
    for window in &WINDOWS {
        let wall = mesh_of(&content, window.wall, TessellationQuality::Medium);
        let hole = hole_on_face(&wall, faces(&wall)[0]);
        assert!(!hole.is_empty(), "wall #{} has no round hole", window.wall);
        let frame = mesh_of(&content, window.window, TessellationQuality::Medium);
        assert!(!frame.is_empty(), "window #{} has no mesh", window.window);
        let overlap = frame
            .iter()
            .flatten()
            .map(|v| [v[1], v[2]])
            .filter(|p| !inside(*p, &hole))
            .map(|p| hole.iter().map(|e| distance(p, *e)).fold(f64::INFINITY, f64::min))
            .fold(0.0, f64::max);
        assert!(overlap <= GRID, "window #{} reaches {overlap} m into the wall", window.window);
    }
}
