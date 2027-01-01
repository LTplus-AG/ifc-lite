// SPDX-License-Identifier: MPL-2.0
//! Which walls go back to the planes of the file, through the entries that renderers use:
//! only with openings whose boxes are exactly what the file says, and only if the finished
//! wall is sound.
use super::{own_planes, LayerControl, LayerProgram, LayerReply, State};
use crate::material_layer_index::MaterialLayerIndex;
use crate::mesh_check::{signed_volume_about, volume_reference};
use crate::program::GeometryProgram;
use crate::{GeometryRouter, Mesh, SubMeshCollection};
use ifc_lite_core::{DecodedEntity, EntityDecoder};
use rustc_hash::FxHashMap;
use std::sync::Arc;

/// A wall #9, `length` x `thickness` x 3 m about the origin in plan, with an opening from
/// -y to +y for each `(y0, y1, profile)`. In a profile the second coordinate is down.
pub(super) fn model([length, thickness]: [f64; 2], openings: &[(f64, f64, [[f64; 2]; 4])]) -> (String, FxHashMap<u32, Vec<u32>>) {
    let mut step = format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCLOCALPLACEMENT($,#2);\
         #4=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{length:?},{thickness:?});#5=IFCDIRECTION((0.,0.,1.));\
         #6=IFCEXTRUDEDAREASOLID(#4,#2,#5,3.);#7=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#6));\
         #8=IFCPRODUCTDEFINITIONSHAPE($,$,(#7));#9=IFCWALL('wall',$,$,$,$,#3,#8,$,$);\
         #10=IFCDIRECTION((0.,1.,0.));#11=IFCDIRECTION((1.,0.,0.));"
    );
    let mut ids = Vec::new();
    for (i, (y0, y1, profile)) in openings.iter().enumerate() {
        let id = 100 * (i + 1);
        let [a, b, c, d, line, area, at, place, solid, shape, product] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(|k| id + k);
        for (point, [x, down]) in [a, b, c, d].into_iter().zip(profile) {
            step += &format!("#{point}=IFCCARTESIANPOINT(({x:?},{down:?}));");
        }
        step += &format!(
            "#{line}=IFCPOLYLINE((#{a},#{b},#{c},#{d},#{a}));#{area}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{line});\
             #{at}=IFCCARTESIANPOINT((0.,{y0:.12},1.5));#{place}=IFCAXIS2PLACEMENT3D(#{at},#10,#11);\
             #{solid}=IFCEXTRUDEDAREASOLID(#{area},#{place},#5,{:?});\
             #{shape}=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#{solid}));\
             #{product}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{shape}));\
             #{id}=IFCOPENINGELEMENT('opening',$,$,$,$,#3,#{product},$,$);",
            y1 - y0
        );
        ids.push(id as u32);
    }
    (step, [(9, ids)].into_iter().collect())
}

pub(super) fn rect(x0: f64, x1: f64, down0: f64, down1: f64) -> [[f64; 2]; 4] {
    [[x0, down0], [x1, down0], [x1, down1], [x0, down1]]
}

/// To 0.5 um, more than `f32` rounds here and less than any plane of these walls is off.
fn is_at(c: f64, plane: f64) -> bool {
    (c - plane).abs() < 5.0e-7
}

/// Whether every corner is on the grid of the cut, which lies about the middle of the wall.
/// So does the origin of the mesh.
fn on_grid(mesh: &Mesh) -> bool {
    mesh.positions.iter().all(|&c| is_at(f64::from(c), (f64::from(c) * 65_536.0).round() / 65_536.0))
}

/// The corners of `mesh` along one axis of the world.
pub(super) fn along(mesh: &Mesh, axis: usize) -> Vec<f64> {
    mesh.positions.chunks_exact(3).map(|p| mesh.origin[axis] + f64::from(p[axis])).collect()
}

/// The wall cut without layers.
fn cut((content, voids): &(String, FxHashMap<u32, Vec<u32>>)) -> Mesh {
    let mut decoder = EntityDecoder::new(content);
    let wall = decoder.decode_by_id(9).unwrap();
    GeometryRouter::new().process_element_with_voids(&wall, &mut decoder, voids).unwrap()
}

