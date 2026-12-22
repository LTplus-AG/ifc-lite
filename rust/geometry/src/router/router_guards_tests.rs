// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048 (A089): crate-internal router guards. Included by the existing
//! `router::tests` module, so a production-only revert still runs them.

use crate::processors::texture::{ImageTextureRef, TextureAttachment, TextureSource};
use crate::router::frame_parts::SourceParts;
use crate::router::transforms::cut_frame::CutFrame;
use crate::{GeometryRouter, Mesh};
use ifc_lite_core::EntityDecoder;

/// A raw face set 5 000 km out: the model RTC brings it near.
const FAR_FACE_SET: &str = "#1=IFCCARTESIANPOINTLIST3D(((5000000.,0.,0.),(5000000.01,0.,0.),(5000000.,0.01,0.)),$);\
    #2=IFCTRIANGULATEDFACESET(#1,$,.T.,((1,2,3)),$);";

/// A NaN model offset passed the precision test (`f64::max` drops the NaN)
/// and was subtracted from every vertex.
#[test]
fn issue_14048_non_finite_offset_takes_no_raw_rebase() {
    let mut router = GeometryRouter::with_scale_and_local_frame(1.0, false);
    router.set_rtc_offset((5_000_000.0, 0.0, 0.0));
    let mut decoder = EntityDecoder::new(FAR_FACE_SET);
    let item = decoder.decode_by_id(2).unwrap();
    for own_anchor in [false, true] {
        let finite = router.raw_item_rebase(&item, &mut decoder, (5_000_000.0, 0.0, 0.0), own_anchor);
        assert!(finite.is_some(), "control: own_anchor={own_anchor} rebases by the model RTC");
        for offset in [(f64::NAN, 0.0, 0.0), (0.0, f64::NAN, 0.0), (f64::INFINITY, 0.0, 0.0)] {
            let rebase = router.raw_item_rebase(&item, &mut decoder, offset, own_anchor);
            assert!(rebase.is_none(), "own_anchor={own_anchor} {offset:?}: {rebase:?}");
        }
    }
}

/// A site placement at `x` (metres), turned 45 degrees, holding wall #10.
fn site_and_wall(x: &str) -> String {
    format!(
        "#1=IFCCARTESIANPOINT(({x},{x},0.));#2=IFCDIRECTION((0.,0.,1.));\
         #3=IFCDIRECTION((0.7071067811865476,0.7071067811865476,0.));#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\
         #5=IFCLOCALPLACEMENT($,#4);#6=IFCSITE('s',$,$,$,$,#5,$,$,.ELEMENT.,$,$,$,$,$);\
         #7=IFCCARTESIANPOINT((0.,0.,0.));#8=IFCAXIS2PLACEMENT3D(#7,$,$);#9=IFCLOCALPLACEMENT(#5,#8);\
         #10=IFCWALL('w',$,$,$,$,#9,$,$,$);"
    )
}

/// The frame chosen for a site at `x` file units of `unit` metres.
fn chosen_frame(x: &str, unit: f64) -> CutFrame {
    let source = site_and_wall(x);
    let router = GeometryRouter::with_scale(unit);
    let mut decoder = EntityDecoder::new(&source);
    let wall = decoder.decode_by_id(10).unwrap();
    let mut frame = CutFrame::Unchosen;
    frame.choose(&wall, true, &router, &mut decoder);
    frame
}

/// A finite root whose inverse overflows: the frame is left through that
/// inverse (an opening with no placement), so it must not be chosen. A
/// placement that large is refused when it is read, so the length unit takes
/// the root to 1.5e308 m; the same placement in metres is chosen.
#[test]
fn issue_14048_root_frame_with_a_non_finite_inverse_is_not_chosen() {
    assert!(
        matches!(chosen_frame("1000.", 1.0), CutFrame::Root { .. }),
        "control: a moving site root is chosen"
    );
    assert!(
        matches!(chosen_frame("3.E38", 1.0), CutFrame::Root { .. }),
        "control: the placement is admitted"
    );
    assert!(matches!(chosen_frame("3.E38", 5e269), CutFrame::Outer));
}

