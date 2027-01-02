// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! An opening that starts at a step in the wall's lower edge (#14573).
//!
//! The wall is 6 x 0.3 x 3 m and its lower edge rises by `step` at x = 3.
//! Every opening has one side on that line, so the side lies in the plane of
//! the step's riser. The riser used to be left in the mesh twice: once as the
//! wall's own face and once as a reveal of the opening.
//!
//! The expected volume and surface come from the elevation alone: the cells
//! between all the x and z lines are solid or not, and the outline is every
//! cell side with a solid cell on one side only.

use std::sync::Mutex;

use ifc_lite_geometry::local_frame_set_enabled_override;
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::signed_volume;
use ifc_lite_testkit::step::step_file;

const WALL: u32 = 20;
const LENGTH: f64 = 6.0;
const HEIGHT: f64 = 3.0;
const THICKNESS: f64 = 0.3;
const STEP_X: f64 = 3.0;

/// How the wall's body is authored.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Body {
    /// The elevation, extruded through the thickness.
    Swept,
    /// The same solid as an `IfcFacetedBrep`.
    Brep,
}

#[derive(Clone, Copy, Debug)]
struct Case {
    body: Body,
    step: f64,
    /// The raised part of the lower edge is left of the step, not right.
    mirrored: bool,
    /// Elevation rectangle `[x0, z0, x1, z1]` of the unmirrored wall.
    opening: [f64; 4],
    /// How far the opening reaches past each wall face.
    past: f64,
    /// The wall is turned 30 degrees in plan and moved.
    turned: bool,
}

impl Case {
    /// The wall's elevation, counter-clockwise in (x, z).
    fn outline(&self) -> Vec<[f64; 2]> {
        let ring = vec![
            [0.0, 0.0],
            [STEP_X, 0.0],
            [STEP_X, self.step],
            [LENGTH, self.step],
            [LENGTH, HEIGHT],
            [0.0, HEIGHT],
        ];
        if self.mirrored {
            ring.iter().rev().map(|&[x, z]| [LENGTH - x, z]).collect()
        } else {
            ring
        }
    }

    fn opening_outline(&self) -> Vec<[f64; 2]> {
        let [x0, z0, x1, z1] = self.opening;
        let (x0, x1) = if self.mirrored { (LENGTH - x1, LENGTH - x0) } else { (x0, x1) };
        vec![[x0, z0], [x1, z0], [x1, z1], [x0, z1]]
    }

    /// Exact volume and surface of the cut wall.
    fn expected(&self) -> (f64, f64) {
        let [x0, z0, x1, z1] = self.opening;
        let lines = |mut at: Vec<f64>| {
            at.sort_by(f64::total_cmp);
            at.dedup();
            at
        };
        let xs = lines(vec![0.0, STEP_X, LENGTH, x0, x1]);
        let zs = lines(vec![0.0, self.step, HEIGHT, z0, z1]);
        let solid = |i: isize, k: isize| {
            if i < 0 || k < 0 || i as usize + 1 >= xs.len() || k as usize + 1 >= zs.len() {
                return false;
            }
            let (i, k) = (i as usize, k as usize);
            let (x, z) = ((xs[i] + xs[i + 1]) * 0.5, (zs[k] + zs[k + 1]) * 0.5);
            let in_wall = z > if x > STEP_X { self.step } else { 0.0 };
            in_wall && !(x > x0 && x < x1 && z > z0 && z < z1)
        };
        let (mut area, mut outline) = (0.0, 0.0);
        for i in 0..xs.len() - 1 {
            for k in 0..zs.len() - 1 {
                let (dx, dz) = (xs[i + 1] - xs[i], zs[k + 1] - zs[k]);
                let (i, k) = (i as isize, k as isize);
                if !solid(i, k) {
                    continue;
                }
                area += dx * dz;
                for (di, dk, side) in [(-1, 0, dz), (1, 0, dz), (0, -1, dx), (0, 1, dx)] {
                    if !solid(i + di, k + dk) {
                        outline += side;
                    }
                }
            }
        }
        (area * THICKNESS, 2.0 * area + outline * THICKNESS)
    }
}

