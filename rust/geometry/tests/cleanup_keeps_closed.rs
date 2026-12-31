// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A solid that is closed in the file leaves the router closed, however thin
//! its triangles are: the cleanup of slivers takes none away that leaves a
//! hole. Thin means under the 15.3 um grid of the kernel.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{GeometryRouter, Mesh};

type P = [f64; 3];

/// The product #1 whose one Body item is #10, in metres.
fn process(item: &str) -> Mesh {
    let content = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCBUILDINGELEMENTPROXY('1',$,$,$,$,$,#2,$,$);\n\
         #2=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));\n#3=IFCSHAPEREPRESENTATION($,'Body','Brep',(#10));\n\
         {item}ENDSEC;\nEND-ISO-10303-21;\n"
    );
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    let element = decoder.decode_by_id(1).expect("decode");
    GeometryRouter::new().process_element(&element, &mut decoder).expect("mesh")
}

fn triple(p: P) -> String {
    let text = p.map(|c| format!("{c:?}").replace('e', "E"));
    format!("({},{},{})", text[0], text[1], text[2])
}

/// An `IfcFacetedBrep` (#10) of polygons.
fn brep(faces: &[Vec<P>]) -> String {
    let (mut data, mut next, mut face_ids) = (String::new(), 100, Vec::new());
    let mut add = |record: String| {
        next += 1;
        data.push_str(&format!("#{next}={record};\n"));
        format!("#{next}")
    };
    for face in faces {
        let points: Vec<String> = face.iter().map(|&p| add(format!("IFCCARTESIANPOINT({})", triple(p)))).collect();
        let ring = add(format!("IFCPOLYLOOP(({}))", points.join(",")));
        let bound = add(format!("IFCFACEOUTERBOUND({ring},.T.)"));
        face_ids.push(add(format!("IFCFACE(({bound}))")));
    }
    format!("#10=IFCFACETEDBREP(#11);\n#11=IFCCLOSEDSHELL(({}));\n{data}", face_ids.join(","))
}

/// An `IfcTriangulatedFaceSet` (#10).
fn face_set(points: &[P], triangles: &[[usize; 3]]) -> String {
    let points: Vec<String> = points.iter().map(|&p| triple(p)).collect();
    let triangles: Vec<String> =
        triangles.iter().map(|t| format!("({},{},{})", t[0] + 1, t[1] + 1, t[2] + 1)).collect();
    format!(
        "#10=IFCTRIANGULATEDFACESET(#11,$,.T.,({}),$);\n#11=IFCCARTESIANPOINTLIST3D(({}));\n",
        triangles.join(","),
        points.join(",")
    )
}

/// Edges, by the exact coordinates of their ends, that are not walked once in
/// each direction. No mesh here may hold a triangle with two corners in one
/// place: the ledger rejects it instead of skipping it, so none goes unseen.
fn open_edges(mesh: &Mesh) -> usize {
    let ledger = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::Reject);
    assert!(!ledger.rejected(), "a triangle has two corners in one place");
    ledger.undirected_defects() + ledger.multiplicity_defects().same_direction
}

/// The faces of a prism over `outline`, counter-clockwise from above.
fn prism(outline: &[[f64; 2]], height: f64) -> Vec<Vec<P>> {
    let n = outline.len();
    let at = |k: usize, z: f64| [outline[k % n][0], outline[k % n][1], z];
    let mut faces = vec![(0..n).rev().map(|k| at(k, 0.0)).collect(), (0..n).map(|k| at(k, height)).collect()];
    faces.extend((0..n).map(|k| vec![at(k, 0.0), at(k + 1, 0.0), at(k + 1, height), at(k, height)]));
    faces
}

fn assert_whole(name: &str, mesh: &Mesh, triangles: usize, expected: f64) {
    assert_eq!(open_edges(mesh), 0, "{name} is closed");
    assert_eq!(mesh.indices.len() / 3, triangles, "{name} has every triangle");
    let found = signed_volume(mesh);
    assert!((found - expected).abs() <= 1e-4 * expected, "{name}: {found}, expected {expected}");
}

