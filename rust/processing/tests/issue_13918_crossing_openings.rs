// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings whose outlines cross in a slab that also has other openings
//! (#13918). The planar cut refused such a slab, and every opening then went
//! through the 3D cuts.
//!
//! Slab #12381 of ISSUE_129 (see `issue_8190_slab_flush_openings.rs` for the
//! fixture) has 47 openings. The end of the 0.4 x 3.3 m rectangle #12569
//! overlaps the edge of the large opening #13440 by a few millimetres. The
//! other hosts are written here: a 10 x 8 x 0.4 m slab with openings of
//! authored size, position and depth.
//!
//! Work is counted in triangles handed to the boolean kernel, not in time.

use ifc_lite_geometry::csg::{reset_csg_census, take_csg_census};
use ifc_lite_processing::{process_geometry, MeshData};
use ifc_lite_testkit::mesh::{open_edges, signed_volume, Key};
use std::sync::Mutex;

/// The census is global to the process, so one model is processed at a time.
static CENSUS: Mutex<()> = Mutex::new(());

struct Slab {
    mesh: MeshData,
    /// Operand triangles of every boolean the slab needed.
    kernel_triangles: u64,
}

fn processed(content: &[u8], id: u32) -> Slab {
    let _one_at_a_time = CENSUS.lock().unwrap_or_else(|e| e.into_inner());
    reset_csg_census();
    let result = process_geometry(content);
    let kernel_triangles = take_csg_census()
        .iter()
        .map(|op| u64::from(op.a_tris) + u64::from(op.b_tris))
        .sum();
    let mut meshes: Vec<_> = result.meshes.into_iter().filter(|m| m.express_id == id).collect();
    assert_eq!(meshes.len(), 1, "#{id} is one mesh");
    let slab = Slab { mesh: meshes.remove(0), kernel_triangles };
    eprintln!(
        "#{id}: {kernel_triangles} kernel triangles, volume {}, open edges {}",
        slab.volume(),
        slab.open_edges()
    );
    slab
}

impl Slab {
    fn volume(&self) -> f64 {
        signed_volume(&self.mesh.positions, &self.mesh.indices)
    }

    fn open_edges(&self) -> usize {
        open_edges(&self.mesh.positions, &self.mesh.indices, Key::Grid(1.0e-5))
    }
}

const SLAB: u32 = 12381;