/// An elevation ring extruded from `y0` to `y1` as an
/// `IfcProductDefinitionShape`; returns its id.
fn swept(lines: &mut Vec<String>, id: u32, ring: &[[f64; 2]], y0: f64, y1: f64) -> u32 {
    // Profile x is world z and profile y is world x, so the depth is +y.
    let corners: Vec<String> = ring.iter().map(|[x, z]| format!("({z:?},{x:?})")).collect();
    lines.extend([
        format!("#{id}=IFCCARTESIANPOINTLIST2D(({}));", corners.join(",")),
        format!("#{}=IFCINDEXEDPOLYCURVE(#{id},$,.F.);", id + 1),
        format!("#{}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{});", id + 2, id + 1),
        format!("#{}=IFCCARTESIANPOINT((0.,{y0:?},0.));", id + 3),
        format!("#{}=IFCAXIS2PLACEMENT3D(#{},#5,#3);", id + 4, id + 3),
        format!("#{}=IFCEXTRUDEDAREASOLID(#{},#{},#3,{:?});", id + 5, id + 2, id + 4, y1 - y0),
        format!("#{}=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#{}));", id + 6, id + 5),
        format!("#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));", id + 7, id + 6),
    ]);
    id + 7
}

/// The same solid as [`swept`], face by face.
fn brep(lines: &mut Vec<String>, id: u32, ring: &[[f64; 2]], y0: f64, y1: f64) -> u32 {
    let n = ring.len() as u32;
    for (i, [x, z]) in ring.iter().enumerate() {
        let at = id + i as u32;
        lines.push(format!("#{at}=IFCCARTESIANPOINT(({x:?},{y0:?},{z:?}));"));
        lines.push(format!("#{}=IFCCARTESIANPOINT(({x:?},{y1:?},{z:?}));", at + n));
    }
    // Counter-clockwise in (x, z) faces -y.
    let mut loops = vec![(0..n).map(|i| id + i).collect::<Vec<_>>()];
    loops.push((0..n).rev().map(|i| id + n + i).collect());
    loops.extend((0..n).map(|i| {
        let j = (i + 1) % n;
        vec![id + i, id + n + i, id + n + j, id + j]
    }));
    let mut next = id + 2 * n;
    let mut faces = Vec::new();
    for corners in &loops {
        let corners: Vec<String> = corners.iter().map(|c| format!("#{c}")).collect();
        lines.extend([
            format!("#{next}=IFCPOLYLOOP(({}));", corners.join(",")),
            format!("#{}=IFCFACEOUTERBOUND(#{next},.T.);", next + 1),
            format!("#{}=IFCFACE((#{}));", next + 2, next + 1),
        ]);
        faces.push(format!("#{}", next + 2));
        next += 3;
    }
    lines.extend([
        format!("#{next}=IFCCLOSEDSHELL(({}));", faces.join(",")),
        format!("#{}=IFCFACETEDBREP(#{next});", next + 1),
        format!("#{}=IFCSHAPEREPRESENTATION(#8,'Body','Brep',(#{}));", next + 2, next + 1),
        format!("#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));", next + 3, next + 2),
    ]);
    next + 3
}

