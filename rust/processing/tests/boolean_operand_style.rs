// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Sibling of #10698: an `IfcStyledItem` on the `FirstOperand` of an
//! `IfcBooleanResult` / `IfcBooleanClippingResult` colours the result. Revit's
//! exporter styles the extrusion before clipping it, so every clipped Revit
//! wall carries its style there, often two or more clippings deep. Before the
//! fix only an `IfcMappedItem` was chased, so the element drew in its material
//! colour, or the type default without one.
//!
//! Precedence, matching IfcOpenShell 0.9 on this fixture: the result's own
//! style, else the nearest styled item down the `FirstOperand` chain, else
//! the material. The `SecondOperand` is never followed: for a DIFFERENCE it
//! is removed material, and IfcOpenShell ignores its style for UNION too.
//!
//! - #100: red operand, teal material: red.
//! - #200: red operand, no material: red (the element colour path).
//! - #300: red extrusion under two nested clippings, teal material: red.
//! - #400: grey-styled result over a red operand: grey (control).
//! - #500: unstyled outer clip, grey middle clip, red extrusion: grey.
//! - #600 / #700: red SecondOperand of a DIFFERENCE / UNION: teal.
//! - #800: glossy dark operand: dark, with that style's finish.
//! - #900: `IfcWindow`, transparent "Pane" operand, opaque material: renders
//!   transparent, so `IgnoreOpaque` keeps it.
//! - #1000: `IfcWindow`, opaque red operand, transparent material: renders
//!   opaque, so `IgnoreOpaque` suppresses it.

//!
//! Every colour is a multiple of 0.2, exact in the browser's RGBA8 wire, so
//! the wasm batch parity gate (`batch_parity_tests.rs`) compares this fixture
//! bit for bit against the native pass.

use ifc_lite_processing::style::SpecularMaterial;
use ifc_lite_processing::{
    process, process_geometry, Batching, MeshData, OpeningFilterMode, ProcessingRequest, ProcessingSink,
};

const IFC: &str = include_str!("fixtures/boolean_operand_style.ifc");

const RED: [f32; 4] = [0.8, 0.2, 0.2, 1.0];
const GREY: [f32; 4] = [0.4, 0.4, 0.6, 1.0];
const TEAL: [f32; 4] = [0.0, 0.4, 0.4, 1.0];
const DARK: [f32; 4] = [0.2, 0.2, 0.2, 1.0];
const PANE: [f32; 4] = [0.2, 0.4, 0.8, 0.8];

fn approx_eq(a: [f32; 4], b: [f32; 4]) -> bool {
    a.iter().zip(b.iter()).all(|(x, y)| (x - y).abs() < 1e-3)
}

fn colours(meshes: &[MeshData], express_id: u32) -> Vec<[f32; 4]> {
    let colours: Vec<_> = meshes.iter().filter(|m| m.express_id == express_id).map(|m| m.color).collect();
    assert!(!colours.is_empty(), "#{express_id} produced no mesh");
    colours
}

fn assert_colour(express_id: u32, expected: [f32; 4], what: &str) {
    let got = colours(&process_geometry(IFC).meshes, express_id);
    assert!(got.iter().all(|c| approx_eq(*c, expected)), "#{express_id} {what}: expected {expected:?}, got {got:?}");
}

#[test]
fn a_styled_first_operand_outranks_the_material() {
    assert_colour(100, RED, "takes its first operand's style over the teal material");
}

#[test]
fn a_styled_first_operand_colours_an_element_without_material() {
    assert_colour(200, RED, "takes its first operand's style over the type default");
}

#[test]
fn the_first_operand_chain_is_followed_through_nested_clippings() {
    assert_colour(300, RED, "takes the extrusion's style two clippings down");
}

#[test]
fn the_result_own_style_outranks_its_operand() {
    assert_colour(400, GREY, "keeps the result's own style");
}

