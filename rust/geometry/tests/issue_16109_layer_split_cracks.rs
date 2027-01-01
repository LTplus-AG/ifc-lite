// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16109: a recess that ends at a layer boundary leaves no crack between the layers
//! of its wall, and its back shows the layer behind the boundary.
//!
//! The cut rounds the floor of the recess to a grid of 1/65,536 m and the boundary
//! is exact. Split between the two, one layer got a strip of a few micrometres, which
//! its cleanup dropped while the next layer kept the corners. Where the floor stopped
//! short of the boundary, its back stayed with the layer that was cut away.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::material_layer_index::{LayerAxis, LayerBuildup, LayerInfo};
use ifc_lite_geometry::mesh_check::directed_closed_exact;
use ifc_lite_geometry::{GeometryRouter, Mesh};
use rustc_hash::FxHashMap;
use std::collections::HashSet;

/// Farthest a split may lie from the exact boundary (m): one grid step, and what
/// single precision rounds the placed corners by.
const SPLIT_TOL_M: f64 = 2.5e-5;

/// Where the recess is, as `[x0, x1, z0, z1]` in a wall of 4 m x 3 m.
const PLACES: [(&str, [f64; 4]); 3] =
    [("middle", [1.1, 2.3, 0.8, 2.1]), ("end", [0., 0.9, 0.8, 2.1]), ("foot", [1.1, 2.3, 0., 2.1])];

/// The wall's axes in the world, its corner, and what they are called in a failure.
struct Frame {
    name: &'static str,
    at: [f64; 3],
    x: [f64; 3],
    z: [f64; 3],
}

const FRAMES: [Frame; 4] = [
    Frame { name: "straight", at: [0., 0., 0.], x: [1., 0., 0.], z: [0., 0., 1.] },
    Frame { name: "turned", at: [31.7, -12.3, 2.8], x: [0.819_152_044_288_992, 0.573_576_436_351_046, 0.], z: [0., 0., 1.] },
    Frame { name: "sloped", at: [3.1, 8.2, 0.4], x: [1., 0., 0.], z: [0., 0.258_819_045_102_521, 0.965_925_826_289_068] },
    Frame { name: "far away", at: [4_321.123, -3_210.321, 12.5], x: [0.6, 0.8, 0.], z: [0., 0., 1.] },
];

fn model(frame: &Frame, thickness: f64, floor: f64, [x0, x1, z0, z1]: [f64; 4]) -> String {
    let point = |p: [f64; 3]| format!("({:?},{:?},{:?})", p[0], p[1], p[2]);
    let (width, height, depth) = (x1 - x0, z1 - z0, 1.);
    format!(
        "DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCDIRECTION((1.,0.,0.));
#5=IFCDIRECTION((0.,1.,0.));
#10=IFCCARTESIANPOINT({at});
#11=IFCDIRECTION({z});
#12=IFCDIRECTION({x});
#13=IFCAXIS2PLACEMENT3D(#10,#11,#12);
#14=IFCLOCALPLACEMENT($,#13);
#20=IFCCARTESIANPOINT((2.,0.));
#21=IFCAXIS2PLACEMENT2D(#20,$);
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,4.,{thickness:?});
#23=IFCEXTRUDEDAREASOLID(#22,#2,#3,3.);
#24=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#23));
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));
#100=IFCWALL('wall',$,$,$,$,#14,#25,$,$);
#30=IFCLOCALPLACEMENT(#14,#2);
#31=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{width:?},{height:?});
#32=IFCCARTESIANPOINT({middle});
#33=IFCAXIS2PLACEMENT3D(#32,#5,#4);
#34=IFCEXTRUDEDAREASOLID(#31,#33,#3,{depth:?});
#35=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#34));
#36=IFCPRODUCTDEFINITIONSHAPE($,$,(#35));
#150=IFCOPENINGELEMENT('recess',$,$,$,$,#30,#36,$,$);
ENDSEC;",
        at = point(frame.at),
        x = point(frame.x),
        z = point(frame.z),
        middle = point([(x0 + x1) / 2., floor, (z0 + z1) / 2.]),
    )
}

fn corners(mesh: &Mesh) -> impl Iterator<Item = [f64; 3]> + '_ {
    mesh.indices.iter().map(|i| {
        let p = &mesh.positions[*i as usize * 3..][..3];
        [0, 1, 2].map(|k| f64::from(p[k]) + mesh.origin[k])
    })
}

/// The area of the triangles with every corner within 0.1 mm of where `off` is zero.
fn area_at(mesh: &Mesh, off: impl Fn([f64; 3]) -> f64) -> f64 {
    let corners: Vec<_> = corners(mesh).collect();
    let flat = corners.chunks_exact(3).filter(|t| t.iter().all(|p| off(*p).abs() < 1e-4));
    flat.map(|t| {
        let [a, b] = [1, 2].map(|n| [0, 1, 2].map(|k| t[n][k] - t[0][k]));
        let cross = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        cross.iter().map(|c| c * c).sum::<f64>().sqrt() / 2.
    })
    .sum()
}

/// A cut wall, whole and in layers.
struct Drawn {
    what: String,
    /// The cut on the grid, which the layers are made of here: a corner on a boundary keeps the
    /// wall there.
    host: Mesh,
    layers: Vec<Mesh>,
}

