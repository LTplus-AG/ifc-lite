// SPDX-License-Identifier: MPL-2.0
use super::*;
use crate::plan::add_test_support::{add, assert_clean, block, count, id_in, run, IDENTITY};
use crate::plan::{IfcClass, NewObject, NewPlacement, ObjectRef, Representation};

fn root(n: u128, name: &str) -> SkeletonRoot {
    SkeletonRoot {
        global_id: GlobalId(0x5ce1_0000_0000_0000_0000_0000_0000_0000 + n),
        name: Some(name.into()),
    }
}

fn a_skeleton(map: Option<MapConversion>) -> Skeleton {
    Skeleton {
        project: root(1, "Project"),
        site: root(2, "Site"),
        building: root(3, "Building"),
        true_north: map.as_ref().map(|_| [0.5, 0.866]),
        map_conversion: map,
        site_placement: None,
        application: None,
        file_name: None,
    }
}

fn a_map() -> MapConversion {
    MapConversion {
        crs_name: "EPSG:2056".into(),
        map_unit: MapUnit::Metre,
        eastings: 2_600_000.0,
        northings: 1_200_000.0,
        orthogonal_height: 400.0,
        x_axis_abscissa: 0.866,
        x_axis_ordinate: -0.5,
        scale: None,
    }
}

fn object(
    class: IfcClass,
    n: u128,
    container: Option<ObjectRef>,
    representation: Representation,
) -> NewObject {
    let mut obj = NewObject::new(GlobalId(0xadd0_0000_0000_0000_0000_0000_0000_0000 + n), class, NewPlacement::new(IDENTITY))
        .with_representation(representation);
    obj.container = container;
    obj
}

#[test]
fn a_skeleton_takes_a_storey_and_a_wall_and_validates() {
    for map in [None, Some(a_map())] {
        let source = skeleton(&a_skeleton(map.clone())).expect("skeleton");
        let building = ObjectRef::Guid(root(3, "").global_id.encode());
        let storey = object(
            IfcClass::BuildingStorey,
            1,
            Some(building),
            Representation::None,
        );
        let storey_ref = ObjectRef::Guid(storey.global_id.encode());
        let wall = object(
            IfcClass::Wall,
            2,
            Some(storey_ref),
            Representation::Extrusion(block(4.0, 0.2, 3.0)),
        );
        let (out, report) = run(&source, vec![add(storey.clone()), add(wall.clone())]);
        assert_clean(&report, "skeleton");
        assert_eq!(report.added, 2);
        id_in(&out, wall.global_id);
        assert_eq!(count(&out, "IFCPROJECT"), 1);
        assert_eq!(
            count(&out, "IFCRELAGGREGATES"),
            3,
            "project-site, site-building, building-storey"
        );
        assert_eq!(count(&out, "IFCMAPCONVERSION"), usize::from(map.is_some()));
        assert_eq!(count(&out, "IFCPROJECTEDCRS"), usize::from(map.is_some()));
        let text = String::from_utf8(out).expect("utf8");
        assert!(text.contains("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)"), "a derived attribute is written *");
        assert!(text.contains("SUBCONTEXT('Body','Model',*,*,*,*,"), "and in the subcontext");
    }
}

#[test]
fn the_same_skeleton_is_the_same_bytes() {
    let s = a_skeleton(Some(a_map()));
    assert_eq!(skeleton(&s).expect("first"), skeleton(&s).expect("second"));
}

#[test]
fn the_body_subcontext_is_the_one_new_geometry_goes_into() {
    let source = skeleton(&a_skeleton(None)).expect("skeleton");
    let wall = object(
        IfcClass::Wall,
        2,
        None,
        Representation::Extrusion(block(1.0, 1.0, 1.0)),
    );
    let (out, report) = run(&source, vec![add(wall)]);
    assert_clean(&report, "body context");
    assert_eq!(
        count(&out, "IFCGEOMETRICREPRESENTATIONCONTEXT"),
        1,
        "no second context is synthesized"
    );
    let text = String::from_utf8(out).expect("utf8");
    let sub = text
        .lines()
        .find(|l| l.contains("IFCGEOMETRICREPRESENTATIONSUBCONTEXT"))
        .expect("subcontext");
    let sub_id = &sub[..sub.find('=').expect("record")];
    assert!(
        text.lines()
            .any(|l| l.contains(&format!("IFCSHAPEREPRESENTATION({sub_id},"))),
        "the body is in {sub_id}"
    );
}

