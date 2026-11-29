// SPDX-License-Identifier: MPL-2.0
use crate::voids_common::production::build_void_index_like_production;
use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};

pub(super) fn fixture_host(content: &str, expect_rtc: bool) -> (Mesh, GeometryRouter) {
    let voids = build_void_index_like_production(content);
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let entity = decoder.decode_by_id(100).unwrap();
    let mut router = GeometryRouter::with_scale(1.0);
    let rtc = router
        .detect_rtc_offset_for_file(content.as_bytes(), &mut decoder)
        .expect("the fixture has a usable placement")
        .offset();
    assert_eq!(rtc != (0.0, 0.0, 0.0), expect_rtc, "unexpected RTC for the fixture");
    router.set_rtc_offset(rtc);
    // Measure in the production RTC frame so folding a far world origin
    // back into f32 positions does not reintroduce quantization.
    let mesh = router
        .process_element_with_voids(&entity, &mut decoder, &voids)
        .expect("the wall meshes");
    (mesh, router)
}

/// Expected volume of `wall_with_finish`: 2.4 m³ of core, a 12 mm finish
/// over `length` m, less the finish inside the recess at x in [1, 2].
pub(super) fn finish_wall_volume(length: f64) -> f64 {
    4.0 * 3.0 * 0.2 + length * 3.0 * 0.012 - (length - 1.0).clamp(0.0, 1.0) * 0.012
}
