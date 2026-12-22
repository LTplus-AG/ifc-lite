// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The file window ends when its median is decided, and not one vote earlier.
use super::*;

/// `near` walls at the origin, then `far` walls at survey coordinates. The
/// shape of the wall at position `n` is record `1000 + n`.
fn walls(near: usize, far: usize) -> String {
    let mut model = String::from(
        "#1=IFCSHAPEREPRESENTATION($,'Body','Brep',(#2));#2=IFCCARTESIANPOINT((1.,2.,3.));\
        #3=IFCSHAPEREPRESENTATION($,'Body','Brep',(#4));#4=IFCCARTESIANPOINT((2600000.,1200000.,400.));",
    );
    for n in 0..near + far {
        let (wall, shape, body) = (100 + n, 1000 + n, if n < near { 1 } else { 3 });
        model += &format!(
            "#{wall}=IFCWALL('g',$,$,$,$,$,#{shape},$);#{shape}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{body}));"
        );
    }
    model
}

#[test]
fn the_window_ends_once_near_votes_decide_the_median() {
    let model = walls(26, 24);
    let mut decoder = EntityDecoder::new(&model);
    let anchor = GeometryRouter::new().detect_rtc_anchor_for_file(model.as_bytes(), &mut decoder);
    assert_eq!(anchor, Some((0.0, 0.0, 0.0)));
    assert!(decoder.get_cached(1025).is_some(), "the 26th vote is read");
    assert!(decoder.get_cached(1026).is_none(), "the 27th cannot change the verdict");
}

#[test]
fn half_a_window_of_near_votes_leaves_the_median_open() {
    let model = walls(25, 25);
    let mut decoder = EntityDecoder::new(&model);
    let anchor = GeometryRouter::new().detect_rtc_anchor_for_file(model.as_bytes(), &mut decoder);
    assert_eq!(anchor, Some((2600000.0, 1200000.0, 400.0)));
}
