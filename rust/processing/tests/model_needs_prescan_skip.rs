// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! File-adaptive pre-scan and post-scan skipping (`ModelNeeds`).
//!
//! Covers both halves of the contract:
//! 1. Models *without* a feature take the skip path (observable via decoder
//!    cache activity on pre-pass helpers) and produce bit-identical output.
//! 2. Models *with* the feature execute the full path and produce exact
//!    authored geometry, colours, layers, properties, units, georeferencing,
//!    and RTC frames.

use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner, IfcType};
use ifc_lite_processing::prepass::{
    flat_styles_rgba8, resolve_prepass, PrepassSpans, ResolveOptions,
};
use ifc_lite_processing::style::{build_material_style_index, default_color_for_type};
use ifc_lite_processing::{
    process, Batching, Features, OpeningFilterMode, ProcessingRequest, ProcessingResult,
    ProcessingSink,
};
use rustc_hash::FxHashMap;
use std::collections::HashSet;
use std::sync::Arc;

const WALL_OPENINGS_IFC: &str =
    include_str!("fixtures/issue_2019_wall_two_overlapping_openings.ifc");

fn append_data(base: &str, extra: &str) -> String {
    base.replace("ENDSEC;\nEND-ISO", &format!("{extra}\nENDSEC;\nEND-ISO"))
}

fn plain_wall_ifc() -> String {
    WALL_OPENINGS_IFC
        .lines()
        .filter(|line| !line.contains("IFCRELVOIDSELEMENT"))
        .collect::<Vec<_>>()
        .join("\n")
}

fn mesh_for(result: &ProcessingResult, express_id: u32) -> &ifc_lite_processing::MeshData {
    result
        .meshes
        .iter()
        .find(|m| m.express_id == express_id)
        .expect("expected mesh for express_id")
}

#[test]
fn resolve_prepass_skips_type_material_propagation_when_no_material_associations() {
    const IFC: &[u8] = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
#20=IFCWALLTYPE('t',$,'WT',$,$,$,$,$,$,$,$);\n\
#30=IFCWALL('w1',$,'Wall',$,$,$,$,$,$);\n\
#31=IFCRELDEFINESBYTYPE('d1',$,$,$,(#30),#20);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    let mut spans = PrepassSpans::default();
    let mut scanner = EntityScanner::new(IFC);
    while let Some((id, kind, start, end)) = scanner.next_entity() {
        spans.stash(kind, id, start, end);
    }
    assert_eq!(spans.defines_by_type.len(), 1);
    assert!(spans.rel_associates_material.is_empty());

    let mut decoder = EntityDecoder::new(IFC);
    let resolved = resolve_prepass(&spans, &mut decoder, ResolveOptions::default());

    assert!(resolved.element_to_material.is_empty());
    assert!(
        decoder.get_cached(31).is_none(),
        "IfcRelDefinesByType must not be decoded when no IfcRelAssociatesMaterial exists"
    );
}

#[test]
fn build_material_style_index_and_flat_styles_skip_repr_decode_without_orphan_styles() {
    const IFC: &[u8] = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
#10=IFCMATERIAL('Concrete');\n\
#30=IFCSTYLEDITEM($,(),$);\n\
#40=IFCSTYLEDREPRESENTATION($,'Style','Material',(#30));\n\
#50=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#40),#10);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    let index = build_entity_index(IFC);
    let mut decoder = EntityDecoder::with_index(IFC, index.clone());
    let mut material_def_reprs: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    material_def_reprs.insert(10, vec![40]);
    let empty_orphans: FxHashMap<u32, [f32; 4]> = FxHashMap::default();

    let mat_styles = build_material_style_index(&material_def_reprs, &empty_orphans, &mut decoder);
    assert!(mat_styles.is_empty());
    assert!(
        decoder.get_cached(40).is_none(),
        "IfcStyledRepresentation must not be decoded when orphan_styled_items is empty"
    );

    // Same through `flat_styles_rgba8` with a resolved prepass carrying material_def_reprs.
    let mut spans = PrepassSpans::default();
    let mut scanner = EntityScanner::new(IFC);
    while let Some((id, kind, start, end)) = scanner.next_entity() {
        if !ifc_lite_core::keyword_eq(kind, "IFCSTYLEDITEM") {
            spans.stash(kind, id, start, end);
        }
    }
    let mut flat_decoder = EntityDecoder::with_index(IFC, index);
    let resolved = resolve_prepass(&spans, &mut flat_decoder, ResolveOptions::default());
    assert_eq!(resolved.material_def_reprs.get(&10), Some(&vec![40]));
    assert!(resolved.orphan_styled_items.is_empty());
    flat_decoder.clear_entity_cache();

    let (ids, rgba) = flat_styles_rgba8(&resolved, &mut flat_decoder);
    assert!(ids.is_empty() && rgba.is_empty());
    assert!(
        flat_decoder.get_cached(40).is_none(),
        "flat_styles_rgba8 must skip material representation decoding when orphan_styled_items is empty"
    );
}

