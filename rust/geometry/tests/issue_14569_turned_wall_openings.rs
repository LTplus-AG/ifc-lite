// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14569: a box opening turned by less than 1° against the project axes was
//! cut as its bounds along those axes, which gain `size · sin(angle)`: 17 mm on
//! a 1 m opening at 1°, 8.8 l out of a 0.2 m wall. Every case here compares the
//! cut wall with its calculated volume.

mod voids_common;

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{GeometryRouter, RouterConfig};
use voids_common::production::build_void_index_like_production;

/// A box in the wall's frame: `[min, max]` along the wall, across it and up.
type Box3 = [[f64; 2]; 3];

/// Hosts are small around their opening: the error a cut may have grows with
/// the surface, see [`rounding`].
const WALL: Box3 = [[0.75, 2.25], [0.0, 0.2], [0.75, 2.25]];
/// 1 m by 1 m, 0.1 m past either face.
const WINDOW: Box3 = [[1.0, 2.0], [-0.1, 0.3], [1.0, 2.0]];
/// 1 m by 1 m, 0.05 m deep from the outer face.
const RECESS: Box3 = [[1.0, 2.0], [0.15, 0.2], [1.0, 2.0]];
/// The same, 12 mm deep.
const SHALLOW: Box3 = [[1.0, 2.0], [0.188, 0.2], [1.0, 2.0]];

/// Across the wall: a 12 mm finish on the outer face of [`WALL`], its core.
const FINISH: [f64; 2] = [0.2, 0.212];
/// 1 m by 1 m through the finish, ending on the core.
const TO_CORE: Box3 = [[1.0, 2.0], [0.2, 0.212], [1.0, 2.0]];
/// The same, 0.1 m past the outer face.
const PAST_FINISH: Box3 = [[1.0, 2.0], [0.2, 0.312], [1.0, 2.0]];
/// 1 m by 1 m through core and finish.
const THROUGH_BOTH: Box3 = [[1.0, 2.0], [-0.1, 0.312], [1.0, 2.0]];

/// How a box is written: swept up, swept across the wall, or as triangles,
/// which author no direction.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Body {
    SweptUp,
    SweptAcross,
    Triangles,
}

impl Body {
    /// The records of `b` from `#id`, its item last at `#id+9`.
    fn step(self, id: u32, b: &Box3) -> String {
        let n = |k: u32| id + k;
        let size = b.map(|[lo, hi]| hi - lo);
        let mid = b.map(|[lo, hi]| (lo + hi) * 0.5);
        let swept = |origin: [f64; 3], axis: &str, x: &str, dims: [f64; 2], depth: f64| {
            format!(
                "#{p}=IFCCARTESIANPOINT(({:?},{:?},{:?}));\n\
                 #{a}=IFCAXIS2PLACEMENT3D(#{p},{axis},{x});\n\
                 #{r}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{:?},{:?});\n\
                 #{e}=IFCEXTRUDEDAREASOLID(#{r},#{a},#14,{depth:?});\n",
                origin[0], origin[1], origin[2], dims[0], dims[1],
                p = n(0), a = n(1), r = n(2), e = n(9),
            )
        };
        match self {
            Self::SweptUp => swept([mid[0], mid[1], b[2][0]], "#14", "#17", [size[0], size[1]], size[2]),
            // Local z runs across the wall (+y), so local y runs down.
            Self::SweptAcross => {
                swept([mid[0], b[1][0], mid[2]], "#15", "#17", [size[0], size[2]], size[1])
            }
            Self::Triangles => face_set(id, &[*b]),
        }
    }

    fn representation(self) -> &'static str {
        if self == Self::Triangles { "Tessellation" } else { "SweptSolid" }
    }
}

/// One face set `#id+9` holding every box of `boxes` as a closed shell.
fn face_set(id: u32, boxes: &[Box3]) -> String {
    let ring = |b: &Box3| [(0, 0), (1, 0), (1, 1), (0, 1)].map(|(x, y)| [b[0][x], b[1][y]]);
    prisms(id, &boxes.iter().map(|b| (ring(b), b[2])).collect::<Vec<_>>())
}