/// An ordinary window whose planes are all off the grid, from 0.99975 m to 2.0003 m.
const WINDOW: (f64, f64, [[f64; 2]; 4]) =
    (-0.2, 0.2, [[1.3, -0.5003], [1.7001, -0.5003], [1.7001, 0.500_25], [1.3, 0.500_25]]);

/// One opening that only looks like a rectangle keeps the whole wall on the grid, also
/// the window beside it. The grid errors of the trapezoid cancel: with the box that was
/// fitted to it, the wall gained 4 cm³.
#[test]
fn a_wall_with_an_opening_that_is_nearly_a_rectangle_stays_on_the_grid() {
    let e = 4.0e-6;
    let t = 6.0e-6;
    for (name, profile, leaves) in [
        ("trapezoid", [[-1.0 + e, -1.0], [1.0 - e, -1.0], [1.0 + e, 1.0], [-1.0 - e, 1.0]], false),
        ("turned by 6 urad", [[-1.0 + t, -1.0 - t], [1.0 + t, -1.0 + t], [1.0 - t, 1.0 + t], [-1.0 - t, 1.0 - t]], false),
        ("rectangle", rect(-1.0, 1.0, -1.0, 1.0), true),
    ] {
        let mesh = cut(&model([4.0, 0.25], &[(-0.2, 0.2, profile), WINDOW]));
        let window = [0.999_75, 2.000_3].map(|plane| along(&mesh, 2).iter().any(|&z| is_at(z, plane)));
        assert_eq!(window, [leaves; 2], "{name}: whether the window is where the file has it");
        assert_eq!(!on_grid(&mesh), leaves, "{name}");
    }
}

/// Both ends of the opening are 0.375 um inside the wall. If it also reaches over the top
/// of the wall it is lengthened first, which must not pass for what the file says.
#[test]
fn a_wall_with_an_opening_just_short_of_its_faces_stays_on_the_grid() {
    // The sill is at 0.999994 m.
    let sill = |y: f64, top: f64| {
        let mesh = cut(&model([4.0, 0.25], &[(-y, y, rect(-0.5, 0.5, -top, 0.500_006))]));
        [0.999_994, 1.0].map(|plane| along(&mesh, 2).iter().any(|&z| is_at(z, plane)))
    };
    assert_eq!(sill(0.124_999_625, 1.6), [false, true], "over the top");
    assert_eq!(sill(0.124_999_625, 1.0), [false, true], "below the top");
    assert_eq!(sill(0.2, 1.0), [true, false], "right through");
}

/// Three openings of two depths, which the cut aligns to one plane between them. The ends
/// are 7.25 and 8 um from the middle of the wall, and the plane between them rounds to it.
/// Moving only some of them back gave the wall 2.7 cm³ it has neither in the file nor on
/// the grid.
#[test]
fn a_wall_whose_openings_were_aligned_stays_on_the_grid() {
    let wall = |ends: [f64; 3], order: [usize; 3]| {
        let openings = [
            (-0.2, ends[0], rect(-2.0, 0.0, -1.0, 1.0)),
            (-0.2, ends[1], rect(0.0, 1.0, -1.0, 1.0)),
            (ends[2], 0.2, rect(-1.9375, 0.875, -1.0, 1.0)),
        ];
        cut(&model([6.0, 0.25], &order.map(|i| openings[i])))
    };
    for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
        assert!(on_grid(&wall([7.25e-6, 8.0e-6, 8.0e-6], order)), "{order:?}");
        // With one plane in the file, they have it.
        let mesh = wall([8.0e-6; 3], order);
        assert!(along(&mesh, 1).iter().any(|&y| is_at(y, 8.0e-6)), "{order:?}: {:?}", along(&mesh, 1));
    }
}

/// The same wall on a site with its origin at `at`, whose x axis is `turn`.
pub(super) fn on_site(content: &str, [x, y, z]: [f64; 3], [c, s]: [f64; 2]) -> String {
    content.replace(
        "#3=IFCLOCALPLACEMENT($,#2);",
        &format!(
            "#3=IFCLOCALPLACEMENT(#14,#2);#12=IFCCARTESIANPOINT(({x:?},{y:?},{z:?}));#16=IFCDIRECTION(({c:?},{s:?},0.));\
             #13=IFCAXIS2PLACEMENT3D(#12,#5,#16);#14=IFCLOCALPLACEMENT($,#13);\
             #15=IFCSITE('site',$,$,$,$,#14,$,$,.ELEMENT.,$,$,$,$,$);"
        ),
    )
}

