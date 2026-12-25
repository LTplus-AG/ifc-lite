// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tokens in any case (#14048). A `.milli.` metre meshed 1000 times too
//! large here while the TypeScript twin read 0.001. The shared vectors hold the
//! length scale, the display symbols and the georeference to the same answer;
//! this file covers the plane-angle scale and the streaming readers, which have
//! no vectors.

use ifc_lite_core::{
    extract_length_unit_scale, extract_plane_angle_to_radians, try_extract_length_unit_scale,
    try_extract_plane_angle_to_radians, EntityDecoder,
};

const FILE: &str = "ISO-10303-21;
HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('guid',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LengthUnit.,.milli.,.METRE.);
#4=IFCSIUNIT(*,.PlaneAngleUnit.,.Centi.,.RADIAN.);
ENDSEC;
END-ISO-10303-21;
";

#[test]
fn the_length_scale_agrees_in_streaming_and_full_reads() {
    let mut decoder = EntityDecoder::new(FILE);
    assert_eq!(extract_length_unit_scale(&mut decoder, 1).unwrap(), 0.001);
    assert_eq!(try_extract_length_unit_scale(&mut decoder, 1), Some(0.001));
}

#[test]
fn the_plane_angle_scale_agrees_in_streaming_and_full_reads() {
    let mut decoder = EntityDecoder::new(FILE);
    assert_eq!(
        extract_plane_angle_to_radians(&mut decoder, 1).unwrap(),
        0.01
    );
    assert_eq!(
        try_extract_plane_angle_to_radians(&mut decoder, 1),
        Some(0.01)
    );
}
