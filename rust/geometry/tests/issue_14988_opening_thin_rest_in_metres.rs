// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14988: in a file in metres, an opening cut (`subtract_mesh`,
//! `subtract_mesh_many`, or `IfcOpeningElement`) or a sub-15 µm box /
//! bounded half-space rest that ends just before a wall's end must keep the
//! closed strip instead of removing or tearing open the wall.

use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner};
use ifc_lite_geometry::kernel::arrangement::box_mesh;
use ifc_lite_geometry::kernel::mesh_bridge::tris_to_mesh;
use ifc_lite_geometry::{
    propagate_voids_to_parts, ClippingProcessor, GeometryRouter, GroupCut, Mesh,
};
use ifc_lite_testkit::mesh::{bbox, open_edges, signed_volume, Key};
use rustc_hash::FxHashMap;

/// The size of the wall, with one corner at the origin.
const WALL: [f64; 3] = [4.0, 0.2, 3.0];

/// A box from `lo` to `hi` as extrusion `#id`. It takes the next 8 ids too.
fn solid(id: u32, lo: [f64; 3], hi: [f64; 3]) -> String {
    let [x, y] = [hi[0] - lo[0], hi[1] - lo[1]];
    let n = |k: u32| id + k;
    [
        format!(
            "#{id}=IFCEXTRUDEDAREASOLID(#{},#{},#3,{:?});",
            n(1),
            n(7),
            hi[2] - lo[2]
        ),
        format!(
            "#{}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{});",
            n(1),
            n(2)
        ),
        format!(
            "#{}=IFCPOLYLINE((#{},#{},#{},#{},#{}));",
            n(2),
            n(3),
            n(4),
            n(5),
            n(6),
            n(3)
        ),
        format!(
            "#{}=IFCCARTESIANPOINT((0.,0.));\n#{}=IFCCARTESIANPOINT(({x:?},0.));",
            n(3),
            n(4)
        ),
        format!(
            "#{}=IFCCARTESIANPOINT(({x:?},{y:?}));\n#{}=IFCCARTESIANPOINT((0.,{y:?}));",
            n(5),
            n(6)
        ),
        format!("#{}=IFCAXIS2PLACEMENT3D(#{},#3,#4);", n(7), n(8)),
        format!(
            "#{}=IFCCARTESIANPOINT(({:?},{:?},{:?}));",
            n(8),
            lo[0],
            lo[1],
            lo[2]
        ),
    ]
    .join("\n")
}

/// An outward-wound closed faceted brep box from `lo` to `hi` as `#id`,
/// allocating its shell and face entities starting at `#first`.
fn faceted_box(id: u32, first: u32, lo: [f64; 3], hi: [f64; 3]) -> String {
    const FACES: [[u32; 4]; 6] = [
        [0, 2, 3, 1],
        [0, 1, 5, 4],
        [1, 3, 7, 5],
        [3, 2, 6, 7],
        [2, 0, 4, 6],
        [4, 5, 7, 6],
    ];
    let mut lines = Vec::new();
    for i in 0..8_u32 {
        let x = if i & 1 == 0 { lo[0] } else { hi[0] };
        let y = if i & 2 == 0 { lo[1] } else { hi[1] };
        let z = if i & 4 == 0 { lo[2] } else { hi[2] };
        lines.push(format!(
            "#{}=IFCCARTESIANPOINT(({x:?},{y:?},{z:?}));",
            first + 1 + i
        ));
    }
    let mut face_refs = Vec::new();
    for (k, face) in FACES.iter().enumerate() {
        let f_id = first + 20 + 3 * k as u32;
        let pts: Vec<String> = face.iter().map(|&v| format!("#{}", first + 1 + v)).collect();
        lines.push(format!("#{f_id}=IFCPOLYLOOP(({}));", pts.join(",")));
        lines.push(format!("#{}=IFCFACEOUTERBOUND(#{f_id},.T.);", f_id + 1));
        lines.push(format!("#{}=IFCFACE((#{}));", f_id + 2, f_id + 1));
        face_refs.push(format!("#{}", f_id + 2));
    }
    lines.push(format!("#{first}=IFCCLOSEDSHELL(({}));", face_refs.join(",")));
    lines.push(format!("#{id}=IFCFACETEDBREP(#{first});"));
    lines.join("\n")
}

