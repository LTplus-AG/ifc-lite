// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Independent shell-area/frame invariants for the layer gateway.
use crate::material_layer_index::{LayerAxis, LayerBuildup, LayerInfo};
use crate::{GeometryRouter, Mesh};
use ifc_lite_core::EntityDecoder;
use rustc_hash::FxHashMap;

/// `shifted` builds the SAME solid with its half-thickness moved out of the
/// centred profile into a translated extrusion Position (#8168).
fn wall(scale: f64, translation: [f64; 3], rotated: bool, shifted: bool) -> String {
    let length = 4. / scale;
    let width = 0.3 / scale;
    let depth = 3. / scale;
    let [x, y, z] = translation.map(|v| v / scale);
    let reference = if rotated { "(0.,1.,0.)" } else { "(1.,0.,0.)" };
    let half = 0.15 / scale;
    let (profile, solid) = if shifted { ("#13", "#15") } else { ("$", "#2") };
    format!(
        "DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#11);
#4=IFCRECTANGLEPROFILEDEF(.AREA.,$,{profile},{length},{width});
#5=IFCDIRECTION((0.,0.,1.));
#6=IFCEXTRUDEDAREASOLID(#4,{solid},#5,{depth});
#7=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#6));
#8=IFCPRODUCTDEFINITIONSHAPE($,$,(#7));
#9=IFCWALL('wall',$,$,$,$,#3,#8,$,$);
#10=IFCCARTESIANPOINT(({x},{y},{z}));
#11=IFCAXIS2PLACEMENT3D(#10,$,#12);
#12=IFCDIRECTION({reference});
#13=IFCAXIS2PLACEMENT2D(#14,$);
#14=IFCCARTESIANPOINT((0.,{half}));
#15=IFCAXIS2PLACEMENT3D(#16,$,$);
#16=IFCCARTESIANPOINT((0.,-{half},0.));
ENDSEC;"
    )
}

fn buildup(scale: f64) -> LayerBuildup {
    LayerBuildup::Sliceable {
        layers: vec![
            LayerInfo {
                material_id: 200,
                thickness: 0.05 / scale,
            },
            LayerInfo {
                material_id: 201,
                thickness: 0.2 / scale,
            },
            LayerInfo {
                material_id: 200,
                thickness: 0.05 / scale,
            },
        ],
        axis: LayerAxis::Axis2,
        direction_sense: 1.,
        offset_from_reference_line: -0.15 / scale,
    }
}

fn local_point(mesh: &Mesh, index: u32, rotated: bool) -> crate::Vector3<f64> {
    let i = index as usize * 3;
    let x = f64::from(mesh.positions[i]) + mesh.origin[0];
    let y = f64::from(mesh.positions[i + 1]) + mesh.origin[1];
    let z = f64::from(mesh.positions[i + 2]) + mesh.origin[2];
    // RTC equals the element translation. Undo the known quarter-turn only.
    if rotated {
        crate::Vector3::new(y, -x, z)
    } else {
        crate::Vector3::new(x, y, z)
    }
}

