// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! ePSet placement numbers stored as text (#14048). `IFCLABEL('160073.5')`
//! read as an easting of zero here and as 160073.5 in the TypeScript twin.
//! The shared vectors in `fixtures/georef_vectors.json` hold both readers to
//! the ordinary cases; these cover the edges of what counts as a number.

use ifc_lite_core::{EntityDecoder, GeoRefExtractor, GeoRefSource, GeoReference};

/// An `ePSet_MapConversion` whose Eastings is `value`, under a named CRS.
fn read(value: &str) -> GeoReference {
    let content = format!(
        "DATA;\n#10=IFCPROPERTYSINGLEVALUE('Eastings',$,{value},$);\n\
         #11=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(2000.),$);\n\
         #12=IFCPROPERTYSET('0aaaaaaaaaaaaaaaaaaaaa',$,'ePSet_MapConversion',$,(#10,#11));\n\
         #20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:7415'),$);\n\
         #21=IFCPROPERTYSET('0bbbbbbbbbbbbbbbbbbbbb',$,'ePSet_ProjectedCRS',$,(#20));\nENDSEC;\n"
    );
    let types = GeoRefExtractor::scan_candidates(content.as_bytes());
    GeoRefExtractor::extract(&mut EntityDecoder::new(&content), &types)
        .expect("decode ok")
        .expect("the CRS name alone is a georeference")
}

#[test]
fn a_text_easting_places_the_model() {
    for (value, easting) in [
        ("IFCLABEL('160073.5')", 160073.5),
        ("IFCTEXT(' +1.6E5 ')", 160000.0),
        ("'.5'", 0.5),
        ("IFCLABEL('-7')", -7.0),
    ] {
        let geo = read(value);
        assert_eq!(
            geo.source,
            Some(GeoRefSource::EPSetMapConversion),
            "{value}"
        );
        assert_eq!((geo.eastings, geo.northings), (easting, 2000.0), "{value}");
    }
}

/// Text that only starts like a number, or overflows, refuses the placement
/// whole, as the numeric `IFCLENGTHMEASURE(1.E400)` does.
#[test]
fn a_text_easting_that_is_not_one_finite_number_is_refused() {
    for text in [
        "1.52.3", "1.5abc", "160073,5", "1.E400", "-1.E400", ".5.", "Infinity",
    ] {
        let geo = read(&format!("IFCLABEL('{text}')"));
        assert_eq!(geo.source, None, "{text}");
        assert_eq!((geo.eastings, geo.northings), (0.0, 0.0), "{text}");
        assert_eq!(geo.crs_name.as_deref(), Some("EPSG:7415"), "{text}");
    }
}

/// Text that is no number at all is an unset member, as before.
#[test]
fn a_non_numeric_text_easting_is_unset() {
    for text in ["unknown", "-", ".", "nan", "E5"] {
        let geo = read(&format!("IFCLABEL('{text}')"));
        assert_eq!(geo.source, Some(GeoRefSource::EPSetMapConversion), "{text}");
        assert_eq!((geo.eastings, geo.northings), (0.0, 2000.0), "{text}");
    }
}