#[test]
fn the_nearest_styled_operand_wins() {
    assert_colour(500, GREY, "takes the middle clipping's style, not the extrusion's");
}

#[test]
fn a_styled_second_operand_never_colours_the_result() {
    assert_colour(600, TEAL, "DIFFERENCE: the removed operand's style is ignored");
    assert_colour(700, TEAL, "UNION: only the first operand chain is followed");
}

/// Each mesh of the native pass with `Features::finishes`, paired with the
/// finish `on_finishes` announced for it.
#[derive(Default)]
struct Recorder {
    pending: Vec<Option<SpecularMaterial>>,
    meshes: Vec<(MeshData, Option<SpecularMaterial>)>,
}

impl ProcessingSink for Recorder {
    fn on_finishes(&mut self, finishes: &[Option<SpecularMaterial>]) {
        self.pending = finishes.to_vec();
    }

    fn on_batch(&mut self, meshes: &[MeshData], _processed: usize, _total: usize) {
        assert_eq!(self.pending.len(), meshes.len(), "one finish per mesh");
        self.meshes.extend(meshes.iter().cloned().zip(std::mem::take(&mut self.pending)));
    }
}

#[test]
fn the_finish_comes_from_the_operand_style_the_colour_came_from() {
    let request = ProcessingRequest::full_pass();
    let features = request.features.finishes(true);
    let mut recorder = Recorder::default();
    process(IFC.as_bytes(), &request.features(features), &mut recorder);
    let meshes: Vec<_> = recorder.meshes.into_iter().filter(|(mesh, _)| mesh.express_id == 800).collect();
    assert_eq!(meshes.len(), 1, "#800 is one mesh");
    let (mesh, finish) = &meshes[0];
    assert!(approx_eq(mesh.color, DARK), "#800 takes the glossy operand's colour, got {:?}", mesh.color);
    let roughness = finish.and_then(|f| f.roughness).map(|r| (r * 1000.0).round() / 1000.0);
    assert_eq!(roughness, Some(0.25), "#800 takes the glossy operand's finish");
}

fn meshes(mode: OpeningFilterMode) -> Vec<MeshData> {
    process(IFC.as_bytes(), &ProcessingRequest::full_pass().opening_filter(mode), &mut ()).meshes
}

#[test]
fn ignore_opaque_judges_the_operand_style_the_window_renders_with() {
    let unfiltered = meshes(OpeningFilterMode::Default);
    let pane = colours(&unfiltered, 900);
    assert!(pane.iter().all(|c| approx_eq(*c, PANE)), "#900 renders its transparent operand style, got {pane:?}");
    let red = colours(&unfiltered, 1000);
    assert!(red.iter().all(|c| approx_eq(*c, RED)), "#1000 renders its opaque operand style, got {red:?}");

    let filtered = meshes(OpeningFilterMode::IgnoreOpaque);
    assert!(filtered.iter().any(|m| m.express_id == 900), "#900 renders transparent, so IgnoreOpaque keeps it");
    assert!(!filtered.iter().any(|m| m.express_id == 1000), "#1000 renders opaque, so IgnoreOpaque suppresses it");
}

fn sibling_extrusion(window: bool) -> String {
    let ifc = IFC
        .replace("'Clipping',(#203)", "'Clipping',(#203,#208)")
        .replace("#207=IFCSTYLEDITEM(#204,(#20),$);", "#207=IFCSTYLEDITEM(#204,(#20),$);\n\
            #208=IFCEXTRUDEDAREASOLID(#9,#209,#7,1.);\n\
            #209=IFCAXIS2PLACEMENT3D(#210,$,$);\n\
            #210=IFCCARTESIANPOINT((3.5,0.,0.));");
    if window {
        ifc.replace("#200=IFCBUILDINGELEMENTPROXY('2BoolOperandNoMat0001',$,'B styled operand, no material',$,$,#8,#201,$,$);",
            "#200=IFCWINDOW('2BoolOperandNoMat0001',$,'Window with a pane',$,$,#8,#201,$,$,$,$,$,$);")
    } else {
        ifc
    }
}

