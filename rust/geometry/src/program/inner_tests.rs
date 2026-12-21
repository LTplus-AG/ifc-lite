// SPDX-License-Identifier: MPL-2.0
//! The common item program: selected callbacks, linear tickets and owners.
use super::*;
use crate::processors::{BlockProcessor, TriangulatedFaceSetProcessor};
use crate::program::OwnedConstructor;
use crate::{GeometryProcessor, TessellationQuality};
use ifc_lite_core::{IfcSchema, IfcType};
use std::{cell::RefCell, rc::Rc};

const BLOCK: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#10=IFCBLOCK(#2,1.,2.,3.);";
const SURVEY_FACES: &str = "#1=IFCCARTESIANPOINTLIST3D(((5000000.,0.,0.),(5000001.,0.,0.),(5000000.,1.,0.)),$);\
    #2=IFCTRIANGULATEDFACESET(#1,$,.F.,((1,2,3)),$);";

fn drain(program: &mut GeometryProgram, router: &GeometryRouter, decoder: &mut EntityDecoder) {
    while let Some(request) = program.request().unwrap() {
        let reply = program.execute(request, router, decoder).unwrap();
        program.accept(reply, router).ok().unwrap();
    }
}

/// Run until the next request at `stage`, leaving it outstanding.
fn advance_to(program: &mut GeometryProgram, stage: ProgramStage, router: &GeometryRouter,
    decoder: &mut EntityDecoder) -> ProgramRequest {
    loop {
        let request = program.request().unwrap().expect("stage before completion");
        if request.stage() == stage {
            return request;
        }
        let reply = program.execute(request, router, decoder).unwrap();
        program.accept(reply, router).ok().unwrap();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Call { Lower(bool), RtcHook, Process }

/// A registered face set that records each callback the router selects.
struct Recording { calls: Rc<RefCell<Vec<Call>>>, lowers_rtc: bool, panics: bool }
impl GeometryProcessor for Recording {
    fn process(&self, item: &DecodedEntity, decoder: &mut EntityDecoder, schema: &IfcSchema,
        quality: TessellationQuality) -> Result<Mesh> {
        self.calls.borrow_mut().push(Call::Process);
        if self.panics {
            panic!("selected extension interrupted");
        }
        TriangulatedFaceSetProcessor::new().process(item, decoder, schema, quality)
    }
    fn process_in_rtc_frame(&self, _: &DecodedEntity, _: &mut EntityDecoder, _: &IfcSchema,
        _: TessellationQuality, _: (f64, f64, f64)) -> Option<Result<Mesh>> {
        self.calls.borrow_mut().push(Call::RtcHook);
        None
    }
    fn lower_owned(&self, item: &DecodedEntity, decoder: &mut EntityDecoder, quality: TessellationQuality,
        rtc: Option<(f64, f64, f64)>) -> Option<Result<OwnedConstructor>> {
        self.calls.borrow_mut().push(Call::Lower(rtc.is_some()));
        if !(self.lowers_rtc && rtc.is_some()) {
            return None;
        }
        TriangulatedFaceSetProcessor::new().lower_owned(item, decoder, quality, rtc)
    }
    fn supported_types(&self) -> Vec<IfcType> { vec![IfcType::IfcTriangulatedFaceSet] }
}

fn recording_router(rtc: bool, lowers_rtc: bool, panics: bool) -> (GeometryRouter, Rc<RefCell<Vec<Call>>>) {
    let calls = Rc::new(RefCell::new(Vec::new()));
    let mut router = GeometryRouter::with_scale_and_local_frame(1., false);
    if rtc {
        router.set_rtc_offset((5_000_000., 0., 0.));
    }
    router.register(Box::new(Recording { calls: Rc::clone(&calls), lowers_rtc, panics }));
    (router, calls)
}

#[test]
fn gateway_reaches_the_selected_custom_callbacks_in_historical_order() {
    let mut decoder = EntityDecoder::new(SURVEY_FACES);
    let item = decoder.decode_by_id(2).unwrap();
    let cases = [
        (true, false, vec![Call::Lower(true), Call::RtcHook, Call::Lower(false), Call::Process]),
        (true, true, vec![Call::Lower(true)]),
        (false, false, vec![Call::Lower(false), Call::Process]),
    ];
    for (rtc, lowers_rtc, expected) in cases {
        let (router, calls) = recording_router(rtc, lowers_rtc, false);
        let mesh = router.process_representation_item(&item, &mut decoder).unwrap();
        assert_eq!(*calls.borrow(), expected, "rtc={rtc} lowers_rtc={lowers_rtc}");
        assert_eq!(mesh.indices, [0, 1, 2]);
        // An admitted RTC recipe evaluates rebased and publishes object-frame bounds.
        assert_eq!(mesh.rtc_applied, lowers_rtc);
        assert_eq!(mesh.local_bounds.is_some(), lowers_rtc);
        if lowers_rtc {
            assert_eq!(mesh.positions[..3], [0., 0., 0.]);
        }
    }
}

#[test]
fn builtin_item_program_matches_the_processor_callback_bytes() {
    let mut decoder = EntityDecoder::new(BLOCK);
    let item = decoder.decode_by_id(10).unwrap();
    let mut router = GeometryRouter::with_scale(0.001);
    router.disable_content_dedup();
    let mesh = GeometryProgram::item(&item, (0., 0., 0.)).drain(&router, &mut decoder).unwrap();
    let mut expected = BlockProcessor::new()
        .process(&item, &mut decoder, router.schema(), TessellationQuality::Medium).unwrap();
    expected.validate_indices();
    crate::router::processing::scale_positions(&mut expected, 0.001);
    assert_eq!(mesh.positions, expected.positions);
    assert_eq!(mesh.normals, expected.normals);
    assert_eq!(mesh.indices, expected.indices);
}

#[test]
fn copied_ticket_is_linear_and_a_foreign_reply_survives_rejection() {
    let router = GeometryRouter::new();
    let mut decoder = EntityDecoder::new(BLOCK);
    let item = decoder.decode_by_id(10).unwrap();
    let mut first = GeometryProgram::item(&item, (0., 0., 0.));
    let mut second = GeometryProgram::item(&item, (0., 0., 0.));
    let request = first.request().unwrap().unwrap();
    assert_eq!(first.request().err(), Some(ProgramError::Outstanding));
    let reply = first.execute(request, &router, &mut decoder).unwrap();
    assert_eq!(first.execute(request, &router, &mut decoder).err(), Some(ProgramError::AlreadyExecuted));
    let rejected = *second.accept(reply, &router).err().unwrap();
    assert_eq!(rejected.error, ProgramError::StaleRequest);
    let foreign = *first.accept(rejected.reply, &GeometryRouter::new()).err().unwrap();
    assert_eq!(foreign.error, ProgramError::WrongOwner);
    first.accept(foreign.reply, &router).ok().unwrap();
    drain(&mut first, &router, &mut decoder);
    let mesh = first.finish().unwrap();
    let (min, max) = mesh.bounds();
    assert_eq!([max.x - min.x, max.y - min.y, max.z - min.z], [1., 2., 3.]);
    drain(&mut second, &router, &mut decoder);
    assert_eq!(second.finish().unwrap().indices, mesh.indices);
}

#[test]
fn panicking_selected_extension_consumes_its_ticket_before_unwind() {
    let (router, calls) = recording_router(false, false, true);
    let mut decoder = EntityDecoder::new(SURVEY_FACES);
    let item = decoder.decode_by_id(2).unwrap();
    let mut program = GeometryProgram::item(&item, (0., 0., 0.));
    let request = advance_to(&mut program, ProgramStage::Extension, &router, &mut decoder);
    assert_eq!(*calls.borrow(), [Call::Lower(false)]);
    let unwind = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        program.execute(request, &router, &mut decoder)
    }));
    let payload = unwind.err().expect("the original extension panic must propagate");
    assert_eq!(payload.downcast_ref::<&str>(), Some(&"selected extension interrupted"));
    assert_eq!(program.execute(request, &router, &mut decoder).err(), Some(ProgramError::AlreadyExecuted));
    assert_eq!(program.request().err(), Some(ProgramError::Outstanding));
    assert_eq!(*calls.borrow(), [Call::Lower(false), Call::Process], "no replay after unwind");
    assert!(program.finish().is_err(), "an interrupted program never publishes geometry");
}