const AHEAD: [f64; 2] = [1.0, 0.0];

/// An opening of two halves leaves a strip 55 um high under the top. 512 m up, where `f32` steps
/// are 61 um, the two edges of the strip would become one off the grid, and its triangles would
/// have no area. Near the origin the strip is as high as in the file.
#[test]
fn a_low_strip_keeps_its_height_on_a_site_far_up() {
    let hole = rect(-1.0, 1.0, -1.499_944_964_843_75, 0.5);
    let (content, voids) = model([4.0, 0.25], &[(-0.2, 0.0, hole), (0.0, 0.2, hole)]);
    let near = along(&cut(&(content.clone(), voids.clone())), 2);
    assert!(near.iter().any(|&z| is_at(z, 2.999_944_964_843_75)), "near the origin: {near:?}");
    let mesh = cut(&(on_site(&content, [0.0, 0.0, 509.250_027], AHEAD), voids));
    let corner = |&i: &u32| [0, 1, 2].map(|k| f64::from(mesh.positions[i as usize * 3 + k]));
    for t in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [&t[0], &t[1], &t[2]].map(corner).map(crate::Point3::from);
        assert!((b - a).cross(&(c - a)).norm() > 0.0, "a triangle without an area: {a} {b} {c}");
    }
    let tops = along(&mesh, 2);
    assert!([512.25, 512.25 - 1.0 / 16_384.0].iter().all(|z| tops.contains(z)), "{tops:?}");
}

/// The opposite: a slit 55 um wide through the whole wall. No triangle reaches across it, and
/// off the grid its two sides became one face.
#[test]
fn a_slit_stays_open_on_a_site_far_away() {
    let (content, voids) = model([4.0, 0.25], &[(-0.5, 0.5, rect(-0.000_055_035_156_25, 0.0, -1.5, 1.5))]);
    let mesh = cut(&(on_site(&content, [512.250_027, 0.0, 0.0], AHEAD), voids));
    let sides = along(&mesh, 0);
    let open = [512.25, 512.25 - 1.0 / 16_384.0].iter().all(|x| sides.contains(x));
    assert!(open && crate::exact_topology::strict_closed_mesh(&mesh), "the slit is closed: {sides:?}");
}

/// Three recesses side by side whose ends are 6 nm before, 3 nm past and 6 nm before the
/// middle of a large wall. Each corner of the middle one belongs to a neighbour as well:
/// with one plane for both, its whole floor moved by 9 nm, 1.1 cm³.
#[test]
fn a_large_wall_whose_recesses_almost_agree_stays_on_the_grid() {
    let wall = |ends: [f64; 3]| {
        let at = [(-30.0, -20.0), (-20.0, 20.0), (20.0, 30.0)];
        let openings = [0, 1, 2].map(|i| (-0.2, ends[i], rect(at[i].0, at[i].1, -1.5, 1.5)));
        cut(&model([60.0, 0.25], &openings))
    };
    let floors = |mesh: &Mesh, y: f64| along(mesh, 1).iter().filter(|&&at| (at - y).abs() < 1.0e-10).count();
    let mesh = wall([-6.0e-9, 3.0e-9, -6.0e-9]);
    assert!(floors(&mesh, 0.0) > 0 && floors(&mesh, -6.0e-9) == 0, "not on the grid: {:?}", along(&mesh, 1));
    let mesh = wall([-6.0e-9; 3]);
    assert!(floors(&mesh, 0.0) == 0 && floors(&mesh, -6.0e-9) > 0, "{:?}", along(&mesh, 1));
}

