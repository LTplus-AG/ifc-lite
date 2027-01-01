// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16109, #16112: a wall drawn in layers closes between them, and the back of a
//! recess shows the layer behind it. No cleanup after the split drops a thin triangle
//! at the seam: its neighbour is in the next layer, so the seam would stay open.

use ifc_lite_processing::{process, MeshData, ProcessingRequest};
use std::collections::{BTreeMap, HashMap};

/// A wall given by its triangles, in two layers of 125 mm that meet at y = 0.
fn model(corners: &str, triangles: &str) -> String {
    format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCUNITASSIGNMENT((#4));
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.0000001,#2,$);
#7=IFCPROJECT('1A00000000000000000000',$,'Layers',$,$,$,$,(#6),#5);
#10=IFCCARTESIANPOINTLIST3D(({corners}));
#11=IFCTRIANGULATEDFACESET(#10,$,.T.,({triangles}),$);
#12=IFCSHAPEREPRESENTATION(#6,'Body','Tessellation',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#100=IFCWALL('1B00000000000000000000',$,'wall',$,$,#3,#13,$,.NOTDEFINED.);
#101=IFCMATERIAL('Below',$,$);
#102=IFCMATERIAL('Above',$,$);
#103=IFCMATERIALLAYER(#101,0.125,$,$,$,$,$);
#104=IFCMATERIALLAYER(#102,0.125,$,$,$,$,$);
#105=IFCMATERIALLAYERSET((#103,#104),'Two layers',$);
#106=IFCMATERIALLAYERSETUSAGE(#105,.AXIS2.,.POSITIVE.,-0.125,$);
#107=IFCRELASSOCIATESMATERIAL('1C00000000000000000000',$,$,$,(#100),#106);
ENDSEC;
END-ISO-10303-21;
"
    )
}

fn draw(content: &[u8], layers: bool) -> Vec<MeshData> {
    process(content, &ProcessingRequest::full_pass().layer_slicing(layers), &mut ()).meshes
}

fn triangles(mesh: &MeshData) -> impl Iterator<Item = [[f64; 3]; 3]> + '_ {
    let corner = move |i: u32| {
        let p = &mesh.positions[i as usize * 3..][..3];
        [0, 1, 2].map(|k| f64::from(p[k]) + mesh.origin[k] + 0.)
    };
    mesh.indices.chunks_exact(3).map(move |t| [corner(t[0]), corner(t[1]), corner(t[2])])
}

/// The edges over all `meshes` that no neighbour runs the other way.
fn open_edges(meshes: &[MeshData]) -> usize {
    let mut edges: HashMap<[[u64; 3]; 2], i32> = HashMap::new();
    for t in meshes.iter().flat_map(triangles) {
        let t = t.map(|p| p.map(f64::to_bits));
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            *edges.entry([a.min(b), a.max(b)]).or_default() += if a < b { 1 } else { -1 };
        }
    }
    edges.values().filter(|count| **count != 0).count()
}

fn check_closed(wall: &str) {
    for (layers, meshes) in [(false, 1), (true, 2)] {
        let drawn = draw(wall.as_bytes(), layers);
        assert_eq!(drawn.len(), meshes);
        assert_eq!(open_edges(&drawn), 0, "in layers: {layers}");
    }
}

/// A corner 11 um from the boundary counts as on it, so the split leaves a triangle
/// 12 um high there: less than a step of the grid the layers were cleaned on.
#[test]
fn a_triangle_thinner_than_the_grid_stays_in_its_layer() {
    let wall = model(
        "(-0.000091552734375,0.000011444091796875,0.),(0.,0.000019073486328125,0.),\
         (1.000152587890625,-0.125,0.),(0.,0.125,0.),(4.,0.125,0.),(4.,-0.125,0.),\
         (0.,0.125,3.),(1.000152587890625,-0.125,3.),(4.,0.125,3.),(4.,-0.125,3.)",
        "(1,2,3),(2,4,3),(4,5,3),(5,6,3),(1,3,7),(3,8,7),(2,1,7),(2,7,4),\
         (4,7,9),(4,9,5),(5,9,10),(5,10,6),(6,10,8),(6,8,3),(7,8,10),(7,10,9)",
    );
    check_closed(&wall);
}