#[test]
fn bad_inputs_are_refused() {
    let mut s = a_skeleton(None);
    s.site.global_id = s.project.global_id;
    assert!(skeleton(&s).unwrap_err().contains("distinct"));

    let mut s = a_skeleton(None);
    s.true_north = Some([0.0, 0.0]);
    assert!(skeleton(&s).unwrap_err().contains("true north"));

    let mut m = a_map();
    m.crs_name = " ".into();
    assert!(skeleton(&a_skeleton(Some(m)))
        .unwrap_err()
        .contains("CRS name"));

    let mut m = a_map();
    m.eastings = f64::NAN;
    assert!(skeleton(&a_skeleton(Some(m)))
        .unwrap_err()
        .contains("not finite"));

    let mut m = a_map();
    m.scale = Some(0.0);
    assert!(skeleton(&a_skeleton(Some(m)))
        .unwrap_err()
        .contains("positive"));
}

/// A feet-based CRS names its unit, so a reader does not take map
/// coordinates in feet as metres (#8087 review).
#[test]
fn a_projected_crs_names_its_map_unit() {
    for (unit, name, factor) in [(MapUnit::Foot, "'FOOT'", "0.3048),"), (MapUnit::UsSurveyFoot, "'US SURVEY FOOT'", "0.3048006096")] {
        let mut map = a_map();
        map.crs_name = "EPSG:2263".into();
        map.map_unit = unit;
        let source = skeleton(&a_skeleton(Some(map))).expect("skeleton");
        let text = String::from_utf8(source.clone()).expect("utf8");
        let unit_line = text.lines().find(|l| l.contains("IFCCONVERSIONBASEDUNIT(")).expect("a conversion-based unit");
        assert!(unit_line.contains(name) && unit_line.contains(".LENGTHUNIT."), "{unit_line}");
        let unit_id = unit_line.split('=').next().unwrap().to_string();
        let crs = text.lines().find(|l| l.contains("IFCPROJECTEDCRS(")).expect("the CRS");
        assert!(crs.contains(&format!(",{unit_id});")), "the CRS names the unit: {crs}");
        let measure = text.lines().find(|l| l.contains("IFCMEASUREWITHUNIT(")).expect("the conversion factor");
        assert!(measure.contains(&format!("IFCLENGTHMEASURE({factor}")), "conversion factor {factor}: {measure}");
        let (_, report) = run(&source, Vec::new());
        assert_clean(&report, "feet skeleton");
    }
    let metre = String::from_utf8(skeleton(&a_skeleton(Some(a_map()))).unwrap()).unwrap();
    let crs = metre.lines().find(|l| l.contains("IFCPROJECTEDCRS(")).unwrap();
    let metre_id = metre.lines().find(|l| l.contains(".METRE.")).unwrap().split('=').next().unwrap().to_string();
    assert!(crs.contains(&format!(",{metre_id});")), "a metre CRS names the project's metre: {crs}");
}

/// The site's placement, rotated 30 degrees about Z and moved to
/// (100, -20, 5).
fn a_site_placement() -> [[f64; 4]; 4] {
    let (sin, cos) = 30f64.to_radians().sin_cos();
    [[cos, -sin, 0.0, 100.0], [sin, cos, 0.0, -20.0], [0.0, 0.0, 1.0, 5.0], [0.0, 0.0, 0.0, 1.0]]
}

/// The record `#id` of `text`.
fn record<'a>(text: &'a str, id: &str) -> &'a str {
    text.lines().find(|l| l.starts_with(&format!("{id}="))).unwrap_or_else(|| panic!("no {id}"))
}

/// The `#ref`s of a record's attributes, in order.
fn refs(record: &str) -> Vec<String> {
    let body = &record[record.find('(').expect("attributes")..];
    body.split(|c: char| !(c == '#' || c.is_ascii_digit())).filter(|t| t.starts_with('#')).map(str::to_string).collect()
}

/// The `#ref`s of the `IfcAxis2Placement3D` an `IfcLocalPlacement` names.
fn axis_refs(text: &str, local: &str) -> [String; 3] {
    let relative = refs(local).pop().expect("RelativePlacement");
    <[String; 3]>::try_from(refs(record(text, &relative))).expect("Location, Axis, RefDirection")
}

