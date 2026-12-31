// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14734 on #14808: a cutter clipped by a half-space whose boundary cannot be
//! read, where the plane alone leaves a thin layer of the cutter. A layer that
//! is real cuts, and nothing beyond it. A skin that only f32 rounding leaves is
//! no layer: the cutter is left out and the host stays whole.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::{BoolFailureReason, GeometryRouter, Mesh};

/// Length, width and height in metres. The cutter is tall, because a layer of less
/// than a millionth of its diagonal used to count as nothing, and narrow, because
/// the kernel loses the sides of a layer 13,000 times as wide as it is thick (#15059).
const CUTTER: [f64; 3] = [0.5, 0.5, 200.0];
const HOST: [f64; 3] = [1.0, 1.0, 1.0];
/// Ten steps of the kernel's grid in a file in metres, 0.15 mm.
const LAYER: f64 = 10.0 / 65536.0;

/// The host alone, the host minus the cutter whose half-space has lost its
/// boundary, and the same with a plain half-space, which is exact. The cutter's
/// foot is inside the host and the half-space takes all but its lowest `left` m.
/// Everything is turned by `degrees` about Y.
fn hosts(left: f64, degrees: f64, unit: f64) -> [(Mesh, Vec<BoolFailureReason>); 3] {
    let (sin, cos) = f64::to_radians(degrees).sin_cos();
    let at = |height: f64| format!("{:.12},0.,{:.12}", sin * height * unit, cos * height * unit);
    let [length, width, height] = CUTTER.map(|v| v * unit);
    let [host_length, host_width, host_height] = HOST.map(|v| v * unit);
    let foot = 0.5;
    let data = format!(
        "#1=IFCCARTESIANPOINT(({}));\n#2=IFCDIRECTION((0.,0.,1.));\n\
#3=IFCDIRECTION(({sin:.15},0.,{cos:.15}));\n#4=IFCDIRECTION(({cos:.15},0.,{:.15}));\n\
#5=IFCAXIS2PLACEMENT3D(#1,#3,#4);\n#6=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{host_length:?},{host_width:?});\n\
#7=IFCEXTRUDEDAREASOLID(#6,#5,#2,{host_height:?});\n\
#11=IFCCARTESIANPOINT(({}));\n#12=IFCAXIS2PLACEMENT3D(#11,#3,#4);\n\
#13=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{length:?},{width:?});\n#14=IFCEXTRUDEDAREASOLID(#13,#12,#2,{height:?});\n\
#21=IFCCARTESIANPOINT(({}));\n#22=IFCAXIS2PLACEMENT3D(#21,#3,#4);\n#23=IFCPLANE(#22);\n\
#24=IFCPOLYGONALBOUNDEDHALFSPACE(#23,.F.,#5,#99);\n#25=IFCHALFSPACESOLID(#23,.F.);\n\
#30=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#24);\n#31=IFCBOOLEANRESULT(.DIFFERENCE.,#7,#30);\n\
#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#25);\n#41=IFCBOOLEANRESULT(.DIFFERENCE.,#7,#40);\n",
        at(0.0),
        -sin,
        at(foot),
        at(foot + left),
    );
    let mut decoder = EntityDecoder::new(&data);
    [7, 31, 41].map(|id| {
        let item = decoder.decode_by_id(id).expect("the item decodes");
        let router = GeometryRouter::new();
        let mesh = router.process_representation_item(&item, &mut decoder).expect("meshes");
        let failures = router.take_csg_failures().into_values().flatten().map(|failure| failure.reason).collect();
        (mesh, failures)
    })
}

/// What `mesh` lacks of `host`, in cubic metres.
fn removed(host: &Mesh, mesh: &Mesh, unit: f64) -> f64 {
    (mesh_volume(host) - mesh_volume(mesh)) / unit.powi(3)
}

/// In metres and millimetres; upright, upside down and tilted.
fn placements() -> impl Iterator<Item = (f64, f64)> {
    [1.0, 1000.0].into_iter().flat_map(|unit| [0.0, 180.0, 30.0, 200.0].map(|degrees| (unit, degrees)))
}

#[test]
fn a_thin_layer_of_a_cutter_cuts_itself_and_no_more() {
    for (unit, degrees) in placements() {
        let what = format!("unit {unit}, {degrees} degrees");
        let [(host, _), (cut, losses), (exact, none)] = hosts(LAYER, degrees, unit);
        assert_eq!(losses, [BoolFailureReason::PolygonalBoundedHalfSpaceFallback], "{what}: the boundary is on record");
        assert!(none.is_empty(), "{what}: a plain half-space loses nothing: {none:?}");
        let thickness = removed(&host, &cut, unit) / (CUTTER[0] * CUTTER[1]);
        // Tilted corners are rounded to the grid, in metres a tenth of the layer.
        assert!((thickness / LAYER - 1.0).abs() < 0.1, "{what}: cut {thickness} m thick, the layer has {LAYER}");
        assert_eq!(cut.positions, exact.positions, "{what}: not what the plane leaves of the cutter");
        assert_eq!(cut.indices, exact.indices, "{what}: not what the plane leaves of the cutter");
    }
}

/// The control: the plane lies on the cutter's foot or just below it.
#[test]
fn a_skin_of_rounding_of_a_cutter_does_not_cut() {
    for (unit, degrees) in placements() {
        for below in [0.0, 1.0e-6] {
            let what = format!("unit {unit}, {degrees} degrees, plane {below} m below the foot");
            let [(host, _), (cut, losses), _] = hosts(-below, degrees, unit);
            assert_eq!(losses, [BoolFailureReason::PolygonalBoundedHalfSpaceFallback], "{what}: the boundary is on record");
            assert_eq!(cut.positions, host.positions, "{what}: {} m3 are gone", removed(&host, &cut, unit));
            assert_eq!(cut.indices, host.indices, "{what}: the host is not whole");
        }
    }
}
