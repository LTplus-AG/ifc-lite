// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_city_model::{
    parse_citygml, parse_citygml_display, CityGmlDisplaySource, ParseOptions,
};

const BERLIN: &str = "urn:adv:crs:ETRS89_UTM33*DE_DHHN2016_NH";
const VIENNA: &str = "urn:ogc:def:crs,crs:EPSG::31256";

fn source(crs: &str, height: &str) -> String {
    format!(
        r#"<c:CityModel xmlns:c="http://www.opengis.net/citygml/2.0" xmlns:b="http://www.opengis.net/citygml/building/2.0" xmlns:g="http://www.opengis.net/gml">
      <g:boundedBy><g:Envelope srsName="{crs}" srsDimension="3"/></g:boundedBy>
      <c:cityObjectMember><b:Building g:id="building"><b:boundedBy><b:RoofSurface>
        <b:lod2MultiSurface><g:MultiSurface><g:surfaceMember><g:Polygon g:id="authored-roof">
          <g:exterior><g:LinearRing><g:posList>391000 5820000 30 391010 5820000 30 391010 5820010 {height} 391000 5820010 30 391000 5820000 30</g:posList></g:LinearRing></g:exterior>
          <g:interior><g:LinearRing><g:posList>391003 5820003 30 391003 5820007 30 391007 5820007 30 391007 5820003 30 391003 5820003 30</g:posList></g:LinearRing></g:interior>
        </g:Polygon></g:surfaceMember></g:MultiSurface></b:lod2MultiSurface>
      </b:RoofSurface></b:boundedBy></b:Building></c:cityObjectMember>
    </c:CityModel>"#
    )
}

#[test]
fn municipal_display_recovery_preserves_authored_roof_and_courtyard() {
    let input = source(BERLIN, "30.001");
    let options = ParseOptions::default();
    let strict = parse_citygml(input.as_bytes(), &options).unwrap();
    assert!(!strict.complete);
    assert!(strict.metadata.get("geometryUse").is_none());
    assert!(strict.features[0].mesh.indices.is_empty());

    let display =
        parse_citygml_display(input.as_bytes(), &options, CityGmlDisplaySource::BerlinLod2)
            .unwrap();
    assert!(display.complete);
    assert_eq!(display.metadata["geometryUse"], "display-only");
    let feature = &display.features[0];
    assert_eq!(feature.id, "building");
    assert_eq!(feature.origin, [391000.0, 5820000.0, 30.0]);
    let mesh = &feature.mesh;
    let part = &mesh.parts[0];
    assert_eq!(part.name, "RoofSurface");
    assert_eq!(
        part.semantic.as_ref().unwrap()["polygonId"],
        "authored-roof"
    );
    let witness = part.display_tessellation.as_ref().unwrap();
    assert!((witness.plane_band_m - 0.0007).abs() < 1e-8);
    assert!(witness.grid_limit_m < 0.001001);
    assert_eq!(display.diagnostics[0].code, "surface_quantization_accepted");
    assert!(display.diagnostics[0]
        .message
        .starts_with(&format!("XML polygon node {}:", part.boundary_path[0])));
    assert!(mesh
        .positions
        .chunks_exact(3)
        .any(|p| p == [10.0, 10.0, 0.001]));
    let mut area = 0.0;
    for triangle in mesh.indices.chunks_exact(3) {
        let point = |i: u32| {
            let k = i as usize * 3;
            [
                f64::from(mesh.positions[k]),
                f64::from(mesh.positions[k + 1]),
            ]
        };
        let (a, b, c) = (point(triangle[0]), point(triangle[1]), point(triangle[2]));
        let cross = |[x, y]: [f64; 2], [u, v]: [f64; 2]| (u - x) * (5.0 - y) - (v - y) * (5.0 - x);
        let signed = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        assert!(signed > 0.0);
        assert!([cross(a, b), cross(b, c), cross(c, a)]
            .iter()
            .any(|v| *v < 0.0));
        area += signed / 2.0;
    }
    assert_eq!(area, 84.0);
}

#[test]
fn municipal_display_refuses_excess_warp_and_unqualified_coordinates() {
    let options = ParseOptions::default();
    for (height, reason) in [
        ("30.02", "exceeds Vienna LoD2.1 plane band"),
        ("30.0015", "exceeds relative tolerance"),
    ] {
        let input = source(VIENNA, height);
        let display = parse_citygml_display(
            input.as_bytes(),
            &options,
            CityGmlDisplaySource::ViennaLod21,
        )
        .unwrap();
        assert!(!display.complete);
        assert!(display.features[0].mesh.indices.is_empty());
        assert!(display
            .diagnostics
            .iter()
            .any(|d| d.code == "surface_refused" && d.message.contains(reason)));
    }
    let wrong_crs = source(BERLIN, "30.001");
    assert!(parse_citygml_display(
        wrong_crs.as_bytes(),
        &options,
        CityGmlDisplaySource::ViennaLod21
    )
    .is_err());
}