/// Four recesses, three of them side by side from -y. The ends of the three are less than 1 pm
/// apart, but `f32` rounds the middle one up and the others down. One plane for all three
/// moved the floor of the middle one by 7.45 nm, and the wall was 1.3 cm³ off, with the
/// volume of the file on the grid.
#[test]
fn a_large_wall_whose_recesses_round_apart_stays_on_the_grid() {
    let (e, u) = (2.0_f64.powi(-28), 4.0e-13);
    let (low, high) = (0.093_75 - e - u, 0.093_75 - e + u);
    let stored = f64::from(low as f32);
    assert!(stored < 0.093_75 && f64::from(high as f32) == 0.093_75);
    let front = |ends: [f64; 3]| {
        let at = [(-30.0, -20.0), (-20.0, 20.0), (20.0, 30.0)];
        [0, 1, 2].map(|i| (-0.2, ends[i], rect(at[i].0, at[i].1, -1.5, 1.5))).to_vec()
    };
    let wall = |openings: &[_]| along(&cut(&model([60.0, 0.25], openings)), 1);
    let mut openings = front([low, high, low]);
    openings.push((0.109_375 - e + u / 3.0, 0.2, rect(-30.0, 30.0, -1.5, 1.5)));
    let apart = wall(&openings);
    assert!(apart.contains(&0.093_75) && !apart.contains(&stored), "not on the grid: {apart:?}");
    // Without the recess at the back the volume on the grid is not that of the file.
    let agreed = wall(&front([low - 1.0e-9; 3]));
    assert!(agreed.contains(&stored) && !agreed.contains(&0.093_75), "{agreed:?}");
}

/// A wall turned by 45 degrees on a site 22 km out. Its window is 5 um off the grid on every
/// side. All that storage may add is a few `f32` steps about the wall's middle: neither the
/// 96 m to the origin of the site nor the 22 km to that of the model.
/// The same on a site that is itself turned: the router has no offset, so nothing is turned later.
#[test]
fn a_turned_wall_goes_back_to_the_file() {
    let (x0, x1, down0, down1) = (-0.500_005, 0.500_005, -1.000_005, 1.000_005);
    let (content, voids) = model([4.0, 0.25], &[(-0.25, 0.25, rect(x0, x1, down0, down1))]);
    let content = content.replace(
        "#2=IFCAXIS2PLACEMENT3D(#1,$,$);",
        "#2=IFCAXIS2PLACEMENT3D(#17,#5,#18);#17=IFCCARTESIANPOINT((96.,0.,0.));#18=IFCDIRECTION((1.,1.,0.));\
         #19=IFCAXIS2PLACEMENT3D(#1,$,$);",
    );
    // The body of the wall is about its own origin.
    let content = content.replace("IFCEXTRUDEDAREASOLID(#4,#2,", "IFCEXTRUDEDAREASOLID(#4,#19,");
    for turn in [AHEAD, [0.0, 1.0]] {
        let mesh = cut(&(on_site(&content, [10_000.0, 20_000.0, 0.0], turn), voids.clone()));
        let planes = [vec![-2.0, x0, x1, 2.0], vec![-0.125, 0.125], vec![0.0, 1.5 - down1, 1.5 - down0, 3.0]];
        let half = 0.5_f64.sqrt();
        let mut found = [const { Vec::new() }; 3];
        for p in mesh.positions.chunks_exact(3) {
            let [x, y, z] = [0, 1, 2].map(|k| mesh.origin[k] + f64::from(p[k]));
            // Out of the site, then out of the wall.
            let (x, y) = (x - 10_000.0, y - 20_000.0);
            let (x, y) = (turn[0] * x + turn[1] * y - 96.0, turn[0] * y - turn[1] * x);
            for (axis, c) in [(x + y) * half, (y - x) * half, z].into_iter().enumerate() {
                let plane = planes[axis].iter().position(|plane| (plane - c).abs() < 1.0e-6);
                found[axis].push(plane.unwrap_or_else(|| panic!("turn {turn:?}, axis {axis}: {c} is on none of {planes:?}")));
            }
        }
        for (axis, planes) in planes.iter().enumerate() {
            assert!((0..planes.len()).all(|i| found[axis].contains(&i)), "turn {turn:?}, axis {axis}: a plane is missing");
        }
    }
}

/// A corner nearer than 31.8 um to the boundary of the layers keeps this wall on the grid, one
/// further away does not.
#[test]
fn a_wall_with_a_boundary_near_a_face_stays_on_the_grid() {
    let (content, voids) = model([4.0, 0.25], &[WINDOW]);
    for (first, file) in [(0.000_030, false), (0.000_034, true)] {
        // The first layer begins 5 mm before the wall: thinner than 2 mm it would be none.
        let router = layered(-0.13, [0.005 + first, 0.25]);
        let mut decoder = EntityDecoder::new(&content);
        let wall = decoder.decode_by_id(9).unwrap();
        let output = router.process_element_with_submeshes_and_voids(&wall, &mut decoder, &voids).unwrap();
        assert_eq!(output.sub_meshes.len(), 2, "{first}: the layers");
        let sill = output.sub_meshes.iter().any(|sub| along(&sub.mesh, 2).iter().any(|&z| is_at(z, 0.999_75)));
        assert_eq!(sill, file, "{first}: whether the sill is where the file has it");
    }
}

