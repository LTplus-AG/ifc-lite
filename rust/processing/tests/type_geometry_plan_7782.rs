// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #7782: native discovery, browser spans, and batch fallback agree on the
//! authored maps and class/order decisions, and (F2 #8341) on the type
//! records the full decoder rejects, which both omit and report.
use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner};
use ifc_lite_processing::{
    discovery::{Discovery, TypeGeometryPlan},
    element::TypeGeometryMode,
    scan::ScanClass,
};

fn compare(content: &[u8], mode: TypeGeometryMode) -> TypeGeometryPlan {
    let mut discovery = Discovery::new(true);
    let mut mapped = Vec::new();
    let mut defines = Vec::new();
    let mut candidates = Vec::new();
    let mut scanner = EntityScanner::new(content);
    while let Some((id, name, start, end)) = scanner.next_entity() {
        let class = ScanClass::classify(name);
        discovery.observe(content, class, id, name, start, end);
        if class == ScanClass::MappedItem { mapped.push((id, start, end)); }
        if class == ScanClass::RelDefinesByType { defines.push((id, start, end)); }
        if let Some(ty) = ifc_lite_core::type_product_ifc_type(name) {
            candidates.push((id, start, end, ty));
        }
    }
    let mut native = TypeGeometryPlan::from_scan(discovery.types, discovery.mapped_item_plan, mode);
    let native_omitted = native.retain_decodable_body_products(&mut EntityDecoder::new(content).with_strict_reals());
    let index = build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, index.clone());
    let mut browser = TypeGeometryPlan::from_spans(content, &mapped, &defines, &[], &mut decoder, mode);
    assert_eq!(native_omitted, browser.decode_products_reporting(content, &candidates, &mut decoder));
    let mut fallback_decoder = EntityDecoder::with_index(content, index);
    let fallback = TypeGeometryPlan::from_file(content, &mut fallback_decoder, mode);
    for plan in [&browser, &fallback] {
        assert_eq!(native.referenced_representation_maps, plan.referenced_representation_maps);
        assert_eq!(native.instantiated_type_ids, plan.instantiated_type_ids);
        assert_eq!(native.mapped_item_plan, plan.mapped_item_plan);
        for (id, _, _, _, maps) in &native.products {
            let authored: Vec<_> = maps.iter().map(|(map, _)| *map).collect();
            assert_eq!(native.maps_for(*id, &authored), plan.maps_for(*id, &authored));
        }
    }
    {
        let shape = |p: &TypeGeometryPlan| p.products.iter()
            .map(|(id, _, _, _, maps)| (*id, maps.clone())).collect::<Vec<_>>();
        assert_eq!(shape(&native), shape(&browser));
        assert_eq!(native.jobs(), browser.jobs());
    }
    browser
}

#[test]
fn issue_7782_type_plan_modes_and_fallback_agree() {
    for content in [
        include_bytes!("fixtures/c4_0_refusal_parity_7782.ifc").as_slice(),
        include_bytes!("fixtures/c4_bare_type_map_7782.ifc").as_slice(),
        include_bytes!("fixtures/c4_native_unsliced_layers_7782.ifc").as_slice(),
        include_bytes!("fixtures/c4_type_geometry_modes_7782.ifc").as_slice(),
        include_bytes!("fixtures/f2_omitted_type_record_8341.ifc").as_slice(),
        include_bytes!("fixtures/issue_1781_image_textures.ifc").as_slice(),
        include_bytes!("../../geometry/tests/fixtures/issue_1910_building_shell_geometry.ifc").as_slice(),
        include_bytes!("fixtures/issue_2019_wall_two_overlapping_openings.ifc").as_slice(),
        include_bytes!("fixtures/issue_3641_voiding_trap.ifc").as_slice(),
        include_bytes!("../../geometry/tests/fixtures/issue_4560_wall_roof_polygonal_cutters.ifc").as_slice(),
        include_bytes!("fixtures/issue_6601_multicolor_element.ifc").as_slice(),
        include_bytes!("../../geometry/tests/fixtures/mapped_instances_indexed_colour.ifc").as_slice(),
        include_bytes!("../../geometry/tests/fixtures/mapped_instances_indexed_colour_uniform.ifc").as_slice(),
        include_bytes!("../../geometry/tests/fixtures/mapped_instances_site_rotated.ifc").as_slice(),
        include_bytes!("../../geometry/tests/fixtures/mapped_instances_site_translated.ifc").as_slice(),
        include_bytes!("../../geometry/tests/fixtures/mapped_instances_synthetic.ifc").as_slice(),
    ] {
        let native = compare(content, TypeGeometryMode::SuppressInstanced);
        let browser = compare(content, TypeGeometryMode::EmitTagged);
        assert_eq!(native.referenced_representation_maps, browser.referenced_representation_maps);
        assert_eq!(native.instantiated_type_ids, browser.instantiated_type_ids);
    }
    let content = include_bytes!("fixtures/c4_type_geometry_modes_7782.ifc");
    let browser = compare(content, TypeGeometryMode::EmitTagged);
    let native = compare(content, TypeGeometryMode::SuppressInstanced);
    assert!(browser.products.iter().any(|(id, _, _, _, maps)| *id == 101 && maps == &[(116, 2)]));
    assert!(native.products.iter().any(|(id, _, _, _, maps)| *id == 101 && maps.is_empty()));
    assert!(native.products.iter().any(|(id, _, _, _, maps)| *id == 100 && maps == &[(16, 1)]));
}