fn assert_partition(
    scale: f64,
    translation: [f64; 3],
    rotated: bool,
    opening: bool,
    shifted: bool,
) {
    let mut content = wall(scale, translation, rotated, shifted);
    let mut voids = FxHashMap::default();
    if opening {
        // A unit square window passes through the wall thickness, between
        // heights one and two. The public layer driver must cut it BEFORE
        // partitioning the remaining outer shell.
        let size = 1. / scale;
        let through = 0.6 / scale;
        let [x, y, z] = translation.map(|v| v / scale);
        let z = z + size;
        let reference = if rotated { "(0.,1.,0.)" } else { "(1.,0.,0.)" };
        let records = format!(
            "
#20=IFCCARTESIANPOINT(({x},{y},{z}));
#21=IFCDIRECTION({reference});
#23=IFCAXIS2PLACEMENT3D(#20,$,#21);
#24=IFCLOCALPLACEMENT($,#23);
#25=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{size},{through});
#26=IFCEXTRUDEDAREASOLID(#25,#2,#5,{size});
#29=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#26));
#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#29));
#31=IFCOPENINGELEMENT('opening',$,$,$,$,#24,#30,$,$);
ENDSEC;"
        );
        content = content.replace("ENDSEC;", &records);
        voids.insert(9, vec![31]);
    }
    let mut decoder = EntityDecoder::new(&content);
    let element = decoder.decode_by_id(9).unwrap();
    let router =
        GeometryRouter::with_scale_and_rtc(scale, (translation[0], translation[1], translation[2]));
    let output = router
        .process_element_with_material_layers(&element, &mut decoder, &buildup(scale), &voids)
        .unwrap()
        .unwrap();
    assert!(output.ids_are_materials);
    assert_eq!(
        output
            .sub_meshes
            .iter()
            .map(|sub| sub.geometry_id)
            .collect::<Vec<_>>(),
        [200, 201, 200]
    );
    let bands = [(-0.15, -0.1), (-0.1, 0.1), (0.1, 0.15)];
    let mut area = 0.;
    for (sub, (low, high)) in output.sub_meshes.iter().zip(bands) {
        for triangle in sub.mesh.indices.chunks_exact(3) {
            let points: [crate::Vector3<f64>; 3] =
                std::array::from_fn(|i| local_point(&sub.mesh, triangle[i], rotated));
            for point in &points {
                assert!(
                    point.y >= low - 1e-5 && point.y <= high + 1e-5,
                    "material {} outside its layer: {point:?}",
                    sub.geometry_id
                );
            }
            let triangle_area = (points[1] - points[0])
                .cross(&(points[2] - points[0]))
                .norm()
                * 0.5;
            if triangle_area > 1e-8 {
                for interface in [-0.1, 0.1] {
                    assert!(
                        !points
                            .iter()
                            .all(|point| (point.y - interface).abs() < 1e-6),
                        "layer extraction must not create coincident interior caps"
                    );
                }
            }
            area += triangle_area;
        }
    }
    // Window: remove two unit-square faces, add four reveals of depth 0.3.
    let expected_area = if opening { 27.4 } else { 28.2 };
    assert!(
        (area - expected_area).abs() < 1e-4,
        "partition must retain the host's actual outer shell area: {area}"
    );
    assert_eq!(router.take_layer_slice_diag(), [(9, "ok:sliced")]);
}

#[test]
fn layer_gateway_partitions_outer_shell_without_interface_caps() {
    assert_partition(1., [0.; 3], false, false, false);
}

#[test]
fn layer_gateway_preserves_mm_rotated_survey_frame() {
    assert_partition(0.001, [5_000_000., 1_000_000., 300.], true, false, false);
}

#[test]
fn layer_gateway_partitions_the_actual_window_cut_host() {
    assert_partition(1., [0.; 3], false, true, false);
}

/// The layer usage is measured in the element's object frame, so a solid
/// whose extrusion Position only translates slices exactly like the same
/// solid built from an offset profile (#8168).
#[test]
fn layer_gateway_slices_a_translated_extrusion_position() {
    assert_partition(1., [0.; 3], false, false, true);
    assert_partition(1., [0.; 3], false, true, true);
    assert_partition(0.001, [5_000_000., 1_000_000., 300.], true, false, true);
}

