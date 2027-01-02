// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Z sections. The schema's figure has the top flange to the left and measures
//! FlangeWidth from the toe to the far side of the web.

use super::{area, assert_outline, assert_section, file, outline, xy, Corner, Low, Medium};
use ifc_lite_core::{EntityDecoder, IfcSchema};
use ifc_lite_geometry::ProfileProcessor;

/// Z 100 of the rolled series: 100 high, flanges 55 x 8, web 6.5. The section
/// is 2 x 55 - 6.5 = 103.5 wide.
#[test]
fn issue_16108_z_follows_the_figure() {
    let right: [Corner; 4] = [
        ([51.75, -50.0], 0.0),
        ([51.75, -42.0], 4.0),
        ([3.25, -42.0], 8.0),
        ([3.25, 50.0], 0.0),
    ];
    // The same again, turned by 180 degrees.
    let turned = right.map(|([x, y], r)| ([-x, -y], r));
    let mut corners = [right, turned].concat();
    corners.rotate_right(1);
    for schema in ["IFC2X3", "IFC4", "IFC4X3_ADD2"] {
        let content =
            file(schema, "radian", "IFCZSHAPEPROFILEDEF(.AREA.,$,$,100.,55.,6.5,8.,8.,4.)");
        assert_section(&format!("Z 100 in {schema}"), &content, &corners);
        // A stockholder's table gives 11.3 kg/m, so 14.4 cm².
        let steel = area(&xy(&outline(&content, Medium).0.outer));
        assert!((steel - 1440.0).abs() < 15.0, "Z 100 has {steel} mm²");
    }

    // No radii, and radii below Medium: the same section with sharp corners.
    let sharp: Vec<Corner> = corners.iter().map(|(p, _)| (*p, 0.0)).collect();
    for (radii, quality) in [("$,$", Medium), ("0.,0.", Medium), ("8.,4.", Low)] {
        let record = format!("IFCZSHAPEPROFILEDEF(.AREA.,$,$,100.,55.,6.5,8.,{radii})");
        assert_outline(&record, &outline(&file("IFC4", "radian", &record), quality).0, &sharp);
    }
}

/// Radii longer than the flange shrink until they share its faces.
#[test]
fn issue_16108_z_radii_are_limited_to_the_flange() {
    let record = "IFCZSHAPEPROFILEDEF(.AREA.,$,$,100.,40.,10.,12.,90.,90.)";
    let (drawn, _) = outline(&file("IFC4", "radian", record), Medium);
    // 30 mm of flange face for a fillet of 30 and an edge of 12.
    let (fillet, edge) = (30.0 * 30.0 / 42.0, 12.0 * 30.0 / 42.0);
    let cut = |r: f64| r * r * (1.0 - 3.0 * 15_f64.to_radians().sin());
    let expected = 2.0 * 40.0 * 12.0 + 76.0 * 10.0 + 2.0 * (cut(fillet) - cut(edge));
    let got = area(&xy(&drawn.outer));
    assert!((got - expected).abs() < 1e-6, "area {got}, expected {expected}");
}

/// No flange beyond the web, or no web beyond the flange: an error that names
/// the value, not some other section.
#[test]
fn issue_16108_z_without_a_flange_is_refused() {
    for (values, name) in [
        ("100.,10.,10.,8.", "FlangeWidth"),
        ("100.,6.,10.,8.", "FlangeWidth"),
        ("20.,55.,6.5,10.", "FlangeThickness"),
        ("20.,55.,6.5,11.", "FlangeThickness"),
        ("8.,55.,6.5,8.", "Depth"),
    ] {
        let record = format!("IFCZSHAPEPROFILEDEF(.AREA.,$,$,{values},$,$)");
        let content = file("IFC4", "radian", &record);
        let mut decoder = EntityDecoder::new(&content);
        let profile = decoder.decode_by_id(30).expect("the profile decodes");
        let error = ProfileProcessor::new(IfcSchema::new())
            .process(&profile, &mut decoder, Medium)
            .expect_err("no section");
        assert!(error.to_string().contains(name), "{record}: {error}");
        assert_eq!(decoder.take_refused_record_ids(), [30], "{record}");
    }
}
