// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// #13091/W05: namespace, source-coordinate and topology invariants.
use ifc_lite_city_model::{parse_citygml, CityError, ParseOptions};
fn document(inner: &str) -> String {
    format!(
        r#"<c:CityModel xmlns:c="http://www.opengis.net/citygml/2.0" xmlns:b="http://www.opengis.net/citygml/building/2.0" xmlns:g="http://www.opengis.net/gml" xmlns:x="http://www.w3.org/1999/xlink"><g:boundedBy><g:Envelope srsName="urn:ogc:def:crs:EPSG::25832" srsDimension="3" axisLabels="E N h" uomLabels="m m m"/></g:boundedBy><c:cityObjectMember><b:Building g:id="building">{inner}</b:Building></c:cityObjectMember></c:CityModel>"#
    )
}
fn polygon(id: &str) -> String {
    format!(
        r#"<g:Polygon g:id="{id}"><g:exterior><g:LinearRing><g:posList>4000000.25 2000000.5 30 4000010.25 2000000.5 30 4000010.25 2000010.5 30 4000000.25 2000010.5 30 4000000.25 2000000.5 30</g:posList></g:LinearRing></g:exterior><g:interior><g:LinearRing><g:pos>4000002.25 2000002.5 30</g:pos><g:pos>4000002.25 2000004.5 30</g:pos><g:pos>4000004.25 2000004.5 30</g:pos><g:pos>4000004.25 2000002.5 30</g:pos><g:pos>4000002.25 2000002.5 30</g:pos></g:LinearRing></g:interior></g:Polygon>"#
    )
}
fn area(m: &ifc_lite_city_model::CityMesh) -> f64 {
    m.indices
        .chunks_exact(3)
        .map(|t| {
            let p = |i: u32| {
                let k = i as usize * 3;
                [m.positions[k] as f64, m.positions[k + 1] as f64]
            };
            let a = p(t[0]);
            let b = p(t[1]);
            let c = p(t[2]);
            ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs() * 0.5
        })
        .sum()
}
#[test]
fn issue_13091_citygml_holes_source_origin_inherited_declarations_and_identity() {
    let source=document(&format!("<b:boundedBy><b:RoofSurface><b:lod2MultiSurface><g:MultiSurface><g:surfaceMember>{}</g:surfaceMember></g:MultiSurface></b:lod2MultiSurface></b:RoofSurface></b:boundedBy>",polygon("roof")));
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(model.metadata["format"], "CityGML");
    assert_eq!(
        model.metadata["referenceSystem"],
        "urn:ogc:def:crs:EPSG::25832"
    );
    assert_eq!(model.metadata["axisLabels"], "E N h");
    assert_eq!(model.metadata["uomLabels"], "m m m");
    let f = &model.features[0];
    assert_eq!(f.id, "building");
    assert_eq!(f.origin, [4000000.25, 2000000.5, 30.0]);
    assert!((area(&f.mesh) - 96.0).abs() < 1e-7);
    assert_eq!(f.mesh.parts[0].name, "RoofSurface");
    assert_eq!(
        f.mesh.parts[0].semantic.as_ref().unwrap()["polygonId"],
        "roof"
    );
}
#[test]
fn issue_13091_citygml_local_solid_xlinks_do_not_duplicate_surface_definitions() {
    let body = format!(
        r##"<b:lod2Solid><g:Solid><g:exterior><g:CompositeSurface><g:surfaceMember x:href="#roof"/></g:CompositeSurface></g:exterior></g:Solid></b:lod2Solid><b:boundedBy><b:RoofSurface><b:lod2MultiSurface><g:MultiSurface><g:surfaceMember>{}</g:surfaceMember></g:MultiSurface></b:lod2MultiSurface></b:RoofSurface></b:boundedBy>"##,
        polygon("roof")
    );
    let model = parse_citygml(document(&body).as_bytes(), &ParseOptions::default()).unwrap();
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(model.features[0].mesh.parts.len(), 1);
    assert!((area(&model.features[0].mesh) - 96.0).abs() < 1e-7);
}
#[test]
fn issue_13091_citygml_xlink_cycles_remote_missing_and_work_budget_report() {
    let body = r##"<b:lod2MultiSurface><g:MultiSurface g:id="loop"><g:surfaceMember x:href="#loop"/><g:surfaceMember x:href="https://invalid.test/file.gml#x"/><g:surfaceMember x:href="#missing"/></g:MultiSurface></b:lod2MultiSurface>"##;
    let source = document(body);
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(!model.complete);
    for code in ["cyclic_xlink", "remote_xlink", "missing_xlink_target"] {
        assert!(model.diagnostics.iter().any(|d| d.code == code), "{code}");
    }
    let mut options = ParseOptions::default();
    options.limits.max_references = 3;
    assert!(matches!(
        parse_citygml(source.as_bytes(), &options),
        Err(CityError::Limit(_))
    ));
}
#[test]
fn issue_13091_citygml_namespaces_entities_depth_and_mixed_frames_reject() {
    assert!(parse_citygml(document("").as_bytes(), &ParseOptions::default()).is_ok());
    let dtd = format!(
        "<!DOCTYPE x [<!ENTITY e SYSTEM 'file:///etc/passwd'>]>{}",
        document("")
    );
    assert!(matches!(
        parse_citygml(dtd.as_bytes(), &ParseOptions::default()),
        Err(CityError::Invalid(message)) if message.contains("DTD")
    ));
    for source in [
        "<CityModel/>",
        "<a:CityModel/>",
    ] {
        assert!(parse_citygml(source.as_bytes(), &ParseOptions::default()).is_err());
    }
    let source = document(&format!(
        "<b:lod2MultiSurface><g:MultiSurface>{}</g:MultiSurface></b:lod2MultiSurface>",
        polygon("roof")
    ))
    .replace("<g:Polygon ", "<g:Polygon srsName=\"EPSG:4326\" ");
    assert!(parse_citygml(source.as_bytes(), &ParseOptions::default()).is_err());
    let mut options = ParseOptions::default();
    options.limits.max_nesting = 2;
    assert!(matches!(
        parse_citygml(document("").as_bytes(), &options),
        Err(CityError::Limit(_))
    ));
    options = ParseOptions::default();
    options.limits.max_xml_nodes = 2;
    assert!(matches!(
        parse_citygml(document("").as_bytes(), &options),
        Err(CityError::Limit(_))
    ));
}
#[test]
fn issue_13091_citygml_lod_building_parts_and_scalar_properties() {
    let source = document(&format!(
        r#"<g:name>A &amp; B</g:name><b:measuredHeight uom="m">12.5</b:measuredHeight><b:lod1MultiSurface>{}</b:lod1MultiSurface><b:lod2MultiSurface>{}</b:lod2MultiSurface><b:consistsOfBuildingPart><b:BuildingPart g:id="part"><g:name>Wing</g:name></b:BuildingPart></b:consistsOfBuildingPart>"#,
        polygon("low"),
        polygon("high")
    ));
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(model.features.len(), 2);
    assert_eq!(model.features[0].children, ["part"]);
    assert_eq!(model.features[1].parents, ["building"]);
    assert_eq!(model.features[0].attributes["name"]["value"], "A & B");
    assert_eq!(model.features[0].attributes["measuredHeight"]["uom"], "m");
    assert_eq!(model.features[0].mesh.parts.len(), 1);
    assert_eq!(
        model.features[0].mesh.parts[0].semantic.as_ref().unwrap()["polygonId"],
        "high"
    );
    assert!(model.features[1].mesh.indices.is_empty());
}
#[test]
fn issue_13091_citygml_unknown_ade_cannot_spoof_geometry() {
    let source = document(&format!(
        r#"<vendor:lod2MultiSurface xmlns:vendor="urn:vendor">{}</vendor:lod2MultiSurface>"#,
        polygon("hidden")
    ));
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(!model.complete);
    assert!(model.features[0].mesh.indices.is_empty());
    assert!(model
        .diagnostics
        .iter()
        .any(|d| d.code == "unsupported_ade"));
}
#[test]
fn issue_13091_citygml_pinned_ogc_and_german_sources() {
    let Ok(directory) = std::env::var("CITYGML_SOURCE_DIRECTORY") else {
        eprintln!("SKIP real CityGML sources: set CITYGML_SOURCE_DIRECTORY to the research corpus directory (rights unreviewed; outside pnpm fixtures)");
        return;
    };
    for name in ["building-v1.gml", "building-v2.gml", "building-lod2.gml"] {
        let bytes = std::fs::read(std::path::Path::new(&directory).join(name)).unwrap();
        let model = parse_citygml(&bytes, &ParseOptions::default()).unwrap();
        assert_eq!(model.features.len(), 1);
        assert_eq!(
            model.features[0].mesh.parts.len(),
            7,
            "{name}: solid references must not duplicate definitions"
        );
        let feature = &model.features[0];
        assert!(!feature.mesh.indices.is_empty());
        let mut min = [f64::INFINITY; 3];
        let mut max = [f64::NEG_INFINITY; 3];
        for p in feature.mesh.positions.chunks_exact(3) {
            for k in 0..3 {
                let world = feature.origin[k] + p[k] as f64;
                min[k] = min[k].min(world);
                max[k] = max[k].max(world);
            }
        }
        if name == "building-lod2.gml" {
            assert_eq!(min, [458875.0, 5438350.0, 112.0]);
            assert_eq!(max, [458885.0, 5438355.0, 117.0]);
            assert_eq!(
                model.metadata["referenceSystem"],
                "urn:ogc:def:crs,crs:EPSG::25832,crs:EPSG::5783"
            );
            assert!(model
                .diagnostics
                .iter()
                .any(|d| d.code == "unsupported_city_object"));
        } else {
            assert!(model.complete, "{:?}", model.diagnostics);
            assert_eq!(min, [0.0; 3]);
            assert_eq!(max, [6.0, 12.0, 9.0]);
        }
    }
}