#[test]
fn type_maps_use_body_before_fallback() {
    let source = b"
        #1=IFCCARTESIANPOINT((0.,0.,0.));
        #2=IFCAXIS2PLACEMENT3D(#1,$,$);
        #3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#2,$);
        #4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',2,1.E400,#2,$);
        #6=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#4,$,.MODEL_VIEW.,$);
        #5=IFCBLOCK(#2,2.,2.,2.);
        #10=IFCSHAPEREPRESENTATION(#3,'Body','CSG',(#5));
        #11=IFCSHAPEREPRESENTATION(#3,'Body-FallBack','SweptSolid',(#1));
        #12=IFCSHAPEREPRESENTATION(#3,'Clearance','SweptSolid',(#1));
        #13=IFCSHAPEREPRESENTATION(#6,'Body','CSG',(#5));
        #20=IFCREPRESENTATIONMAP(#2,#10);
        #21=IFCREPRESENTATIONMAP(#2,#11);
        #22=IFCREPRESENTATIONMAP(#2,#12);
        #23=IFCREPRESENTATIONMAP(#2,#13);
        #30=IFCWALLTYPE('primary',$,$,$,$,$,(#21,#20,#22),$,$,.NOTDEFINED.);
        #31=IFCWALLTYPE('fallback',$,$,$,$,$,(#23,#21,#22),$,$,.NOTDEFINED.);
        #32=IFCWALLTYPE('mapped',$,$,$,$,$,(#24,#21,#22),$,$,.NOTDEFINED.);
        #24=IFCREPRESENTATIONMAP(#2,#10);
        #40=IFCMAPPEDITEM(#24,$);";
    for mode in [TypeGeometryMode::EmitTagged, TypeGeometryMode::SuppressInstanced] {
        let plan = compare(source, mode);
        let maps = |id| &plan.products.iter().find(|entry| entry.0 == id).unwrap().4;
        assert_eq!(maps(30), &[(20, 1)]);
        assert_eq!(maps(31), &[(21, 1)]);
        assert!(maps(32).is_empty(), "its Body already draws through the occurrence");
    }
}

#[test]
fn orphan_type_uses_meshable_body_or_fallback() {
    for (content, map_id, triangles) in [
        (include_bytes!("fixtures/type_body_fallback.ifc").as_slice(), 21, 6),
        (include_bytes!("fixtures/orphan_type_surface.ifc").as_slice(), 21, 2),
    ] {
        for mode in [TypeGeometryMode::EmitTagged, TypeGeometryMode::SuppressInstanced] {
            let plan = compare(content, mode);
            assert_eq!(plan.products[0].4, [(map_id, 1)]);
        }
        let result = ifc_lite_processing::process_geometry(content);
        assert_eq!(result.metadata.geometry_entity_count, 1);
        assert_eq!(result.stats.total_triangles, triangles);
    }
}

#[test]
fn malformed_2d_type_context_stays_out_of_native_jobs_and_export_rows() {
    let content = include_str!("fixtures/orphan_type_surface.ifc")
        .replace("'Model',3,1.E-5", "'Model',2,1.E400");
    let content = content.as_bytes();
    let plan = compare(content, TypeGeometryMode::SuppressInstanced);
    assert!(plan.products[0].4.is_empty());
    let result = ifc_lite_processing::process_geometry(content);
    assert_eq!(result.metadata.geometry_entity_count, 0);
    assert_eq!(result.stats.total_triangles, 0);
    let rows = ifc_lite_processing::data_model::rows::build_export_model(content);
    assert!(!rows.entities.iter().any(|row| row.express_id == 22));
}