/// The half-space above z = -1, limited to a rectangle around the wall that ends
/// at `right`, as `#40`.
fn bounded_half_space(right: f64) -> String {
    [
        "#40=IFCPOLYGONALBOUNDEDHALFSPACE(#41,.F.,#43,#44);\n#41=IFCPLANE(#42);".to_string(),
        "#42=IFCAXIS2PLACEMENT3D(#49,#3,#4);\n#43=IFCAXIS2PLACEMENT3D(#2,#3,#4);".into(),
        "#44=IFCPOLYLINE((#45,#46,#47,#48,#45));\n#45=IFCCARTESIANPOINT((-1.,-1.));".into(),
        format!("#46=IFCCARTESIANPOINT(({right:?},-1.));\n#47=IFCCARTESIANPOINT(({right:?},1.));"),
        "#48=IFCCARTESIANPOINT((-1.,1.));\n#49=IFCCARTESIANPOINT((0.,0.,-1.));".into(),
    ]
    .join("\n")
}

fn header_lines() -> Vec<String> {
    vec![
        "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#2=IFCCARTESIANPOINT((0.,0.,0.));".into(),
        "#3=IFCDIRECTION((0.,0.,1.));\n#4=IFCDIRECTION((1.,0.,0.));".into(),
        "#5=IFCAXIS2PLACEMENT3D(#2,#3,#4);\n#6=IFCUNITASSIGNMENT((#1));".into(),
        "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);".into(),
        "#8=IFCPROJECT('0000000000000000000008',$,'p',$,$,$,$,(#7),#6);".into(),
    ]
}

fn voided_wall_file(end: f64, opening_item: &str, rep_type: &str) -> String {
    let mut lines = header_lines();
    lines.extend([
        solid(20, [0.0; 3], [end, WALL[1], WALL[2]]),
        "#70=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#20));".into(),
        "#71=IFCPRODUCTDEFINITIONSHAPE($,$,(#70));\n#72=IFCLOCALPLACEMENT($,#5);".into(),
        "#80=IFCWALL('000000000000000000001E',$,'w',$,$,#72,#71,$,$);".into(),
        opening_item.into(),
        format!("#81=IFCSHAPEREPRESENTATION(#7,'Body','{rep_type}',(#40));"),
        "#82=IFCPRODUCTDEFINITIONSHAPE($,$,(#81));".into(),
        "#83=IFCOPENINGELEMENT('000000000000000000001F',$,'o',$,$,#72,#82,$,.OPENING.);".into(),
        "#84=IFCRELVOIDSELEMENT('0000000000000000000020',$,$,$,#80,#83);".into(),
    ]);
    ifc_lite_testkit::step_file("IFC4", &lines)
}

fn boolean_wall_file(cutter: &str) -> String {
    let mut lines = header_lines();
    lines.extend([
        solid(20, [0.0; 3], WALL),
        cutter.into(),
        "#60=IFCBOOLEANRESULT(.DIFFERENCE.,#20,#40);".into(),
        "#70=IFCSHAPEREPRESENTATION(#7,'Body','CSG',(#60));".into(),
        "#71=IFCPRODUCTDEFINITIONSHAPE($,$,(#70));\n#72=IFCLOCALPLACEMENT($,#5);".into(),
        "#80=IFCWALL('000000000000000000001E',$,'w',$,$,#72,#71,$,$);".into(),
    ]);
    ifc_lite_testkit::step_file("IFC4", &lines)
}

fn build_void_index(content: &str) -> FxHashMap<u32, Vec<u32>> {
    let mut void_index: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let mut scanner = EntityScanner::new(content);
    let mut decoder = EntityDecoder::new(content);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        if type_name == "IFCRELVOIDSELEMENT" {
            if let Ok(entity) = decoder.decode_at_with_id(id, start, end) {
                if let (Some(h), Some(o)) = (entity.get_ref(4), entity.get_ref(5)) {
                    void_index.entry(h).or_default().push(o);
                }
            }
        }
    }
    let _ = propagate_voids_to_parts(&mut void_index, content, &mut decoder);
    void_index
}

fn cut_wall_with_opening(opening_item: &str, rep_type: &str, local: bool) -> (Mesh, bool) {
    cut_wall_to(WALL[0], opening_item, rep_type, local)
}