/// A recess whose back lies on a layer interface. Its back is a face of the
/// layer behind it and of no other: `behind` is that layer's place in the
/// buildup. `from` and `to` are the recess's depth range in metres.
fn assert_recess_back_has_one_layer(scale: f64, translation: [f64; 3], rotated: bool, from: f64, to: f64, behind: usize) {
    let mut content = wall(scale, translation, rotated, false);
    let size = 1. / scale;
    let [x, y, z] = translation.map(|v| v / scale);
    let z = z + size;
    let reference = if rotated { "(0.,1.,0.)" } else { "(1.,0.,0.)" };
    let depth = (to - from) / scale;
    let middle = (from + to) / 2. / scale;
    let records = format!(
        "
#20=IFCCARTESIANPOINT(({x},{y},{z}));
#21=IFCDIRECTION({reference});
#23=IFCAXIS2PLACEMENT3D(#20,$,#21);
#24=IFCLOCALPLACEMENT($,#23);
#25=IFCRECTANGLEPROFILEDEF(.AREA.,$,#27,{size},{depth});
#26=IFCEXTRUDEDAREASOLID(#25,#2,#5,{size});
#27=IFCAXIS2PLACEMENT2D(#28,$);
#28=IFCCARTESIANPOINT((0.,{middle}));
#29=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#26));
#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#29));
#31=IFCOPENINGELEMENT('opening',$,$,$,$,#24,#30,$,$);
ENDSEC;"
    );
    content = content.replace("ENDSEC;", &records);
    let voids = FxHashMap::from_iter([(9, vec![31])]);
    let mut decoder = EntityDecoder::new(&content);
    let element = decoder.decode_by_id(9).unwrap();
    let router =
        GeometryRouter::with_scale_and_rtc(scale, (translation[0], translation[1], translation[2]));
    let output = router
        .process_element_with_material_layers(&element, &mut decoder, &buildup(scale), &voids)
        .unwrap()
        .unwrap();

    let back = if from < -0.15 { to } else { from };
    let mut area = 0.;
    let mut back_area = [0.; 3];
    for (layer, sub) in output.sub_meshes.iter().enumerate() {
        for triangle in sub.mesh.indices.chunks_exact(3) {
            let points: [crate::Vector3<f64>; 3] =
                std::array::from_fn(|i| local_point(&sub.mesh, triangle[i], rotated));
            let triangle_area =
                (points[1] - points[0]).cross(&(points[2] - points[0])).norm() * 0.5;
            area += triangle_area;
            if points.iter().all(|point| (point.y - back).abs() < 1e-5) {
                back_area[layer] += triangle_area;
            }
        }
    }
    let mut expected_back = [0.; 3];
    expected_back[behind] = 1.;
    for (layer, (found, expected)) in back_area.iter().zip(expected_back).enumerate() {
        assert!(
            (found - expected).abs() < 1e-4,
            "recess {from}..{to}: layer {layer} has {found} m2 of the back, not {expected}"
        );
    }
    // The back takes the place of the square cut from the face. The recess adds
    // its four sides, 1 m long each and as deep as it reaches into the wall.
    let reach = to.min(0.15) - from.max(-0.15);
    let expected = 28.2 + 4. * reach;
    assert!((area - expected).abs() < 1e-4, "recess {from}..{to}: shell area {area}, not {expected}");
}

#[test]
fn the_back_of_a_recess_on_an_interface_belongs_to_the_layer_behind_it() {
    let survey = [5_000_000., 1_000_000., 300.];
    for (scale, translation, rotated) in [(1., [0.; 3], false), (0.001, survey, true)] {
        // Through the first layer, through the first two, and the same from the
        // other face of the wall.
        for (from, to, behind) in [(-0.35, -0.1, 1), (-0.35, 0.1, 2), (0.1, 0.35, 1), (-0.1, 0.35, 0)] {
            assert_recess_back_has_one_layer(scale, translation, rotated, from, to, behind);
        }
    }
}

/// The wall as a face set that doesn't say whether it is closed, with a groove
/// 1 m wide over its full height and as deep as its first layer. An inward
/// winding is kept until the wall is sliced.
#[test]
fn the_back_of_a_groove_belongs_to_the_layer_behind_it_in_either_winding() {
    let plan = [(-2., -0.15), (-0.5, -0.15), (-0.5, -0.1), (0.5, -0.1), (0.5, -0.15), (2., -0.15), (2., 0.15), (-2., 0.15)];
    let points: Vec<String> =
        [0., 3.].iter().flat_map(|z| plan.iter().map(move |(x, y)| format!("({x:?},{y:?},{z:?})"))).collect();
    // Indices from 1: the plan at the bottom, then the same at the top.
    let mut outward = Vec::new();
    for [a, b, c] in [[1, 2, 8], [2, 3, 8], [3, 4, 8], [4, 7, 8], [4, 5, 7], [5, 6, 7]] {
        outward.extend([[a, c, b], [a + 8, b + 8, c + 8]]);
    }
    for a in 1..=8 {
        let b = a % 8 + 1;
        outward.extend([[a, b, b + 8], [a, b + 8, a + 8]]);
    }
    let extrusion = "#6=IFCEXTRUDEDAREASOLID(#4,#2,#5,3);";
    let content = wall(1., [0.; 3], false, false);
    assert!(content.contains(extrusion));
    for inward in [false, true] {
        let triangles: Vec<String> = outward
            .iter()
            .map(|&[a, b, c]| if inward { format!("({a},{c},{b})") } else { format!("({a},{b},{c})") })
            .collect();
        let face_set = format!(
            "#6=IFCTRIANGULATEDFACESET(#17,$,$,({}),$);\n#17=IFCCARTESIANPOINTLIST3D(({}));",
            triangles.join(","),
            points.join(",")
        );
        let content = content.replace(extrusion, &face_set);
        let mut decoder = EntityDecoder::new(&content);
        let element = decoder.decode_by_id(9).unwrap();
        let output = GeometryRouter::new()
            .process_element_with_material_layers(&element, &mut decoder, &buildup(1.), &FxHashMap::default())
            .unwrap()
            .unwrap();
        assert_eq!(output.sub_meshes.iter().map(|sub| sub.geometry_id).collect::<Vec<_>>(), [200, 201, 200]);
        let mut back = [0.; 3];
        for (layer, sub) in output.sub_meshes.iter().enumerate() {
            for triangle in sub.mesh.indices.chunks_exact(3) {
                let points: [crate::Vector3<f64>; 3] =
                    std::array::from_fn(|i| local_point(&sub.mesh, triangle[i], false));
                if points.iter().all(|point| (point.y + 0.1).abs() < 1e-5) {
                    // Positive where the face looks out of the wall, into the groove.
                    back[layer] -= (points[1] - points[0]).cross(&(points[2] - points[0])).y * 0.5;
                }
            }
        }
        for (found, expected) in back.iter().zip([0., 3., 0.]) {
            assert!((found - expected).abs() < 1e-4, "inward {inward}: the layers have {back:?} m2 of the back, not [0, 3, 0]");
        }
    }
}

