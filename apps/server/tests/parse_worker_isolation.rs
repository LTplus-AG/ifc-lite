// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Against the built server binary: a parse runs in a worker process with a
//! hard memory limit, so a model that needs more than the budget leaves beside
//! it fails its own request (`413 PARSE_MEMORY_LIMIT`) and the server goes on
//! answering everyone else. Before the worker, the same parse ran inside the
//! server and allocated past the budget; in a container that is the kernel
//! OOM-killing the whole server.
//!
//! The budget is 64 MB with a 32 MB worker floor. The large model (~8 MB of
//! walls) gets what the budget has left beside it, about 56 MB, and its parse
//! needs several times that. The small one parses within its floor.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

struct Server {
    child: Child,
    port: u16,
    cache: std::path::PathBuf,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.cache);
    }
}

fn start(label: &str) -> Server {
    start_with(label, &[])
}

/// [`start`], with `env` set over the defaults.
fn start_with(label: &str, env: &[(&str, &str)]) -> Server {
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let cache = std::env::temp_dir().join(format!(
        "ifc-lite-worker-isolation-{}-{label}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&cache);
    let child = Command::new(env!("CARGO_BIN_EXE_ifc-lite-server"))
        .env("PORT", port.to_string())
        .env("CACHE_DIR", &cache)
        .env("IFC_MEM_BUDGET_MB", "64")
        .env("IFC_PARSE_MEM_MIN_MB", "32")
        .env("IFC_MEM_SHED_PCT", "0")
        .env("RUST_LOG", "warn")
        .envs(env.iter().copied())
        .stdout(Stdio::null())
        .spawn()
        .expect("start the server binary");
    let mut server = Server { child, port, cache };
    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        if TcpStream::connect(("127.0.0.1", port)).is_ok()
            && get(&server, "/api/v1/health").0 == 200
        {
            return server;
        }
        assert!(
            server.child.try_wait().unwrap().is_none(),
            "the server exited during startup"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("the server did not come up");
}

/// One HTTP/1.1 exchange: status and body.
fn exchange(server: &Server, head: &str, body: &[u8]) -> (u16, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(300)))
        .unwrap();
    stream.write_all(head.as_bytes()).unwrap();
    stream.write_all(body).unwrap();
    let mut response = Vec::new();
    stream.read_to_end(&mut response).unwrap();
    let text = String::from_utf8_lossy(&response).into_owned();
    let status = text
        .split(' ')
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let body = text
        .split_once("\r\n\r\n")
        .map(|(_, b)| b.to_string())
        .unwrap_or_default();
    (status, body)
}

fn get(server: &Server, path: &str) -> (u16, String) {
    exchange(
        server,
        &format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"),
        &[],
    )
}

fn post_model(server: &Server, path: &str, model: &str) -> (u16, String) {
    let (head, body) = multipart(path, model);
    exchange(server, &head, &body)
}

/// A `POST path` uploading `model` as multipart `file`: head and body.
fn multipart(path: &str, model: &str) -> (String, Vec<u8>) {
    const BOUNDARY: &str = "worker-isolation-boundary";
    let mut body = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"m.ifc\"\r\n\
         Content-Type: application/octet-stream\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(model.as_bytes());
    body.extend_from_slice(format!("\r\n--{BOUNDARY}--\r\n").as_bytes());
    let head = format!(
        "POST {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\
         Content-Type: multipart/form-data; boundary={BOUNDARY}\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    (head, body)
}

/// `walls` extruded walls, about 400 bytes each.
fn walls(walls: usize) -> String {
    extruded(walls, "IFCRECTANGLEPROFILEDEF(.AREA.,$,#9,1.0,0.2)", "IFCWALL")
}

/// Round columns: curved solids, whose parse peaks at a far larger multiple
/// of the model than flat walls.
fn columns(columns: usize) -> String {
    extruded(columns, "IFCCIRCLEPROFILEDEF(.AREA.,$,#9,0.2)", "IFCCOLUMN")
}

/// `count` `entity`s, each a `profile` extruded 3 m.
fn extruded(count: usize, profile: &str, entity: &str) -> String {
    let mut ifc = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('worker isolation'),'2;1');\n\
         FILE_NAME('walls.ifc','2026-12-14T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6e',$,'P',$,$,$,$,(#2),#3);\n\
         #2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);\n#3=IFCUNITASSIGNMENT((#6,#7));\n\
         #4=IFCCARTESIANPOINT((0.,0.,0.));\n#5=IFCAXIS2PLACEMENT3D(#4,$,$);\n\
         #6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n\
         #8=IFCCARTESIANPOINT((0.,0.));\n#9=IFCAXIS2PLACEMENT2D(#8,$);\n\
         #10={profile};\n#11=IFCDIRECTION((0.,0.,1.));\n",
    );
    for i in 0..count {
        let b = 100 + i * 10;
        ifc.push_str(&format!(
            "#{b}=IFCCARTESIANPOINT(({x}.,0.,0.));\n#{a}=IFCAXIS2PLACEMENT3D(#{b},$,$);\n\
             #{l}=IFCLOCALPLACEMENT($,#{a});\n#{s}=IFCEXTRUDEDAREASOLID(#10,#{a},#11,3.0);\n\
             #{r}=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#{s}));\n#{d}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{r}));\n\
             #{w}={entity}('Elem{i:017}',$,'E{i}',$,$,#{l},#{d},$,$);\n",
            x = i * 5,
            a = b + 1,
            l = b + 2,
            s = b + 3,
            r = b + 4,
            d = b + 5,
            w = b + 6,
        ));
    }
    ifc.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    ifc
}

fn assert_still_serving(server: &mut Server, after: &str) {
    assert!(
        server.child.try_wait().unwrap().is_none(),
        "the server process died after {after}"
    );
    assert_eq!(get(server, "/api/v1/health").0, 200, "health after {after}");
    let (status, body) = post_model(server, "/api/v1/parse", &walls(3));
    assert_eq!(status, 200, "a small parse after {after}: {body}");
    assert!(
        body.contains("\"meshes\""),
        "a small parse after {after} answered {body}"
    );
}

/// #13750: force the OS to refuse some of the 16 × 256 MiB stacks. Only the
/// child gets the address-space limit. Keep stdin open through its exit so
/// it cannot take the abandoned-job path instead.
#[cfg(target_os = "linux")]
#[test]
fn a_worker_without_its_large_stacks_exits_before_parsing() {
    let mut worker = Command::new("bash")
        .args(["-c", r#"ulimit -v 2097152 && exec "$1" --parse-worker"#, "worker"])
        .arg(env!("CARGO_BIN_EXE_ifc-lite-server"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = worker.stdin.take().unwrap();
    let job = br#"{"kind":"Json","query":"","cache_key":"","worker_threads":16,"initial_batch_size":1,"max_batch_size":1,"frame_bytes":8388608}"#;
    let model = walls(1);
    for bytes in [job.as_slice(), model.as_bytes()] {
        input.write_all(&(bytes.len() as u64).to_le_bytes()).unwrap();
        input.write_all(bytes).unwrap();
    }
    let output = worker.wait_with_output().unwrap();
    assert_eq!(output.status.code(), Some(88), "{}", output.status);
    assert!(output.stdout.is_empty(), "the worker emitted parse output");
}

#[test]
fn a_parse_over_its_memory_limit_fails_alone_and_the_server_keeps_serving() {
    let mut server = start("full");
    let big = walls(20_000);
    for route in ["/api/v1/parse", "/api/v1/parse/parquet"] {
        let (status, body) = post_model(&server, route, &big);
        assert_eq!(status, 413, "{route}: {body}");
        assert!(body.contains("PARSE_MEMORY_LIMIT"), "{route}: {body}");
        assert_still_serving(&mut server, route);
    }
}

#[test]
fn a_streamed_parse_over_its_memory_limit_ends_in_an_error_event() {
    let mut server = start("stream");
    let model = walls(20_000);
    let (status, body) = post_model(&server, "/api/v1/parse/parquet-stream", &model);
    assert_eq!(status, 200, "the stream starts before the parse: {body}");
    // The parse's limit, what the 64 MiB budget leaves beside the model, not
    // the worker's share of it (#13710 round 12).
    let limit_mb = 64 - (model.len() as u64).div_ceil(1 << 20);
    assert!(body.contains(&format!("the {limit_mb} MB this server allows")), "{body}");
    assert!(
        body.contains("\"type\":\"error\"") && body.contains("more than"),
        "no memory-limit error event in {body}"
    );
    assert!(
        !body.contains("\"type\":\"complete\""),
        "an over-limit parse completed: {body}"
    );
    assert_still_serving(&mut server, "the stream");
}

/// A full job whose server stops waiting (its stdin ends: the request was
/// dropped, or the server died) exits at once instead of finishing a parse
/// nobody will read (#13710 review: a worker outlived a killed server).
#[test]
fn a_full_job_whose_input_ends_exits_at_once() {
    let job = br#"{"kind":"Json","query":"","cache_key":"","worker_threads":1,"initial_batch_size":1,"max_batch_size":1,"frame_bytes":8388608}"#;
    let model = walls(20_000);
    // A binary without the worker flag starts a server instead; give it a
    // free port so it cannot collide, and the deadline below ends it.
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let mut worker = Command::new(env!("CARGO_BIN_EXE_ifc-lite-server"))
        .arg("--parse-worker")
        .env("PORT", port.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .expect("start a parse worker");
    let mut stdin = worker.stdin.take().unwrap();
    // On a thread, so a binary that never reads its input cannot block the
    // deadline below; killing it ends the write.
    std::thread::spawn(move || {
        let _ = stdin
            .write_all(&(job.len() as u64).to_le_bytes())
            .and_then(|()| stdin.write_all(job))
            .and_then(|()| stdin.write_all(&(model.len() as u64).to_le_bytes()))
            .and_then(|()| stdin.write_all(model.as_bytes()));
    });
    let deadline = Instant::now() + Duration::from_secs(30);
    let status = loop {
        if let Some(status) = worker.try_wait().unwrap() {
            break status;
        }
        if Instant::now() > deadline {
            let _ = worker.kill();
            let _ = worker.wait();
            panic!("the worker did not exit within 30 s of its input ending");
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(status.code(), Some(87), "{status}");
}

/// A request dropped mid-parse kills its worker and frees its slot at once,
/// in a real worker process (#13710; #13611 covers the inline path).
#[test]
fn a_dropped_request_kills_its_worker_and_frees_the_slot() {
    let mut server = start_with(
        "dropped",
        &[
            ("IFC_MEM_BUDGET_MB", "4096"),
            ("IFC_MAX_CONCURRENT_PARSES", "1"),
            ("IFC_ADMISSION_QUEUE_DEPTH", "0"),
            ("IFC_STREAM_IDLE_TIMEOUT_SECS", "120"),
            ("IFC_METRICS_ENABLED", "true"),
        ],
    );
    // A stream whose client reads nothing: its worker parks at its pipe once
    // the socket buffers are full (one frame in flight), so the parse holds
    // its slot until the client hangs up. That is the sync point; no timing.
    let mut stream = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
    let (head, upload) = multipart("/api/v1/parse/stream", &walls(40_000));
    stream.write_all(head.as_bytes()).unwrap();
    // The server reads the body only once it has admitted the upload.
    stream.write_all(&upload).unwrap();
    // Admitted, however slow the box. The gauge, not a refused probe: a 503
    // sent before its upload is read can be lost to the connection reset.
    let in_flight = |n: u32| get(&server, "/api/v1/metrics").1.contains(&format!("ifc_server_admission_in_flight {n}\n"));
    let admitted = Instant::now();
    while !in_flight(1) {
        assert!(admitted.elapsed() < Duration::from_secs(30), "the stream was never admitted");
        std::thread::sleep(Duration::from_millis(20));
    }
    std::thread::sleep(Duration::from_millis(500));
    assert!(in_flight(1), "a parked stream gave its slot up");
    drop(stream);
    let dropped = Instant::now();

    // Freed at once, not at the 120 s idle timeout.
    while !in_flight(0) {
        assert!(
            dropped.elapsed() < Duration::from_secs(10),
            "the dropped parse held its slot for {:?}",
            dropped.elapsed()
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    let (status, body) = post_model(&server, "/api/v1/parse", &walls(3));
    assert_eq!(status, 200, "{body}");
    assert_still_serving(&mut server, "a dropped request");
}

/// #13710 review (Astra): a parse's peak depends on its geometry. Round
/// columns peak at up to 102x the model, which 48x refused. They parse at
/// the default factor alone: the 32 MiB floor [`start_with`] sets is below
/// 128x this model, so the 1 GiB default floor does not decide it.
#[test]
fn curved_geometry_parses_under_the_default_factor() {
    let mut server = start_with("curved", &[("IFC_MEM_BUDGET_MB", "4096")]);
    let model = columns(20_000);
    for route in ["/api/v1/parse", "/api/v1/parse/parquet"] {
        let (status, body) = post_model(&server, route, &model);
        assert_eq!(status, 200, "{route}: {}", &body[..body.len().min(300)]);
    }
    assert_still_serving(&mut server, "curved geometry");
}

/// #13710 round 11: the worker cuts a stream's batches at the server's frame
/// cap, a share of the parse's limit, not at the fixed 8 MiB. Here one batch
/// of small walls, about 7 MB encoded, under a 4.5 MiB cap (a 240 MiB limit):
/// it goes out in several frames instead of being refused as one mesh too
/// large.
#[test]
fn a_streamed_batch_is_cut_at_the_frame_cap() {
    let mut server = start_with(
        "frame-cap",
        &[
            ("IFC_MEM_BUDGET_MB", "4096"),
            ("IFC_PARSE_MEM_FACTOR", "100"),
            ("INITIAL_BATCH_SIZE", "6000"),
            ("MAX_BATCH_SIZE", "6000"),
        ],
    );
    let (status, body) = post_model(&server, "/api/v1/parse/stream", &walls(6000));
    assert_eq!(status, 200, "{}", &body[..body.len().min(300)]);
    let tail = &body[body.len().saturating_sub(600)..];
    assert!(body.contains("\"type\":\"complete\""), "no complete event: {tail:?}");
    let batches = body.matches("\"type\":\"batch\"").count();
    assert!(batches > 1, "{batches} batch events");
    assert_still_serving(&mut server, "a cut stream");
}

/// #13752: a paused client must lose its slot even with the independent
/// idle timeout disabled. Keep the connection open through the next parse.
#[test]
fn an_unread_stream_releases_admission_without_a_client_disconnect() {
    let server = start_with(
        "slow-reader",
        &[
            ("WORKER_THREADS", "2"),
            ("IFC_MEM_BUDGET_MB", "4096"),
            ("IFC_MAX_CONCURRENT_PARSES", "1"),
            ("IFC_ADMISSION_QUEUE_DEPTH", "0"),
            ("IFC_STREAM_IDLE_TIMEOUT_SECS", "0"),
            ("IFC_METRICS_ENABLED", "true"),
        ],
    );
    let mut stream = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
    stream.set_read_timeout(Some(Duration::from_secs(120))).unwrap();
    let (head, upload) = multipart("/api/v1/parse/stream", &walls(40_000));
    stream.write_all(head.as_bytes()).unwrap();
    stream.write_all(&upload).unwrap();

    // Synchronize on real output, so setup and meshing time do not count
    // against the transport bound. Leave many socket buffers unread.
    let mut prefix = Vec::new();
    let mut buf = [0; 4096];
    let batch = br#""type":"batch""#;
    while !prefix.windows(batch.len()).any(|w| w == batch) {
        let n = stream.read(&mut buf).unwrap();
        assert_ne!(n, 0, "stream ended before a batch");
        prefix.extend_from_slice(&buf[..n]);
    }
    let in_flight = |n: u32| get(&server, "/api/v1/metrics").1.contains(&format!("ifc_server_admission_in_flight {n}\n"));
    assert!(in_flight(1));
    let paused = Instant::now();
    while !in_flight(0) {
        assert!(paused.elapsed() < Duration::from_secs(120), "paused stream still holds admission");
        std::thread::sleep(Duration::from_millis(250));
    }
    assert!(paused.elapsed() >= Duration::from_secs(25), "stream did not park");
    let (status, body) = post_model(&server, "/api/v1/parse", &walls(3));
    assert_eq!(status, 200, "{body}");
    // Drain what was already buffered before the server closed the socket.
    stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    stream.read_to_end(&mut prefix).unwrap();
    assert!(!String::from_utf8_lossy(&prefix).contains(r#""type":"complete""#));
}