fn cut_wall_to(end: f64, opening_item: &str, rep_type: &str, local: bool) -> (Mesh, bool) {
    let content = voided_wall_file(end, opening_item, rep_type);
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    let router = GeometryRouter::with_scale_and_local_frame(1.0, local);
    let void_index = build_void_index(&content);
    let wall = decoder.decode_by_id(80).expect("decode wall");
    let mesh = router
        .process_element_with_voids(&wall, &mut decoder, &void_index)
        .expect("process wall with opening");
    if rep_type == "Brep" {
        // Even an IfcFacetedBrep can be classified as an axis-aligned box.
        // An analytic grid would round Y by 3 µm before the exact pass (#14988).
        assert_eq!(router.take_rect_fast_stats().fired, 0, "near-total BRep, local={local}");
    }
    (mesh, router.host_consumed_by_void(80))
}

fn boolean_wall(cutter: &str) -> Mesh {
    let content = boolean_wall_file(cutter);
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    let wall = decoder.decode_by_id(80).expect("decode wall");
    GeometryRouter::new()
        .process_element(&wall, &mut decoder)
        .expect("process boolean wall")
}

/// `mesh` is the closed end of the wall along `axis`, `strip` wide.
fn assert_strip(mesh: &Mesh, axis: usize, strip: f64, what: &str) {
    assert_strip_at(mesh, axis, strip, WALL, what);
}

fn assert_strip_at(mesh: &Mesh, axis: usize, strip: f64, wall: [f64; 3], what: &str) {
    let what = format!("{what}, strip {strip} m");
    assert!(!mesh.is_empty(), "{what}: the whole wall is gone");
    let exact = strip * wall[0] * wall[1] * wall[2] / wall[axis];
    let volume = signed_volume(&mesh.positions, &mesh.indices);
    let rel_tol = if strip < 20e-6 { 0.05 } else { 0.02 };
    assert!(
        (volume / exact - 1.0).abs() < rel_tol,
        "{what}: {volume} m3, exact {exact}"
    );
    let (lo, hi) = bbox(&mesh.positions);
    for k in 0..3 {
        let world_lo = f64::from(lo[k]) + mesh.origin[k];
        // In particular 0.2 m snaps to 0.199996948... on the coarse
        // grid. A finer retry must recover that Y plane as well as X.
        let world_hi = f64::from(hi[k]) + mesh.origin[k];
        let from = if k == axis { wall[k] - strip } else { 0.0 };
        assert!(
            (world_lo - from).abs() < 1e-6,
            "{what}: axis {k} from {world_lo}"
        );
        assert!(
            (world_hi - wall[k]).abs() < 1e-6,
            "{what}: axis {k} to {world_hi}"
        );
    }
    assert_eq!(
        open_edges(&mesh.positions, &mesh.indices, Key::Bits),
        0,
        "{what}: open edges"
    );
}

fn short_mesh(axis: usize, strip: f64) -> Mesh {
    let mut hi = [5.0, 1.0, 4.0];
    hi[axis] = WALL[axis] - strip;
    tris_to_mesh(&box_mesh([-1.0; 3], hi))
}

#[test]
fn a_single_opening_cut_keeps_the_strip_in_metres() {
    let wall = tris_to_mesh(&box_mesh([0.0; 3], WALL));
    let clipper = ClippingProcessor::new();
    for strip in [4e-6, 20e-6, 31e-6, 100e-6, 126e-6] {
        for (axis, what) in [(0, "subtract_mesh, length"), (2, "subtract_mesh, height")] {
            let GroupCut::Cut(rest) = clipper.subtract_mesh(&wall, &short_mesh(axis, strip)) else {
                panic!("{what}, strip {strip}: expected Cut");
            };
            assert_strip(&rest, axis, strip, what);
        }
    }
    assert!(clipper.take_failures().is_empty());
}

#[test]
fn a_group_opening_cut_keeps_the_strip_in_metres() {
    let wall = tris_to_mesh(&box_mesh([0.0; 3], WALL));
    let clipper = ClippingProcessor::new();
    for strip in [4e-6, 20e-6, 31e-6, 100e-6, 126e-6] {
        let cutter = short_mesh(0, strip);
        let GroupCut::Cut(rest) = clipper.subtract_mesh_many(&wall, &[&cutter]) else {
            panic!("subtract_mesh_many, strip {strip}: expected Cut");
        };
        assert_strip(&rest, 0, strip, "subtract_mesh_many");
    }
    assert!(clipper.take_failures().is_empty());
}

