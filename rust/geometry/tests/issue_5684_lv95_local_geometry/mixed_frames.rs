// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

/// Mixed item frames meet only after each has received world placement.
#[test]
fn issue_5684_mixed_item_rtc_frames_merge_after_placement() {
    let raw_points = [
        [SITE[0], SITE[1], 0.0],
        [SITE[0] + 0.5, SITE[1], 0.0],
        [SITE[0] + 0.5, SITE[1] + 0.5, 0.0],
        [SITE[0], SITE[1] + 0.5, 0.0],
    ];
    let raw_source = fixture(Shape::Brep, &raw_points, &[&[1, 2, 3, 4]], SITE, false);
    // A second representation uses its own entity IDs, but the SAME product
    // placement. Shifting all identifiers here keeps the fixture construction
    // independent of the internal number of entities each representation uses.
    let mut shifted_source = String::new();
    let mut chars = raw_source.chars().peekable();
    while let Some(ch) = chars.next() {
        shifted_source.push(ch);
        if ch == '#' {
            let mut digits = String::new();
            while chars.peek().is_some_and(char::is_ascii_digit) {
                digits.push(chars.next().unwrap());
            }
            shifted_source.push_str(&(digits.parse::<u32>().unwrap() + 2000).to_string());
        }
    }
    for (points, faces) in [
        (MEMBER_POINTS.as_slice(), MEMBER_FACES),
        (raw_points.as_slice(), &[&[1, 2, 3, 4][..]][..]),
    ] {
        let local_source = fixture(Shape::Polygonal, points, faces, SITE, false);
        let mixed = local_source.replace(
            "#1001=IFCPRODUCTDEFINITIONSHAPE($,$,(#1000));",
            "#1001=IFCPRODUCTDEFINITIONSHAPE($,$,(#1000,#3000));",
        ) + &shifted_source;
        for framed in [false, true] {
            if points[0][0] < 1_000_000.0 {
                // #6349/#6478: in the local frame and, since an RTC-far mesh is
                // framed before its f32 cast, the absolute frame too, this direct
                // item's placed frame lies ~2,600 km from the raw item's. One f32
                // mesh cannot keep both, so the single-mesh API reports the span
                // instead of rounding.
                let mut decoder = EntityDecoder::new(&mixed);
                let element = decoder.decode_by_id(1002).unwrap();
                let mut router = GeometryRouter::with_scale_and_local_frame(1.0, framed);
                router.set_rtc_offset((SITE[0], SITE[1], SITE[2]));
                let error = router
                    .process_element(&element, &mut decoder)
                    .expect_err("a 2,600 km single-mesh span must be reported, not rounded");
                assert!(error.to_string().contains("#6349"), "{error}");
                continue;
            }
            let mesh = process(&mixed, SITE, framed, false);
            let local_mesh = process(&local_source, SITE, framed, false);
            let raw_mesh = process(&raw_source, SITE, framed, false);
            assert_eq!(
                mesh.indices.len(),
                local_mesh.indices.len() + raw_mesh.indices.len()
            );
            for p in points {
                assert!(
                    mesh.positions.chunks_exact(3).any(|v| {
                        (0..3).all(|axis| {
                            (v[axis] as f64 + mesh.origin[axis] - p[axis]).abs() < 0.0005
                        })
                    }),
                    "unshifted item moved or lost precision: {p:?}"
                );
            }
            for p in raw_points {
                // One merged f32 mesh spans millions of metres. Its distant
                // bucket can incur one ULP, but must not acquire another RTC.
                assert!(
                    mesh.positions.chunks_exact(3).any(|v| {
                        (0..3).all(|axis| {
                            (v[axis] as f64 + mesh.origin[axis] - p[axis]).abs() <= 0.25
                        })
                    }),
                    "rebased item moved into a different coordinate frame: {p:?}"
                );
            }
        }
    }
}

#[test]
fn shared_brep_cache_preserves_the_local_frame_policy_10835() {
    // Between 1 km and 10 km out. Farther out both policies take the item's own
    // anchor, and their meshes no longer differ.
    let points = MEMBER_POINTS.map(|p| [p[0] + 5000.0, p[1], p[2]]);
    let source = fixture(Shape::Brep, &points, MEMBER_FACES, [0.0; 3], false);
    let cache = GeometryRouter::new_dedup_cache();
    let signatures = GeometryRouter::new_brep_signature_cache();
    let mesh = |local_frame, cache| {
        let mut decoder = EntityDecoder::new(&source);
        let mut router = GeometryRouter::with_scale_and_local_frame(1.0, local_frame);
        router.set_rtc_offset((100.0, 0.0, 0.0));
        router.enable_content_dedup_shared(cache);
        router.enable_shared_brep_signature_cache(signatures.clone());
        let item = decoder.decode_by_id(900).expect("faceted BRep");
        router.process_representation_item(&item, &mut decoder).expect("member")
    };

    let absolute = mesh(false, cache.clone());
    let shared_local = mesh(true, cache);
    let fresh_local = mesh(true, GeometryRouter::new_dedup_cache());

    assert!(!fresh_local.indices.is_empty());
    assert_ne!(absolute.origin, fresh_local.origin);
    assert_eq!(shared_local.origin, fresh_local.origin);
    assert_eq!(shared_local.positions, fresh_local.positions);
}