#[test]
fn issue_13091_citygml_xlink_lod_is_selected_at_referencing_property() {
    let source = document(&format!(
        r##"<b:lod1MultiSurface><g:MultiSurface><g:surfaceMember x:href="#shared"/></g:MultiSurface></b:lod1MultiSurface><b:lod2MultiSurface>{}</b:lod2MultiSurface>"##,
        polygon("shared")
    ));
    let options = ParseOptions {
        preferred_lod: Some("1".into()),
        ..Default::default()
    };
    let model = parse_citygml(source.as_bytes(), &options).unwrap();
    assert!(model.complete);
    assert_eq!(model.features[0].mesh.parts.len(), 1);
    assert_eq!(model.features[0].mesh.parts[0].lod.as_deref(), Some("1"));
    assert!((area(&model.features[0].mesh) - 96.0).abs() < 1e-7);
}

#[test]
fn issue_13091_citygml_long_xlink_dag_has_bounded_work_without_recursive_stack() {
    let mut body = String::from("<b:lod2MultiSurface><g:MultiSurface>");
    for i in 0..1000 {
        let next = if i == 999 {
            "roof".to_owned()
        } else {
            format!("node{}", i + 1)
        };
        body.push_str(&format!(r##"<g:surfaceMember g:id="node{i}"><g:surfaceMember x:href="#{next}"/><g:surfaceMember x:href="#{next}"/></g:surfaceMember>"##));
    }
    body.push_str(&polygon("roof"));
    body.push_str("</g:MultiSurface></b:lod2MultiSurface>");
    let source = document(&body);
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(model.features[0].mesh.parts.len(), 1);
    let mut limited = ParseOptions::default();
    limited.limits.max_references = 5000;
    assert!(matches!(
        parse_citygml(source.as_bytes(), &limited),
        Err(CityError::Limit(_))
    ));
}

#[test]
fn issue_13091_citygml_unavailable_lod_is_not_a_complete_empty_success() {
    let source = document(&format!(
        "<b:lod2MultiSurface>{}</b:lod2MultiSurface>",
        polygon("roof")
    ));
    let options = ParseOptions {
        preferred_lod: Some("4".into()),
        ..Default::default()
    };
    let model = parse_citygml(source.as_bytes(), &options).unwrap();
    assert!(!model.complete);
    assert!(model.features[0].mesh.indices.is_empty());
    assert!(model.diagnostics.iter().any(|d| d.code == "missing_lod"));
}

#[test]
fn issue_13863_citygml_unresolved_city_object_member_xlink_marks_incomplete() {
    let source = r##"<c:CityModel xmlns:c="http://www.opengis.net/citygml/2.0" xmlns:x="http://www.w3.org/1999/xlink"><c:cityObjectMember x:href="#missing-bldg"/></c:CityModel>"##;
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(
        !model.complete,
        "unresolved cityObjectMember xlink:href must report incomplete"
    );
    assert!(
        model
            .diagnostics
            .iter()
            .any(|d| d.code == "unresolved_city_object_member"),
        "expected unresolved_city_object_member diagnostic, got {:?}",
        model.diagnostics
    );
}

/// #14197: an anonymous building took the id of a building that declares it.
#[test]
fn generated_citygml_ids_never_collide_with_declared_ids() {
    let source = r#"<c:CityModel xmlns:c="http://www.opengis.net/citygml/2.0" xmlns:b="http://www.opengis.net/citygml/building/2.0" xmlns:g="http://www.opengis.net/gml"><c:cityObjectMember><b:Building><b:consistsOfBuildingPart><b:BuildingPart g:id="part"/></b:consistsOfBuildingPart></b:Building></c:cityObjectMember><c:cityObjectMember><b:Building g:id="citygml-node-2"/></c:cityObjectMember></c:CityModel>"#;
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    let ids: Vec<_> = model.features.iter().map(|f| f.id.as_str()).collect();
    assert_eq!(ids, ["citygml-node-2_", "part", "citygml-node-2"]);
    assert_eq!(model.features[0].children, ["part"]);
    assert_eq!(model.features[1].parents, ["citygml-node-2_"]);
    assert!(model.features[2].children.is_empty());
}

/// #14197: XML compares namespace names after expanding character references.
#[test]
fn escaped_namespace_declarations_are_the_same_namespace() {
    let source = document(r#"<g:name>Town hall</g:name>"#)
        .replace("citygml/2.0\"", "citygml/2.&#48;\"")
        .replace("opengis.net/gml\"", "opengis.net/&#x67;ml\"");
    assert!(source.contains("&#48;") && source.contains("&#x67;"));
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert_eq!(model.features[0].id, "building");
    assert_eq!(model.features[0].attributes["name"]["value"], "Town hall");
    let custom = document("").replace("citygml/2.0\"", "citygml/&x;\"");
    assert!(parse_citygml(custom.as_bytes(), &ParseOptions::default()).is_err());
}

/// #14197: a generic attribute may have any name, including ours.
#[test]
fn generic_attributes_never_replace_identity_or_modelled_properties() {
    let generic = |name: &str, value: &str| {
        format!(r#"<n:stringAttribute name="{name}"><n:value>{value}</n:value></n:stringAttribute>"#)
    };
    let source = document(&format!(
        "{}{}{}<g:name>Town hall</g:name>",
        generic("sourceId", "other"),
        generic("name", "nickname"),
        generic("owner", "city")
    ))
    .replace("<c:CityModel ", r#"<c:CityModel xmlns:n="http://www.opengis.net/citygml/generics/2.0" "#);
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    let attributes = &model.features[0].attributes;
    assert_eq!(attributes["sourceId"], "building");
    assert_eq!(attributes["generic:sourceId"]["value"], "other");
    assert_eq!(attributes["name"]["value"], "Town hall");
    assert_eq!(attributes["generic:name"]["value"], "nickname");
    assert_eq!(attributes["owner"]["value"], "city");
}

/// #14197: these twelve numbers close as four 3D points and as six 2D ones.
#[test]
fn undeclared_dimension_is_not_guessed_against_two_axis_labels() {
    let ring = "<b:lod2MultiSurface><g:MultiSurface><g:surfaceMember><g:Polygon><g:exterior><g:LinearRing><g:posList>0 0 0 2 1 3 3 3 4 0 0 0</g:posList></g:LinearRing></g:exterior></g:Polygon></g:surfaceMember></g:MultiSurface></b:lod2MultiSurface>";
    let undeclared = document(ring).replace(r#" srsDimension="3""#, "");
    let parts = |source: &str| {
        let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
        (model.features[0].mesh.parts.len(), model.complete)
    };
    assert_eq!(parts(&undeclared), (1, true));
    assert_eq!(parts(&undeclared.replace("E N h", "Lat Long")), (0, false));
}

/// #14197: geometry without a LoD was reported as whichever LoD was asked for.
#[test]
fn geometry_without_a_lod_is_never_given_one() {
    let source = document(&format!(
        "<g:MultiSurface><g:surfaceMember>{}</g:surfaceMember></g:MultiSurface>",
        polygon("bare")
    ));
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert_eq!(model.features[0].mesh.parts[0].lod, None);
    let exact = ParseOptions {
        preferred_lod: Some("4".into()),
        ..Default::default()
    };
    let model = parse_citygml(source.as_bytes(), &exact).unwrap();
    assert!(model.features[0].mesh.parts.is_empty());
    assert!(!model.complete);
    assert!(model.diagnostics.iter().any(|d| d.code == "missing_lod"));
}

/// #14197: a child list repeats ids, so a long one multiplies.
#[test]
fn hierarchy_ids_and_diagnostics_count_towards_the_metadata_limit() {
    let mut options = ParseOptions::default();
    options.limits.max_output_metadata_bytes = 30_000;
    let part = "<b:consistsOfBuildingPart><b:BuildingPart/></b:consistsOfBuildingPart>";
    let hierarchy = document(&part.repeat(20)).replace(
        r#"g:id="building""#,
        &format!(r#"g:id="{}""#, "b".repeat(2000)),
    );
    assert!(parse_citygml(hierarchy.as_bytes(), &ParseOptions::default()).is_ok());
    assert!(matches!(
        parse_citygml(hierarchy.as_bytes(), &options),
        Err(CityError::Limit(_))
    ));
    let missing = r##"<g:surfaceMember x:href="#missing"/>"##.repeat(40);
    let refused = document(&format!(
        "<b:lod2MultiSurface><g:MultiSurface>{missing}</g:MultiSurface></b:lod2MultiSurface>"
    ))
    .replace(r#"g:id="building""#, &format!(r#"g:id="{}""#, "b".repeat(2000)));
    assert!(parse_citygml(refused.as_bytes(), &ParseOptions::default()).is_ok());
    assert!(matches!(
        parse_citygml(refused.as_bytes(), &options),
        Err(CityError::Limit(_))
    ));
}

/// #14197: one polygon, once inside a LoD and once outside any. Which one came
/// first decided whether the LoD was kept.
#[test]
fn a_polygon_keeps_its_lod_in_either_order() {
    let bare = r##"<g:MultiSurface><g:surfaceMember x:href="#roof"/></g:MultiSurface>"##;
    let lod = format!(
        "<b:lod2MultiSurface><g:MultiSurface><g:surfaceMember>{}</g:surfaceMember></g:MultiSurface></b:lod2MultiSurface>",
        polygon("roof")
    );
    for inner in [format!("{bare}{lod}"), format!("{lod}{bare}")] {
        for preferred_lod in [None, Some("2".to_owned())] {
            let options = ParseOptions { preferred_lod, ..Default::default() };
            let model = parse_citygml(document(&inner).as_bytes(), &options).unwrap();
            let parts = &model.features[0].mesh.parts;
            assert_eq!(parts.len(), 1);
            assert_eq!(parts[0].lod.as_deref(), Some("2"));
            assert!(model.complete, "{:?}", model.diagnostics);
        }
    }
}

/// #14197: the shared labels are in the metadata twice, and were charged once.
#[test]
fn shared_coordinate_labels_count_each_time_they_are_copied() {
    for label in ["srsName", "axisLabels", "uomLabels"] {
        let source = format!(
            r#"<c:CityModel xmlns:c="http://www.opengis.net/citygml/2.0" xmlns:g="http://www.opengis.net/gml"><g:boundedBy><g:Envelope {label}="urn:{}"/></g:boundedBy></c:CityModel>"#,
            "a".repeat(1020)
        );
        let parse = |max_output_metadata_bytes| {
            let mut options = ParseOptions::default();
            options.limits.max_output_metadata_bytes = max_output_metadata_bytes;
            parse_citygml(source.as_bytes(), &options)
        };
        assert!(matches!(parse(1200), Err(CityError::Limit(_))), "{label}");
        assert!(parse(3000).unwrap().complete, "{label}");
    }
}

/// #14197: refusing a preceding surface must not renumber an XLinked roof.
#[test]
fn refused_surface_reserves_one_ordinal_even_when_referenced_twice() {
    let inner = format!(r##"<g:MultiSurface>
        <g:surfaceMember><g:Polygon g:id="empty"/></g:surfaceMember>
        <g:surfaceMember x:href="#empty"/>
        <g:surfaceMember>{}</g:surfaceMember>
        </g:MultiSurface>
        <b:lod2MultiSurface><g:MultiSurface><g:surfaceMember x:href="#roof"/></g:MultiSurface></b:lod2MultiSurface>"##, polygon("roof"));
    let model = parse_citygml(document(&inner).as_bytes(), &ParseOptions::default()).unwrap();
    assert!(!model.complete);
    let parts = &model.features[0].mesh.parts;
    assert_eq!(parts.len(), 1);
    assert_eq!(parts[0].surface_index, 1);
    assert_eq!(parts[0].lod.as_deref(), Some("2"));
}