/// Far out the last rounding can take more from the volume than the grid did. The floor of a
/// recess is 7 um off the grid. At 512 m, where `f32` steps are 61 um, it would be stored on the
/// next step and the face behind it would not: 108 cm³, where the grid is 14 cm³ off.
#[test]
fn a_wall_whose_stored_volume_gets_worse_stays_on_the_grid() {
    let (content, voids) = model([4.0, 0.25], &[(7.0e-6, 0.2, rect(-0.5, 0.5, -1.0, 1.0))]);
    let has = |site: f64, at: f64, within: f64| {
        let mesh = cut(&(on_site(&content, [0.0, site, 0.0], AHEAD), voids.clone()));
        along(&mesh, 1).iter().any(|y| (y - at).abs() <= within)
    };
    assert!(has(512.250_024, 512.25, 0.0) && !has(512.250_024, 512.25 + 1.0 / 16_384.0, 0.0), "far out");
    assert!(has(16.250_024, 16.250_031, 1.5e-6), "near the origin it is where the file has it");
}

/// What the recesses leave of the wall has the middle of its box 1 km out, or 1 um before that
/// on the grid. Only from there on a mesh gets an origin near itself, and the tolerance at the
/// boundary of the layers, 94 um before the floor, falls from about 200 to 15 um. On the turned
/// site the middle of the box that is turned with the wall is 25 mm from that of the turned wall.
#[test]
fn a_floor_keeps_its_layer_where_the_storage_changes() {
    let low = |x0: f64, x1: f64| (-0.2, 6.0e-6, rect(x0, x1, -1.5, 1.5));
    let step = (-0.2, 0.0625, rect(-2.0, 0.0, -1.5, 1.5));
    for (name, openings, y, turn, floor) in [
        ("straight", vec![low(-2.0, 2.0)], 999.937_499, AHEAD, 12.0),
        ("turned", vec![step, low(0.0, 2.0)], 999.949_999, [0.8, 0.6], 6.0),
    ] {
        let (content, voids) = model([4.0, 0.25], &openings);
        let content = on_site(&content, [0.0, y, 0.0], turn);
        let router = layered(-0.125, [0.1251, 0.1249]);
        let mut decoder = EntityDecoder::new(&content);
        let wall = decoder.decode_by_id(9).unwrap();
        let output = router.process_element_with_submeshes_and_voids(&wall, &mut decoder, &voids).unwrap();
        // How much of the floor each layer has, and whether it has an origin.
        let mut found = [(100, 0.0, false), (101, 0.0, false)];
        for sub in &output.sub_meshes {
            let corners = [0, 1, 2].map(|axis| along(&sub.mesh, axis));
            let corner = |&i: &u32| crate::Point3::from([0, 1, 2].map(|axis| corners[axis][i as usize]));
            let across = |p: &crate::Point3<f64>| turn[0] * (p.y - y) - turn[1] * p.x;
            let layer = found.iter_mut().find(|layer| layer.0 == sub.geometry_id).unwrap();
            layer.2 |= sub.mesh.origin != [0.0; 3];
            for t in sub.mesh.indices.chunks_exact(3) {
                let [a, b, c] = [&t[0], &t[1], &t[2]].map(corner);
                if [a, b, c].iter().all(|p| across(p).abs() < 1.0e-3) {
                    layer.1 += 0.5 * (b - a).cross(&(c - a)).norm();
                }
            }
        }
        // As on the grid: without an origin, and on the boundary within the tolerance.
        let as_on_grid = found[0].1 == 0.0 && (found[1].1 - floor).abs() < 1.0e-2 && found.iter().all(|layer| !layer.2);
        assert!(as_on_grid, "{name}, layer, floor and origin: {found:?}");
    }
}