/// A 10 mm bar divided so finely that an ear of its cap is 8 um high.
#[test]
fn a_finely_divided_bar_keeps_its_caps() {
    for n in [36, 72, 108, 180] {
        let angle = |k: usize| std::f64::consts::TAU * k as f64 / n as f64;
        let outline: Vec<[f64; 2]> = (0..n).map(|k| [0.005 * angle(k).cos(), 0.005 * angle(k).sin()]).collect();
        let mesh = process(&brep(&prism(&outline, 0.87)));
        let area = 0.5 * n as f64 * 0.005 * 0.005 * angle(1).sin();
        assert_whole(&format!("{n} corners"), &mesh, 2 * (n - 2) + 2 * n, area * 0.87);
    }
}

/// A step of 14.4 um in a covering, whose faces are thinner than the grid.
#[test]
fn a_step_thinner_than_the_grid_stays() {
    let outline = [[0., 0.], [1., 0.], [1., 0.5], [0.0000144, 0.5], [0.0000144, 0.25], [0., 0.25]];
    let mesh = process(&brep(&prism(&outline, 0.01)));
    assert_whole("step", &mesh, 20, (0.5 - 0.0000144 * 0.25) * 0.01);
}

#[test]
fn a_stored_mesh_returns_as_many_triangles_as_it_has() {
    // A 1 m slab 10 um thick: all eight side triangles are under the grid.
    let (low, high) = (0.0, 0.00001);
    let corners = [[0., 0.], [1., 0.], [1., 1.], [0., 1.]];
    let points: Vec<P> = [low, high].iter().flat_map(|&z| corners.map(|[x, y]| [x, y, z])).collect();
    let mut triangles = vec![[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7]];
    for k in 0..4 {
        let next = (k + 1) % 4;
        triangles.extend([[k, next, next + 4], [k, next + 4, k + 4]]);
    }
    assert_whole("slab", &process(&face_set(&points, &triangles)), 12, high);
}

/// `faces` upright, and turned about two axes, where no face is flat to the
/// last bit.
fn assert_whole_turned(name: &str, faces: &[Vec<P>], triangles: usize, expected: f64) {
    for (about_z, about_x) in [(0.0_f64, 0.0_f64), (0.3, 0.0), (0.3, 0.2)] {
        let turn = |[x, y, z]: P| {
            let (x, y) = (x * about_z.cos() - y * about_z.sin(), x * about_z.sin() + y * about_z.cos());
            [x, y * about_x.cos() - z * about_x.sin(), y * about_x.sin() + z * about_x.cos()]
        };
        let turned: Vec<Vec<P>> = faces.iter().map(|face| face.iter().map(|&p| turn(p)).collect()).collect();
        assert_whole(&format!("{name}, turned {about_z} {about_x}"), &process(&brep(&turned)), triangles, expected);
    }
}

/// How far the extra corner is from the corner of the solid: under a
/// micrometre as in #14343, and up to the 15.3 um grid.
const NEAR: [f64; 4] = [0.000_000_75, 0.000_009, 0.000_012, 0.000_014];

/// The box of #14343, 3.8 m long, and its volume: its top and one end carry an
/// extra corner next to a corner of the box, which the side face doesn't have.
fn box_with_extra_corner(off: f64) -> ([Vec<P>; 6], f64) {
    let (l, w, h) = (3.8, 0.045, 0.145);
    let (a, b, c, d) = ([0., 0., 0.], [l, 0., 0.], [l, w, 0.], [0., w, 0.]);
    let (e, f, extra, g, i) = ([0., 0., h], [l, 0., h], [l, off, h], [l, w, h], [0., w, h]);
    let faces = [
        vec![a, d, c, b],
        vec![e, f, extra, g, i],
        vec![a, b, f, e],
        vec![c, d, i, g],
        vec![b, c, g, extra, f],
        vec![a, e, i, d],
    ];
    (faces, l * w * h)
}

