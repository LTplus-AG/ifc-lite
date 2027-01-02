// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Roofs that are bent by the rounding of their published coordinates.
use ifc_lite_city_model::{parse_citygml, CityModel, ParseOptions};

/// A building whose roofs have these exterior rings, each written as in a `posList`.
fn city(roofs: &[String]) -> CityModel {
    let members: String = roofs
        .iter()
        .map(|ring| {
            format!("<g:surfaceMember><g:Polygon><g:exterior><g:LinearRing><g:posList>{ring}</g:posList></g:LinearRing></g:exterior></g:Polygon></g:surfaceMember>")
        })
        .collect();
    let source = format!(
        r#"<c:CityModel xmlns:c="http://www.opengis.net/citygml/1.0" xmlns:b="http://www.opengis.net/citygml/building/1.0" xmlns:g="http://www.opengis.net/gml"><g:boundedBy><g:Envelope srsName="urn:adv:crs:ETRS89_UTM33*DE_DHHN2016_NH" srsDimension="3"/></g:boundedBy><c:cityObjectMember><b:Building g:id="building"><b:boundedBy><b:RoofSurface><b:lod2MultiSurface><g:MultiSurface>{members}</g:MultiSurface></b:lod2MultiSurface></b:RoofSurface></b:boundedBy></b:Building></c:cityObjectMember></c:CityModel>"#
    );
    parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap()
}

/// A 10 m square roof, level but for one corner at the height `corner`.
fn square(corner: &str) -> String {
    format!("391700.000 5819600.000 30.000 391710.000 5819600.000 30.000 391710.000 5819610.000 {corner} 391700.000 5819610.000 30.000 391700.000 5819600.000 30.000")
}

fn codes(model: &CityModel) -> Vec<&str> {
    model.diagnostics.iter().map(|d| d.code.as_str()).collect()
}

fn points(ring: &str) -> Vec<[f64; 3]> {
    let values: Vec<f64> = ring.split_whitespace().map(|v| v.parse().unwrap()).collect();
    let mut points: Vec<[f64; 3]> = values.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect();
    points.pop();
    points
}

/// Twice the area that three points cover in plan, positive if they turn left.
fn turn([a, b, c]: [[f64; 3]; 3]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

/// The one roof is kept as a note, with its vertices in place and its whole area.
fn assert_drawn(ring: &str) {
    let model = city(&[ring.to_owned()]);
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(codes(&model), ["surface_quantization_accepted"]);
    assert_eq!(model.diagnostics[0].object_id.as_deref(), Some("building"));

    let (feature, source) = (&model.features[0], points(ring));
    assert_eq!(feature.mesh.parts.len(), 1);
    let drawn: Vec<[f64; 3]> = feature
        .mesh
        .positions
        .chunks_exact(3)
        .map(|p| std::array::from_fn(|k| feature.origin[k] + f64::from(p[k])))
        .collect();
    assert_eq!(drawn.len(), source.len());
    for (is, was) in drawn.iter().zip(&source) {
        assert!((0..3).all(|k| (is[k] - was[k]).abs() < 1e-5), "{is:?} was {was:?}");
    }
    let outline: f64 = (2..source.len()).map(|i| turn([source[0], source[i - 1], source[i]])).sum();
    let covered: f64 = feature
        .mesh
        .indices
        .chunks_exact(3)
        .map(|t| turn([0, 1, 2].map(|k| drawn[t[k] as usize])).abs())
        .sum();
    assert!((covered - outline.abs()).abs() < 1e-3 * outline.abs(), "{covered} of {outline}");
}

#[test]
fn a_roof_bent_by_a_millimetre_is_kept_as_published() {
    assert_drawn(&square("30.001"));
}

/// Berlin LoD2 (dl-de/zero-2-0), tile 391_5819, west of Rathausbrücke, 339 m².
/// The normal of its outline alone puts its vertices 1.14 mm apart, but another
/// plane passes all of them within the rounding.
#[test]
fn a_roof_that_only_a_better_plane_explains_is_kept() {
    assert_drawn("391847.091 5819775.283 55.580 391849.563 5819776.895 55.563 391858.744 5819782.879 55.502 391851.952 5819793.352 55.502 391840.920 5819786.196 55.575 391836.888 5819783.580 55.602 391829.425 5819778.739 55.653 391829.220 5819778.606 55.654 391836.045 5819768.083 55.654 391847.091 5819775.283 55.580");
}

/// From the same tile, 374 m². Four of its vertices lie along one eave, and a
/// triangle between them, 0.3 mm wide, faces away from the roof.
#[test]
fn a_sliver_along_an_eave_does_not_cost_the_roof() {
    assert_drawn("391707.517 5819611.804 39.849 391713.834 5819603.934 40.337 391716.966 5819600.032 40.579 391731.766 5819581.594 41.721 391735.444 5819577.012 42.005 391737.902 5819599.948 45.083 391707.517 5819611.804 39.849");
}

#[test]
fn a_bend_that_the_decimals_do_not_explain_is_reported() {
    let cases = [
        ("bent by 5 mm, written in millimetres", square("30.005")),
        ("bent by 1 mm, written in tenths of a millimetre", square("30.0010")),
        ("bent by 1 cm, written in centimetres", "0.00 0.00 30.00 10.00 0.00 30.00 10.00 10.00 30.01 0.00 10.00 30.00 0.00 0.00 30.00".to_owned()),
        ("an exponent hides the decimals", square("3.0001e1")),
    ];
    for (what, ring) in cases {
        let model = city(&[ring]);
        assert!(!model.complete, "{what}");
        assert_eq!(codes(&model), ["surface_refused", "empty_geometry"], "{what}");
        assert!(model.features[0].mesh.indices.is_empty(), "{what}");
    }
}

/// At most 1,000 problems are listed. Notes on kept roofs take none of those places.
#[test]
fn notes_do_not_crowd_out_a_problem() {
    let mut roofs = vec![square("30.001"); 1000];
    roofs.push(square("30.005"));
    let model = city(&roofs);
    assert!(!model.complete);
    let count = |code: &str| codes(&model).iter().filter(|&&c| c == code).count();
    assert_eq!(count("surface_quantization_accepted"), 1000);
    assert_eq!(count("surface_refused"), 1);
    assert_eq!(count("diagnostics_not_listed"), 0);
}
