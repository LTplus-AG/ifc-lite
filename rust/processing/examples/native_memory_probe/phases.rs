// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Process memory at the exits of the native processor spans, on Linux and
//! macOS. The intervals include any uninstrumented work between adjacent spans.
//!
//! `rssKiB` and `peakKiB` count every resident page, a mapped file included.
//! The remaining fields leave the clean file pages out: `anonKiB` (Linux
//! `RssAnon`), or `footprintKiB` and its high-water mark `peakFootprintKiB`
//! (macOS, what `/usr/bin/time -l` calls "peak memory footprint").

use serde_json::json;
use std::sync::{Arc, Mutex};
use tracing::span::Id;
use tracing::Subscriber;
use tracing_subscriber::layer::{Context, Layer, SubscriberExt};
use tracing_subscriber::registry::LookupSpan;

#[allow(dead_code)] // The test that includes this file is compiled for both systems.
pub(super) const SUPPORTED: bool = cfg!(any(target_os = "linux", target_os = "macos"));

pub(super) fn sample(phase: &str) {
    let mut line = counters();
    line["phase"] = json!(phase);
    println!("{line}");
}

#[cfg(target_os = "linux")]
pub(super) fn counters() -> serde_json::Value {
    let status = std::fs::read_to_string("/proc/self/status").expect("requires Linux procfs");
    let kib = |key: &str| {
        status
            .lines()
            .find_map(|line| line.strip_prefix(key))
            .and_then(|s| s.split_whitespace().next()?.parse::<usize>().ok())
            .expect("missing Linux memory counter")
    };
    json!({"rssKiB": kib("VmRSS:"), "peakKiB": kib("VmHWM:"), "anonKiB": kib("RssAnon:")})
}

#[cfg(target_os = "macos")]
pub(super) fn counters() -> serde_json::Value {
    // SAFETY: both are plain C structs of integers, for which zero is valid.
    let (mut info, mut usage) =
        unsafe { (std::mem::zeroed::<libc::rusage_info_v4>(), std::mem::zeroed::<libc::rusage>()) };
    let pid = std::process::id() as libc::c_int;
    // SAFETY: the flavor names the struct `info` is, and `usage` is a `rusage`.
    let (info_rc, usage_rc) = unsafe {
        (
            libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V4, (&raw mut info).cast()),
            libc::getrusage(libc::RUSAGE_SELF, &mut usage),
        )
    };
    assert_eq!((info_rc, usage_rc), (0, 0), "macOS memory counters");
    json!({
        "rssKiB": info.ri_resident_size / 1024,
        // Bytes on macOS, KiB on Linux.
        "peakKiB": usage.ru_maxrss / 1024,
        "footprintKiB": info.ri_phys_footprint / 1024,
        "peakFootprintKiB": info.ri_lifetime_max_phys_footprint / 1024,
    })
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub(super) fn counters() -> serde_json::Value {
    unreachable!("main refuses to run here")
}

#[derive(Clone, Default)]
struct Memory(Arc<Mutex<Vec<&'static str>>>);

impl<S: Subscriber + for<'a> LookupSpan<'a>> Layer<S> for Memory {
    fn on_exit(&self, id: &Id, ctx: Context<'_, S>) {
        let Some(span) = ctx.span(id) else { return };
        if PHASES.contains(&span.name()) {
            sample(span.name());
            self.0.lock().unwrap().push(span.name());
        }
    }
}

const PHASES: [&str; 4] = ["scan_prepass", "lookup", "preprocess", "geometry"];

pub(super) fn measure<T>(run: impl FnOnce() -> T) -> Result<T, &'static str> {
    let memory = Memory::default();
    let subscriber = tracing_subscriber::registry().with(memory.clone().with_filter(
        tracing_subscriber::filter::filter_fn(|m| {
            m.is_span() && m.target() == "ifc_lite_processing::processor"
        }),
    ));
    let result = tracing::subscriber::with_default(subscriber, run);
    if *memory.0.lock().unwrap() != PHASES {
        return Err("Incomplete or unexpected processing phases");
    }
    Ok(result)
}
