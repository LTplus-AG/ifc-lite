// SPDX-License-Identifier: MPL-2.0
//! #14697: the snapped first cut of a wall with touching openings counts only
//! when it is a whole cut. Otherwise the wall is cut as stored.
use crate::kernel::budget;
use crate::kernel::mesh_volume::mesh_volume;
use crate::program::openings::execute::Execution;
use crate::{GeometryRouter, Mesh};
use ifc_lite_core::EntityDecoder;
use std::cell::Cell;

/// What becomes of the snapped cut before it is judged.
#[derive(Clone, Copy, PartialEq)]
enum Tamper {
    Nothing,
    /// The whole wall comes back, closed and without a record.
    Uncut,
    /// The cut is whole, and a refusal is on record.
    Refused,
    /// The cut lacks a triangle.
    Open,
    /// As `Open`, after more exact work than the element may do.
    OpenAndCostly,
}

thread_local! {
    static TAMPER: Cell<Tamper> = const { Cell::new(Tamper::Nothing) };
    static ATTEMPTS: Cell<u32> = const { Cell::new(0) };
}

pub(super) fn tamper(execution: &Execution, host: &Mesh, mut cut: Mesh) -> Mesh {
    ATTEMPTS.set(ATTEMPTS.get() + 1);
    match TAMPER.get() {
        Tamper::Nothing => {}
        Tamper::Uncut => return host.clone(),
        Tamper::Refused => execution.record_incomplete_cut(),
        Tamper::OpenAndCostly => {
            for _ in 0..budget::DEFAULT_CAP {
                budget::note_escalation();
            }
            assert!(budget::tripped(), "premise: the attempt used up the budget");
            cut.indices.truncate(cut.indices.len() - 3);
        }
        Tamper::Open => cut.indices.truncate(cut.indices.len() - 3),
    }
    cut
}

/// A 2.8 x 0.3 x 3 m wall, turned 20 degrees in plan and 424 m out, with one
/// 1 x 2.31 m doorway authored as two boxes that meet at mid depth.
fn cut(tamper: Tamper) -> Mesh {
    const DATA: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((0.,0.,1.));\n\
#3=IFCDIRECTION((1.,0.,0.));\n#4=IFCDIRECTION((0.,-1.,0.));\n#5=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);\n#10=IFCCARTESIANPOINT((300000.,300000.,0.));\n\
#11=IFCDIRECTION((0.9396926207859084,0.3420201433256687,0.));\n#12=IFCAXIS2PLACEMENT3D(#10,#2,#11);\n\
#13=IFCLOCALPLACEMENT($,#12);\n#14=IFCLOCALPLACEMENT(#13,#5);\n";
    let mut data = String::from(DATA);
    let boxes = [
        (100, "IFCWALL", 13, [0.0, 2800.0, 0.0, 300.0, 0.0, 3000.0]),
        (120, "IFCOPENINGELEMENT", 14, [400.0, 1400.0, 150.0, 600.0, -15.0, 2295.0]),
        (140, "IFCOPENINGELEMENT", 14, [400.0, 1400.0, -300.0, 150.0, -15.0, 2295.0]),
    ];
    for (id, class, placement, [x0, x1, y0, y1, z0, z1]) in boxes {
        let at = |k: u32| id + k;
        data += &format!(
            "#{}=IFCCARTESIANPOINT(({:?},{:?}));\n#{}=IFCAXIS2PLACEMENT2D(#{},$);\n\
#{}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#{},{:?},{:?});\n#{}=IFCCARTESIANPOINT((0.,{y1:?},0.));\n\
#{}=IFCAXIS2PLACEMENT3D(#{},#4,#3);\n#{}=IFCEXTRUDEDAREASOLID(#{},#{},#2,{:?});\n\
#{}=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#{}));\n#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));\n\
#{id}={class}('{id:022}',$,'e',$,$,#{placement},#{},$,$);\n",
            at(1), (x0 + x1) / 2.0, (z0 + z1) / 2.0, at(2), at(1),
            at(3), at(2), x1 - x0, z1 - z0, at(4),
            at(5), at(4), at(6), at(3), at(5), y1 - y0,
            at(7), at(6), at(8), at(7), at(8),
        );
    }
    let content = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{data}ENDSEC;\nEND-ISO-10303-21;\n"
    );
    let mut decoder = EntityDecoder::new(&content);
    let wall = decoder.decode_by_id(100).expect("the wall decodes");
    let voids = [(100, vec![120, 140])].into_iter().collect();
    TAMPER.set(tamper);
    ATTEMPTS.set(0);
    let mesh = GeometryRouter::with_scale_and_local_frame(0.001, false)
        .process_element_with_voids(&wall, &mut decoder, &voids);
    TAMPER.set(Tamper::Nothing);
    assert!(ATTEMPTS.get() > 0, "premise: the wall is cut snapped first");
    mesh.expect("the wall is cut")
}

const WALL: f64 = 2.8 * 0.3 * 3.0;
const AUTHORED: f64 = WALL - 1.0 * 0.3 * 2.295;

#[test]
fn a_whole_snapped_cut_is_taken() {
    let volume = mesh_volume(&cut(Tamper::Nothing));
    assert!((volume / AUTHORED - 1.0).abs() < 5.0e-4, "{volume} m3, authored {AUTHORED}");
}

#[test]
fn a_snapped_cut_that_lost_the_opening_is_dropped() {
    let volume = mesh_volume(&cut(Tamper::Uncut));
    assert!(volume < 0.9 * WALL, "the doorway is missing: {volume} m3 of {WALL}");
}

#[test]
fn a_refused_snapped_cut_is_dropped() {
    // The tampered cut is whole, so only the way it was made tells them apart:
    // the wall as stored, cut where the snapped cut is no option.
    let (refused, stored) = (cut(Tamper::Refused), cut(Tamper::Uncut));
    assert_ne!(cut(Tamper::Nothing).positions, stored.positions, "premise: snapping moves the wall");
    assert_eq!(refused.positions, stored.positions);
}

#[test]
fn an_open_snapped_cut_costs_the_stored_cut_nothing() {
    let (open, costly) = (cut(Tamper::Open), cut(Tamper::OpenAndCostly));
    assert!(mesh_volume(&open) < 0.9 * WALL);
    assert_eq!(open.positions, costly.positions, "the stored cut ran out of budget");
    assert_eq!(open.indices, costly.indices);
}
