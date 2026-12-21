// SPDX-License-Identifier: MPL-2.0
//! #7955 M9: exercise the public streaming API from its owning module.
use wasm_bindgen::{prelude::*, JsCast};
use wasm_bindgen_test::*;
const MIXED: &[u8] = include_bytes!("../../../geometry/tests/fixtures/issue_6446_mapped_source_frames.ifc");
// cli-retained-coverage.tsv: its one product, #225, refuses operation_unsupported.
const CSG: &[u8] = include_bytes!("../../../geometry/tests/fixtures/bath_csg_solid.ifc");

fn get(value: &JsValue, key: &str) -> JsValue {
    js_sys::Reflect::get(value, &key.into()).unwrap()
}

/// Every event the callback saw, and the run's returned summary.
async fn run(session: &mut super::RetainedModelSession, bytes: &[u8], id: u32) -> (Vec<JsValue>, JsValue) {
    use std::{cell::RefCell, rc::Rc};
    let events = Rc::new(RefCell::new(Vec::new()));
    let captured = events.clone();
    let callback = Closure::<dyn FnMut(JsValue)>::new(move |value| captured.borrow_mut().push(value));
    let options = js_sys::Object::new();
    js_sys::Reflect::set(&options, &"detail".into(), &"shape".into()).unwrap();
    js_sys::Reflect::set(&options, &"ids".into(), &js_sys::Uint32Array::from([id].as_slice())).unwrap();
    let summary = session.run(bytes.to_vec(), options.unchecked_into(), callback.as_ref().unchecked_ref()).await.unwrap();
    let events = events.borrow().clone();
    (events, summary.into())
}

#[track_caller]
fn assert_start(event: &JsValue, id: u32) {
    assert_eq!(get(event, "kind").as_string().as_deref(), Some("start"));
    assert_eq!(js_sys::Uint32Array::new(&get(event, "candidateIds")).to_vec(), [id]);
}

#[track_caller]
fn assert_counts(summary: &JsValue, published: u32, refused: u32) {
    let count = |key| get(summary, key).as_f64();
    assert_eq!(
        (count("candidates"), count("published"), count("refused")),
        (Some(f64::from(published + refused)), Some(f64::from(published)), Some(f64::from(refused))),
        "run summary",
    );
}

#[wasm_bindgen_test(async)]
async fn retained_browser_m9_session_announces_and_publishes_orphan_type() {
    // One session, a published product then a refused one: the reused peer
    // must report each outcome and count it in that run's summary.
    let mut session = super::RetainedModelSession::new();
    let (events, summary) = run(&mut session, MIXED, 105).await;
    assert_eq!(events.len(), 2);
    assert_start(&events[0], 105);
    assert_eq!(get(&events[1], "kind").as_string().as_deref(), Some("published"));
    let actual = crate::retained_browser::m9_parity_tests::measure(&events[1]).unwrap();
    assert_eq!(get(&actual, "id").as_f64(), Some(105.));
    assert!((get(&actual, "volume").as_f64().unwrap() - 6.).abs() <= 1e-9);
    assert_counts(&summary, 1, 0);

    let (events, summary) = run(&mut session, CSG, 225).await;
    assert_eq!(events.len(), 2);
    assert_start(&events[0], 225);
    let refused = &events[1];
    assert_eq!(get(refused, "kind").as_string().as_deref(), Some("refused"));
    assert_eq!(get(refused, "status").as_string().as_deref(), Some("refused"));
    assert_eq!(get(refused, "expressId").as_f64(), Some(225.));
    assert_eq!(get(refused, "code").as_string().as_deref(), Some("operation_unsupported"));
    assert_counts(&summary, 0, 1);
}