/// Without a site placement the skeleton is the bytes it was before
/// `site_placement` existed (digests taken from 28.3.0), and the site sits at
/// the identity. The bytes are the contract here: Motif pins its native
/// export's bytes for a model with no frame.
#[test]
fn no_site_placement_is_the_bytes_it_always_was() {
    use sha2::{Digest, Sha256};
    let digest = |bytes: &[u8]| -> String { Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect() };
    let none = skeleton(&a_skeleton(None)).expect("skeleton");
    assert_eq!(digest(&none), "5359b7d2ac2b6e72683fa27397728f1d3a49a79e9967c1598715eb0f4eea64d6");
    let map = skeleton(&a_skeleton(Some(a_map()))).expect("skeleton");
    assert_eq!(digest(&map), "d4d6ff66c79ecfd4675bc39cb5d42625c14157bbb6a8f3c467d740e521b152ce");
    let text = String::from_utf8(none).expect("utf8");
    let site = text.lines().find(|l| l.contains("IFCSITE(")).expect("site");
    let [point, axis, ref_dir] = axis_refs(&text, record(&text, &refs(site)[0]));
    assert!(record(&text, &point).ends_with("IFCCARTESIANPOINT((0.,0.,0.));"));
    assert!(record(&text, &axis).ends_with("IFCDIRECTION((0.,0.,1.));"));
    assert!(record(&text, &ref_dir).ends_with("IFCDIRECTION((1.,0.,0.));"));
}

#[test]
fn a_site_placement_is_written_and_the_building_is_relative_to_it() {
    let m = a_site_placement();
    let source = skeleton(&a_skeleton(Some(a_map())).with_site_placement(m)).expect("skeleton");
    let text = String::from_utf8(source.clone()).expect("utf8");
    let site = text.lines().find(|l| l.contains("IFCSITE(")).expect("site");
    let site_placement = refs(site)[0].clone();
    let local = record(&text, &site_placement);
    assert!(local.contains("IFCLOCALPLACEMENT($,#"), "the site is placed in the world: {local}");
    let [point, axis, ref_dir] = axis_refs(&text, local);
    assert!(record(&text, &point).ends_with("IFCCARTESIANPOINT((100.,-20.,5.));"));
    assert!(record(&text, &axis).ends_with("IFCDIRECTION((0.,0.,1.));"));
    let (sin, cos) = 30f64.to_radians().sin_cos();
    let expected = format!("IFCDIRECTION(({},{},0.));", super::fmt(cos), super::fmt(sin));
    assert!(record(&text, &ref_dir).ends_with(&expected), "{}", record(&text, &ref_dir));
    let building = text.lines().find(|l| l.contains("IFCBUILDING(")).expect("building");
    let building_local = record(&text, &refs(building)[0]);
    assert_eq!(refs(building_local)[0], site_placement, "PlacementRelTo is the site's: {building_local}");

    // The building's world placement, resolved from the file, is the site's.
    let mut decoder = ifc_lite_core::EntityDecoder::new(&text);
    let id: u32 = building[1..building.find('=').unwrap()].parse().unwrap();
    let product = decoder.decode_by_id(id).expect("building");
    let world = ifc_lite_geometry::placement::resolve_object_placement(&product, &mut decoder).expect("resolves").expect("placed");
    for (r, row) in m.iter().enumerate() {
        for (c, v) in row.iter().enumerate() {
            assert!((world[(r, c)] - v).abs() < 1e-12, "({r},{c}): {} != {v}", world[(r, c)]);
        }
    }

    // The executor takes it as a source like any other skeleton.
    let (_, report) = run(&source, Vec::new());
    assert_clean(&report, "placed site");
}

#[test]
fn a_site_placement_that_is_not_rigid_is_refused() {
    let mut scaled = a_site_placement();
    scaled[0][0] *= 2.0;
    let mut mirrored = IDENTITY;
    mirrored[0][0] = -1.0;
    let mut sheared = IDENTITY;
    sheared[0][1] = 0.5;
    let mut nan = a_site_placement();
    nan[1][3] = f64::NAN;
    for (m, why) in [(scaled, "rotation"), (mirrored, "rotation"), (sheared, "rotation"), (nan, "non-finite")] {
        let err = skeleton(&a_skeleton(None).with_site_placement(m)).unwrap_err();
        assert!(err.starts_with("the site placement matrix") && err.contains(why), "{err}");
    }
}
