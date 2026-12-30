// SPDX-License-Identifier: MPL-2.0
//! A voided host's synchronous driver refuses a step the stepped driver still
//! holds (an opening request or a part cut or clean) and leaves that step
//! acceptable: the refusal never takes the host's phase with it.
use super::VOIDED_WALL;
use crate::program::inner::ProgramError;
use crate::program::product::ProductOutput;
use crate::program::voids::VoidControl;
use crate::GeometryRouter;
use ifc_lite_core::EntityDecoder;

/// Step the wall (#20) cut by its opening (#30) to completion, interrupting
/// the `interrupt`-th void-level step (an opening, cut or clean reply) with a
/// synchronous run between its execution and acceptance. Returns the cut
/// parts' triangle count and how many void-level steps there were.
fn cut(interrupt: Option<usize>) -> (usize, usize) {
    let router = GeometryRouter::with_scale(1.);
    let mut decoder = EntityDecoder::new(VOIDED_WALL);
    let wall = decoder.decode_by_id(20).unwrap();
    let ids = [30];
    let mut control = VoidControl::merged(&wall, &ids);
    let mut steps = 0;
    for _ in 0..10_000 {
        if control.stage().unwrap().is_none() {
            break;
        }
        let reply = control.execute(&router, &mut decoder).unwrap();
        // Host walk replies carry the product's own tags; 64.. are the
        // host's opening, cut and clean replies.
        if reply.tag() >= 64 {
            if interrupt == Some(steps) {
                assert_eq!(control.run(&router, &mut decoder), Err(ProgramError::StaleRequest));
                assert!(control.take_result().is_none(), "the held step is still outstanding");
            }
            steps += 1;
        }
        control.accept(reply, &router);
    }
    let result = control.take_result().expect("the stepped host completes");
    let Ok(ProductOutput::Parts(parts)) = result else { panic!("merged parts") };
    (parts.iter().map(|part| part.triangle_count()).sum(), steps)
}

#[test]
fn a_refused_synchronous_run_leaves_the_held_void_step_acceptable() {
    let (triangles, steps) = cut(None);
    // The opening is classified and the one host part is cut and cleaned.
    assert!(steps >= 3, "{steps} void-level steps");
    assert!(triangles > 12, "the through-opening adds faces to the box: {triangles}");
    for interrupt in 0..steps {
        assert_eq!(cut(Some(interrupt)), (triangles, steps), "interrupted at void step {interrupt}");
    }
}