fn textured_part() -> (Mesh, Vec<f32>, TextureAttachment) {
    let mut mesh = Mesh::new();
    mesh.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    mesh.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    mesh.indices = vec![0, 1, 2];
    let source = TextureSource::Image(ImageTextureRef { url: "a.png".into(), repeat_s: true, repeat_t: true });
    (mesh, vec![0.0; 6], TextureAttachment { texture_id: 1, source })
}

/// The type map's output parts are retained output: their headers are
/// admitted under an active account, as `SourceParts::into_parts` admits its own.
#[test]
fn issue_14048_type_map_output_headers_are_admitted() {
    use crate::resource::{ExecutionAccount, ExecutionPolicy, ResourceLimits};
    let router = GeometryRouter::new();
    let finish = |bytes: usize| {
        let limits = ResourceLimits { live_bytes: Some(bytes as u64), ..Default::default() };
        ExecutionAccount::new(ExecutionPolicy::Bounded(limits))
            .scope(|| router.finish_type_map(SourceParts::default(), vec![textured_part()], None).map(|parts| parts.len()))
    };
    assert_eq!(finish(1 << 20).unwrap(), 1, "control: a generous account admits the part");
    // Room for the untextured walk's own header and nothing more.
    assert!(finish(std::mem::size_of::<Mesh>() + 8).is_err(), "the output header must be admitted");
}

#[cfg(feature = "retained-runtime")]
mod exact_mesh_items {
    use super::*;

    /// Map #100 under `items`; `extra` declares what they reference.
    fn model(items: &str, extra: &str) -> String {
        format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCCARTESIANPOINT((1.,0.,0.));\
             #4=IFCPOLYLINE((#1,#3));#5=IFCBLOCK(#2,1.,1.,1.);#6=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);\
             #100=IFCREPRESENTATIONMAP(#2,#101);#101=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',({items}));{extra}"
        )
    }

    fn answer(source: &str) -> Option<bool> {
        let mut decoder = EntityDecoder::new(source);
        GeometryRouter::new().type_map_has_exact_mesh_items(100, &mut decoder)
    }

    /// `levels` maps chained below #100 by mapped items; the last holds `leaf`.
    fn chain(levels: u32, leaf: &str) -> String {
        let mut extra = String::new();
        for level in 1..=levels {
            let (map, rep, item) = (1000 + 3 * level, 1001 + 3 * level, 1002 + 3 * level);
            let inner = if level == levels { leaf.to_string() } else { format!("#{}", 1002 + 3 * (level + 1)) };
            extra += &format!(
                "#{map}=IFCREPRESENTATIONMAP(#2,#{rep});#{rep}=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',({inner}));\
                 #{item}=IFCMAPPEDITEM(#{map},#6);"
            );
        }
        model("#1005", &extra)
    }

    #[test]
    fn issue_14048_curve_only_and_meshable_maps_keep_their_answers() {
        assert_eq!(answer(&model("#4", "")), Some(false), "a curve-only map has nothing exact meshes");
        assert_eq!(answer(&model("#4,#5", "")), Some(true));
        // A map reached on two paths is shared, not cyclic.
        let shared = "#200=IFCREPRESENTATIONMAP(#2,#201);#201=IFCSHAPEREPRESENTATION($,'Body','Curve',(#4));\
            #202=IFCMAPPEDITEM(#200,#6);#203=IFCMAPPEDITEM(#200,#6);";
        assert_eq!(answer(&model("#202,#203", shared)), Some(false));
        assert_eq!(answer(&chain(32, "#4")), Some(false), "32 mapped levels are within the exact walk's depth");
    }

    /// A fault the exact walk reports keeps the map a candidate (`None`), so
    /// the retained walk reports it too; these answered "nothing to mesh".
    #[test]
    fn issue_14048_faulty_curve_only_maps_stay_candidates() {
        let cycle = "#102=IFCMAPPEDITEM(#100,#6);";
        assert_eq!(answer(&model("#4,#102", cycle)), None, "a map inside itself is a cycle");
        assert_eq!(answer(&chain(33, "#4")), None, "33 mapped levels exceed MAX_MAPPED_ITEM_DEPTH");
        let dangling_origin = model("#4", "").replace("#100=IFCREPRESENTATIONMAP(#2,", "#100=IFCREPRESENTATIONMAP(#999,");
        assert_eq!(answer(&dangling_origin), None, "an unreadable MappingOrigin");
    }
}