/// [`face_set`] for upright prisms: four corners in plan, bottom and top.
fn prisms(id: u32, shells: &[([[f64; 2]; 4], [f64; 2])]) -> String {
    const SIDES: [[usize; 3]; 12] = [
        [1, 3, 2], [1, 4, 3], [5, 6, 7], [5, 7, 8], [1, 2, 6], [1, 6, 5],
        [2, 3, 7], [2, 7, 6], [3, 4, 8], [3, 8, 7], [4, 1, 5], [4, 5, 8],
    ];
    let (mut points, mut faces) = (Vec::new(), Vec::new());
    for (ring, heights) in shells {
        let first = points.len();
        faces.extend(SIDES.map(|t| format!("({},{},{})", t[0] + first, t[1] + first, t[2] + first)));
        for z in heights {
            points.extend(ring.map(|[x, y]| format!("({x:?},{y:?},{z:?})")));
        }
    }
    format!(
        "#{id}=IFCCARTESIANPOINTLIST3D(({}),$);\n#{t}=IFCTRIANGULATEDFACESET(#{id},$,.T.,({}),$);\n",
        points.join(","), faces.join(","), t = id + 9,
    )
}

/// `host` with `openings`, each with its own turn against the host in degrees
/// about the vertical through its centre. The host is turned by `turn`.
fn model(turn: f64, element: &str, host: (Body, Box3), openings: &[(Body, Box3, f64)]) -> String {
    let (body, solid) = host;
    model_of(turn, element, &body.step(60, &solid), "(#69)", body.representation(), openings)
}

/// [`model`] for a host whose `items` are written in `records`.
fn model_of(
    turn: f64,
    element: &str,
    records: &str,
    items: &str,
    representation: &str,
    openings: &[(Body, Box3, f64)],
) -> String {
    let dir = |deg: f64| {
        let (s, c) = deg.to_radians().sin_cos();
        format!("({c:?},{s:?},0.)")
    };
    let mut data = format!(
        "#31=IFCDIRECTION({});\n{records}#50=IFCSHAPEREPRESENTATION(#13,'Body','{representation}',{items});\n",
        dir(turn),
    );
    for (i, (body, cut, own_turn)) in openings.iter().enumerate() {
        let id = 200 + 100 * i as u32;
        let mid = [(cut[0][0] + cut[0][1]) * 0.5, (cut[1][0] + cut[1][1]) * 0.5];
        let about = [cut[0].map(|v| v - mid[0]), cut[1].map(|v| v - mid[1]), cut[2]];
        data += &format!(
            "{records}#{a}=IFCCARTESIANPOINT(({:?},{:?},0.));\n#{b}=IFCDIRECTION({});\n\
             #{c}=IFCAXIS2PLACEMENT3D(#{a},#14,#{b});\n#{d}=IFCLOCALPLACEMENT(#33,#{c});\n\
             #{e}=IFCSHAPEREPRESENTATION(#13,'Body','{}',(#{item}));\n\
             #{f}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{e}));\n\
             #{id}=IFCOPENINGELEMENT('0TurnedOpening00000{id}',$,$,$,$,#{d},#{f},$,.OPENING.);\n\
             #{g}=IFCRELVOIDSELEMENT('0TurnedVoids0000000{id}',$,$,$,#100,#{id});\n",
            mid[0], mid[1], dir(*own_turn), body.representation(),
            records = body.step(id + 20, &about), item = id + 29,
            a = id + 1, b = id + 2, c = id + 3, d = id + 4, e = id + 5, f = id + 6, g = id + 7,
        );
    }
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0TurnedWall00000000001',$,'P',$,$,$,$,(#10),#7);\n#7=IFCUNITASSIGNMENT((#8));\n\
         #8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);\n\
         #11=IFCAXIS2PLACEMENT3D(#12,$,$);\n#12=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);\n\
         #14=IFCDIRECTION((0.,0.,1.));\n#15=IFCDIRECTION((0.,1.,0.));\n#17=IFCDIRECTION((1.,0.,0.));\n\
         #30=IFCCARTESIANPOINT((3.,2.274,0.5));\n#32=IFCAXIS2PLACEMENT3D(#30,#14,#31);\n\
         #33=IFCLOCALPLACEMENT($,#32);\n{data}#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));\n\
         #100={element}('0TurnedWall00000000002',$,'Host',$,$,#33,#51,$,$);\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn volume(b: &Box3) -> f64 {
    b.iter().map(|[lo, hi]| hi - lo).product()
}