/// A recess ends 6 um past the middle of a wall on a site 512 m away, where `f32` steps are
/// 61 um. Stored there, its floor is 61 um from the one on the grid, and the two are on
/// different sides of the tolerance at the boundary of the layers, 112 um before the middle.
#[test]
fn a_floor_keeps_its_layer_on_a_site_far_away() {
    let (content, voids) = model([4.0, 0.25], &[(6.0e-6, 0.2, rect(-0.5, 0.5, -1.0, 1.0))]);
    let content = on_site(&content, [0.0, 512.250_028, 0.0], AHEAD);
    // Where the floor is stored in each of the two layers.
    let floors = |thicknesses| {
        let router = layered(-0.125, thicknesses);
        let mut decoder = EntityDecoder::new(&content);
        let wall = decoder.decode_by_id(9).unwrap();
        let output = router.process_element_with_submeshes_and_voids(&wall, &mut decoder, &voids).unwrap();
        let ids: Vec<u32> = output.sub_meshes.iter().map(|sub| sub.geometry_id).collect();
        assert_eq!(ids, [100, 101]);
        [0, 1].map(|layer| {
            let mesh = &output.sub_meshes[layer].mesh;
            let y = along(mesh, 1);
            let flat = mesh.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]].map(|i| y[i as usize]));
            flat.filter(|t| t[0] == t[1] && t[1] == t[2] && (t[0] - 512.25).abs() < 0.01).map(|t| t[0]).collect::<Vec<_>>()
        })
    };
    let all_at = |floor: &[f64], y: f64| !floor.is_empty() && floor.iter().all(|&at| at == y);
    let [first, second] = floors([0.124_888, 0.125_112]);
    assert!(all_at(&first, 512.25) && second.is_empty(), "{first:?}, {second:?}");
}

fn stepped<'a>(mut program: GeometryProgram<'a>, router: &GeometryRouter, decoder: &mut EntityDecoder) -> GeometryProgram<'a> {
    while let Some(request) = program.request().unwrap() {
        let reply = program.execute(request, router, decoder).unwrap();
        program.accept(reply, router).ok().unwrap();
    }
    program
}

/// Wall #9 made step by step, which keeps it on the grid.
pub(super) fn step_by_step(wall: &DecodedEntity, ids: &[u32], router: &GeometryRouter, decoder: &mut EntityDecoder) -> SubMeshCollection {
    stepped(GeometryProgram::voided_styled(wall, ids), router, decoder).drain_styled_parts(router, decoder).unwrap().into_collection()
}

/// The volume inside all layers of a wall together (m³). Each alone is open.
pub(super) fn volume(wall: &SubMeshCollection) -> f64 {
    let about = volume_reference(&wall.sub_meshes[0].mesh);
    wall.sub_meshes.iter().map(|sub| signed_volume_about(&sub.mesh, &about)).sum()
}

/// A wall turned by 53 degrees. Its corners are nearer to the file than on the grid, but the
/// corners that the boundary of the layers adds do not lie in its faces once they are stored.
/// There the grid can have the better volume: 31.1 against 41.6 cm³ off in the first wall, 0.56
/// against 0.73 cm³ in the second.
#[test]
fn a_wall_whose_layers_would_make_it_worse_stays_on_the_grid() {
    let recess = (-0.25, 9.0e-7, rect(-10.0, 10.0, -1.5, 1.5));
    let end = (-0.5, 0.5, rect(-10.0, 9.000_002, -1.5, 1.5));
    for (name, opening, axis, offset, thicknesses, file) in [
        ("along", recess, 1, -10.0, [17.0, 3.0], 60.0 * (0.125 - 9.0e-7)),
        ("across", end, 2, -0.125, [0.225, 0.025], 0.75 * (10.0 - 9.000_002)),
    ] {
        let (content, voids) = model([20.0, 0.25], &[opening]);
        let content = content.replace("#2=IFCAXIS2PLACEMENT3D(#1,$,$);", "#2=IFCAXIS2PLACEMENT3D(#1,#5,#18);#18=IFCDIRECTION((3.,4.,0.));#19=IFCAXIS2PLACEMENT3D(#1,$,$);");
        let content = content.replace("IFCEXTRUDEDAREASOLID(#4,#2,", "IFCEXTRUDEDAREASOLID(#4,#19,");
        let router = layered_along(axis, offset, thicknesses);
        let mut decoder = EntityDecoder::new(&content);
        let wall = decoder.decode_by_id(9).unwrap();
        let entry = router.process_element_with_submeshes_and_voids(&wall, &mut decoder, &voids).unwrap();
        let grid = step_by_step(&wall, &voids[&9], &router, &mut decoder);
        assert_eq!((entry.sub_meshes.len(), grid.sub_meshes.len()), (2, 2), "{name}: the layers");
        let off = [&entry, &grid].map(|wall| (volume(wall) - file).abs());
        assert!(off[0] <= off[1] + 1.0e-9 && off[1] < 1.0e-4, "{name}: m³ off, and on the grid: {off:?}");
    }
}

