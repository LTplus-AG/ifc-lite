// SPDX-License-Identifier: MPL-2.0
//! A full parse abandoned by its HTTP deadline must stop its native work, not
//! keep the admission slot until the whole model has been meshed.

use super::cache_keys::request_cache_key;
use super::json_tests::multipart_body;
use super::worker_thread_tests::{record_event_threads, threads_that_logged};
use super::ParseQuery;
use crate::admission::{Admission, AdmissionCfg};
use crate::config::Config;
use crate::services::cache::DiskCache;
use crate::{build_router, AppState};
use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use ifc_lite_processing::TessellationQuality;
use std::fmt::Write as _;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tower::ServiceExt;

const CACHE_MISS: &str = "Cache MISS - processing";

/// Walls, each cut by its own opening, so meshing dominates the parse.
fn slow_model(walls: usize, project: &str) -> String {
    let mut ifc = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('cancel'),'2;1');\n\
         FILE_NAME('cancel.ifc','2026-12-14T00:00:00',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'{project}',$,$,$,$,(#2),#3);\n\
         #2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);\n\
         #3=IFCUNITASSIGNMENT((#6,#7));\n#4=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #5=IFCAXIS2PLACEMENT3D(#4,$,$);\n#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n#8=IFCDIRECTION((0.,0.,1.));\n\
         #9=IFCCARTESIANPOINT((0.,0.));\n#10=IFCAXIS2PLACEMENT2D(#9,$);\n\
         #11=IFCRECTANGLEPROFILEDEF(.AREA.,$,#10,4.0,0.2);\n\
         #12=IFCEXTRUDEDAREASOLID(#11,#5,#8,3.0);\n\
         #13=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#12));\n\
         #14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
         #15=IFCCIRCLEPROFILEDEF(.AREA.,$,#10,0.5);\n\
         #16=IFCEXTRUDEDAREASOLID(#15,#5,#8,3.0);\n\
         #17=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#16));\n\
         #18=IFCPRODUCTDEFINITIONSHAPE($,$,(#17));\n",
    );
    for i in 0..walls {
        let p = 100 + i * 6;
        let (x, y) = ((i % 100) as f64 * 5.0, (i / 100) as f64 * 5.0);
        writeln!(
            ifc,
            "#{p}=IFCCARTESIANPOINT(({x:.1},{y:.1},0.));\n\
             #{a}=IFCAXIS2PLACEMENT3D(#{p},$,$);\n\
             #{l}=IFCLOCALPLACEMENT($,#{a});\n\
             #{w}=IFCWALL('W{i:021}',$,'W',$,$,#{l},#14,$,$);\n\
             #{o}=IFCOPENINGELEMENT('O{i:021}',$,'O',$,$,#{l},#18,$,$);\n\
             #{v}=IFCRELVOIDSELEMENT('V{i:021}',$,$,$,#{w},#{o});",
            a = p + 1,
            l = p + 2,
            w = p + 3,
            o = p + 4,
            v = p + 5,
        )
        .unwrap();
    }
    ifc.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    ifc
}

async fn one_slot_state(label: &str) -> AppState {
    let dir = std::env::temp_dir().join(format!(
        "ifc-lite-server-cancel-{}-{label}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    AppState {
        cache: Arc::new(DiskCache::new(dir.to_str().unwrap()).await),
        config: Arc::new(Config::from_env()),
        admission: Arc::new(Admission::new(AdmissionCfg {
            max_concurrent_parses: 1,
            mem_budget_bytes: 0,
            queue_depth: 1,
            queue_timeout: Duration::from_secs(600),
            shed_pct: 100,
        })),
        data_model_in_flight: Arc::new(crate::in_flight::InFlightKeys::default()),
    }
}

fn parse_request(model: &str) -> Request<Body> {
    let (content_type, body) = multipart_body(model.as_bytes());
    Request::builder()
        .method("POST")
        .uri("/api/v1/parse")
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(body))
        .unwrap()
}

/// Security finding acf_8d4e6f00fe2504cb1ed1f0782585637f.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn abandoned_full_parse_stops_native_work_and_frees_its_slot() {
    record_event_threads();
    let complete_model = slow_model(2_000, "complete");
    let started = Instant::now();
    let response = build_router(one_slot_state("complete").await)
        .oneshot(parse_request(&complete_model))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let full_parse = started.elapsed();

    // What a TimeoutLayer or a disconnect does: drop the handler future while
    // its blocking parse holds the only admission slot.
    let model = slow_model(2_000, "abandoned");
    let cache_key = request_cache_key(
        model.as_bytes(),
        &ParseQuery::default(),
        TessellationQuality::default(),
    );
    let state = one_slot_state("abandoned").await;
    let mut request = Box::pin(build_router(state.clone()).oneshot(parse_request(&model)));
    let parsing = tokio::time::timeout(full_parse, async {
        while threads_that_logged(CACHE_MISS, &cache_key).is_empty() {
            tokio::select! {
                _ = &mut request => panic!("the parse finished before it could be abandoned"),
                _ = tokio::time::sleep(Duration::from_millis(1)) => {}
            }
        }
    })
    .await;
    assert!(parsing.is_ok(), "the parse never reached its blocking task");
    tokio::time::sleep(full_parse / 10).await;
    drop(request);
    let abandoned = Instant::now();

    let _slot = state.admission.acquire(0).await.unwrap();
    let released = abandoned.elapsed();
    assert!(
        released < full_parse / 2,
        "the abandoned parse held its slot for {released:?}; a complete parse takes {full_parse:?}",
    );
}