fn draw(frame: &Frame, place: &str, recess: [f64; 4], layers: &[f64], boundary: usize) -> Drawn {
    let thickness: f64 = layers.iter().sum();
    let first = -thickness / 2.;
    let what = format!("{} wall {layers:?}, recess at its {place} ends at boundary {boundary}", frame.name);
    let floor = first + layers[..boundary].iter().sum::<f64>();
    let router = GeometryRouter::new();
    let voids = FxHashMap::from_iter([(100, vec![150])]);
    // Without layers the wall has the planes of the file. With all of them on the grid in the
    // file it is the cut on the grid, to the bit.
    let snap = |c: f64| (c * 65_536.).round() / 65_536.;
    let content = model(frame, 2. * snap(thickness / 2.), snap(floor), recess.map(snap));
    let mut decoder = EntityDecoder::new(&content);
    let wall = decoder.decode_by_id(100).unwrap();
    let host = router.process_element_with_voids(&wall, &mut decoder, &voids).unwrap();

    let content = model(frame, thickness, floor, recess);
    let mut decoder = EntityDecoder::new(&content);
    let wall = decoder.decode_by_id(100).unwrap();
    let buildup = LayerBuildup::Sliceable {
        layers: (1000..).zip(layers).map(|(material_id, &thickness)| LayerInfo { material_id, thickness }).collect(),
        axis: LayerAxis::Axis2,
        direction_sense: 1.,
        offset_from_reference_line: first,
    };
    let split = router.process_element_with_material_layers(&wall, &mut decoder, &buildup, &voids).unwrap().unwrap();
    let ids: Vec<u32> = split.sub_meshes.iter().map(|sub| sub.geometry_id).collect();
    assert_eq!(ids, (1000..).take(layers.len()).collect::<Vec<_>>(), "{what}");
    Drawn { what, host, layers: split.sub_meshes.into_iter().map(|sub| sub.mesh).collect() }
}

/// How far a corner is from the middle of the wall, towards the side the recess is on.
fn across(frame: &Frame, corner: [f64; 3]) -> f64 {
    let (x, z) = (frame.x, frame.z);
    let y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    (0..3).map(|k| (corner[k] - frame.at[k]) * y[k]).sum()
}

/// The layers of walls with a recess, and the boundary it ends at. Once rounded, some
/// of the recesses end past their boundary and some stop short of it.
const WALLS: [(&[f64], usize); 4] = [
    (&[0.0125, 0.1, 0.0125], 2),
    (&[0.008, 0.036, 0.009, 0.198, 0.036, 0.008], 1),
    (&[0.008, 0.036, 0.009, 0.198, 0.036, 0.008], 4),
    (&[0.15, 0.1], 1),
];

#[test]
fn a_recess_ending_at_a_layer_boundary_leaves_no_crack() {
    for frame in &FRAMES {
        for (place, recess) in PLACES {
            for (layers, boundary) in WALLS {
                let Drawn { what, host, layers: drawn } = draw(frame, place, recess, layers, boundary);
                assert!(directed_closed_exact(&host), "{what}: the cut wall itself is open");
                let mut all = Mesh::new();
                all.origin = host.origin;
                let mut from = -layers.iter().sum::<f64>() / 2.;
                for (mesh, width) in drawn.iter().zip(layers) {
                    assert_eq!(mesh.origin, host.origin, "{what}");
                    for corner in corners(mesh) {
                        let at = across(frame, corner);
                        let inside = at > from - SPLIT_TOL_M && at < from + width + SPLIT_TOL_M;
                        assert!(inside, "{what}: corner at {at} of {from} + {width}");
                    }
                    from += width;
                    let start = all.positions.len() as u32 / 3;
                    all.positions.extend(&mesh.positions);
                    all.indices.extend(mesh.indices.iter().map(|i| start + i));
                }
                assert!(directed_closed_exact(&all), "{what}: a crack between the layers");

                // The split adds corners and moves none: the recess keeps its depth.
                let split: HashSet<_> = corners(&all).map(|p| p.map(f64::to_bits)).collect();
                let kept = corners(&host).all(|p| split.contains(&p.map(f64::to_bits)));
                assert!(kept, "{what}: a corner of the cut wall is gone");
            }
        }
    }
}

/// Walls that closed and still showed the wrong layer: the recess stopped a few
/// micrometres short of the boundary and left a skin of the layer it cuts away.
#[test]
fn the_back_of_a_recess_shows_the_layer_behind_the_boundary() {
    // From the made-up walls of #16109, seen from the other side.
    let skins: [(&[f64], usize); 5] = [
        (&[0.15, 0.015], 1),
        (&[0.015, 0.06, 0.1, 0.01, 0.14], 4),
        (&[0.02, 0.015], 1),
        (&[0.24, 0.1, 0.08], 2),
        (&[0.02, 0.15, 0.0125], 1),
    ];
    let mut wrong = Vec::new();
    for frame in &FRAMES {
        for (layers, boundary) in skins.into_iter().chain(WALLS) {
            let (place, recess) = PLACES[0];
            let floor = layers[..boundary].iter().sum::<f64>() - layers.iter().sum::<f64>() / 2.;
            let drawn = draw(frame, place, recess, layers, boundary);
            for (layer, mesh) in drawn.layers.iter().enumerate() {
                let back = area_at(mesh, |corner| across(frame, corner) - floor);
                let [x0, x1, z0, z1] = recess;
                let wanted = if layer == boundary - 1 { (x1 - x0) * (z1 - z0) } else { 0. };
                if (back - wanted).abs() > 1e-3 {
                    wrong.push(format!("{}: layer {layer} has {back:.4} m2 of the back, not {wanted:.4}", drawn.what));
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong.join("\n"));
}