fn fixture() -> String {
    let path = format!("{}/tests/fixtures/issue_8190_slab_12381.ifc", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {path}: {e}"))
}

/// The fixture without the relation that lets `opening` void the slab.
fn fixture_without(opening: u32) -> String {
    let end = format!(",#{SLAB},#{opening});");
    let text = fixture();
    let kept: Vec<_> = text
        .lines()
        .filter(|l| !(l.contains("IFCRELVOIDSELEMENT") && l.trim_end().ends_with(&end)))
        .collect();
    assert_eq!(kept.len() + 1, text.lines().count(), "one relation removed");
    kept.join("\n")
}

/// In native IFC coordinates the caps are 1.2 m apart along Z. A through
/// cutter can split a wall diagonal between them (#12521 on arc #12342).
/// Such a point must lie on the vertical wall traced by both cap rims.
fn check_slab_faces(positions: &[f32], indices: &[u32]) -> Result<(), String> {
    const EPS: f64 = 5.0e-6;
    let points: Vec<_> = positions
        .chunks_exact(3)
        .map(|p| [p[0], p[1], p[2]].map(f64::from))
        .collect();
    let bottom = points.iter().map(|p| p[2]).fold(f64::INFINITY, f64::min);
    let top = bottom + 1.2;
    let on = |p: [f64; 3], z: f64| (p[2] - z).abs() < EPS;

    // A wall projects to a line in XY. Its edges on each cap trace the
    // rim, excluding the internal diagonals of the cap triangulation.
    let mut rims = [Vec::new(), Vec::new()];
    for tri in indices.chunks_exact(3) {
        let p = [tri[0], tri[1], tri[2]].map(|i| points[i as usize]);
        if [bottom, top].iter().any(|&z| p.iter().all(|&v| on(v, z))) {
            continue;
        }
        let [a, b, c] = p;
        let span = |u: [f64; 3], v: [f64; 3]| (u[0] - v[0]).hypot(u[1] - v[1]);
        let longest = span(a, b).max(span(b, c)).max(span(c, a));
        let area2 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        // Twice the projected area divided by the longest edge is the width.
        if area2.abs() >= EPS * longest {
            return Err(format!("triangle off the caps and walls: {p:?}"));
        }
        for (rim, z) in rims.iter_mut().zip([bottom, top]) {
            for (u, v) in [(a, b), (b, c), (c, a)] {
                if on(u, z) && on(v, z) {
                    rim.push((u, v));
                }
            }
        }
    }
    assert!(rims.iter().all(|rim| !rim.is_empty()), "both faces are there");

    for p in points {
        if on(p, bottom) || on(p, top) {
            continue;
        }
        let on_both = rims.iter().all(|edges| {
            edges.iter().any(|&(a, b)| {
                let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
                let (x, y) = (p[0] - a[0], p[1] - a[1]);
                let t = ((x * dx + y * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
                (x - t * dx).hypot(y - t * dy) < EPS
            })
        });
        if !(bottom < p[2] && p[2] < top && on_both) {
            return Err(format!("vertex off the caps and walls: {p:?}"));
        }
    }
    Ok(())
}

#[test]
fn wall_subdivisions_must_stay_on_the_face_13918() {
    // A wall split at its diagonal, in a translated frame.
    let wall = |x, y, z| {
        let points = [
            0., 0., 2., 1., 0., 2., 1., 0., 3.2, 0., 0., 3.2, x, y, z,
        ];
        check_slab_faces(&points, &[0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4])
    };
    assert!(wall(0.25, 0., 2.3).is_ok());
    assert!(wall(0.25, 6.0e-6, 2.3).is_err(), "off the wall");
    assert!(wall(1.000006, 0., 2.3).is_err(), "past the rim");
    assert!(wall(0.25, 0., 3.200006).is_err(), "above the cap");

    // A cap triangle attached to the same wall, with its far corner 6 um low.
    let dent = [0., 0., 2., 1., 0., 2., 1., 0., 3.2, 0., 0., 3.2, 0.25, 1., 3.199994];
    assert!(check_slab_faces(&dent, &[0, 1, 2, 2, 3, 0, 3, 2, 4]).is_err());
}

/// The volumes are computed from the file's outlines by another polygon
/// library, with 0.05 degree arc steps: 1437.1293 m3, and 1.5635 m3 less than
/// without #12569 (0.4 x 3.3 m less its 0.0171 m2 inside #13440, 1.2 m deep).
#[test]
fn slab_12381_is_cut_without_the_kernel_pass_its_crossing_openings_caused_13918() {
    let (all, without) = (
        processed(fixture().as_bytes(), SLAB),
        processed(fixture_without(12569).as_bytes(), SLAB),
    );
    assert_eq!(all.open_edges(), 0, "closed");
    check_slab_faces(&all.mesh.positions, &all.mesh.indices).unwrap();
    // The arcs are drawn as chords, which takes about 0.04 m3 off. An opening
    // of 0.1 m2 left uncut would show.
    let volume = all.volume();
    assert!((volume - 1437.1293).abs() < 0.1, "volume {volume}");
    let removed = without.volume() - volume;
    assert!((removed - 1.5635).abs() < 2.0e-3, "#12569 removes {removed}");
    // One more opening may not send the others to the kernel.
    let (with_it, without_it) = (all.kernel_triangles, without.kernel_triangles);
    assert!(
        with_it <= without_it + without_it / 4,
        "{with_it} kernel triangles, {without_it} without #12569"
    );
}

/// An opening: centre, size, turn in degrees, and depth below the top face.
/// Every opening starts 0.1 m above the slab.
#[derive(Clone, Copy)]
struct Opening {
    at: [f64; 2],
    size: [f64; 2],
    turn: f64,
    depth: f64,
}

const THICKNESS: f64 = 0.4;
const THROUGH: f64 = THICKNESS + 0.1;

fn opening(at: [f64; 2], size: [f64; 2], depth: f64) -> Opening {
    Opening { at, size, turn: 0.0, depth }
}

impl Opening {
    fn contains(&self, x: f64, y: f64) -> bool {
        let (s, c) = self.turn.to_radians().sin_cos();
        let (dx, dy) = (x - self.at[0], y - self.at[1]);
        (dx * c + dy * s).abs() < self.size[0] / 2.0
            && (dy * c - dx * s).abs() < self.size[1] / 2.0
    }
}

/// What the openings leave of the slab: per point of a 5 mm grid the deepest
/// opening decides. Exact for edges on multiples of 5 mm.
fn authored_volume(openings: &[Opening]) -> f64 {
    const STEP: f64 = 0.005;
    let mut removed = 0.0;
    for i in 0..2000 {
        for j in 0..1600 {
            let (x, y) = ((f64::from(i) + 0.5) * STEP, (f64::from(j) + 0.5) * STEP);
            let depth = openings
                .iter()
                .filter(|o| o.contains(x, y))
                .map(|o| o.depth)
                .fold(0.0, f64::max);
            removed += depth.min(THICKNESS) * STEP * STEP;
        }
    }
    10.0 * 8.0 * THICKNESS - removed
}

const HOST: u32 = 50;

fn slab(site: &str, openings: &[Opening]) -> Vec<u8> {
    let mut lines: Vec<String> = [
        "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#2=IFCUNITASSIGNMENT((#1));",
        "#3=IFCCARTESIANPOINT((0.,0.,0.));",
        "#4=IFCDIRECTION((0.,0.,1.));",
        "#5=IFCDIRECTION((1.,0.,0.));",
        "#6=IFCAXIS2PLACEMENT3D(#3,#4,#5);",
        "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);",
        "#8=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'p',$,$,$,$,(#7),#2);",
        "#13=IFCLOCALPLACEMENT($,#12);",
        "#14=IFCSITE('1YvctVUKr0kugbFTf53O9L',$,'s',$,$,#13,$,$,.ELEMENT.,$,$,$,$,$);",
        "#15=IFCRELAGGREGATES('4YvctVUKr0kugbFTf53O9L',$,$,$,#8,(#14));",
        "#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('8YvctVUKr0kugbFTf53O9L',$,$,$,(#50),#14);",
        "#20=IFCCARTESIANPOINT((5.,4.));",
        "#21=IFCAXIS2PLACEMENT2D(#20,$);",
        "#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,10.,8.);",
        "#24=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#23));",
        "#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));",
        "#26=IFCLOCALPLACEMENT(#13,#6);",
        "#50=IFCSLAB('7YvctVUKr0kugbFTf53O9L',$,'slab',$,$,#26,#25,$,.FLOOR.);",
    ]
    .map(String::from)
    .to_vec();
    lines.push(format!("#10=IFCCARTESIANPOINT(({site}));"));
    lines.push("#11=IFCDIRECTION((0.92,0.39,0.));".into());
    lines.push("#12=IFCAXIS2PLACEMENT3D(#10,#4,#11);".into());
    lines.push(format!("#23=IFCEXTRUDEDAREASOLID(#22,#6,#4,{THICKNESS:?});"));
    for (k, o) in openings.iter().enumerate() {
        let n = 100 + 20 * k;
        let (s, c) = o.turn.to_radians().sin_cos();
        lines.extend([
            format!("#{n}=IFCCARTESIANPOINT(({:?},{:?}));", o.at[0], o.at[1]),
            format!("#{}=IFCDIRECTION(({c:?},{s:?}));", n + 1),
            format!("#{}=IFCAXIS2PLACEMENT2D(#{n},#{});", n + 2, n + 1),
            format!(
                "#{}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#{},{:?},{:?});",
                n + 3,
                n + 2,
                o.size[0],
                o.size[1]
            ),
            format!("#{}=IFCCARTESIANPOINT((0.,0.,{:?}));", n + 4, THICKNESS - o.depth),
            format!("#{}=IFCAXIS2PLACEMENT3D(#{},#4,#5);", n + 5, n + 4),
            format!(
                "#{}=IFCEXTRUDEDAREASOLID(#{},#{},#4,{:?});",
                n + 6,
                n + 3,
                n + 5,
                o.depth + 0.1
            ),
            format!("#{}=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#{}));", n + 7, n + 6),
            format!("#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));", n + 8, n + 7),
            format!("#{}=IFCLOCALPLACEMENT(#26,#6);", n + 9),
            format!(
                "#{}=IFCOPENINGELEMENT('2YvctVUKr0kugbFTf5{n:04}',$,'o',$,$,#{},#{},$,.OPENING.);",
                n + 10,
                n + 9,
                n + 8
            ),
            format!(
                "#{}=IFCRELVOIDSELEMENT('3YvctVUKr0kugbFTf5{n:04}',$,$,$,#{HOST},#{});",
                n + 11,
                n + 10
            ),
        ]);
    }
    ifc_lite_testkit::step::step_file("IFC4", &lines).into_bytes()
}

/// Crossing openings with a recess that keeps the slab off the purely planar
/// route, near the origin and at survey coordinates. Where two or more go all
/// the way through, no case needs kernel work. Without merging, the pair, the
/// chain and the strip beside a free recess did. A pair with a recess on its own
/// edge never did, and merging must not bring it in.
#[test]
fn crossing_openings_remove_what_was_authored_at_every_depth_13918() {
    let square = opening([3.0, 3.0], [2.0, 2.0], THROUGH);
    let corner = opening([4.0, 4.0], [1.5, 1.5], THROUGH);
    let recess = opening([8.0, 6.5], [1.0, 1.0], 0.15);
    let cases: [(&str, Vec<Opening>); 8] = [
        ("two crossing, no recess", vec![square, corner]),
        ("two crossing", vec![square, corner, recess]),
        ("a chain of three", vec![square, corner, opening([5.0, 3.5], [1.0, 1.0], THROUGH), recess]),
        (
            "a narrow strip shared",
            vec![square, Opening { turn: 1.5, ..opening([4.094, 3.0], [0.2, 1.0], THROUGH) }, recess],
        ),
        // The openings below differ in depth: only through openings may merge.
        (
            "a recess crossing the crossing pair",
            vec![square, corner, opening([4.0, 2.5], [1.0, 2.0], 0.15)],
        ),
        (
            "two recesses crossing the pair and each other",
            vec![
                square,
                corner,
                opening([4.0, 2.5], [1.0, 2.0], 0.15),
                opening([4.5, 3.0], [1.5, 0.5], 0.25),
            ],
        ),
        (
            "a recess with an edge on a wall of the pair",
            vec![square, corner, opening([4.5, 3.0], [1.5, 0.5], 0.25)],
        ),
        (
            "a recess stopping 1 mm above the bottom",
            vec![square, opening([4.0, 4.0], [1.5, 1.5], THICKNESS - 0.001), recess],
        ),
    ];
    let mut wrong = Vec::new();
    for site in ["0.,0.,0.", "1661267.2374,8178640.5132,-14.1"] {
        for (what, openings) in &cases {
            let result = processed(&slab(site, openings), HOST);
            let (volume, expected) = (result.volume(), authored_volume(openings));
            // f32 positions relative to the element, and the grid on turned edges.
            if (volume - expected).abs() >= 1.0e-3 {
                wrong.push(format!("{what} at {site}: volume {volume}, authored {expected}"));
            }
            if result.open_edges() != 0 {
                wrong.push(format!("{what} at {site}: {} open edges", result.open_edges()));
            }
            let through = openings.iter().filter(|o| o.depth == THROUGH).count();
            if through > 1 && result.kernel_triangles != 0 {
                wrong.push(format!("{what} at {site}: {} kernel triangles", result.kernel_triangles));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// Touching in a corner or crossing around a core: no single outline says
/// that, so these are not merged, and what is removed is what was authored.
/// That a refused merge leaves the very mesh of the cut without it is checked
/// where both cuts can be made side by side, in the geometry crate's
/// `trenches_around_a_core_still_take_the_exact_cut_13918`.
#[test]
fn outlines_that_make_no_single_opening_keep_their_cut_13918() {
    let recess = opening([8.0, 6.5], [1.0, 1.0], 0.15);
    let bar = |at, size| opening(at, size, THROUGH);
    let cases = [
        ("corner on corner", vec![bar([2.0, 2.0], [1.0, 1.0]), bar([3.0, 3.0], [1.0, 1.0]), recess]),
        (
            "a frame around a core",
            vec![
                bar([4.0, 2.0], [4.0, 0.5]),
                bar([4.0, 5.0], [4.0, 0.5]),
                bar([2.5, 3.5], [0.5, 4.0]),
                bar([5.5, 3.5], [0.5, 4.0]),
                recess,
            ],
        ),
    ];
    for (what, openings) in cases {
        let result = processed(&slab("0.,0.,0.", &openings), HOST);
        let (volume, expected) = (result.volume(), authored_volume(&openings));
        assert!((volume - expected).abs() < 1.0e-3, "{what}: volume {volume}, authored {expected}");
    }
}
