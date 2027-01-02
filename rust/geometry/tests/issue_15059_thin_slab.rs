// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15059: cutting a square hole through a thin slab must leave all four
//! outer sides. Top area alone stays correct even when every side disappears.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use ifc_lite_testkit::mesh::{bbox, open_edges, signed_volume, Key};

fn slab(width: f64, length: f64, depth: f64, mm: bool) -> Mesh {
    let unit = if mm { 1000. } else { 1. };
    let prefix = if mm { ".MILLI." } else { "$" };
    let w = width * unit;
    let l = length * unit;
    let (cx, cy) = (w / 2., l / 2.);
    let h = depth * unit;
    let data = format!("ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#3,$,$);
#5=IFCLOCALPLACEMENT($,#4);
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#7=IFCPROJECT('3thinProject0000000001',$,$,$,$,$,$,(#6),#2);
#8=IFCDIRECTION((0.,0.,1.));
#12=IFCCARTESIANPOINT(({cx:?},{cy:?}));
#13=IFCAXIS2PLACEMENT2D(#12,$);
#14=IFCRECTANGLEPROFILEDEF(.AREA.,$,#13,{w:?},{l:?});
#16=IFCEXTRUDEDAREASOLID(#14,#4,#8,{h:?});
#20=IFCCARTESIANPOINT(({x:?},{y:?}));
#22=IFCAXIS2PLACEMENT2D(#20,$);
#23=IFCRECTANGLEPROFILEDEF(.AREA.,$,#22,{unit:?},{unit:?});
#24=IFCCARTESIANPOINT((0.,0.,-{h:?}));
#25=IFCAXIS2PLACEMENT3D(#24,$,$);
#26=IFCEXTRUDEDAREASOLID(#23,#25,#8,{cutter:?});
#27=IFCBOOLEANRESULT(.DIFFERENCE.,#16,#26);
#30=IFCSHAPEREPRESENTATION(#6,'Body','CSG',(#27));
#31=IFCPRODUCTDEFINITIONSHAPE($,$,(#30));
#32=IFCSLAB('3thinSlab0000000000001',$,$,$,$,#5,#31,$,.ROOF.);
ENDSEC;
END-ISO-10303-21;", x = 6.5 * unit, y = 8.5 * unit, cutter = 3. * h);
    let mut decoder = EntityDecoder::with_index(&data, build_entity_index(&data));
    let router = GeometryRouter::with_units(&data, &mut decoder);
    let entity = decoder.decode_by_id(32).unwrap();
    router.process_element(&entity, &mut decoder).unwrap()
}

#[test]
fn a_square_hole_keeps_the_outer_sides_of_a_thin_slab() {
    let mut failed = Vec::new();
    let mut rows = 0;
    for (width, length, depth) in [
        (40., 40., 0.2),
        (40., 40., 0.003),
        (20., 20., 0.001),
        (10., 10., 0.0002),
        // Only the longer two sides fall below the needle threshold.
        (40., 10., 0.003),
        (10., 40., 0.003),
    ] {
        for mm in [false, true] {
            let unit = if mm { "mm" } else { "m" };
            let case = format!("{width}x{length}x{depth}m_input_{unit}");
            rows += 1;
            // Keep reporting the other fixtures if this one cannot yield measurements.
            let mesh = std::panic::catch_unwind(|| slab(width, length, depth, mm));
            let Some(mesh) = mesh.ok().filter(|m| {
                !m.indices.is_empty()
                    && m.indices.len().is_multiple_of(3)
                    && m.positions.len().is_multiple_of(3)
                    && m.indices.iter().all(|&i| (i as usize) < m.positions.len() / 3)
                    && m.positions.iter().all(|x| x.is_finite())
                    && m.origin.iter().all(|x| x.is_finite())
            }) else {
                println!("SLAB15059 case={case} paired=undefined outer_m2=[NaN,NaN,NaN,NaN] hole_m2=[NaN,NaN,NaN,NaN] defined=false pass=false");
                failed.push(case);
                continue;
            };
            let open = open_edges(&mesh.positions, &mesh.indices, Key::Bits);
            // Allow the kernel's snap of the two Z planes. With the measured
            // height, the volume must still account for exactly one square metre.
            let (lo, hi) = bbox(&mesh.positions);
            let height = f64::from(hi[2] - lo[2]);
            let (paired, sides) = slab_sides(&mesh, width, length, height);
            let areas = sides.map(|(area, _)| area);
            let spans_ok = sides.map(|(_, ok)| ok);
            let volume = signed_volume(&mesh.positions, &mesh.indices);
            let area = volume / height;
            let expected = width * length - 1.;
            let defined = height.is_finite() && height > 0. && volume.is_finite()
                && area.is_finite() && areas.iter().all(|a| a.is_finite());
            let pass = defined && paired && spans_ok.iter().all(|&ok| ok)
                && open == 0 && (height - depth).abs() <= 1e-5
                && (area - expected).abs() <= 0.01;
            println!(
                "SLAB15059 case={case} paired={paired} outer_m2={:?} hole_m2={:?} spans_ok={spans_ok:?} \
                 triangles={} open={open} height_m={height:?} volume_m3={volume:?} \
                 footprint_m2={area:?} expected_m2={expected:?} defined={defined} pass={pass}",
                &areas[..4], &areas[4..], mesh.triangle_count()
            );
            if !pass {
                failed.push(case);
            }
        }
    }
    assert!(rows == 12 && failed.is_empty(), "rows={rows}, failed={failed:?}");
}

// #15059: a closed mesh with the hole in the wrong place has the same volume.
// Project each wall onto its own plane. Splitting a wall must not change its area.
fn slab_sides(mesh: &Mesh, w: f64, l: f64, h: f64) -> (bool, [(f64, bool); 8]) {
    use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
    let ledger = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::Reject);

    let vertices = mesh.positions.as_chunks::<3>().0;
    // Signed wall spans: outer normals face away from the slab, inner ones into the hole.
    let sides = [
        (0usize, 0., -l),
        (0, w, l),
        (1, 0., -w),
        (1, l, w),
        (0, 6., 1.),
        (0, 7., -1.),
        (1, 8., 1.),
        (1, 9., -1.),
    ].map(|(axis, plane, span)| {
        let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
        let mut area = 0.;
        for &tri in mesh.indices.as_chunks::<3>().0 {
            let points = tri.map(|i| vertices[i as usize].map(f64::from));
            if points.iter().all(|p| (p[axis] + mesh.origin[axis] - plane).abs() < 5e-5) {
                let [a, b, c] = points;
                area += ((b[u] - a[u]) * (c[v] - a[v]) - (b[v] - a[v]) * (c[u] - a[u])) / 2.;
            }
        }
        (area, (area / h - span).abs() < 1e-4)
    });
    (ledger.strictly_paired(), sides)
}