/// What `host` keeps of its volume, in litres off the calculated value, and
/// the open edges of the cut on a millimetre grid. The volume is read off the
/// vertices as stored: `kernel::mesh_volume` rounds each to the grid again,
/// which adds a second [`rounding`] to the one of the cut.
fn cut_error(content: &str, local_frame: bool, expected: f64) -> (f64, usize) {
    let voids = build_void_index_like_production(content);
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let host = decoder.decode_by_id(100).unwrap();
    let router = GeometryRouter::from_config(RouterConfig {
        local_frame: Some(local_frame),
        ..RouterConfig::default()
    });
    let mesh = router.process_element_with_voids(&host, &mut decoder, &voids).expect("the host meshes");
    let ledger = EdgeLedger::build(&mesh, VertexKey::GridMul(1.0e3), Degenerate::SkipTriangle);
    ((signed_volume(&mesh) - expected) * 1000.0, ledger.unbalanced().count())
}

/// The kernel's grid in metres.
const GRID_STEP: f64 = 1.0 / 65_536.0;

/// The litres a solid of `surface` square metres, turned by `turn` degrees,
/// may be off its calculated volume, on either route. Each coordinate rounds
/// to the grid by up to half a step, so a point of a face turned by the angle
/// moves up to `(|cos| + |sin|) / 2` steps along the normal, and every face of
/// the cut solid can move outwards or inwards at once. One step over the
/// host's face is not the limit: it leaves out the narrow faces, the reveals
/// and a recess's floor, and the two rounded axes of a turned face.
fn rounding(surface: f64, turn: f64) -> f64 {
    let (s, c) = turn.to_radians().sin_cos();
    0.5 * GRID_STEP * surface * (c.abs() + s.abs()) * 1000.0
}

/// The surface of `b` in square metres.
fn surface(b: &Box3) -> f64 {
    let [x, y, z] = b.map(|[lo, hi]| hi - lo);
    2.0 * (x * y + y * z + z * x)
}

/// What `cut` adds to the surface of `solid`: its faces inside the solid, less
/// the holes it leaves in the solid's own faces.
fn surface_added(solid: &Box3, cut: &Box3) -> f64 {
    let part: Box3 = std::array::from_fn(|k| [cut[k][0].max(solid[k][0]), cut[k][1].min(solid[k][1])]);
    if part.iter().any(|[lo, hi]| lo >= hi) {
        return 0.0;
    }
    (0..3)
        .map(|k| {
            let inside = |at: f64| if solid[k][0] < at && at < solid[k][1] { 1.0 } else { -1.0 };
            volume(&part) / (part[k][1] - part[k][0]) * (inside(part[k][0]) + inside(part[k][1]))
        })
        .sum()
}

/// The default route: with the fast paths off, no known fault shows here.
fn default_route() -> bool {
    std::env::var("IFC_LITE_PRISM_CUT").map_or(true, |switch| switch != "0")
}

/// What a case is off beyond the rounding, in litres, for a fault with its own
/// issue.
#[derive(Clone, Copy, Default)]
struct Known {
    /// It may remove up to this much more.
    overcut: f64,
    /// It is off by this much. A case that is not any longer fails, so that
    /// it is taken off the list.
    off: f64,
}

/// #14843: the cut of an extruded wall by a recess extruded across it goes
/// 0.1 mm past the recess's floor. Remove this with #14843.
fn floor_overcut(host: Body, opening: Body, solid: &Box3, cut: &Box3) -> Known {
    let has_floor = cut[1][0] > solid[1][0];
    if !default_route() || !has_floor || (host, opening) != (Body::SweptUp, Body::SweptAcross) {
        return Known::default();
    }
    let floor = (cut[0][1] - cut[0][0]) * (cut[2][1] - cut[2][0]);
    Known { overcut: 1.0e-4 * floor * 1000.0, ..Known::default() }
}

/// #14857: four cases, each layer layout with an opening swept up and one as
/// triangles. The recess cut at its own size tears, so the wall keeps the cut
/// it had before #14569: the recess's bounds, whose corner lies `sin(turn)` in
/// the core. Of a 1 m by 1 m recess that takes a wedge of half that depth.
fn cut_as_its_bounds(turn: f64, core: &Box3, opening: Body, cut: &Box3, local_frame: bool) -> Known {
    let listed = turn == 0.375 && *core != WALL && *cut == TO_CORE && opening != Body::SweptAcross;
    if !(listed && default_route() && !local_frame) {
        return Known::default();
    }
    Known { off: -0.5 * turn.to_radians().tan() * 1000.0, ..Known::default() }
}