#[test]
fn a_rectangular_opening_element_keeps_a_sub_23um_strip_in_metres() {
    for strip in [4e-6, 20e-6] {
        let opening = solid(40, [-1.0; 3], [WALL[0] - strip, 1.0, 4.0]);
        for local in [false, true] {
            let (mesh, consumed) = cut_wall_with_opening(&opening, "SweptSolid", local);
            assert!(
                !consumed,
                "rect opening strip {strip} m (local={local}): falsely marked consumed"
            );
            assert_strip(
                &mesh,
                0,
                strip,
                &format!("rect opening (local={local})"),
            );
        }
    }
}

#[test]
fn a_brep_opening_element_keeps_the_strip_in_metres() {
    for strip in [4e-6, 20e-6, 31e-6, 100e-6, 126e-6] {
        let opening = faceted_box(40, 200, [-1.0; 3], [WALL[0] - strip, 1.0, 4.0]);
        for local in [false, true] {
            let (mesh, consumed) = cut_wall_with_opening(&opening, "Brep", local);
            assert!(
                !consumed,
                "brep opening strip {strip} m (local={local}): falsely marked consumed"
            );
            assert_strip(
                &mesh,
                0,
                strip,
                &format!("brep opening (local={local})"),
            );
        }
    }
}

#[test]
fn off_grid_wall_ends_keep_the_authored_strip_for_both_weld_directions_14988() {
    for end in [4.000_005_f64, 3.999_995] {
        // Both weld to 4 m. One hides the strip, the other more than
        // doubles it. Compare with the planes actually stored in f32.
        let right = end - 4e-6;
        let stored_end = f64::from(end as f32);
        let strip = stored_end - f64::from(right as f32);
        let wall = [stored_end, WALL[1], WALL[2]];
        for (kind, item) in [
            ("Brep", faceted_box(40, 200, [-1.0; 3], [right, 1.0, 4.0])),
            ("SweptSolid", solid(40, [-1.0; 3], [right, 1.0, 4.0])),
        ] {
            for local in [false, true] {
                let what = format!("{kind}, end {end}, local={local}");
                let (mesh, consumed) = cut_wall_to(end, &item, kind, local);
                assert!(!consumed, "{what}: falsely consumed");
                assert_strip_at(&mesh, 0, strip, wall, &what);
            }
        }
    }
}

#[test]
fn a_wall_keeps_a_sub_15um_strip_from_a_box_or_half_space_in_metres() {
    for strip in [4e-6, 10e-6] {
        let box_cut = solid(40, [-1.0; 3], [WALL[0] - strip, 1.0, 4.0]);
        assert_strip(&boolean_wall(&box_cut), 0, strip, "boolean wall, box");
        assert_strip(
            &boolean_wall(&bounded_half_space(WALL[0] - strip)),
            0,
            strip,
            "boolean wall, half-space",
        );
    }
}

#[test]
fn an_opening_cut_up_to_or_past_the_wall_end_leaves_nothing() {
    let wall = tris_to_mesh(&box_mesh([0.0; 3], WALL));
    let clipper = ClippingProcessor::new();
    for past in [
        0.0,
        2.0_f64.powi(-22),
        2.0_f64.powi(-20),
        20e-6,
        100e-6,
        0.5,
    ] {
        for axis in [0, 2] {
            let cutter = short_mesh(axis, -past);
            let single = clipper
                .subtract_mesh(&wall, &cutter)
                .into_mesh()
                .expect("subtract_mesh flush/past");
            assert_eq!(
                single.triangle_count(),
                0,
                "subtract_mesh axis {axis}, {past} m past"
            );
            let grouped = clipper
                .subtract_mesh_many(&wall, &[&cutter])
                .into_mesh()
                .expect("subtract_mesh_many flush/past");
            assert_eq!(
                grouped.triangle_count(),
                0,
                "subtract_mesh_many axis {axis}, {past} m past"
            );
        }
        let rect = solid(40, [-1.0; 3], [WALL[0] + past, 1.0, 4.0]);
        let (rect_mesh, rect_consumed) = cut_wall_with_opening(&rect, "SweptSolid", false);
        assert_eq!(rect_mesh.triangle_count(), 0, "rect opening {past} m past");
        assert!(rect_consumed, "rect opening {past} m past should consume");

        let brep = faceted_box(40, 200, [-1.0; 3], [WALL[0] + past, 1.0, 4.0]);
        let (brep_mesh, brep_consumed) = cut_wall_with_opening(&brep, "Brep", false);
        assert_eq!(brep_mesh.triangle_count(), 0, "brep opening {past} m past");
        assert!(brep_consumed, "brep opening {past} m past should consume");
    }
}
