// SPDX-License-Identifier: MPL-2.0
use super::*;

#[test]
fn a_discarded_trial_leaves_no_count_14983() {
    let outer = Trial::start();
    note(Fallback::Stuck);
    let trial = Trial::start();
    note(Fallback::Stuck);
    note(Fallback::Untrimmed);
    trial.discard();
    assert_eq!(held(), Some([1, 0, 0, 0]), "only what was counted before");
    note(Fallback::Exhausted);
    assert_eq!(held(), Some([1, 1, 0, 0]), "the second way counts");
    outer.discard();
    assert_eq!(held(), None);
}

#[test]
fn a_kept_trial_counts_once_also_if_it_unwinds_14983() {
    let outer = Trial::start();
    let trial = Trial::start();
    note(Fallback::Untrimmed);
    drop(trial);
    assert_eq!(held(), Some([0, 0, 1, 0]));
    let unwound = std::panic::catch_unwind(|| {
        let _trial = Trial::start();
        note(Fallback::Exhausted);
        panic!("expected by this test");
    });
    assert!(unwound.is_err());
    assert_eq!(held(), Some([0, 1, 1, 0]));
    outer.discard();
}
