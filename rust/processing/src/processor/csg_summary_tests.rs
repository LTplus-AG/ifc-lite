// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exercise the original summary phrases (#4067) and the native warning
//! event, including how the reason labels are counted (#14997).

use super::csg_summary::csg_summary_message;

/// RED before #4067's fix: every record described as a drop, even when
/// `open_topology_accepted` (KernelError — mesh unchanged) accounts for all
/// of them.
#[test]
fn all_open_topology_accepts_are_not_described_as_dropped() {
    let msg = csg_summary_message(0, 3);
    assert!(
        !msg.contains("cut dropped"),
        "an accepted open-topology result must not be described as a dropped cut: {msg:?}"
    );
    assert!(
        msg.contains("open-topology"),
        "message should name what was actually recorded: {msg:?}"
    );
}

#[test]
fn all_drops_keep_the_original_wording() {
    let msg = csg_summary_message(4, 0);
    assert_eq!(
        msg,
        "CSG failures during geometry extraction (cut dropped, host kept uncut)"
    );
}

#[test]
fn mixed_records_name_both_kinds() {
    let msg = csg_summary_message(2, 1);
    assert!(msg.contains("dropped"), "mixed message drops half: {msg:?}");
    assert!(
        msg.contains("open-topology"),
        "mixed message should still name the accepted half: {msg:?}"
    );
}

#[derive(Default)]
struct Warning {
    message: String,
    dropped: Option<u64>,
    open: Option<u64>,
    suspect: Option<u64>,
    total: Option<u64>,
}

impl tracing::field::Visit for Warning {
    fn record_u64(&mut self, field: &tracing::field::Field, value: u64) {
        match field.name() {
            "dropped" => self.dropped = Some(value),
            "open_topology_accepted" => self.open = Some(value),
            "opening_volume_accepted" => self.suspect = Some(value),
            "total_csg_failures" => self.total = Some(value),
            _ => {}
        }
    }

    fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
        if field.name() == "message" {
            self.message = format!("{value:?}");
        }
    }
}

/// #14997. Capture the warning itself so the test also exercises the split
/// between dropped cuts and retained cuts in CsgFailures::warn.
fn warning(mixed: bool) -> Warning {
    use super::csg_failures::CsgFailures;
    use ifc_lite_geometry::{BoolFailure, BoolFailureReason, BoolOp};
    use std::sync::{Arc, Mutex};
    use tracing_subscriber::layer::{Context, Layer, SubscriberExt};

    struct Capture(Arc<Mutex<Warning>>);
    impl<S: tracing::Subscriber> Layer<S> for Capture {
        fn on_event(&self, event: &tracing::Event<'_>, _: Context<'_, S>) {
            if *event.metadata().level() == tracing::Level::WARN {
                event.record(&mut *self.0.lock().unwrap());
            }
        }
    }

    // The public error variant and the existing warning entry point also
    // exist on the parent revision, where this payload has no special label.
    let mut failures = CsgFailures::default();
    let mut add = |id, reason| {
        failures
            .records
            .entry(id)
            .or_default()
            .push(BoolFailure::new(BoolOp::Difference, reason).with_product_id(id));
    };
    add(
        17,
        BoolFailureReason::KernelError(
            "opening cut increased the host volume or removed more than its cutters can cover"
                .into(),
        ),
    );
    if mixed {
        add(18, BoolFailureReason::EmptyOperand);
        add(19, BoolFailureReason::KernelError("open topology".into()));
    }

    let seen = Arc::new(Mutex::new(Warning::default()));
    let subscriber = tracing_subscriber::registry().with(Capture(Arc::clone(&seen)));
    tracing::subscriber::with_default(subscriber, || failures.warn());
    let mut warning = seen.lock().unwrap();
    std::mem::take(&mut *warning)
}

#[test]
fn suspect_opening_volume_is_kept_14997() {
    let w = warning(false);
    assert!(
        w.message.contains("kept with suspect volume"),
        "{}",
        w.message
    );
    assert!(!w.message.contains("dropped") && !w.message.contains("open-topology"));
    assert_eq!(
        (w.total, w.dropped, w.open, w.suspect),
        (Some(1), Some(0), Some(0), Some(1))
    );
}

#[test]
fn native_warning_distinguishes_all_three_outcomes_14997() {
    let w = warning(true);
    assert_eq!(
        (w.total, w.dropped, w.open, w.suspect),
        (Some(3), Some(1), Some(1), Some(1))
    );
    for phrase in ["dropped", "open-topology", "kept with suspect volume"] {
        assert!(
            w.message.contains(phrase),
            "missing {phrase} in {}",
            w.message
        );
    }
}