#[derive(Default)]
struct ColorUpdateSink(Vec<(u32, [f32; 4])>);

impl ProcessingSink for ColorUpdateSink {
    fn on_color_update(&mut self, updates: &[(u32, [f32; 4])]) {
        self.0.extend_from_slice(updates);
    }
}

#[test]
fn unstyled_and_styled_models_match_across_full_pass_and_fast_first_defer() {
    let unstyled = plain_wall_ifc();
    let styled = append_data(
        &unstyled,
        "#200=IFCCOLOURRGB($,0.8,0.2,0.1);\n\
         #201=IFCSURFACESTYLESHADING(#200);\n\
         #202=IFCSURFACESTYLE('Red',.BOTH.,(#201));\n\
         #203=IFCPRESENTATIONSTYLEASSIGNMENT((#202));\n\
         #204=IFCSTYLEDITEM(#26,(#203),$);",
    );

    let full_unstyled = process(
        unstyled.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    let wall_default = default_color_for_type(IfcType::IfcWall).to_array();
    assert_eq!(mesh_for(&full_unstyled, 30).color, wall_default);
    assert_eq!(mesh_for(&full_unstyled, 30).presentation_layer, None);

    // fast_first with zero styled items (deferred replay skip path) emits no spurious updates.
    let fast_req = ProcessingRequest::default()
        .batching(Batching::new(1, 10).fast_first(true))
        .features(Features::default().presentation_layers(false));
    let mut sink = ColorUpdateSink::default();
    let fast_unstyled = process(unstyled.as_bytes(), &fast_req, &mut sink);
    assert!(
        sink.0.is_empty(),
        "unstyled fast_first must emit zero colour updates"
    );
    assert_eq!(
        mesh_for(&fast_unstyled, 30).positions,
        mesh_for(&full_unstyled, 30).positions
    );

    // fast_first WITH an attached IfcStyledItem still replays the colour update.
    let full_styled = process(styled.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    assert_eq!(mesh_for(&full_styled, 30).color, [0.8, 0.2, 0.1, 1.0]);
    let mut styled_sink = ColorUpdateSink::default();
    let _fast_styled = process(styled.as_bytes(), &fast_req, &mut styled_sink);
    assert!(
        styled_sink
            .0
            .iter()
            .any(|&(id, c)| id == 30 && c == [0.8, 0.2, 0.1, 1.0]),
        "styled fast_first must replay attached colour update, got {:?}",
        styled_sink.0
    );
}

#[test]
fn material_chain_skips_without_orphan_styles_and_resolves_with_type_and_direct_orphans() {
    // Material associations + type definitions WITHOUT orphan styled items: takes skip path.
    let no_orphans = append_data(
        &plain_wall_ifc(),
        "#200=IFCMATERIAL('Concrete');\n\
         #201=IFCWALLTYPE('t1',$,'WT',$,$,$,$,$,$,.STANDARD.);\n\
         #202=IFCRELASSOCIATESMATERIAL('r1',$,$,$,(#201),#200);\n\
         #203=IFCRELDEFINESBYTYPE('d1',$,$,$,(#30),#201);",
    );
    let skipped = process(
        no_orphans.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    assert_eq!(
        mesh_for(&skipped, 30).color,
        default_color_for_type(IfcType::IfcWall).to_array()
    );

    // Same model WITH orphan IfcStyledItem + IfcMaterialDefinitionRepresentation: full path.
    let with_orphans = append_data(
        &no_orphans,
        "#210=IFCCOLOURRGB($,0.1,0.7,0.3);\n\
         #211=IFCSURFACESTYLESHADING(#210);\n\
         #212=IFCSURFACESTYLE('Green',.BOTH.,(#211));\n\
         #213=IFCPRESENTATIONSTYLEASSIGNMENT((#212));\n\
         #214=IFCSTYLEDITEM($,(#213),$);\n\
         #215=IFCSTYLEDREPRESENTATION(#6,'Style','Material',(#214));\n\
         #216=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#215),#200);",
    );
    let resolved = process(
        with_orphans.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    assert_eq!(mesh_for(&resolved, 30).color, [0.1, 0.7, 0.3, 1.0]);
}

#[test]
fn presentation_layers_absent_vs_present() {
    let absent = plain_wall_ifc();
    let present = append_data(
        &absent,
        "#250=IFCPRESENTATIONLAYERASSIGNMENT('A-WALL-CORE',$,(#27),$);",
    );

    let res_absent = process(absent.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    assert_eq!(mesh_for(&res_absent, 30).presentation_layer, None);

    let res_present = process(present.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    assert_eq!(
        mesh_for(&res_present, 30).presentation_layer.as_deref(),
        Some("A-WALL-CORE")
    );
}

#[test]
fn opening_filter_modes_and_skip_voids_handle_absent_and_present_fillings() {
    // Base fixture has wall #30 + 3 openings (#50,#70,#100) and ZERO windows/doors.
    // Under IgnoreAll with zero windows/doors, wall voids MUST still be cut (parity with
    // apply_opening_filter's empty filling_jobs early-return).
    let net_default = process(
        WALL_OPENINGS_IFC.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    let net_ignore_all_no_doors = process(
        WALL_OPENINGS_IFC.as_bytes(),
        &ProcessingRequest::full_pass().opening_filter(OpeningFilterMode::IgnoreAll),
        &mut (),
    );
    assert_eq!(
        mesh_for(&net_ignore_all_no_doors, 30).positions,
        mesh_for(&net_default, 30).positions,
        "IgnoreAll without window/door jobs must preserve wall voids"
    );

    // Add an opaque window filling opening #50.
    let with_opaque_window = append_data(
        WALL_OPENINGS_IFC,
        "#120=IFCWINDOW('w1',$,'SolidShutter',$,$,#49,#48,$,1.2,1.);\n\
         #121=IFCRELFILLSELEMENT('fill1',$,$,$,#50,#120);",
    );
    let gross_skip_voids = process(
        with_opaque_window.as_bytes(),
        &ProcessingRequest::full_pass().skip_voids(true),
        &mut (),
    );
    let gross_ignore_all = process(
        with_opaque_window.as_bytes(),
        &ProcessingRequest::full_pass().opening_filter(OpeningFilterMode::IgnoreAll),
        &mut (),
    );
    assert!(
        gross_ignore_all.meshes.iter().all(|m| m.express_id != 120),
        "IgnoreAll must suppress the window mesh"
    );
    assert_eq!(
        mesh_for(&gross_ignore_all, 30).positions,
        mesh_for(&gross_skip_voids, 30).positions,
        "IgnoreAll with a window must leave the wall uncut like skip_voids"
    );

    // IgnoreOpaque with an opaque-styled window suppresses window #120 and its opening #50,
    // while keeping openings #70 and #100 cut.
    let with_styled_opaque = append_data(
        &with_opaque_window,
        "#122=IFCCOLOURRGB($,0.5,0.5,0.5);\n\
         #123=IFCSURFACESTYLESHADING(#122);\n\
         #124=IFCSURFACESTYLE('OpaqueFrame',.BOTH.,(#123));\n\
         #125=IFCPRESENTATIONSTYLEASSIGNMENT((#124));\n\
         #126=IFCSTYLEDITEM(#46,(#125),$);",
    );
    let filtered_opaque = process(
        with_styled_opaque.as_bytes(),
        &ProcessingRequest::full_pass().opening_filter(OpeningFilterMode::IgnoreOpaque),
        &mut (),
    );
    assert!(
        filtered_opaque.meshes.iter().all(|m| m.express_id != 120),
        "IgnoreOpaque must suppress the opaque window"
    );
    // #15820: remove just the host relation for #50. Keep its styled filling
    // and cut #70 and #100 normally so this reference does not use IgnoreOpaque.
    let void_50 = with_styled_opaque
        .lines()
        .find(|line| line.contains("IFCRELVOIDSELEMENT") && line.ends_with(",#30,#50);"))
        .expect("fixture must relate wall #30 to opening #50");
    let without_void_50 = with_styled_opaque.replacen(void_50, "", 1);
    let reference = process(
        without_void_50.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    let unfiltered = process(
        with_styled_opaque.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    let expected = mesh_for(&reference, 30);
    let all_cuts = mesh_for(&unfiltered, 30);
    let actual = mesh_for(&filtered_opaque, 30);
    assert_ne!(
        (&all_cuts.positions, &all_cuts.indices),
        (&expected.positions, &expected.indices),
        "cutting opening #50 must change the wall geometry"
    );
    assert_eq!(
        (&actual.positions, &actual.indices),
        (&expected.positions, &expected.indices),
        "IgnoreOpaque must omit only the filled opening #50"
    );
    assert_ne!(
        mesh_for(&filtered_opaque, 30).positions,
        mesh_for(&gross_skip_voids, 30).positions,
        "IgnoreOpaque must still cut the remaining unfilled openings"
    );
}

#[test]
fn layer_slicing_skips_without_layer_sets_and_slices_when_present() {
    let plain_material = append_data(
        &plain_wall_ifc(),
        "#140=IFCMATERIAL('Brick');\n\
         #144=IFCRELASSOCIATESMATERIAL('mat',$,$,$,(#30),#140);",
    );
    let unsliced = process(
        plain_material.as_bytes(),
        &ProcessingRequest::full_pass().layer_slicing(true),
        &mut (),
    );
    assert_eq!(
        unsliced
            .meshes
            .iter()
            .filter(|m| m.express_id == 30)
            .count(),
        1,
        "plain IfcMaterial without IfcMaterialLayerSet produces one unsliced mesh"
    );

    let layered = append_data(
        &plain_wall_ifc(),
        "#140=IFCMATERIALLAYER($,0.1,$);\n\
         #141=IFCMATERIALLAYER($,0.1,$);\n\
         #142=IFCMATERIALLAYERSET((#140,#141),'layers');\n\
         #143=IFCMATERIALLAYERSETUSAGE(#142,.AXIS2.,.POSITIVE.,0.);\n\
         #144=IFCRELASSOCIATESMATERIAL('mat',$,$,$,(#30),#143);",
    );
    let sliced = process(
        layered.as_bytes(),
        &ProcessingRequest::full_pass().layer_slicing(true),
        &mut (),
    );
    assert_eq!(
        sliced.meshes.iter().filter(|m| m.express_id == 30).count(),
        2,
        "IfcMaterialLayerSetUsage with layer_slicing(true) must still slice into 2 layers"
    );
}

#[test]
fn space_zone_properties_absent_vs_present() {
    let with_space_no_props = append_data(
        &plain_wall_ifc(),
        "#300=IFCSPACE('sp1',$,'Office',$,$,#29,#28,$,.ELEMENT.,.INTERNAL.,$);",
    );
    let res_absent = process(
        with_space_no_props.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    assert_eq!(mesh_for(&res_absent, 300).properties, None);

    let with_space_props = append_data(
        &with_space_no_props,
        "#301=IFCPROPERTYSINGLEVALUE('RoomNumber',$,IFCLABEL('101'),$);\n\
         #302=IFCPROPERTYSET('ps1',$,'Pset_SpaceCommon',$,(#301));\n\
         #303=IFCRELDEFINESBYPROPERTIES('rd1',$,$,$,(#300),#302);",
    );
    let res_present = process(
        with_space_props.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    let props = mesh_for(&res_present, 300)
        .properties
        .as_ref()
        .expect("space properties must resolve when present");
    assert_eq!(props.get("RoomNumber").map(String::as_str), Some("101"));
}

#[test]
fn georeferencing_project_only_vs_map_conversion_and_epset() {
    let project_only = append_data(
        &plain_wall_ifc(),
        "#15=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #16=IFCUNITASSIGNMENT((#15));\n\
         #17=IFCPROJECT('p1',$,'Proj',$,$,$,$,(#6),#16);",
    );
    let res_none = process(
        project_only.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    assert!(
        res_none.metadata.georeferencing.is_none(),
        "project-only file has no georeferencing"
    );

    // Mixed-case ePSet_MapConversion exercises the zero-alloc case-folded match in georef_pset.rs.
    let with_epset = append_data(
        &project_only,
        "#400=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(500000.),$);\n\
         #401=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(4500000.),$);\n\
         #402=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(120.),$);\n\
         #403=IFCPROPERTYSET('gp1',$,'ePset_MapConversion',$,(#400,#401,#402));\n\
         #404=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:32632'),$);\n\
         #405=IFCPROPERTYSET('gp2',$,'ePSet_ProjectedCRS',$,(#404));",
    );
    let res_epset = process(
        with_epset.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    let geo = res_epset
        .metadata
        .georeferencing
        .as_ref()
        .expect("mixed-case ePSet_MapConversion must resolve");
    assert_eq!(geo.crs_name.as_deref(), Some("EPSG:32632"));
    assert_eq!(geo.eastings, 500_000.0);
    assert_eq!(geo.northings, 4_500_000.0);
}

#[test]
fn declared_units_handle_zero_single_federated_and_string_decoy_projects() {
    // Zero projects: skips project scan, leaves projects metadata absent.
    let zero_proj = plain_wall_ifc();
    let res_zero = process(
        zero_proj.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    assert!(res_zero.metadata.projects.is_none());

    // Single project with AREAUNIT + a string decoy mentioning IFCPROJECT.
    let one_proj = append_data(
        &zero_proj,
        "#15=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #16=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);\n\
         #17=IFCUNITASSIGNMENT((#15,#16));\n\
         #18=IFCPROJECT('p1',$,'Note: #99=IFCPROJECT(decoy)',$,$,$,$,(#6),#17);",
    );
    let res_one = process(
        one_proj.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    assert_eq!(res_one.metadata.area_unit_scale, Some(1.0));
    let projects = res_one.metadata.projects.as_ref().expect("one project row");
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].project_id, 18);

    // Two federated projects in source order.
    let two_proj = append_data(
        &one_proj,
        "#19=IFCPROJECT('p2',$,'Second',$,$,$,$,(#6),#17);",
    );
    let res_two = process(
        two_proj.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    let ids: Vec<u32> = res_two
        .metadata
        .projects
        .as_ref()
        .expect("two project rows")
        .iter()
        .map(|p| p.project_id)
        .collect();
    assert_eq!(ids, vec![18, 19]);
}

#[test]
fn rtc_offset_from_scanned_spans_is_schedule_independent() {
    // Wall placed at large world coordinates (> 1 km) so RTC shift triggers.
    let large_coord_ifc = plain_wall_ifc().replace(
        "#1= IFCCARTESIANPOINT((0.,0.,0.));",
        "#1= IFCCARTESIANPOINT((500000.,4500000.,0.));",
    );

    let full = process(
        large_coord_ifc.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    assert!(
        full.frame.needs_shift(),
        "large-coordinate wall must trigger RTC shift"
    );

    let fast = process(
        large_coord_ifc.as_bytes(),
        &ProcessingRequest::default().batching(Batching::new(1, 10).fast_first(true)),
        &mut (),
    );
    assert_eq!(
        fast.frame, full.frame,
        "fast_first priority sorting must produce the identical file-order RTC frame"
    );

    let filtered = process(
        large_coord_ifc.as_bytes(),
        &ProcessingRequest::full_pass().ids(Some(Arc::new(HashSet::new()))),
        &mut (),
    );
    assert_eq!(
        filtered.frame, full.frame,
        "entity_ids allow-list filtering must produce the identical file-order RTC frame"
    );
}

#[test]
fn refused_prepass_records_preserved_for_malformed_fills_under_default() {
    let finite = append_data(
        WALL_OPENINGS_IFC,
        "#120=IFCWINDOW('w1',$,'Win',$,$,#49,#48,$,1.2,1.);\n\
         #900=IFCRELFILLSELEMENT('f',$,$,$,#50,#120);",
    );
    let malformed = append_data(
        WALL_OPENINGS_IFC,
        "#120=IFCWINDOW('w1',$,'Win',$,$,#49,#48,$,1.2,1.);\n\
         #900=IFCRELFILLSELEMENT('f',$,$,1.E400,#50,#120);",
    );

    let finite_res = process(finite.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    assert_eq!(finite_res.stats.refused_prepass_records, 0);

    let malformed_res = process(
        malformed.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    assert_eq!(
        malformed_res.stats.refused_prepass_records, 1,
        "malformed IfcRelFillsElement with 1.E400 must still count in refused_prepass_records under Default"
    );
}

#[test]
fn refused_prepass_records_preserved_for_skipped_material_chain_and_voids() {
    // Material chain skipped (no orphan IfcStyledItem), yet malformed records in
    // material_def_reprs, rel_associates_material, and defines_by_type must still refuse.
    let malformed_materials = append_data(
        &plain_wall_ifc(),
        "#200=IFCMATERIAL('Concrete');\n\
         #201=IFCWALLTYPE('t1',$,'WT',$,$,$,$,$,$,.STANDARD.);\n\
         #202=IFCRELASSOCIATESMATERIAL('r1',$,$,1.E400,(#201),#200);\n\
         #203=IFCRELDEFINESBYTYPE('d1',$,$,1.E400,(#30),#201);\n\
         #204=IFCMATERIALDEFINITIONREPRESENTATION($,1.E400,(),#200);",
    );
    let mat_res = process(
        malformed_materials.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut (),
    );
    assert_eq!(
        mat_res.stats.refused_prepass_records, 3,
        "skipped material-chain spans must preserve exact refusal count"
    );

    // Voids skipped under skip_voids(true), yet a malformed IfcRelVoidsElement must still refuse.
    let malformed_void = append_data(
        &plain_wall_ifc(),
        "#901=IFCRELVOIDSELEMENT('v1',$,$,1.E400,#30,#50);",
    );
    let void_res = process(
        malformed_void.as_bytes(),
        &ProcessingRequest::full_pass().skip_voids(true),
        &mut (),
    );
    assert_eq!(
        void_res.stats.refused_prepass_records, 1,
        "skipped void_rels must preserve exact refusal count under skip_voids(true)"
    );
}

#[test]
fn strict_reals_prepass_helpers_skip_clean_records_and_refuse_malformed() {
    const TYPE_IFC: &[u8] = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
#20=IFCWALLTYPE('t',$,'WT',$,$,$,$,$,$,$,$);\n\
#30=IFCWALL('w1',$,'Wall',$,$,$,$,$,$);\n\
#31=IFCRELDEFINESBYTYPE('d1',$,$,$,(#30),#20);\n\
#32=IFCRELDEFINESBYTYPE('d2',$,$,1.E400,(#30),#20);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    let mut spans = PrepassSpans::default();
    let mut scanner = EntityScanner::new(TYPE_IFC);
    while let Some((id, kind, start, end)) = scanner.next_entity() {
        spans.stash(kind, id, start, end);
    }
    let mut decoder = EntityDecoder::new(TYPE_IFC).with_strict_reals();
    let resolved = resolve_prepass(&spans, &mut decoder, ResolveOptions::default());
    assert!(resolved.element_to_material.is_empty());
    assert!(
        decoder.get_cached(31).is_none(),
        "clean IfcRelDefinesByType must skip full decode even under strict_reals"
    );
    assert_eq!(
        decoder.refused_record_ids(),
        vec![32],
        "malformed IfcRelDefinesByType must still be refused under strict_reals"
    );

    const MAT_IFC: &[u8] = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
#10=IFCMATERIAL('Concrete');\n\
#30=IFCSTYLEDITEM($,(),$);\n\
#40=IFCSTYLEDREPRESENTATION($,'Style','Material',(#30));\n\
#41=IFCSTYLEDREPRESENTATION($,1.E400,'Material',(#30));\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    let index = build_entity_index(MAT_IFC);
    let mut mat_decoder = EntityDecoder::with_index(MAT_IFC, index).with_strict_reals();
    let mut material_def_reprs: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    material_def_reprs.insert(10, vec![40, 41]);
    let empty_orphans: FxHashMap<u32, [f32; 4]> = FxHashMap::default();

    let mat_styles =
        build_material_style_index(&material_def_reprs, &empty_orphans, &mut mat_decoder);
    assert!(mat_styles.is_empty());
    assert!(
        mat_decoder.get_cached(40).is_none(),
        "clean IfcStyledRepresentation must skip full decode even under strict_reals"
    );
    assert_eq!(
        mat_decoder.refused_record_ids(),
        vec![41],
        "malformed IfcStyledRepresentation must still be refused under strict_reals"
    );

    // Unindexed decoder that already cached an earlier clean #40 must still reconcile
    // against a later malformed #40 (last-wins) rather than trusting the stale cache hit.
    const DUP_IFC: &[u8] = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
#10=IFCMATERIAL('Concrete');\n\
#30=IFCSTYLEDITEM($,(),$);\n\
#40=IFCSTYLEDREPRESENTATION($,'Style','Material',(#30));\n\
#40=IFCSTYLEDREPRESENTATION($,1.E400,'Material',(#30));\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    let mut dup_scanner = EntityScanner::new(DUP_IFC);
    let mut first_40 = None;
    while let Some((id, _, start, end)) = dup_scanner.next_entity() {
        if id == 40 {
            first_40 = Some((start, end));
            break;
        }
    }
    let (start_40, end_40) = first_40.expect("first #40 span");
    let mut unindexed = EntityDecoder::new(DUP_IFC).with_strict_reals();
    let _ = unindexed
        .decode_at_with_id(40, start_40, end_40)
        .expect("earlier clean #40 decodes into unindexed cache");
    assert!(unindexed.get_cached(40).is_some());

    let mut dup_reprs: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    dup_reprs.insert(10, vec![40]);
    let dup_styles = build_material_style_index(&dup_reprs, &empty_orphans, &mut unindexed);
    assert!(dup_styles.is_empty());
    assert_eq!(
        unindexed.refused_record_ids(),
        vec![40],
        "unindexed cache hit on earlier clean #40 must reconcile against later malformed #40"
    );
}

#[test]
fn unstyled_type_map_preserves_nested_strict_real_refusal() {
    // #15820 r5095551643: #203 renders the fixture's wall representation.
    // Geometry drops #204 at its missing MappingTarget before reading #208.
    // The type's style walk follows MappingSource regardless of the target,
    // reaching #212 through #209 even with no IfcStyledItem in the file.
    let finite = append_data(
        &plain_wall_ifc(),
        "#200=IFCWALLTYPE('2n5ASfQfT84eP9h$zLLJ4A',$,'Mapped wall',$,$,$,(#201),$,$,.NOTDEFINED.);\n\
         #201=IFCREPRESENTATIONMAP(#5,#202);\n\
         #202=IFCSHAPEREPRESENTATION(#7,'Body','MappedRepresentation',(#203,#204));\n\
         #203=IFCMAPPEDITEM(#205,#206);\n\
         #204=IFCMAPPEDITEM(#207,#999);\n\
         #205=IFCREPRESENTATIONMAP(#5,#27);\n\
         #206=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);\n\
         #207=IFCREPRESENTATIONMAP(#5,#208);\n\
         #208=IFCSHAPEREPRESENTATION(#7,'Body','MappedRepresentation',(#209));\n\
         #209=IFCMAPPEDITEM(#210,#206);\n\
         #210=IFCREPRESENTATIONMAP(#5,#211);\n\
         #211=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#212));\n\
         #212=IFCEXTRUDEDAREASOLID(#23,#25,#4,1.E0);",
    );
    let malformed = finite.replace("1.E0);", "1.E400);");
    let detached = malformed.replace("(#203,#204)", "(#203)");
    for (source, expected) in [(&finite, 0), (&detached, 0), (&malformed, 1)] {
        let result = process(source.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
        let mesh = mesh_for(&result, 200);
        assert_eq!(mesh.geometry_class, 1);
        assert!(!mesh.indices.is_empty(), "valid sibling must still render");
        assert_eq!(result.stats.refused_input_elements, expected);
    }
}