/// Slivers of the host on an interface give the layer beside it no slab: without
/// area, their winding says nothing about the side they belong to.
#[test]
fn slivers_on_an_interface_are_no_layer() {
    use super::stack::VisualLayer;
    let layers = [100, 101].map(|material_id| VisualLayer { material_id, thickness_m: 0.3 });
    let plane = crate::csg::Plane::new(crate::Point3::new(0., 0.3, 0.), crate::Vector3::y());
    // A box 4 x 0.3 x 3 that ends on the interface, wound outward.
    let corners = |y: f32| [[0., y, 0.], [4., y, 0.], [4., y, 3.], [0., y, 3.]];
    let mut host = Mesh::new();
    host.positions = [corners(0.), corners(0.3)].concat().concat();
    host.indices = vec![
        0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 5, 1, 0, 4, 5, 1, 6, 2, 1, 5, 6, 2, 7, 3, 2, 6, 7, 3, 4, 0, 3, 7, 4,
    ];
    // Three points on the face at the interface: in line, and 1 um out of line
    // with either winding.
    for (offset, swap) in [(0., false), (1e-6, false), (1e-6, true)] {
        let mut host = host.clone();
        host.positions.extend([1., 0.3, 1., 2., 0.3, 1. + offset, 3., 0.3, 1.]);
        host.indices.extend(if swap { [8, 10, 9] } else { [8, 9, 10] });
        let ids = |mesh: &Mesh| -> Vec<u32> {
            let slabs = super::slice::slice_mesh_into_layers(mesh, &layers, std::slice::from_ref(&plane));
            slabs.sub_meshes.iter().map(|sub| sub.geometry_id).collect()
        };
        assert_eq!(ids(&host), [100], "offset {offset}, swapped {swap}");
    }
}

/// The wall's twelve triangles, wound outward, for corners numbered from
/// `first`: four at the bottom, counter-clockwise from above, then four on top.
/// Triangles 0 to 3 are the caps, 4 and 5 one long face.
fn box_triangles(first: usize) -> Vec<[usize; 3]> {
    let mut triangles = vec![[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7]];
    for a in 0..4 {
        let b = (a + 1) % 4;
        triangles.extend([[a, b, b + 4], [a, b + 4, a + 4]]);
    }
    triangles.into_iter().map(|t| t.map(|corner| corner + first)).collect()
}

/// A triangle's corners seen from the wall's centre, and its vertex normal.
type Face = ([crate::Vector3<f64>; 3], crate::Vector3<f64>);