fn model(case: &Case) -> String {
    let (at, along) = if case.turned {
        let (sin, cos) = 30.0_f64.to_radians().sin_cos();
        ("(12.5,-7.25,0.)", format!("({cos:?},{sin:?},0.)"))
    } else {
        ("(0.,0.,0.)", "(1.,0.,0.)".to_string())
    };
    let mut lines: Vec<String> = [
        "#1=IFCCARTESIANPOINT((0.,0.,0.));",
        "#3=IFCDIRECTION((0.,0.,1.));",
        "#4=IFCDIRECTION((1.,0.,0.));",
        "#5=IFCDIRECTION((0.,1.,0.));",
        "#6=IFCAXIS2PLACEMENT3D(#1,#3,#4);",
        "#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-6,#6,$);",
        "#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#10=IFCUNITASSIGNMENT((#9));",
        "#11=IFCPROJECT('0LowerStep00000000001',$,'Project',$,$,$,$,(#8),#10);",
        "#15=IFCAXIS2PLACEMENT3D(#12,#3,#13);",
        "#7=IFCLOCALPLACEMENT($,#15);",
    ]
    .map(String::from)
    .to_vec();
    lines.push(format!("#12=IFCCARTESIANPOINT({at});"));
    lines.push(format!("#13=IFCDIRECTION({along});"));
    let build = if case.body == Body::Swept { swept } else { brep };
    let body = build(&mut lines, 100, &case.outline(), 0.0, THICKNESS);
    lines.push(format!("#{WALL}=IFCWALL('0LowerStep00000000002',$,'Wall',$,$,#7,#{body},$,$);"));
    let (y0, y1) = (-case.past, THICKNESS + case.past);
    let hole = swept(&mut lines, 300, &case.opening_outline(), y0, y1);
    lines.push(format!(
        "#30=IFCOPENINGELEMENT('0LowerStep00000000003',$,'Opening',$,$,#7,#{hole},$,.OPENING.);"
    ));
    lines.push(format!(
        "#31=IFCRELVOIDSELEMENT('0LowerStep00000000004',$,$,$,#{WALL},#30);"
    ));
    step_file("IFC4", &lines)
}

fn surface(positions: &[f32], indices: &[u32]) -> f64 {
    let p = |i: u32| -> [f64; 3] { std::array::from_fn(|k| f64::from(positions[i as usize * 3 + k])) };
    indices
        .chunks_exact(3)
        .map(|t| {
            let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
            let (u, v): ([f64; 3], [f64; 3]) =
                (std::array::from_fn(|k| b[k] - a[k]), std::array::from_fn(|k| c[k] - a[k]));
            let n = [
                u[1] * v[2] - u[2] * v[1],
                u[2] * v[0] - u[0] * v[2],
                u[0] * v[1] - u[1] * v[0],
            ];
            0.5 * n.iter().map(|x| x * x).sum::<f64>().sqrt()
        })
        .sum()
}

/// Edges that are not used as often one way as the other. An opening on the
/// low part that starts at the raised edge leaves two parts of the wall that
/// touch along one line: four faces meet there and the wall is still closed.
fn open_edges(positions: &[f32], indices: &[u32], cells_per_metre: f64) -> usize {
    EdgeLedger::build_raw(positions, indices, VertexKey::GridMul(cells_per_metre), Degenerate::SkipEdge)
        .unbalanced()
        .count()
}

