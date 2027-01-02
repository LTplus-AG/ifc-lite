// SPDX-License-Identifier: MPL-2.0
//! #16159: a far item that fails costs no more than a near one.
//!
//! An item beyond the RTC threshold is meshed in its element frame. In the
//! styled walk its failure is the recorded drop it is in any other frame: the
//! items beside it are drawn, and it is counted once.
use super::*;
use crate::resource::{ExecutionAccount, ExecutionPolicy, ProgramStop, ResourceLimits};
use crate::Error;

const GOOD: u32 = 20;
const BAD: u32 = 40;
const PRODUCT: u32 = 100;
/// Metres, on the Swiss grid.
const FAR: [f64; 3] = [2_683_141.0, 1_247_913.0, 12.0];

/// A 4 x 0.3 x 3 m extrusion `#id` (records up to `id + 3`) at `at`.
fn extrusion(id: u32, at: [f64; 3], depth: &str) -> String {
    format!(
        "#{id}=IFCEXTRUDEDAREASOLID(#{},#{},#5,{depth});#{}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.3);\
         #{}=IFCAXIS2PLACEMENT3D(#{},$,$);#{}=IFCCARTESIANPOINT(({:?},{:?},{:?}));",
        id + 1, id + 2, id + 1, id + 2, id + 3, id + 3, at[0], at[1], at[2],
    )
}

/// The failing item `#BAD` at `at`, by the kind whose count it raises. Each
/// has a first vertex that reads, so the far one is taken for a far item.
fn failing(kind: &str, at: [f64; 3]) -> String {
    match kind {
        // A solid of no height.
        "IfcExtrudedAreaSolid" => extrusion(BAD, at, "0."),
        // A second point beyond the range of a mesh.
        "IfcTriangulatedFaceSet" => format!(
            "#{BAD}=IFCTRIANGULATEDFACESET(#41,$,.F.,((1,2,3)),$);\
             #41=IFCCARTESIANPOINTLIST3D((({:?},{:?},{:?}),(1.E39,0.,0.),({:?},0.,0.)),$);",
            at[0], at[1], at[2], at[0],
        ),
        other => unreachable!("{other}"),
    }
}

fn model(kind: &str, at: [f64; 3], order: [u32; 2]) -> String {
    format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCLOCALPLACEMENT($,#2);\
         #5=IFCDIRECTION((0.,0.,1.));{}{}\
         #90=IFCSHAPEREPRESENTATION($,'Body','SolidModel',(#{},#{}));#91=IFCPRODUCTDEFINITIONSHAPE($,$,(#90));\
         #{PRODUCT}=IFCWALL('0000000000000000000001',$,$,$,$,#3,#91,$);",
        extrusion(GOOD, at, "3."), failing(kind, at), order[0], order[1],
    )
}

fn router(at: [f64; 3]) -> GeometryRouter {
    let mut router = GeometryRouter::with_scale(1.0);
    router.set_rtc_offset((at[0], at[1], at[2]));
    router
}

/// Whether the walk is about to mesh, or is meshing, the failing item in its
/// element frame.
fn at_far_failure(control: &ProductControl<'_>) -> bool {
    matches!(&control.action, Action::Cache { item, raw: true } if item.id == BAD)
}

struct Walked {
    /// Item and triangles of every sub-mesh.
    drawn: Result<Vec<(u32, usize)>>,
    /// The failing item was meshed in its element frame (stepped walks only).
    far: bool,
    /// The drops counted, by type.
    dropped: Vec<(String, u64)>,
}

/// The styled walk of the product, run in place or step by step. `stop` is
/// cancelled between the far item's failure and its acceptance.
fn walk(text: &str, at: [f64; 3], in_place: bool, stop: Option<&ExecutionAccount>) -> Walked {
    let router = router(at);
    let mut decoder = EntityDecoder::new(text);
    let wall = decoder.decode_by_id(PRODUCT).unwrap();
    let mut control = ProductControl::styled(&wall, false, None, SourceHygiene::Watertight);
    let mut far = false;
    if in_place {
        control.run(&router, &mut decoder).unwrap();
    }
    while control.stage().unwrap().is_some() {
        let failing = at_far_failure(&control);
        far |= failing;
        let reply = control.execute(&router, &mut decoder).unwrap();
        if failing && matches!(&reply, ProductReply::Cache(CacheReply::Item { .. })) {
            if let Some(account) = stop {
                account.cancel();
            }
        }
        control.accept(reply, &router);
    }
    let drawn = control.take_result().unwrap().map(|output| match output {
        ProductOutput::Styled(parts) => {
            parts.parts.iter().map(|part| (part.sub.geometry_id, part.sub.mesh.triangle_count())).collect()
        }
        _ => unreachable!("a styled walk"),
    });
    Walked { drawn, far, dropped: router.take_unsupported_items().into_iter().collect() }
}

#[test]
fn issue_16159_a_far_item_that_fails_keeps_its_siblings_and_counts_once() {
    for kind in ["IfcExtrudedAreaSolid", "IfcTriangulatedFaceSet"] {
        for order in [[GOOD, BAD], [BAD, GOOD]] {
            for (at, far) in [([0.0; 3], false), (FAR, true)] {
                let text = model(kind, at, order);
                let name = format!("{kind}, order {order:?}, far {far}");
                for in_place in [false, true] {
                    let walked = walk(&text, at, in_place, None);
                    let name = format!("{name}, in place {in_place}");
                    assert_eq!(walked.far, far && !in_place, "{name}: premise, the frame of the failing item");
                    assert_eq!(walked.drawn.expect(&name), [(GOOD, 12)], "{name}");
                    assert_eq!(walked.dropped, [(kind.to_string(), 1)], "{name}");
                }
            }
        }
    }
}

/// A stop is no failure of the item: it ends the product, and nothing is
/// counted as dropped.
#[test]
fn issue_16159_a_stop_at_a_far_item_still_ends_the_product() {
    for order in [[GOOD, BAD], [BAD, GOOD]] {
        let account = ExecutionAccount::new(ExecutionPolicy::Bounded(ResourceLimits::default()));
        let text = model("IfcExtrudedAreaSolid", FAR, order);
        let Walked { drawn, far, dropped } = account.scope(|| walk(&text, FAR, false, Some(&account)));
        assert!(far, "{order:?}: premise, the far item is reached");
        assert!(matches!(drawn, Err(Error::ProgramStopped(ProgramStop::Cancelled))), "{order:?}: {drawn:?}");
        assert!(dropped.is_empty(), "{order:?}: {dropped:?}");
    }
}