/// Both vertex storages of one case: absolute (server) and relative to the
/// element's own origin (browser). `limit` is in litres, either way; `known`
/// is asked per storage. No case may have an open edge.
fn check(failures: &mut Vec<String>, case: &str, content: &str, expected: f64, limit: f64, known: impl Fn(bool) -> Known) {
    for local_frame in [false, true] {
        let (litres, open) = cut_error(content, local_frame, expected);
        let Known { overcut, off } = known(local_frame);
        let (least, most) = (off - limit - overcut, off + limit);
        let line = format!("{case} local_frame={local_frame}: {litres:+.4} l, limit {least:+.4} {most:+.4}, {open} open edges");
        println!("{line}");
        if !(least..=most).contains(&litres) || open != 0 {
            failures.push(line);
        }
    }
}

/// At 0.002°, 0.0035° and 0.375° the cut of a two-layer wall tears (#14857):
/// without the second cut in `closed_cut` those cases have open edges.
const TURNS: [f64; 19] = [
    0.0, 0.001, 0.002, 0.003, 0.0035, 0.006, 0.008, 0.01, 0.05, 0.168, 0.375, 0.5, 0.9, 0.99, 1.0,
    1.5, -0.3, 89.7, 180.4,
];

/// Each host body with each opening body, straight through and as a recess.
fn turned_openings(element: &str, host: &Box3, cuts: &[(&str, Box3, f64)]) {
    let mut failures = Vec::new();
    for turn in TURNS {
        for host_body in [Body::SweptUp, Body::Triangles] {
            for body in [Body::SweptAcross, Body::SweptUp, Body::Triangles] {
                for (name, cut, removed) in cuts {
                    let content = model(turn, element, (host_body, *host), &[(body, *cut, 0.0)]);
                    let case = format!("{turn}° {host_body:?} host, {body:?} {name}");
                    let limit = rounding(surface(host) + surface_added(host, cut), turn);
                    let known = |_| floor_overcut(host_body, body, host, cut);
                    check(&mut failures, &case, &content, volume(host) - removed, limit, known);
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} failed:\n{}", failures.len(), failures.join("\n"));
}

#[test]
fn an_opening_turned_with_its_wall_removes_its_own_volume() {
    let cuts = [("window", WINDOW, 0.2), ("recess", RECESS, 0.05), ("shallow recess", SHALLOW, 0.012)];
    turned_openings("IFCWALL", &WALL, &cuts);
}

/// Core and finish as two shells of one face set, or as two face sets. The
/// bounds of a recess that ends on the core reach into it, which cut the
/// recess through the whole wall: 200 l at 0.5°.
#[test]
fn an_opening_turned_with_a_wall_of_two_layers_removes_its_own_volume() {
    let cuts = [
        ("recess to the core", TO_CORE, 0.012),
        ("recess past the finish", PAST_FINISH, 0.012),
        ("window", THROUGH_BOTH, 0.212),
    ];
    let mut failures = Vec::new();
    for core in [WALL, [[0.0, 4.0], WALL[1], [0.0, 3.0]]] {
        let finish = [core[0], FINISH, core[2]];
        let whole = volume(&core) + volume(&finish);
        let one_mesh = (face_set(60, &[core, finish]), "(#69)", "one mesh");
        let two_items = (face_set(60, &[core]) + &face_set(70, &[finish]), "(#69,#79)", "two items");
        for turn in TURNS {
            for (records, items, layers) in [&one_mesh, &two_items] {
                for body in [Body::SweptAcross, Body::SweptUp, Body::Triangles] {
                    for (name, cut, removed) in cuts {
                        let openings = [(body, cut, 0.0)];
                        let content = model_of(turn, "IFCWALL", records, items, "Tessellation", &openings);
                        let case = format!("{turn}° {layers}, {body:?} {name}");
                        let faces = [&core, &finish].map(|layer| surface(layer) + surface_added(layer, &cut));
                        let limit = rounding(faces.iter().sum(), turn);
                        let known = |local_frame| cut_as_its_bounds(turn, &core, body, &cut, local_frame);
                        check(&mut failures, &case, &content, whole - removed, limit, known);
                    }
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} failed:\n{}", failures.len(), failures.join("\n"));
}

#[test]
fn an_opening_turned_with_its_slab_removes_its_own_volume() {
    let slab = [[0.75, 2.25], [0.75, 2.75], [0.0, 0.3]];
    let shaft = [[1.0, 2.0], [1.0, 2.5], [-0.1, 0.4]];
    turned_openings("IFCSLAB", &slab, &[("shaft", shaft, 0.45)]);
}

/// The wall frame is taken from one opening. A second one turned against it
/// by less than 1° was cut as its bounds along that frame. An opening through
/// both faces removes its width over the cosine of its turn, times the
/// thickness.
#[test]
fn an_opening_turned_against_its_wall_removes_its_own_volume() {
    let wall = [[0.75, 3.75], WALL[1], WALL[2]];
    let second = [[2.5, 3.5], [-0.1, 0.3], [1.0, 2.0]];
    let mut failures = Vec::new();
    for turn in [0.0, 0.4, 30.0] {
        for own_turn in [0.1, 0.5, 0.9, 1.1] {
            for host_body in [Body::SweptUp, Body::Triangles] {
                for body in [Body::SweptAcross, Body::Triangles] {
                    let openings = [(body, WINDOW, 0.0), (body, second, own_turn)];
                    let content = model(turn, "IFCWALL", (host_body, wall), &openings);
                    // Every face of the second opening grows by the same factor.
                    let wider = 1.0 / own_turn.to_radians().cos();
                    let removed = 0.2 + 0.2 * wider;
                    let limit = rounding(surface(&wall) + surface_added(&wall, &WINDOW), turn)
                        + rounding(surface_added(&wall, &second) * wider, turn + own_turn);
                    let case = format!("{turn}° {host_body:?} wall, {body:?} opening {own_turn}° off it");
                    check(&mut failures, &case, &content, volume(&wall) - removed, limit, |_| Known::default());
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} failed:\n{}", failures.len(), failures.join("\n"));
}

/// Every test above with the fast paths off, so that the exact kernel cuts.
/// The switches are read once per process: this file runs again in its own.
#[test]
fn the_exact_route_removes_the_same_volumes() {
    let run = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--nocapture", "--skip", "the_exact_route_removes_the_same_volumes"])
        .envs(["IFC_LITE_RECT_FAST", "IFC_LITE_VOID_2D", "IFC_LITE_PRISM_CUT"].map(|switch| (switch, "0")))
        .output()
        .expect("the test file runs again");
    let text = String::from_utf8_lossy(&run.stdout);
    text.lines().filter(|line| line.contains(" l, limit ") || line.starts_with("exact: ")).for_each(|line| println!("on the exact route, {line}"));
    let failed = String::from_utf8_lossy(&run.stderr);
    assert!(run.status.success() && text.contains(" 6 passed"), "{failed}");
}

/// A slanted plate beside the window, as a second shell of the same host. Its
/// front face lies in the plane that crosses the window's near end at 0.57°,
/// but its triangle ends 0.7 m from the window. The window keeps its own size.
#[test]
fn a_shell_beside_the_opening_does_not_widen_it() {
    let mut failures = Vec::new();
    for turn in [0.3, 0.5, 0.9] {
        for body in [Body::SweptAcross, Body::SweptUp, Body::Triangles] {
            for beside in [false, true] {
                let wall = face_set(60, &[WALL]);
                let (records, items) = if beside { (wall + &plate(70), "(#69,#79)") } else { (wall, "(#69)") };
                let content = model_of(turn, "IFCWALL", &records, items, "Tessellation", &[(body, WINDOW, 0.0)]);
                // Half of 3 m by 3 m, 50 mm thick.
                let whole = volume(&WALL) + if beside { 0.225 } else { 0.0 };
                let mut plate_and_wall = surface(&WALL) + surface_added(&WALL, &WINDOW);
                plate_and_wall += if beside { 9.0 + 0.05 * (6.0 + 18.0f64.sqrt()) } else { 0.0 };
                let limit = rounding(plate_and_wall, turn);
                for local_frame in [false, true] {
                    let (litres, open) = cut_error(&content, local_frame, whole - 0.2);
                    let line = format!("{turn}° {body:?} plate={beside} local_frame={local_frame}: {litres:+.4} l, limit {limit:.4}, {open} open edges");
                    println!("[shell] {line}");
                    if litres.abs() > limit || open != 0 {
                        failures.push(line);
                    }
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} failed:\n{}", failures.len(), failures.join("\n"));
}

/// The plate: its corners are 3 m past the window's lower corner along the wall,
/// up, or both, 100 mm in front of the wall at the window's middle.
fn plate(id: u32) -> String {
    let corner = |(u, v): (f64, f64), back: f64| format!("({:?},{:?},{:?})", 1.0 + u, -0.1 + 0.01 * (u - 0.5) - back, 1.0 + v);
    let corners = [(0.0, 3.0), (3.0, 0.0), (3.0, 3.0)];
    let points: Vec<_> = [0.05, 0.0].iter().flat_map(|&back| corners.map(|at| corner(at, back))).collect();
    format!(
        "#{id}=IFCCARTESIANPOINTLIST3D(({}),$);\n#{t}=IFCTRIANGULATEDFACESET(#{id},$,.T.,((1,2,3),(4,6,5),\
         (2,1,4),(2,4,5),(3,2,5),(3,5,6),(1,3,6),(1,6,4)),$);\n",
        points.join(","), t = id + 9,
    )
}

/// The same with a slab whose slanted face reaches only `hair` over the window
/// and crosses the plane of its near end or of a jamb there, or `off` beside
/// it. Whether the window is cut as its bounds or as its own box, it is no larger
/// than its bounds and the wall is closed, but for the cases that
/// known_cases.txt names, which were like that before as well. A case that is
/// right may leave that list.
#[test]
fn a_face_that_reaches_a_hair_over_the_opening_leaves_it_closed() {
    let route = if default_route() { "default" } else { "exact" };
    let mut known: std::collections::BTreeSet<_> = include_str!("issue_14569_turned_wall_openings/known_cases.txt")
        .lines()
        .filter_map(|line| line.strip_prefix(route)?.strip_prefix(' '))
        .collect();
    let (mut failures, mut own, mut total) = (Vec::new(), 0, 0);
    for turn in [0.3, 0.5, 0.9f64] {
        // Its bounds are wider by the window's 0.4 m across the wall, turned.
        let bounds = 0.4 * turn.to_radians().sin() * 0.2 * 1000.0;
        for body in [Body::SweptAcross, Body::SweptUp, Body::Triangles] {
            for hair in [1.0e-9, 1.0e-6, 1.0e-5, 1.0e-4] {
                for off in [0.0, 5.0e-6, -5.0e-6, 2.0e-5, -2.0e-5, 1.0e-4, -1.0e-4] {
                    for slope in [0.01, -0.01] {
                        let rise = |from: f64| off + slope * (from - hair * 0.5);
                        let near_end = [[0.5, -0.2], [1.0 + hair, -0.2], [1.0 + hair, -0.1 + rise(hair)], [0.5, -0.1 + rise(-0.5)]];
                        let jamb = [[0.5, -0.6], [1.0 + rise(-0.5), -0.6], [1.0 + rise(hair), -0.1 + hair], [0.5, -0.1 + hair]];
                        for (side, ring) in [("near end", near_end), ("jamb", jamb)] {
                            let records = face_set(60, &[WALL]) + &prisms(70, &[(ring, [0.5, 2.5])]);
                            let content = model_of(turn, "IFCWALL", &records, "(#69,#79)", "Tessellation", &[(body, WINDOW, 0.0)]);
                            let area: f64 = (0..4).map(|i| ring[i][0] * ring[(i + 1) % 4][1] - ring[(i + 1) % 4][0] * ring[i][1]).sum::<f64>() * 0.5;
                            let limit = rounding(surface(&WALL) + surface_added(&WALL, &WINDOW) + 5.0, turn);
                            for local_frame in [false, true] {
                                let (litres, open) = cut_error(&content, local_frame, volume(&WALL) + 2.0 * area - 0.2);
                                total += 1;
                                own += usize::from(litres.abs() <= limit);
                                let case = format!("{turn}° {body:?} {side} hair {hair:e} off {off:e} slope {slope} local_frame={local_frame}");
                                let left_open = open != 0 && !known.remove(case.as_str());
                                let beyond = -bounds - limit - litres;
                                let too_wide = beyond > 0.0 && !(known.remove(format!("wide {case}").as_str()) && beyond < 1.0);
                                if left_open || too_wide || litres > limit {
                                    failures.push(format!("{case}: {litres:+.4} l, limit {limit:.4}, {open} open edges"));
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    println!("{route}: {own} of {total} at the window's own size");
    known.iter().for_each(|case| println!("{route}: right now, can leave known_cases.txt: {case}"));
    assert!(failures.is_empty(), "{} failed:\n{}", failures.len(), failures.join("\n"));
}