/// What is wrong with the cut wall, if anything.
fn fault(case: &Case) -> Option<String> {
    let result = process(model(case).as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    let wall: Vec<_> = result.meshes.iter().filter(|mesh| mesh.express_id == WALL).collect();
    assert_eq!(wall.len(), 1, "{case:?}: the wall is one mesh");
    let (positions, indices) = (&wall[0].positions, &wall[0].indices);
    let (volume, area) = case.expected();
    let got = (signed_volume(positions, indices), surface(positions, indices));
    let open = open_edges(positions, indices, 1.0e5);
    // The kernel grid is 15 um, over 45 m2 of wall surface.
    ((got.0 - volume).abs() > 1.0e-3 || (got.1 - area).abs() > 1.0e-3 || open > 0).then(|| {
        format!(
            "{case:?}\n  volume {:.4} m3 (exact {volume:.4}), surface {:.4} m2 (exact {area:.4}, {:+.4}), {open} open edges",
            got.0,
            got.1,
            got.1 - area
        )
    })
}

/// Four openings with one side on the step's line, for a lower edge that
/// rises by `step` at x = 3.
fn openings(step: f64) -> [[f64; 4]; 4] {
    [
        // On the raised part, flush with its lower edge.
        [STEP_X, step, 4.0, 2.1],
        // On the raised part, reaching down to the foot of the wall.
        [STEP_X, 0.0, 4.0, 2.1],
        // On the low part, from the foot of the wall up to the step's line.
        [2.0, 0.0, STEP_X, 2.1],
        // On the low part, starting at the height of the raised edge.
        [2.0, step, STEP_X, 2.1],
    ]
}

fn cases(body: Body, past: f64, turned: bool) -> Vec<Case> {
    let mut cases = Vec::new();
    for step in [0.2, 0.5, 1.0] {
        for mirrored in [false, true] {
            for opening in openings(step) {
                cases.push(Case { body, step, mirrored, opening, past, turned });
            }
        }
    }
    cases
}

/// The frame a wall is cut in is one switch for the whole process.
static FRAME: Mutex<()> = Mutex::new(());

/// Run `work` as the native build cuts (`false`: in the world) and as the
/// browser build does (`true`: in the wall's own frame).
fn in_both_frames(mut work: impl FnMut(bool)) {
    let _one_at_a_time = FRAME.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    for local in [false, true] {
        local_frame_set_enabled_override(Some(local));
        work(local);
    }
    local_frame_set_enabled_override(None);
}

fn check(body: Body) {
    let mut faults = Vec::new();
    let mut total = 0;
    in_both_frames(|local| {
        for past in [0.1, 0.0] {
            for turned in [false, true] {
                let cases = cases(body, past, turned);
                assert_eq!(cases.len(), 24);
                total += cases.len();
                let found: Vec<String> = cases.iter().filter_map(fault).collect();
                println!(
                    "[#14573] {body:?}, local frame {local}, past {past}, turned {turned}: {} of 24",
                    found.len()
                );
                faults.extend(found.into_iter().map(|line| format!("local frame {local}, {line}")));
            }
        }
    });
    assert!(faults.is_empty(), "{} of {total} walls:\n{}", faults.len(), faults.join("\n"));
}

#[test]
fn a_swept_wall_keeps_the_face_of_its_lower_edge_step_once_14573() {
    check(Body::Swept);
}

#[test]
fn a_brep_wall_keeps_the_face_of_its_lower_edge_step_once_14573() {
    check(Body::Brep);
}

/// The wall of issue #098: a 23.34505 x 0.55 x 3.3 m box with seven stepped
/// openings, some flush with its faces. Volume and surface are those of the
/// box and the openings as authored, added up cell by cell; IfcOpenShell 0.8.2
/// reads the same volume.
#[test]
fn the_wall_of_issue_098_has_its_exact_surface_14573() {
    const WALL_W: &[u8] = include_bytes!("../../geometry/tests/fixtures/issue_098_wall_W.ifc");
    let mut faults = Vec::new();
    in_both_frames(|local| {
        let result = process(WALL_W, &ProcessingRequest::full_pass(), &mut ());
        let Some(mesh) = result.meshes.iter().find(|m| m.express_id == 928204) else {
            faults.push(format!("local frame {local}: wall #928204 missing"));
            return;
        };
        let (volume, area) = (
            signed_volume(&mesh.positions, &mesh.indices),
            surface(&mesh.positions, &mesh.indices),
        );
        let open = open_edges(&mesh.positions, &mesh.indices, 1.0e4);
        let line = format!(
            "local frame {local}, #928204: volume {volume:.4} m3, surface {area:.4} m2, {open} open edges"
        );
        println!("[#14573 wall_W] {line}");
        if (volume - 32.4191).abs() > 0.01 || (area - 169.107).abs() > 0.02 || open > 0 {
            faults.push(line);
        }
    });
    assert!(faults.is_empty(), "exact 32.4191 m3, 169.107 m2 and 0 open edges:\n{}", faults.join("\n"));
}