/// `router` with layers 100 and 101, `thicknesses` thick, from `offset` on.
pub(super) fn layered(offset: f64, thicknesses: [f64; 2]) -> GeometryRouter {
    layered_along(2, offset, thicknesses)
}

/// The same with the layers along `AXIS1` or `AXIS2`.
fn layered_along(axis: u32, offset: f64, thicknesses: [f64; 2]) -> GeometryRouter {
    let index = MaterialLayerIndex::from_flat(&[9], &[axis], &[2], &[1.], &[offset], &[100, 101], &thicknesses);
    let mut router = GeometryRouter::new();
    router.set_material_layer_index(Arc::new(index.unwrap()));
    router
}

/// The boundary is 11 um outside the face of the file and 17 um outside that of the grid. There
/// no layer parts the cut wall, and the layers of the wall before it is cut are cut one by one.
/// Off the grid the first attempt would do: another result, so the wall stays on the grid, as
/// every wall does that is made step by step.
#[test]
fn a_wall_that_would_be_layered_in_another_way_stays_on_the_grid() {
    let (content, voids) = model([4.0, 0.250_012], &[(-0.2, 0.2, rect(-0.5, 0.5, -0.5, 0.5))]);
    let drive = |thicknesses, stepped: bool| -> (SubMeshCollection, Vec<(u32, &'static str)>) {
        let router = layered(-0.125_006, thicknesses);
        let mut decoder = EntityDecoder::new(&content);
        let wall = decoder.decode_by_id(9).unwrap();
        let output = if stepped {
            step_by_step(&wall, &voids[&9], &router, &mut decoder)
        } else {
            router.process_element_with_submeshes_and_voids(&wall, &mut decoder, &voids).unwrap()
        };
        let diagnostics = router.take_layer_slice_diag();
        (output, diagnostics)
    };
    let (skipped, sliced) = ((9, "skip:cut-produced-<2"), (9, "ok:sliced"));
    for stepped in [false, true] {
        let (near, diagnostics) = drive([0.250_023, 0.1], stepped);
        assert_eq!(diagnostics, [skipped, sliced], "stepped {stepped}");
        let ids: Vec<u32> = near.sub_meshes.iter().map(|sub| sub.geometry_id).collect();
        assert_eq!(ids, [100], "stepped {stepped}");
        let across = along(&near.sub_meshes[0].mesh, 1);
        assert!(across.iter().all(|y| is_at(y.abs(), 0.125)), "stepped {stepped}: {across:?}");

        // With the boundary far away the same wall is where the file has it.
        let (far, diagnostics) = drive([0.4, 0.1], stepped);
        assert_eq!(diagnostics, [skipped, skipped], "stepped {stepped}");
        let across = along(&far.sub_meshes[0].mesh, 1);
        let face = if stepped { 0.125 } else { 0.125_006 };
        assert!(across.iter().all(|y| is_at(y.abs(), face)), "stepped {stepped}: {across:?}");
    }
}

/// A wall in two layers made by the entry, and step by step on the grid: once it goes back to
/// the file, and once the entry goes on with the cut on the grid. Nothing is reported twice.
#[test]
fn a_wall_off_the_grid_leaves_the_same_reports() {
    let (content, voids) = model([4.0, 0.25], &[WINDOW]);
    let drive = |first: f64, stepped: bool| {
        let router = layered(-0.13, [0.005 + first, 0.25]);
        let mut decoder = EntityDecoder::new(&content);
        let wall = decoder.decode_by_id(9).unwrap();
        let census = crate::csg::CsgCensus::new();
        let _element = crate::kernel::budget::enter_element();
        crate::kernel::budget::note_escalation();
        let trial = crate::trial_counts::Trial::start();
        let ((output, routes), held) = ifc_lite_core::hold_reports(|| {
            crate::telemetry_transaction::capture(|| {
                census.with_scope(|| {
                    if stepped {
                        step_by_step(&wall, &voids[&9], &router, &mut decoder)
                    } else {
                        router.process_element_with_submeshes_and_voids(&wall, &mut decoder, &voids).unwrap()
                    }
                })
            })
        });
        let counted = crate::trial_counts::held();
        trial.discard();
        let operations: Vec<_> = census.take().iter().map(|cut| (cut.op, cut.a_tris, cut.b_tris)).collect();
        assert!(!operations.is_empty(), "the layers are cut");
        let (openings, unchecked) = router.take_host_opening_report();
        let spent = (crate::kernel::budget::count(), crate::kernel::budget::element_count());
        let reports = format!(
            "{operations:?} {held:?} {counted:?} {} {spent:?} {:?} {:?} {openings:?} {unchecked} {:?} {:?}",
            routes.len(),
            router.take_rect_fast_stats(),
            router.take_classification_stats(),
            router.take_layer_slice_diag(),
            router.take_csg_failures(),
        );
        (output, reports)
    };
    // The sill of the window in the file.
    let goes_back = |output: &SubMeshCollection| {
        output.sub_meshes.iter().any(|sub| along(&sub.mesh, 2).iter().any(|&z| is_at(z, 0.999_75)))
    };
    for (first, leaves) in [(0.1, true), (0.000_02, false)] {
        let ((entry, reports), (grid, on_grid)) = (drive(first, false), drive(first, true));
        assert_eq!((goes_back(&entry), goes_back(&grid)), (leaves, false), "{first}");
        assert_eq!(reports, on_grid, "{first}");
    }
}

/// Layers that do not close are thrown away unreported, and the host on the grid is layered:
/// the same wall as the one that never left the grid.
#[test]
fn layers_that_do_not_close_are_made_again_from_the_cut_on_the_grid() {
    let (content, voids) = model([4.0, 0.25], &[WINDOW]);
    let router = layered(-0.13, [0.105, 0.25]);
    let mut decoder = EntityDecoder::new(&content);
    let wall = decoder.decode_by_id(9).unwrap();
    let whole = GeometryRouter::new().process_element_with_voids(&wall, &mut decoder, &voids).unwrap();
    let buildup = router.material_layer_index().and_then(|index| index.get(9)).unwrap();
    let program = || LayerProgram::admit(&wall, &mut EntityDecoder::new(&content), buildup, 1.0).ok().unwrap().unwrap();
    let mut open = whole.clone();
    open.indices.truncate(open.indices.len() - 3);
    let planes = program().accept_host(open).ok().unwrap().admit_frame(&wall, &mut decoder, &router).ok().unwrap();
    let result = planes.execute().ok().unwrap().execute();
    assert!(result.sliced() && result.finished().is_err());

    let mut control = LayerControl::index(&wall, &voids[&9]);
    control.state = State::Taken;
    let host = stepped(GeometryProgram::voided(&wall, &voids[&9]), &router, &mut decoder);
    let on_grid = host.drain_parts(&router, &mut decoder).unwrap().remove(0);
    assert_ne!(on_grid.positions, whole.positions, "the wall leaves the grid");
    control.on_grid = Some(Box::new((program(), own_planes::Left { on_grid, volume: 0.0, gap: 1.0 })));
    control.accept(LayerReply::Sliced(result), &router);
    assert!(matches!(control.state, State::Frame(_)) && control.on_grid.is_none());
    assert_eq!(router.take_layer_slice_diag(), [], "nothing is said about the layers thrown away");
    control.run(&router, &mut decoder).ok().unwrap();
    let layers = control.take_result().unwrap().unwrap().unwrap();
    let slabs: Vec<&Mesh> = layers.sub_meshes.iter().map(|sub| &sub.mesh).collect();
    assert!(slabs.len() == 2 && own_planes::closed(&slabs));
    assert_eq!(router.take_layer_slice_diag(), [(9, "ok:sliced")]);
    let grid = step_by_step(&wall, &voids[&9], &router, &mut decoder);
    assert!(slabs.iter().zip(&grid.sub_meshes).all(|(slab, sub)| slab.positions == sub.mesh.positions && slab.indices == sub.mesh.indices));
}