#[test]
fn foreign_owners_are_refused_before_the_recipe_is_taken() {
    let (router, calls) = recording_router(false, false, false);
    let mut decoder = EntityDecoder::new(SURVEY_FACES);
    let mut foreign_decoder = EntityDecoder::new(SURVEY_FACES);
    let item = decoder.decode_by_id(2).unwrap();
    let mut program = GeometryProgram::item(&item, (0., 0., 0.));
    let request = advance_to(&mut program, ProgramStage::Extension, &router, &mut decoder);
    assert_eq!(program.execute(request, &router, &mut foreign_decoder).err(), Some(ProgramError::WrongOwner),
        "equal source bytes do not authorize a different live decoder");
    let (other_router, other_calls) = recording_router(false, false, false);
    assert_eq!(program.execute(request, &other_router, &mut decoder).err(), Some(ProgramError::WrongOwner));
    assert_eq!(*calls.borrow(), [Call::Lower(false)]);
    assert!(other_calls.borrow().is_empty());
    let reply = program.execute(request, &router, &mut decoder).unwrap();
    program.accept(reply, &router).ok().unwrap();
    assert_eq!(program.finish().unwrap().indices, [0, 1, 2]);
    assert_eq!(*calls.borrow(), [Call::Lower(false), Call::Process]);

    // A numerical recipe survives a refused owner, and reconfiguring the
    // router invalidates its pending work.
    let mut decoder = EntityDecoder::new(BLOCK);
    let item = decoder.decode_by_id(10).unwrap();
    let mut router = GeometryRouter::new();
    let mut program = GeometryProgram::item(&item, (0., 0., 0.));
    let request = advance_to(&mut program, ProgramStage::Numerical, &router, &mut decoder);
    assert_eq!(program.execute(request, &router, &mut foreign_decoder).err(), Some(ProgramError::WrongOwner));
    let reply = program.execute(request, &router, &mut decoder).unwrap();
    router.set_tessellation_quality(TessellationQuality::High);
    let rejected = *program.accept(reply, &router).err().unwrap();
    assert_eq!(rejected.error, ProgramError::WrongOwner);
}