/// The two ears at the extra corner are its only link to the side.
#[test]
fn issue_14343_a_corner_next_to_a_box_corner_keeps_its_ears() {
    for off in NEAR {
        let (faces, volume) = box_with_extra_corner(off);
        assert_whole_turned(&format!("box, corner {off} m away"), &faces, 14, volume);
    }
}

/// The same beside the sharp corner of a wedge, where the ear of the top is
/// thinner still.
#[test]
fn issue_14343_a_corner_next_to_a_sharp_corner_keeps_its_ears() {
    let (l, h) = (2.0_f64, 0.145);
    for degrees in [12.0_f64, 25.0] {
        let angle = degrees.to_radians();
        for off in NEAR {
            let (a, b, c) = ([0., 0., 0.], [l, 0., 0.], [0., l * angle.tan(), 0.]);
            let (e, f, g) = ([a[0], a[1], h], [b[0], b[1], h], [c[0], c[1], h]);
            let extra = [l - off * angle.cos(), off * angle.sin(), h];
            let faces = [
                vec![a, c, b],
                vec![e, f, extra, g],
                vec![a, b, f, e],
                vec![b, c, g, extra, f],
                vec![c, a, e, g],
            ];
            let name = format!("wedge of {degrees} degrees, corner {off} m away");
            assert_whole_turned(&name, &faces, 10, 0.5 * l * l * angle.tan() * h);
        }
    }
}