/// The triangles of the slabs when the wall is a face set that doesn't say
/// whether it is closed, using explicit 1-indexed `points`.
fn face_set_slabs_with_points(points: &[[f64; 3]], triangles: &[[usize; 3]]) -> Vec<Face> {
    let points: Vec<String> = points.iter().map(|[x, y, z]| format!("({x:?},{y:?},{z:?})")).collect();
    let triangles: Vec<String> = triangles.iter().map(|[a, b, c]| format!("({a},{b},{c})")).collect();
    let extrusion = "#6=IFCEXTRUDEDAREASOLID(#4,#2,#5,3);";
    let content = wall(1., [0.; 3], false, false);
    assert!(content.contains(extrusion));
    let content = content.replace(
        extrusion,
        &format!(
            "#6=IFCTRIANGULATEDFACESET(#17,$,$,({}),$);\n#17=IFCCARTESIANPOINTLIST3D(({}));",
            triangles.join(","),
            points.join(",")
        ),
    );
    let mut decoder = EntityDecoder::new(&content);
    let element = decoder.decode_by_id(9).unwrap();
    let output = GeometryRouter::new()
        .process_element_with_material_layers(&element, &mut decoder, &buildup(1.), &FxHashMap::default())
        .unwrap()
        .unwrap();
    assert_eq!(output.sub_meshes.iter().map(|sub| sub.geometry_id).collect::<Vec<_>>(), [200, 201, 200]);
    let centre = crate::Vector3::new(0., 0., 1.5);
    let mut out = Vec::new();
    for sub in &output.sub_meshes {
        for triangle in sub.mesh.indices.chunks_exact(3) {
            let corners: [crate::Vector3<f64>; 3] = std::array::from_fn(|i| local_point(&sub.mesh, triangle[i], false) - centre);
            let at = triangle[0] as usize * 3;
            let normal: [f64; 3] = std::array::from_fn(|k| f64::from(sub.mesh.normals[at + k]));
            out.push((corners, crate::Vector3::from(normal)));
        }
    }
    out
}

/// The triangles of the slabs when the wall is a face set that doesn't say
/// whether it is closed. Corners 1 to 8 are the wall's, 9 to 16 those of a box inside it.
fn face_set_slabs(triangles: &[[usize; 3]]) -> Vec<Face> {
    let mut points = Vec::new();
    for (x, y, bottom, top) in [(2., 0.15, 0., 3.), (1., 0.12, 1., 2.)] {
        for z in [bottom, top] {
            for (x, y) in [(-x, -y), (x, -y), (x, y), (-x, y)] {
                points.push([x, y, z]);
            }
        }
    }
    face_set_slabs_with_points(&points, triangles)
}

/// Whether a face seen from the wall's centre looks away from it, by its winding.
/// Its vertex normal has to agree.
fn looks_away((corners, normal): &Face) -> bool {
    let wound = (corners[1] - corners[0]).cross(&(corners[2] - corners[0]));
    assert!(wound.dot(normal) > 0., "a vertex normal points against the winding");
    wound.dot(&corners[0]) > 0.
}

/// #14621: the slabs are open, so nothing after the cut can turn them. A wall wound
/// inward, wholly or in part, has to come out of the cut as one wound outward.
#[test]
fn the_slabs_of_a_wall_face_outward_however_it_is_wound() {
    let all: Vec<usize> = (0..12).collect();
    for (name, turned) in [("no face", &all[..0]), ("every face", &all[..]), ("both caps", &all[..4]), ("one long face", &all[4..6])] {
        let mut triangles = box_triangles(1);
        for &i in turned {
            triangles[i].swap(1, 2);
        }
        let slabs = face_set_slabs(&triangles);
        let inward = slabs.iter().filter(|face| !looks_away(face)).count();
        assert_eq!(inward, 0, "{name} wound inward: {inward} of {} triangles still are", slabs.len());
    }
}

/// #14621: the shell of a cavity faces into the cavity, whichever way the file
/// winds the pair.
#[test]
fn a_cavity_in_a_layered_wall_stays_a_cavity() {
    for turned in [false, true] {
        let mut triangles = box_triangles(1);
        triangles.extend(box_triangles(9));
        for (i, triangle) in triangles.iter_mut().enumerate() {
            if (i >= 12) != turned {
                triangle.swap(1, 2);
            }
        }
        let slabs = face_set_slabs(&triangles);
        let (cavity, shell): (Vec<_>, Vec<_>) =
            slabs.iter().partition(|(corners, _)| corners.iter().all(|p| p.x.abs() < 1.01 && p.y.abs() < 0.121 && p.z.abs() < 0.51));
        assert!(!cavity.is_empty() && !shell.is_empty());
        assert!(shell.into_iter().all(looks_away), "turned {turned}: the wall faces inward");
        assert!(!cavity.into_iter().any(looks_away), "turned {turned}: the cavity's shell faces the wall");
    }
}