#[test]
fn program_and_reply_have_a_bounded_inline_footprint() {
    // These values cross nested protocol calls per item; keep the 4 KiB
    // ceiling that kept every inactive controller layout off worker stacks.
    for (name, bytes) in [
        ("program", std::mem::size_of::<GeometryProgram>()),
        ("reply", std::mem::size_of::<ProgramReply>()),
    ] {
        assert!(bytes <= 4096, "{name} occupies {bytes} inline bytes");
    }
}

/// #7955: direct router clients have no outer product owner to reject a
/// decoder replaced by an extension. Exercise the public cache-bearing entry.
struct MaintainingBlock { replace: bool, calls: Rc<std::cell::Cell<usize>> }
impl GeometryProcessor for MaintainingBlock {
    fn supported_types(&self) -> Vec<IfcType> { vec![IfcType::IfcBlock] }
    fn process(&self, item: &DecodedEntity, decoder: &mut EntityDecoder, schema: &IfcSchema,
        quality: TessellationQuality) -> Result<Mesh> {
        self.calls.set(self.calls.get() + 1);
        decoder.clear_entity_cache();
        decoder.seed_unit_scales(1., 1.);
        if self.replace {
            // Equal source bytes still belong to a distinct source owner.
            *decoder = EntityDecoder::new(BLOCK);
        }
        BlockProcessor::new().process(item, decoder, schema, quality)
    }
}

