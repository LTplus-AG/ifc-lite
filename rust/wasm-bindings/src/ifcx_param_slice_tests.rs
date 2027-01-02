// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

fn json(diagnostic: Diagnostic) -> serde_json::Value {
    serde_json::to_value(diagnostic).unwrap()
}

/// Work a watchdog stopped is pending in every step, not an error of the document.
#[test]
fn a_watchdog_leaves_the_instance_pending() {
    let path = || "#/derived/total".to_string();
    let pointer = "/derived/total".to_string();
    for diagnostic in [
        Diagnostic::load(LoadError::Pending { path: pointer }.into()),
        Diagnostic::evaluation(Failure::Pending { path: path() }),
        Diagnostic::bake(BakeError::Pending { path: path() }),
    ] {
        let json = json(diagnostic);
        assert_eq!(json["status"], "pending", "{json}");
        assert_eq!(json["path"], "#/derived/total", "{json}");
    }
}

/// A failed limit reports its registry code and, as the spec says, no path.
#[test]
fn a_limit_reports_its_code() {
    let json = json(Diagnostic::evaluation(Failure::Limit {
        code: "limitListBytes",
    }));
    assert_eq!(json["status"], "evaluation-error");
    assert_eq!(json["code"], "limitListBytes");
    assert!(json.get("path").is_none(), "{json}");
}

/// #95: retain both the check that failed and the expression that caused it.
#[test]
fn a_check_error_names_the_check_and_locates_its_cause() {
    let json = json(Diagnostic::evaluation(Failure::CheckError {
        site: "handle:sash1".into(),
        id: "fits".into(),
        error: Box::new(Failure::Evaluation {
            code: "divisionByZero",
            path: "handle:sash1#/derived/ratio".into(),
            at: Some("handle:sash1#/checks/fits/expr".into()),
            source: None,
        }),
    }));
    assert_eq!(json["status"], "evaluation-error");
    assert_eq!(json["code"], "divisionByZero");
    assert_eq!(json["path"], "handle:sash1#/derived/ratio");
    assert_eq!(json["at"], "handle:sash1#/checks/fits/expr");
    assert!(json["message"].as_str().unwrap().contains("fits"));
}

/// An unresolved slot is a load error, at the definition's default or at the given input.
#[test]
fn a_slot_failure_reports_its_code_and_place() {
    let slot = |key: Option<&str>, path: Option<&str>| {
        json(Diagnostic::evaluation(Failure::Slot {
            code: "unresolved",
            slot: "frame".into(),
            key: key.map(Into::into),
            pointer: None,
            path: path.map(Into::into),
        }))
    };
    let default = slot(None, Some("/inputs/frame/default"));
    assert_eq!(default["status"], "load-error", "{default}");
    assert_eq!(default["code"], "unresolved", "{default}");
    assert_eq!(default["path"], "#/inputs/frame/default", "{default}");
    let given = slot(Some("frame"), None);
    assert_eq!(given["code"], "unresolved", "{given}");
    assert_eq!(given["path"], "#/inputs/frame", "{given}");
}

/// A load error only the values in effect reveal is still a load error.
#[test]
fn a_load_failure_in_resolution_is_a_load_error() {
    let json = json(Diagnostic::evaluation(Failure::Load {
        code: "load",
        path: "#/derived/total".into(),
    }));
    assert_eq!(json["status"], "load-error", "{json}");
    assert_eq!(json["code"], "load", "{json}");
    assert_eq!(json["path"], "#/derived/total", "{json}");
}

/// A charge over a limit sits at the input that spent it, escaped as a JSON pointer.
#[test]
fn a_charge_names_its_input() {
    let charge = |key: Option<&str>| {
        json(Diagnostic::evaluation(Failure::Charge {
            code: "limitListBytes",
            key: key.map(Into::into),
        }))
    };
    let given = charge(Some("a/b~c"));
    assert_eq!(given["status"], "evaluation-error", "{given}");
    assert_eq!(given["code"], "limitListBytes", "{given}");
    assert_eq!(given["path"], "#/inputs/a~1b~0c", "{given}");
    assert!(charge(None).get("path").is_none());
}

/// A boolean the kernel rejects is an evaluation error with its registry code.
#[test]
fn a_rejected_boolean_reports_its_code() {
    let json = json(Diagnostic::bake(BakeError::Rejected {
        path: "#/representations/0/ops/2/of".into(),
        reason: "ifc-lite boolean: the result is not closed".into(),
    }));
    assert_eq!(json["status"], "evaluation-error", "{json}");
    assert_eq!(json["code"], "kernelBoolean", "{json}");
    assert_eq!(json["path"], "#/representations/0/ops/2/of", "{json}");
}