/// Both stepped (`execute`/`accept`) and synchronous (`run`) drivers must
/// produce identical results — across both styled and merged host queues — for
/// an ordered two-layer wall and for a wall with a disconnected sibling solid
/// (#15940).
#[test]
fn both_void_drivers_agree_on_ordered_layers_and_disconnected_sibling_15940() {
    use crate::mesh_check::{signed_volume, ClosureVerdict};

    // Axis = (0, -1, 0), RefDirection = (1, 0, 0) => x_local = +X, y_local = +Z,
    // extrusion +z_local = -Y. Layer 1 spans Y=[0.00, 0.02] (uncut); Layer 2
    // spans Y=[second_y1 - 0.25, second_y1] (pre-cut at X=[1,2], Z=[1,2]).
    let make_ifc = |second_y1: f64| -> String {
        format!(
            "\
ISO-10303-21;\n\
HEADER;\n\
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');\n\
FILE_NAME('layers.ifc','2026-12-30T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\n\
ENDSEC;\n\
DATA;\n\
#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
#2=IFCDIRECTION((0.,0.,1.));\n\
#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCDIRECTION((0.,-1.,0.));\n\
#5=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);\n\
#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#8=IFCUNITASSIGNMENT((#7));\n\
#9=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#6),#8);\n\
#10=IFCLOCALPLACEMENT($,#5);\n\
#13=IFCPOLYLINE((#14,#15,#16,#17,#14));\n\
#14=IFCCARTESIANPOINT((0.,0.));\n\
#15=IFCCARTESIANPOINT((4.,0.));\n\
#16=IFCCARTESIANPOINT((4.,3.));\n\
#17=IFCCARTESIANPOINT((0.,3.));\n\
#18=IFCPOLYLINE((#19,#21,#22,#23,#19));\n\
#19=IFCCARTESIANPOINT((1.,1.));\n\
#21=IFCCARTESIANPOINT((2.,1.));\n\
#22=IFCCARTESIANPOINT((2.,2.));\n\
#23=IFCCARTESIANPOINT((1.,2.));\n\
#24=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#13);\n\
#25=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#13,(#18));\n\
#46=IFCCARTESIANPOINT((0.,0.02,0.));\n\
#26=IFCAXIS2PLACEMENT3D(#46,#4,#3);\n\
#27=IFCEXTRUDEDAREASOLID(#24,#26,#2,0.02);\n\
#28=IFCCARTESIANPOINT((0.,{second_y1:.6},0.));\n\
#29=IFCAXIS2PLACEMENT3D(#28,#4,#3);\n\
#31=IFCEXTRUDEDAREASOLID(#25,#29,#2,0.25);\n\
#32=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#27,#31));\n\
#33=IFCPRODUCTDEFINITIONSHAPE($,$,(#32));\n\
#20=IFCWALL('3vB2YO$MX4xv5uCqZZG05x',$,'W',$,$,#10,#33,$,$);\n\
#34=IFCCARTESIANPOINT((1.,0.90,1.));\n\
#35=IFCAXIS2PLACEMENT3D(#34,#4,#3);\n\
#36=IFCPOLYLINE((#37,#38,#39,#40,#37));\n\
#37=IFCCARTESIANPOINT((0.,0.));\n\
#38=IFCCARTESIANPOINT((1.,0.));\n\
#39=IFCCARTESIANPOINT((1.,1.));\n\
#40=IFCCARTESIANPOINT((0.,1.));\n\
#41=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#36);\n\
#42=IFCEXTRUDEDAREASOLID(#41,#35,#2,1.0);\n\
#43=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#42));\n\
#44=IFCPRODUCTDEFINITIONSHAPE($,$,(#43));\n\
#30=IFCOPENINGELEMENT('1vB2YO$MX4xv5uCqZZG05y',$,'O',$,$,#10,#44,$,.OPENING.);\n\
#45=IFCRELVOIDSELEMENT('2vB2YO$MX4xv5uCqZZG05z',$,$,$,#20,#30);\n\
ENDSEC;\n\
END-ISO-10303-21;\n"
        )
    };

    let step_to_end = |ctrl: &mut VoidControl<'_>, router: &GeometryRouter, dec: &mut EntityDecoder| {
        for _ in 0..10_000 {
            if ctrl.stage().unwrap().is_none() {
                break;
            }
            let reply = ctrl.execute(router, dec).unwrap();
            ctrl.accept(reply, router);
        }
        ctrl.take_result().expect("stepped host completes").unwrap()
    };

    let run_both = |ifc: &str| {
        let router = GeometryRouter::with_scale(1.0);
        let ids = [30];

        // Styled path: sync (`run`) vs stepped (`execute`/`accept`).
        let mut dec_sync = EntityDecoder::new(ifc);
        let wall_sync = dec_sync.decode_by_id(20).unwrap();
        let mut sync_ctrl = VoidControl::styled(&wall_sync, &ids, None);
        sync_ctrl.run(&router, &mut dec_sync).unwrap();
        let Ok(ProductOutput::Styled(sync_out)) = sync_ctrl.take_result().unwrap() else {
            panic!("styled sync output")
        };

        let mut dec_step = EntityDecoder::new(ifc);
        let wall_step = dec_step.decode_by_id(20).unwrap();
        let mut step_ctrl = VoidControl::styled(&wall_step, &ids, None);
        let ProductOutput::Styled(step_out) = step_to_end(&mut step_ctrl, &router, &mut dec_step) else {
            panic!("styled step output")
        };

        assert_eq!(sync_out.parts.len(), 2);
        assert_eq!(step_out.parts.len(), 2);
        for (idx, (a, b)) in sync_out.parts.iter().zip(step_out.parts.iter()).enumerate() {
            assert_eq!(a.sub.mesh.triangle_count(), b.sub.mesh.triangle_count());
            assert_eq!(a.sub.mesh.positions, b.sub.mesh.positions);
            assert_eq!(a.sub.mesh.indices, b.sub.mesh.indices);
            assert!(ClosureVerdict::for_mesh(&a.sub.mesh).is_directed_closed(), "part {idx} must stay closed");
        }
        // Layer 0 cut: (4*3 - 1*1)*0.02 = 0.22 m³; Layer 1 pre-cut: 11*0.25 = 2.75 m³.
        let v0 = signed_volume(&sync_out.parts[0].sub.mesh).abs();
        let v1 = signed_volume(&sync_out.parts[1].sub.mesh).abs();
        assert!((v0 - 0.22).abs() < 1e-4, "layer 0 net volume {v0}");
        assert!((v1 - 2.75).abs() < 1e-4, "layer 1 net volume {v1}");

        // Merged path: sync (`run`) vs stepped (`execute`/`accept`).
        let mut dec_ms = EntityDecoder::new(ifc);
        let wall_ms = dec_ms.decode_by_id(20).unwrap();
        let mut m_sync = VoidControl::merged(&wall_ms, &ids);
        m_sync.run(&router, &mut dec_ms).unwrap();
        let Ok(ProductOutput::Parts(m_sync_parts)) = m_sync.take_result().unwrap() else {
            panic!("merged sync output")
        };

        let mut dec_mt = EntityDecoder::new(ifc);
        let wall_mt = dec_mt.decode_by_id(20).unwrap();
        let mut m_step = VoidControl::merged(&wall_mt, &ids);
        let ProductOutput::Parts(m_step_parts) = step_to_end(&mut m_step, &router, &mut dec_mt) else {
            panic!("merged step output")
        };

        assert_eq!(m_sync_parts.len(), m_step_parts.len());
        for (a, b) in m_sync_parts.iter().zip(m_step_parts.iter()) {
            assert_eq!(a.positions, b.positions);
            assert_eq!(a.indices, b.indices);
        }
    };

    // Adjacent ordered layers (Y=[0.00, 0.02] flush against Y=[0.02, 0.27]).
    run_both(&make_ifc(0.27));
    // Disconnected sibling (Y=[0.00, 0.02] separated by 0.50 m from Y=[0.52, 0.77]).
    run_both(&make_ifc(0.77));
}