/// A corner 17 um past the boundary leaves a triangle 2 m long beside the seam, more
/// than 100,000 times its shortest edge.
#[test]
fn a_needle_beside_the_seam_stays_in_its_layer() {
    let wall = model(
        "(4.,-0.125,0.),(4.,0.00001678466833254788,0.),(4.,0.125,0.),(0.,0.125,0.),(0.,-0.125,0.),\
         (4.,-0.125,3.),(4.,0.125,3.),(0.,0.125,3.),(0.,-0.125,3.)",
        "(1,4,2),(2,4,3),(1,5,4),(6,7,8),(6,8,9),(1,9,5),(1,6,9),\
         (3,8,7),(3,4,8),(5,8,4),(5,9,8),(1,2,6),(2,7,6),(2,3,7)",
    );
    check_closed(&wall);
}

/// Walls that end close to the boundary, in one layer but for the tip of a rib or of a
/// relief, or half of a loose piece, a few um past it. Every triangle there is lower than
/// a step of the grid. That makes no layer of its own, but the wall needs it to close.
#[test]
fn what_is_too_thin_for_a_layer_stays_with_the_one_beside_it() {
    for (name, wall) in [
        ("ribs", include_str!("fixtures/issue_16112_ribs.ifc")),
        ("reliefs", include_str!("fixtures/issue_16112_reliefs.ifc")),
        ("loose piece", include_str!("fixtures/issue_16112_loose_piece.ifc")),
    ] {
        assert_eq!(open_edges(&draw(wall.as_bytes(), false)), 0, "{name}, not in layers");
        // The wall is in the first layer, or in the second one if they run the other way.
        for (layers, material) in [(".POSITIVE.,-0.125", 101), (".NEGATIVE.,0.125", 102)] {
            let wall = wall.replace(".POSITIVE.,-0.125", layers);
            assert!(wall.contains(layers));
            let drawn = draw(wall.as_bytes(), true);
            let materials: Vec<_> = drawn.iter().map(|mesh| mesh.material_id).collect();
            assert_eq!(materials, [Some(material)], "{name}, {layers}");
            assert_eq!(open_edges(&drawn), 0, "{name}, {layers}");
        }
    }
}

/// A real wall of 90 mm brick, 50 mm air and 90 mm brick with plaster. The sills of its
/// four windows are cut 90 mm deep from one side, and one of them from the other side
/// too. So the air space is behind each of these recesses.
#[test]
fn the_back_of_every_recess_of_a_real_wall_shows_the_layer_behind_it() {
    const BRICK: u32 = 575;
    const AIR: u32 = 48107;
    let mut drawn = draw(include_bytes!("fixtures/issue_16112_wall_73349.ifc"), true);
    // Its four openings are drawn as elements of their own.
    drawn.retain(|mesh| mesh.express_id == 73349);
    assert_eq!(drawn.len(), 3);
    assert_eq!(open_edges(&drawn), 0);

    // The wall runs along y, and the brick begins where x is lowest.
    let brick = drawn.iter().filter(|mesh| mesh.material_id == Some(BRICK));
    let face = brick.flat_map(triangles).flatten().map(|p| p[0]).fold(f64::MAX, f64::min);
    let mut backs: BTreeMap<(i32, Option<u32>), f64> = BTreeMap::new();
    for mesh in &drawn {
        for [a, b, c] in triangles(mesh) {
            for depth in [90, 140] {
                if [a, b, c].iter().all(|p| (p[0] - face - f64::from(depth) / 1e3).abs() < 1e-4) {
                    let area = ((b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1])).abs() / 2.;
                    *backs.entry((depth, mesh.material_id)).or_default() += area;
                }
            }
        }
    }
    backs.retain(|_, area| *area > 1e-4);
    let layers: Vec<_> = backs.keys().copied().collect();
    assert_eq!(layers, [(90, Some(AIR)), (140, Some(AIR))], "{backs:?}");
    // Three sills of 1.81 m and one of 1.21 m, each 86 mm high; that last one on both sides.
    assert!((backs[&(90, Some(AIR))] - 0.571).abs() < 1e-3, "{backs:?}");
    assert!((backs[&(140, Some(AIR))] - 0.104).abs() < 1e-3, "{backs:?}");
}