#[test]
fn direct_router_refuses_decoder_replacement_but_accepts_same_instance_maintenance() {
    for replace in [false, true] {
        let calls = Rc::new(std::cell::Cell::new(0));
        let mut router = GeometryRouter::with_scale(1.);
        router.register(Box::new(MaintainingBlock { replace, calls: Rc::clone(&calls) }));
        let mut decoder = EntityDecoder::new(BLOCK);
        let item = decoder.decode_by_id(10).unwrap();
        let before = decoder.execution_identity();
        let result = router.process_representation_item(&item, &mut decoder);
        assert_eq!(calls.get(), 1, "the registered processor actually executed");
        assert_ne!(before, decoder.execution_identity(), "maintenance changed the generation");
        if replace {
            let error = result.expect_err("a replaced source owner cannot publish geometry");
            assert!(error.to_string().contains("WrongOwner"), "{error}");
            assert!(!before.same_instance(&decoder.execution_identity()));
        } else {
            let mesh = result.expect("same-instance maintenance remains supported");
            assert!(before.same_instance(&decoder.execution_identity()));
            assert!(!mesh.indices.is_empty());
            let (min, max) = mesh.bounds();
            assert_eq!([max.x - min.x, max.y - min.y, max.z - min.z], [1., 2., 3.]);
        }
    }
}

/// #8091: public product and styled drains run controls in place rather than
/// issuing GeometryProgram tickets. Both must enforce the same owner boundary.
#[test]
fn direct_product_drains_refuse_replaced_decoder_but_allow_maintenance() {
    let source = format!("{BLOCK}#20=IFCWALL('w',$,'Wall',$,$,$,#21,$,$);\
        #21=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));\
        #22=IFCSHAPEREPRESENTATION($,'Body','CSG',(#10));");
    for styled in [false, true] {
        for replace in [false, true] {
            let calls = Rc::new(std::cell::Cell::new(0));
            let mut router = GeometryRouter::with_scale(1.);
            router.register(Box::new(MaintainingBlock { replace, calls: Rc::clone(&calls) }));
            let mut decoder = EntityDecoder::new(&source);
            let product = decoder.decode_by_id(20).unwrap();
            let before = decoder.execution_identity();
            let result = if styled {
                router.process_element_with_submeshes_textured(&product, &mut decoder, &Default::default())
                    .map(|meshes| !meshes.is_empty())
            } else {
                router.process_element_parts(&product, &mut decoder).map(|parts| !parts.is_empty())
            };
            assert_eq!(calls.get(), 1, "the direct control executes its registered processor");
            if replace {
                let error = result.expect_err("direct controls cannot publish after decoder replacement");
                assert!(error.to_string().contains("WrongOwner"), "{error}");
                assert!(!before.same_instance(&decoder.execution_identity()));
            } else {
                assert!(result.expect("same-instance maintenance remains valid"));
                assert_ne!(before, decoder.execution_identity());
                assert!(before.same_instance(&decoder.execution_identity()));
            }
        }
    }
}

/// An extruded two-layer wall (#20) with one `IfcBlock` (#10) opening (#30)
/// through its thickness; materials #50/#51 are its buildup.
const VOIDED_WALL: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
    #3=IFCLOCALPLACEMENT($,#2);#4=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.3);#5=IFCDIRECTION((0.,0.,1.));\
    #6=IFCEXTRUDEDAREASOLID(#4,#2,#5,3.);#7=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#6));\
    #8=IFCPRODUCTDEFINITIONSHAPE($,$,(#7));#20=IFCWALL('w',$,'Wall',$,$,#3,#8,$,$);\
    #31=IFCCARTESIANPOINT((0.5,-1.,1.));#32=IFCAXIS2PLACEMENT3D(#31,$,$);#10=IFCBLOCK(#32,1.,2.,1.);\
    #33=IFCSHAPEREPRESENTATION($,'Body','CSG',(#10));#34=IFCPRODUCTDEFINITIONSHAPE($,$,(#33));\
    #30=IFCOPENINGELEMENT('o',$,$,$,$,#3,#34,$,.OPENING.);";

