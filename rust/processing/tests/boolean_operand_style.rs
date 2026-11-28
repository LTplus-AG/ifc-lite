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
    process, process_geometry, MeshData, OpeningFilterMode, ProcessingRequest, ProcessingSink,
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