/// What no neighbour needs still goes: a sliver lying loose on a face.
#[test]
fn a_loose_sliver_still_goes() {
    let mut points: Vec<P> = vec![[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
    let mut triangles = vec![[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]];
    let whole = process(&face_set(&points, &triangles)).indices.len() / 3;
    points.push([0.5, 0.000005, 0.]);
    triangles.push([0, 1, 4]);
    let mesh = process(&face_set(&points, &triangles));
    assert_eq!(whole, 4);
    assert_eq!(mesh.indices.len() / 3, whole);
    assert_eq!(open_edges(&mesh), 0);
}

/// A triangle with two corners in one place has no edge of its own: it goes,
/// also beside a sliver that stays.
#[test]
fn a_triangle_with_a_repeated_corner_is_never_kept() {
    let mut mesh = Mesh::new();
    // The 1 m slab 10 um thick: its sides stay.
    for z in [0.0, 0.00001] {
        mesh.positions.extend([0., 0., z, 1., 0., z, 1., 1., z, 0., 1., z]);
    }
    mesh.normals = [0., 0., 1.].repeat(8);
    mesh.indices = vec![0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7];
    for k in 0..4 {
        let next = (k + 1) % 4;
        mesh.indices.extend([k, next, next + 4, k, next + 4, k + 4]);
    }
    let whole = mesh.indices.clone();
    mesh.indices.extend([4, 4, 5, 5, 1, 1]);
    mesh.clean_degenerate_watertight();
    assert_eq!(mesh.indices, whole);
    assert_eq!(open_edges(&mesh), 0);
}

/// A surface that is open anyway gets no new crack: the box without the end
/// far from its extra corner is open along that end's four sides only. It was
/// open at that corner too when the two ears went.
#[test]
fn an_open_box_gets_no_crack_at_its_extra_corner() {
    for off in NEAR {
        let (faces, _) = box_with_extra_corner(off);
        let mesh = process(&brep(&faces[..5]));
        assert_eq!(open_edges(&mesh), 4, "corner {off} m away");
        assert_eq!(mesh.indices.len() / 3, 12, "corner {off} m away");
    }
}

/// Slivers that only hang on to a surface by one edge close nothing: they go,
/// as a single flap, as a strip along the border, and as a flap divided in three.
#[test]
fn slivers_along_an_open_border_go() {
    for (name, points, slivers) in [
        ("flap", vec![[0.5, 5e-6]], vec![[0, 1, 3]]),
        ("strip", vec![[0.5, -5e-6], [0.25, -4e-6], [0.75, -4e-6]], vec![[0, 3, 1], [0, 4, 3], [3, 5, 1]]),
        ("divided flap", vec![[0.5, 5e-6], [0.5, 2e-6]], vec![[0, 1, 4], [1, 3, 4], [3, 0, 4]]),
    ] {
        let mut mesh = Mesh::new();
        mesh.positions = vec![0., 0., 0., 1., 0., 0., 0.5, 1., 0.];
        mesh.positions.extend(points.iter().flat_map(|&[x, y]| [x, y, 0.0_f32]));
        mesh.normals = [0., 0., 1.].repeat(3 + points.len());
        mesh.indices = [0, 1, 2].into_iter().chain(slivers.into_iter().flatten()).collect();
        mesh.clean_degenerate_watertight();
        assert_eq!(mesh.indices, [0, 1, 2], "{name}");
    }
}

/// A closed slab whose sides are twelve rings of slivers needs them all, and
/// more rounds than the cleanup takes. That keeps no flap elsewhere in the mesh,
/// whichever comes first.
#[test]
fn slivers_that_a_slab_needs_keep_no_flap() {
    type Part = (Vec<[f32; 3]>, Vec<[u32; 3]>, usize);
    let rings = 13_u32;
    let corners = [[0., 0.], [1., 0.], [1., 1.], [0., 1.]];
    let points = (0..rings).flat_map(|r| corners.map(|[x, y]| [x, y, r as f32 * 1e-6])).collect();
    let top = 4 * (rings - 1);
    let mut faces = vec![[0, 2, 1], [0, 3, 2], [top, top + 1, top + 2], [top, top + 2, top + 3]];
    for r in 0..rings - 1 {
        for k in 0..4 {
            let (a, b) = (4 * r + k, 4 * r + (k + 1) % 4);
            faces.extend([[a, b, b + 4], [a, b + 4, a + 4]]);
        }
    }
    let all = faces.len();
    let mut parts: Vec<Part> = vec![(points, faces, all)];
    for i in 1..=9 {
        let x = 2. * i as f32;
        let sheet = vec![[x, 0., 0.], [x + 1., 0., 0.], [x + 0.5, 1., 0.], [x + 0.5, -5e-6, 0.]];
        parts.push((sheet, vec![[0, 1, 2], [1, 0, 3]], 1)); // the second is the flap
    }
    for _ in 0..2 {
        let (mut mesh, mut expected) = (Mesh::new(), Vec::new());
        for (points, faces, stay) in &parts {
            let base = (mesh.positions.len() / 3) as u32;
            mesh.positions.extend(points.iter().flatten());
            mesh.normals.extend([0., 0., 1.].repeat(points.len()));
            mesh.indices.extend(faces.iter().flatten().map(|i| i + base));
            expected.extend(faces[..*stay].iter().flatten().map(|i| i + base));
        }
        mesh.clean_degenerate_watertight();
        assert_eq!(mesh.indices, expected);
        parts.reverse();
    }
}

/// Splitting the first triangle joins two points of its long edge that no
/// triangle joined before. That new edge is open, so the two slivers there stay.
#[test]
fn an_edge_that_a_split_adds_counts_as_open() {
    let (a, b, c) = (0.3_f32, 0.300_02_f32, 0.000_009_f32);
    let faces = [
        [[c, a], [a, a], [b, b]],
        [[a, a], [a, b], [1., 1.]], // a sliver nothing needs
        [[b, a], [1., a], [b, b]],
        [[a, c], [b, a], [a, a]],
        [[a, a], [b, a], [b, b]],
        [[c, a], [a, a], [a, b]],
        [[b, b], [b, 1.], [a, a]],
        [[a, b], [b, b], [a, 1.]],
        [[a, a], [b, b], [a, b]],
    ];
    let mut mesh = Mesh::new();
    mesh.positions = faces.iter().flatten().flat_map(|&[x, y]| [x, y, 0.]).collect();
    mesh.normals = [0., 0., 1.].repeat(27);
    mesh.indices = (0..27).collect();
    let expected: Vec<u32> = (0..3).chain(6..27).collect();
    mesh.clean_degenerate_watertight();
    assert_eq!(mesh.indices, expected);
}

/// Whichever triangle is missing from a sheet with rows and columns under the
/// grid, the cleanup leaves no more open edges than there were.
#[test]
fn an_open_sheet_never_gets_more_open_edges() {
    let lines = [0.0_f32, 0.000_004, 0.3, 0.300_008, 0.300_02, 1.0];
    let n = lines.len();
    let mut sheet = Mesh::new();
    for y in lines {
        for x in lines {
            sheet.positions.extend([x, y, 0.1 * x * y]);
        }
    }
    sheet.normals = [0., 0., 1.].repeat(n * n);
    let mut triangles: Vec<[u32; 3]> = Vec::new();
    for row in 0..n - 1 {
        for column in 0..n - 1 {
            let [a, b] = [row * n + column, (row + 1) * n + column].map(|k| k as u32);
            triangles.extend([[a, a + 1, b + 1], [a, b + 1, b]]);
        }
    }
    for missing in 0..=triangles.len() {
        let mut mesh = sheet.clone();
        let there = triangles.iter().enumerate().filter(|&(k, _)| k != missing);
        mesh.indices = there.flat_map(|(_, triangle)| *triangle).collect();
        let before = open_edges(&mesh);
        mesh.clean_degenerate_watertight();
        let after = open_edges(&mesh);
        assert!(after <= before, "without triangle {missing}: {before} open edges before, {after} after");
    }
}

/// A closed thin tetrahedron whose sliver side spells a shared corner as `-0.0`
/// while its neighbour spells `+0.0` stays closed after cleanup.
#[test]
fn negative_zero_sliver_corners_match_positive_zero_in_opened_check_15108() {
    let mut mesh = Mesh::new();
    mesh.positions = [
        [0.0_f32, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1e-6],
        [0.0, -0.0, 0.0],
    ]
    .into_iter()
    .flatten()
    .collect();
    mesh.normals = [0.0_f32, 0.0, 1.0].repeat(5);
    mesh.indices = vec![0, 2, 1, 1, 2, 3, 4, 3, 2, 0, 1, 3];
    assert_eq!(open_edges(&mesh), 0, "control: closed before cleanup");
    mesh.clean_degenerate_watertight();
    assert_eq!(open_edges(&mesh), 0, "stays closed with -0.0/+0.0 sliver corners");
    assert_eq!(mesh.indices.len(), 12, "both required sliver sides stay");
}

/// An out-of-range triangle dropped as `gone` beside a closed sliver solid must
/// not panic when building the filtered before-cleanup edge ledger.
#[test]
fn out_of_range_gone_triangle_beside_closed_sliver_solid_does_not_panic_15108() {
    let mut mesh = Mesh::new();
    mesh.positions = [
        [0.0_f32, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1e-6],
        [0.0, -0.0, 0.0],
    ]
    .into_iter()
    .flatten()
    .collect();
    mesh.normals = [0.0_f32, 0.0, 1.0].repeat(5);
    mesh.indices = vec![0, 2, 1, 1, 2, 3, 4, 3, 2, 0, 1, 3, 0, 1, 999];
    mesh.clean_degenerate_watertight();
    assert_eq!(mesh.indices.len(), 12, "only the out-of-range triangle is dropped");
    assert_eq!(open_edges(&mesh), 0, "remaining solid stays closed");
}
