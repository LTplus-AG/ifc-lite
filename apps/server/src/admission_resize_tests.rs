// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `AdmissionGuard::grow_to` (#7676 review, finding 4): a cache hit on an
//! upload route is charged at least the stored entry's size, and giving it
//! back is a plain shrink.

use super::*;

const MIB: u64 = 1024 * 1024;

fn cfg(budget_mb: u64) -> AdmissionCfg {
    AdmissionCfg {
        max_concurrent_parses: 2,
        mem_budget_bytes: budget_mb * MIB,
        queue_depth: 4,
        queue_timeout: std::time::Duration::from_millis(50),
        shed_pct: 0,
    }
}

#[tokio::test]
async fn grow_to_grows_to_the_stored_size_reports_what_it_held_and_never_shrinks() {
    let a = Arc::new(Admission::new(cfg(10)));
    let mut guard = a.acquire(2 * MIB).await.expect("admit");

    assert_eq!(guard.grow_to(8 * MIB).await.unwrap(), 2 * MIB, "grew past the upload's charge");
    assert_eq!(guard.reserved(), 8 * MIB);
    assert!(a.acquire(3 * MIB).await.is_err(), "only 2 MiB of the budget is left");

    assert_eq!(guard.grow_to(MIB).await.unwrap(), 8 * MIB);
    assert_eq!(guard.reserved(), 8 * MIB, "a smaller stored entry must not shrink the upload's charge");

    guard.shrink_to(2 * MIB);
    assert!(a.acquire(8 * MIB).await.is_ok(), "shrinking back returned the bytes");
}

#[tokio::test]
async fn grow_to_waits_for_bytes_a_bounded_time_and_keeps_what_it_holds() {
    let a = Arc::new(Admission::new(cfg(10)));
    let mut guard = a.acquire(4 * MIB).await.expect("admit");
    let _other = a.acquire_resident(6 * MIB).await.expect("the rest of the budget");

    let refused = guard.grow_to(8 * MIB).await;
    assert!(matches!(refused, Err(ApiError::Overloaded { .. })), "{refused:?}");
    assert_eq!(guard.reserved(), 4 * MIB, "a refused grow must not lose the upload's charge");
}

/// `resize_to` lands on exactly the size asked, shrinking or growing.
#[tokio::test]
async fn resize_to_shrinks_or_grows_to_the_size_asked() {
    let a = Arc::new(Admission::new(cfg(10)));
    let mut guard = a.acquire(8 * MIB).await.expect("admit");
    guard.resize_to(3 * MIB).await.expect("shrink");
    assert_eq!(guard.reserved(), 3 * MIB);
    guard.resize_to(6 * MIB).await.expect("grow");
    assert_eq!(guard.reserved(), 6 * MIB);
}

/// A parse charge above the whole budget is refused, and the guard keeps what
/// it held.
#[tokio::test]
async fn resize_to_refuses_more_than_the_budget() {
    let a = Arc::new(Admission::new(cfg(4)));
    let mut guard = a.acquire(MIB).await.expect("admit");
    let refused = guard.resize_to(100 * MIB).await;
    assert!(matches!(refused, Err(ApiError::OverMemoryBudget { .. })), "{refused:?}");
    assert_eq!(guard.reserved(), MIB, "a refused charge keeps what it held");
}

/// Two uploads that each hold their upload charge and then ask for the whole
/// budget must not wait on each other: one runs, then the other.
#[tokio::test]
async fn two_whole_budget_charges_run_one_after_the_other() {
    let a = Arc::new(Admission::new(AdmissionCfg {
        queue_timeout: std::time::Duration::from_millis(500),
        ..cfg(8)
    }));
    let first = a.acquire(2 * MIB).await.expect("admit");
    let second = a.acquire(2 * MIB).await.expect("admit");
    let charge = |mut guard: AdmissionGuard| async move {
        guard.resize_to(8 * MIB).await?;
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        Ok::<_, ApiError>(guard.reserved())
    };
    let (one, two) = tokio::join!(charge(first), charge(second));
    assert_eq!((one.expect("first"), two.expect("second")), (8 * MIB, 8 * MIB));
}

/// A cache read larger than the budget runs alone rather than being refused:
/// its entry was written by a parse that fit.
#[tokio::test]
async fn grow_to_is_clamped_to_the_budget_and_inert_without_a_byte_gate() {
    let a = Arc::new(Admission::new(cfg(4)));
    let mut guard = a.acquire(MIB).await.expect("admit");
    guard.grow_to(100 * MIB).await.expect("a read larger than the budget runs alone");
    assert_eq!(guard.reserved(), 4 * MIB);

    let ungated = Arc::new(Admission::new(cfg(0)));
    let mut guard = ungated.acquire(MIB).await.expect("admit");
    assert_eq!(guard.grow_to(100 * MIB).await.unwrap(), 0);
    assert_eq!(guard.reserved(), 0);
}

/// #13710 review: a worker is held to what its parse was charged, so two
/// parses near their caps never hold more than the budget together. The
/// second waits for room, times out with `503 OVERLOADED` while the first
/// holds it, and once the first is released a third gets its full charge.
#[tokio::test]
async fn two_parses_near_their_caps_never_pass_the_budget_together() {
    let a = Arc::new(Admission::new(cfg(1000)));
    let model = 4 * MIB;
    let limit = a.parse_limit(model, 128, 256 * MIB).unwrap();
    assert_eq!(limit, 512 * MIB);
    let mut first = a.acquire(MIB).await.unwrap();
    first.resize_to(model + limit).await.unwrap();
    let mut second = a.acquire(MIB).await.unwrap();
    let refused = second.resize_to(model + limit).await;
    assert!(
        matches!(refused, Err(ApiError::Overloaded { .. })),
        "two caps of {} MiB on a 1000 MiB budget: {refused:?}",
        (model + limit) / MIB
    );
    drop(first);
    let mut third = a.acquire(MIB).await.unwrap();
    third.resize_to(model + limit).await.unwrap();
    assert_eq!(third.reserved(), model + limit);
}
