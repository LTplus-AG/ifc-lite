// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Two recesses from opposite sides of a wall in two layers (#16109). One ends 7.6 um
//! past the middle of the wall, the other 7.6 um short of it. Both floors round to the
//! middle on the grid of the analytic cut, and that cut can put them back.
//!
//! On this wall, turned by 45 degrees, a corner at 7.6 um is stored at 7.755 um. These
//! 0.155 um are an error, not a margin, and it grows with the size of the wall. So near
//! the boundary of two layers it is the stored corner that counts: within the tolerance
//! of the split the floor could change sides, and the whole wall stays on the grid.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::material_layer_index::{LayerAxis, LayerBuildup, LayerInfo};
use ifc_lite_geometry::mesh_check::directed_closed_exact;
use ifc_lite_geometry::{GeometryRouter, Mesh};
use rustc_hash::FxHashMap;

/// Half of the wall's thickness, and how far the floors are from its middle (m).
const HALF: f64 = 0.125;
const OFF: f64 = 7.6e-6;
/// Each recess is 1 m wide and 2 m high, at one end of a wall of 12 m x 3 m.
const FLOOR_M2: f64 = 2.0;

/// A wall turned by 45 degrees in plan, its middle at the origin.
fn model() -> String {
    // From the side of -y up to the boundary, and from short of the middle out at +y.
    let recesses = [(200, 5.5, -0.625, 0.625 + OFF), (300, -5.5, -OFF, 0.625)].map(|(id, x, from, depth)| {
        let [point, place, solid, shape, product, void] = [1, 2, 3, 4, 5, 6].map(|k| id + k);
        format!(
            "#{point}=IFCCARTESIANPOINT(({x:?},{from:.9},1.5));
#{place}=IFCAXIS2PLACEMENT3D(#{point},#5,#4);
#{solid}=IFCEXTRUDEDAREASOLID(#31,#{place},#3,{depth:.9});
#{shape}=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#{solid}));
#{product}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{shape}));
#{id}=IFCOPENINGELEMENT('recess {id}',$,$,$,$,#30,#{product},$,$);
#{void}=IFCRELVOIDSELEMENT('void {id}',$,$,$,#100,#{id});
"
        )
    });
    format!(
        "DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCDIRECTION((1.,0.,0.));
#5=IFCDIRECTION((0.,1.,0.));
#12=IFCDIRECTION((1.,1.,0.));
#13=IFCAXIS2PLACEMENT3D(#1,#3,#12);
#14=IFCLOCALPLACEMENT($,#13);
#20=IFCCARTESIANPOINT((0.,0.));
#21=IFCAXIS2PLACEMENT2D(#20,$);
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,12.,0.25);
#23=IFCEXTRUDEDAREASOLID(#22,#2,#3,3.);
#24=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#23));
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));
#100=IFCWALL('wall',$,$,$,$,#14,#25,$,$);
#30=IFCLOCALPLACEMENT(#14,#2);
#31=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,2.);
{}ENDSEC;",
        recesses.concat()
    )
}

/// The layer on the side of -y and the one on the side of +y, which meet at `boundary`
/// from the middle of the wall, as stored in either way.
fn layers(local_frame: bool, boundary: f64) -> [Mesh; 2] {
    let content = model();
    let mut decoder = EntityDecoder::new(&content);
    let wall = decoder.decode_by_id(100).unwrap();
    let router = GeometryRouter::with_scale_and_local_frame(1.0, local_frame);
    let voids = FxHashMap::from_iter([(100, vec![200, 300])]);
    let layer = |material_id, thickness| LayerInfo { material_id, thickness };
    let buildup = LayerBuildup::Sliceable {
        layers: vec![layer(1000, HALF + boundary), layer(1001, HALF - boundary)],
        axis: LayerAxis::Axis2,
        direction_sense: 1.0,
        offset_from_reference_line: -HALF,
    };
    let split = router.process_element_with_material_layers(&wall, &mut decoder, &buildup, &voids).unwrap().unwrap();
    let ids: Vec<u32> = split.sub_meshes.iter().map(|sub| sub.geometry_id).collect();
    assert_eq!(ids, [1000, 1001], "local frame {local_frame}");
    let mut meshes = split.sub_meshes.into_iter().map(|sub| sub.mesh);
    [0, 1].map(|_| meshes.next().unwrap())
}

/// The area of the floors at either end of the wall, `[at -x, at +x]`, in `mesh`, and
/// how far from the middle of the wall each is.
fn floors(mesh: &Mesh) -> ([f64; 2], [f64; 2]) {
    let (mut area, mut across) = ([0.0; 2], [f64::NAN; 2]);
    for t in mesh.indices.chunks_exact(3) {
        // Along the wall, across it and up.
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| {
            let p = &mesh.positions[i as usize * 3..][..3];
            let [x, y, z] = [0, 1, 2].map(|k| f64::from(p[k]) + mesh.origin[k]);
            [(x + y) * 0.5_f64.sqrt(), (y - x) * 0.5_f64.sqrt(), z]
        });
        if [a, b, c].iter().all(|p| p[1].abs() < 1.0e-4) {
            let twice = (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2]);
            let end = usize::from(a[0] + b[0] + c[0] > 0.0);
            area[end] += twice.abs() / 2.0;
            across[end] = (a[1] + b[1] + c[1]) / 3.0;
        }
    }
    (area, across)
}

/// Which layers show the floors `[at -x, at +x]`, with the layers meeting at `boundary`.
fn assert_floors(boundary: f64, owners: [usize; 2]) {
    for local_frame in [true, false] {
        let found = layers(local_frame, boundary).map(|mesh| floors(&mesh).0);
        let wanted = [0, 1].map(|layer| owners.map(|owner| if owner == layer { FLOOR_M2 } else { 0.0 }));
        let close = found.iter().flatten().zip(wanted.iter().flatten()).all(|(a, b)| (a - b).abs() < 1.0e-3);
        assert!(close, "local frame {local_frame}: {found:?}, not {wanted:?}");
    }
}

/// The recess at -x leaves the layer at -y. The one at +x ends at the boundary and
/// shows the layer behind it.
#[test]
fn a_floor_on_the_boundary_shows_the_layer_behind_it() {
    assert_floors(OFF, [0, 1]);
}

/// The recess at +x leaves 15.3 um of the first layer: just more than the tolerance in
/// the file, just less once its corners are stored.
#[test]
fn a_floor_just_short_of_the_tolerance_keeps_its_layer() {
    assert_floors(22.9e-6, [0, 0]);
}

/// Far from the boundary both floors are where the file has them.
#[test]
fn floors_away_from_the_boundary_leave_the_grid() {
    for local_frame in [true, false] {
        let [_, second] = layers(local_frame, -0.05);
        let across = floors(&second).1;
        let off = [across[0] + OFF, across[1] - OFF];
        assert!(off.iter().all(|m| m.abs() < 1.0e-6), "local frame {local_frame}: floors at {across:?}");
    }
}

#[test]
fn the_layers_close_together() {
    for (local_frame, boundary) in [(true, OFF), (false, OFF), (true, 22.9e-6), (false, 22.9e-6), (true, -0.05)] {
        let [mut wall, other] = layers(local_frame, boundary);
        assert_eq!(wall.origin, other.origin, "local frame {local_frame}, {boundary}");
        let start = wall.positions.len() as u32 / 3;
        wall.positions.extend(&other.positions);
        wall.indices.extend(other.indices.iter().map(|i| start + i));
        assert!(directed_closed_exact(&wall), "local frame {local_frame}, {boundary}: a crack between the layers");
    }
}