fn item_colours(ifc: &str, mode: OpeningFilterMode) -> Vec<(Option<u32>, [f32; 4])> {
    process(ifc.as_bytes(), &ProcessingRequest::full_pass().opening_filter(mode), &mut ())
        .meshes.into_iter().filter(|mesh| mesh.express_id == 200)
        .map(|mesh| (mesh.geometry_item_id, mesh.color)).collect()
}

#[test]
fn operand_style_is_local_to_its_boolean_submesh() {
    let ifc = sibling_extrusion(false);
    let meshes = item_colours(&ifc, OpeningFilterMode::Default);
    let default = ifc_lite_processing::style::default_color_for_type(
        ifc_lite_core::IfcType::IfcBuildingElementProxy).to_array();
    assert_eq!(meshes, [(Some(203), RED), (Some(208), default)]);
}

#[test]
fn invalid_styled_operands_leave_the_valid_sibling_unstyled() {
    let ifc = sibling_extrusion(false);
    let default = ifc_lite_processing::style::default_color_for_type(
        ifc_lite_core::IfcType::IfcBuildingElementProxy).to_array();
    for wrong_type in [false, true] {
        let replacement = if wrong_type { "#204=IFCMATERIAL('Invalid operand',$,$);" } else { "" };
        let ifc = ifc.replace("#204=IFCEXTRUDEDAREASOLID(#9,#205,#7,1.);", replacement);
        assert_eq!(item_colours(&ifc, OpeningFilterMode::Default), [(Some(208), default)], "wrong type: {wrong_type}");
    }
}

#[test]
fn a_window_keeps_its_unstyled_pane_next_to_an_opaque_boolean() {
    let ifc = sibling_extrusion(true);
    let expected = [(Some(203), RED), (Some(208), [0.6, 0.8, 1.0, 0.4])];
    assert_eq!(item_colours(&ifc, OpeningFilterMode::Default), expected);
    assert_eq!(item_colours(&ifc, OpeningFilterMode::IgnoreOpaque), expected);
}

#[test]
fn a_direct_top_level_style_still_supplies_the_element_fallback() {
    let ifc = sibling_extrusion(false).replace("IFCSTYLEDITEM(#204,", "IFCSTYLEDITEM(#203,");
    assert_eq!(item_colours(&ifc, OpeningFilterMode::Default), [(Some(203), RED), (Some(208), RED)]);
}

#[test]
fn a_mapped_window_uses_the_boolean_leaf_style_over_the_occurrence_style() {
    let ifc = IFC.replace(
        "#202=IFCSHAPEREPRESENTATION(#2,'Body','Clipping',(#203));",
        "#202=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#211));\n\
         #211=IFCMAPPEDITEM(#212,#214);\n\
         #212=IFCREPRESENTATIONMAP(#5,#213);\n\
         #213=IFCSHAPEREPRESENTATION(#2,'Body','Clipping',(#203));\n\
         #214=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,1.,$);\n\
         #215=IFCSTYLEDITEM(#211,(#26),$);",
    ).replace("IFCBUILDINGELEMENTPROXY('2BoolOperandNoMat0001',$,'B styled operand, no material',$,$,#8,#201,$,$)",
        "IFCWINDOW('2BoolOperandNoMat0001',$,'Mapped window',$,$,#8,#201,$,$,$,$,$,$)");
    for with_materials in [false, true] {
        let ifc = if with_materials { ifc.replace("(#100,#300,", "(#100,#200,#300,") } else { ifc.clone() };
        assert_eq!(item_colours(&ifc, OpeningFilterMode::Default), [(Some(203), RED)]);
        assert!(item_colours(&ifc, OpeningFilterMode::IgnoreOpaque).is_empty(), "with materials: {with_materials}");
    }
}