/// Replaces the decoder with a distinct owner over the same bytes, then meshes.
struct ReplacingBlock { replace: bool, calls: Rc<std::cell::Cell<usize>> }
impl GeometryProcessor for ReplacingBlock {
    fn supported_types(&self) -> Vec<IfcType> { vec![IfcType::IfcBlock] }
    fn process(&self, item: &DecodedEntity, decoder: &mut EntityDecoder, schema: &IfcSchema,
        quality: TessellationQuality) -> Result<Mesh> {
        self.calls.set(self.calls.get() + 1);
        if self.replace {
            *decoder = EntityDecoder::new(VOIDED_WALL);
        }
        BlockProcessor::new().process(item, decoder, schema, quality)
    }
}

/// Direct void and layer drains publish opening classification, host-cut and
/// layer diagnostics as they go. A decoder replaced by the opening's item
/// callback must refuse before any of them, as the stepped `execute` refuses
/// before `accept`, not after the whole walk has published.
#[test]
fn direct_void_and_layer_drains_publish_nothing_after_decoder_replacement() {
    use crate::material_layer_index::{LayerAxis, LayerBuildup, LayerInfo};
    let buildup = LayerBuildup::Sliceable {
        layers: vec![LayerInfo { material_id: 50, thickness: 0.15 }, LayerInfo { material_id: 51, thickness: 0.15 }],
        axis: LayerAxis::Axis2,
        direction_sense: 1.,
        offset_from_reference_line: -0.15,
    };
    let voids: rustc_hash::FxHashMap<u32, Vec<u32>> = [(20, vec![30])].into_iter().collect();
    for gateway in ["voids", "styled-voids", "layers"] {
        for replace in [false, true] {
            let calls = Rc::new(std::cell::Cell::new(0));
            let mut router = GeometryRouter::with_scale(1.);
            router.register(Box::new(ReplacingBlock { replace, calls: Rc::clone(&calls) }));
            let mut decoder = EntityDecoder::new(VOIDED_WALL);
            let wall = decoder.decode_by_id(20).unwrap();
            let before = decoder.execution_identity();
            let result = match gateway {
                "voids" => router.process_element_with_voids(&wall, &mut decoder, &voids).map(|_| ()),
                "styled-voids" => router.process_element_with_submeshes_and_voids(&wall, &mut decoder, &voids).map(|_| ()),
                _ => router.process_element_with_material_layers(&wall, &mut decoder, &buildup, &voids).map(|_| ()),
            };
            assert!(calls.get() >= 1, "{gateway}: the opening's registered processor executed");
            let (diagnostics, layers) = (router.take_host_opening_diagnostics(), router.take_layer_slice_diag());
            let classified = router.take_classification_stats();
            let classified = classified.rectangular + classified.diagonal + classified.non_rectangular;
            if replace {
                let error = result.expect_err("a replaced source owner cannot publish geometry");
                assert!(error.to_string().contains("WrongOwner"), "{gateway}: {error}");
                assert!(!before.same_instance(&decoder.execution_identity()));
                assert!(diagnostics.is_empty(), "{gateway}: opening diagnostics leaked: {:?}", diagnostics.keys());
                assert_eq!(classified, 0, "{gateway}: opening classification leaked");
                assert!(layers.is_empty(), "{gateway}: layer diagnostics leaked: {layers:?}");
                assert!(!router.host_consumed_by_void(20));
            } else {
                result.unwrap_or_else(|error| panic!("{gateway}: {error}"));
                assert!(before.same_instance(&decoder.execution_identity()));
                // The observables are live: the same walk without the
                // replacement publishes each of them.
                assert_eq!(diagnostics[&20].openings.len(), 1, "{gateway}");
                assert_eq!(classified, 1, "{gateway}");
                if gateway == "layers" {
                    assert_eq!(layers, [(20, "ok:sliced")]);
                }
            }
        }
    }
}

#[path = "voids_tests.rs"]
mod voids_tests;

#[path = "mapping_budget_tests.rs"]
mod mapping_budget_tests;