/// #14621: a closed box with each rectangular face split into four equal-area
/// triangles around its centre and one triangle per face reversed has zero net
/// area sum and equal positive diagonal moments (V/2), so a moment-only test
/// cannot tell it from an outward box; orientation must still repair all 25%.
#[test]
fn the_slabs_of_a_wall_with_quarter_reversed_faces_face_outward() {
    let mut points = Vec::new();
    for z in [0., 3.] {
        for (x, y) in [(-2., -0.15), (2., -0.15), (2., 0.15), (-2., 0.15)] {
            points.push([x, y, z]);
        }
    }
    // 1-indexed quads wound outward.
    let quads: [[usize; 4]; 6] = [
        [1, 4, 3, 2], // bottom (-Z)
        [5, 6, 7, 8], // top (+Z)
        [1, 2, 6, 5], // -Y
        [2, 3, 7, 6], // +X
        [3, 4, 8, 7], // +Y
        [4, 1, 5, 8], // -X
    ];
    let mut triangles = Vec::with_capacity(24);
    for quad in quads {
        let center: [f64; 3] = std::array::from_fn(|k| {
            quad.iter().map(|&idx| points[idx - 1][k]).sum::<f64>() * 0.25
        });
        points.push(center);
        let c = points.len();
        // Flip the first of the four equal-area triangles on every face.
        triangles.push([c, quad[1], quad[0]]);
        triangles.push([c, quad[1], quad[2]]);
        triangles.push([c, quad[2], quad[3]]);
        triangles.push([c, quad[3], quad[0]]);
    }
    let slabs = face_set_slabs_with_points(&points, &triangles);
    let inward = slabs.iter().filter(|face| !looks_away(face)).count();
    assert_eq!(inward, 0, "quarter-reversed wall: {inward} of {} triangles still face inward", slabs.len());
}

/// #14621: an open surface has no outside, so it keeps the winding of the file.
#[test]
fn an_open_layered_wall_keeps_its_winding() {
    for inward in [false, true] {
        let mut triangles = box_triangles(1);
        triangles.drain(..4);
        if inward {
            triangles.iter_mut().for_each(|triangle| triangle.swap(1, 2));
        }
        let slabs = face_set_slabs(&triangles);
        assert!(slabs.iter().all(|face| looks_away(face) != inward), "inward {inward}: the winding changed");
    }
}

/// A sliver across a sloping boundary goes to one layer. The layers are cut with
/// the plane and the plane turned round, which have to be exact opposites: the
/// corners of these slivers are about as far in front as behind.
#[test]
fn issue_14768_a_sliver_across_a_sloping_boundary_goes_to_one_layer() {
    use super::stack::VisualLayer;
    let layers = [100, 101].map(|material_id| VisualLayer { material_id, thickness_m: 5. });
    let normal = crate::Vector3::new(1., 2., 0.);
    let (x, y) = (990., 610.);
    let point = crate::Point3::new(f64::from(x), f64::from(y), 0.);
    let plane = crate::csg::Plane::new(point, normal);
    // Along the boundary, one corner a little in front of it and one behind.
    let step = 0.000_122_070_31;
    for (along, step) in (1..=20_u8).flat_map(|i| [step, -step].map(|step| (f32::from(i) / 4., step))) {
        let mut host = Mesh::new();
        // A box on either side of the boundary, away from it.
        for from in [-6., 5.] {
            let first = host.positions.len() as u32 / 3;
            for z in [0., 1.] {
                for (dx, dy) in [(0., 0.), (1., 0.), (1., 1.), (0., 1.)] {
                    host.positions.extend([x + from + dx, y + from + dy, z]);
                }
            }
            let faces =
                [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
            host.indices.extend(faces.map(|i: u32| first + i));
        }
        let sliver = [x + 2. * along + step, y - along, 0., x - 6. - step, y + 3., 0., x + 3., y - 1.5, 0.];
        host.positions.extend(sliver);
        host.indices.extend([16, 17, 18]);

        let slabs = super::slice::slice_mesh_into_layers(&host, &layers, std::slice::from_ref(&plane));
        let kept: Vec<usize> = slabs.sub_meshes.iter().map(|sub| sub.mesh.triangle_count()).collect();
        assert!(kept == [12, 13] || kept == [13, 12], "first corner {along} along, step {step}: {kept:?}");
    }
}