/// What a `fast_first` pass's consumer ends up drawing for `express_id`: each
/// mesh's batch colour, overwritten by any later `on_color_update` for it.
fn fast_first_colours(ifc: &str, express_id: u32) -> Vec<[f32; 4]> {
    #[derive(Default)]
    struct Replay {
        meshes: Vec<MeshData>,
        updates: Vec<(u32, [f32; 4])>,
    }
    impl ProcessingSink for Replay {
        fn on_batch(&mut self, meshes: &[MeshData], _processed: usize, _total: usize) {
            self.meshes.extend_from_slice(meshes);
        }
        fn on_color_update(&mut self, updates: &[(u32, [f32; 4])]) {
            self.updates.extend_from_slice(updates);
        }
    }
    let request = ProcessingRequest::full_pass().batching(Batching::single_chunk().fast_first(true));
    let request = request.clone().features(request.features.presentation_layers(false));
    let mut sink = Replay::default();
    process(ifc.as_bytes(), &request, &mut sink);
    let update = sink.updates.iter().rev().find(|(id, _)| *id == express_id).map(|(_, c)| *c);
    let colours = colours(&sink.meshes, express_id);
    colours.into_iter().map(|c| update.unwrap_or(c)).collect()
}

#[test]
fn a_deferred_style_replay_colours_a_boolean_by_its_operand() {
    for (express_id, what) in [(200, "no material"), (100, "teal material"), (300, "two clippings deep")] {
        let got = fast_first_colours(IFC, express_id);
        assert!(got.iter().all(|c| approx_eq(*c, RED)), "#{express_id} ({what}): expected red, got {got:?}");
    }
}

#[test]
fn a_deferred_style_replay_keeps_the_operand_style_off_a_sibling() {
    // One colour update covers the whole element, so it can carry the operand
    // style only when no unstyled sibling item would take it too.
    let default = ifc_lite_processing::style::default_color_for_type(
        ifc_lite_core::IfcType::IfcBuildingElementProxy).to_array();
    let got = fast_first_colours(&sibling_extrusion(false), 200);
    assert!(got.iter().all(|c| approx_eq(*c, default)), "the sibling keeps the type default, got {got:?}");
}

#[test]
fn a_deferred_style_replay_skips_a_mapped_source_of_two_operand_colours() {
    // A mapped source holding a red-operand and a grey-operand boolean, with no
    // direct style: one element-wide update cannot carry both colours.
    let ifc = IFC.replace(
        "#202=IFCSHAPEREPRESENTATION(#2,'Body','Clipping',(#203));",
        "#202=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#211));\n\
         #211=IFCMAPPEDITEM(#212,#214);\n\
         #212=IFCREPRESENTATIONMAP(#5,#213);\n\
         #213=IFCSHAPEREPRESENTATION(#2,'Body','Clipping',(#203,#216));\n\
         #214=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,1.,$);\n\
         #216=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#217,#63);\n\
         #217=IFCEXTRUDEDAREASOLID(#9,#218,#7,1.);\n\
         #218=IFCAXIS2PLACEMENT3D(#219,$,$);\n\
         #219=IFCCARTESIANPOINT((3.5,0.,0.));\n\
         #220=IFCSTYLEDITEM(#217,(#23),$);",
    );
    let drawn = item_colours(&ifc, OpeningFilterMode::Default);
    assert!(drawn.iter().any(|(_, c)| approx_eq(*c, RED)) && drawn.iter().any(|(_, c)| approx_eq(*c, GREY)),
        "the item path draws both operand colours, got {drawn:?}");
    let default = ifc_lite_processing::style::default_color_for_type(
        ifc_lite_core::IfcType::IfcBuildingElementProxy).to_array();
    let got = fast_first_colours(&ifc, 200);
    assert!(got.iter().all(|c| approx_eq(*c, default)), "no element-wide update, got {got:?}");
}
