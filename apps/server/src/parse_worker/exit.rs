// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! How a worker's exit status becomes the request's answer.

use super::cap_alloc::EXIT_MEMORY_LIMIT;
use super::child::{EXIT_ABANDONED, EXIT_POOL_FAILED};
use crate::error::ApiError;
use std::process::ExitStatus;

const MIB: u64 = 1024 * 1024;

/// How the worker ended, as the request's error; `None` for a clean exit.
pub(super) fn exit_error(status: ExitStatus, limit: u64, stopped: bool) -> Option<ApiError> {
    // Abandoned: it saw its input end. Clean only when the server ended it.
    if status.success() || (stopped && status.code() == Some(EXIT_ABANDONED)) {
        return None;
    }
    if status.code() == Some(EXIT_POOL_FAILED) {
        return Some(ApiError::ParseWorkerDied(
            "could not initialize the large-stack geometry thread pool".into(),
        ));
    }
    if status.code() == Some(EXIT_MEMORY_LIMIT) {
        tracing::warn!(limit, "Parse worker passed its memory limit");
        return Some(ApiError::ParseMemoryLimit {
            limit_mb: limit.div_ceil(MIB),
        });
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt as _;
        if let Some(signal) = status.signal() {
            let hint = if signal == 9 {
                " (the system ran out of memory, or the worker was stopped)"
            } else {
                ""
            };
            return Some(ApiError::ParseWorkerDied(format!(
                "killed by signal {signal}{hint}"
            )));
        }
    }
    Some(ApiError::ParseWorkerDied(format!("exited with {status}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_worker_exit_maps_to_the_request_answer() {
        use std::os::unix::process::ExitStatusExt as _;
        assert!(exit_error(ExitStatus::from_raw(0), MIB, true).is_none());
        let over = exit_error(
            ExitStatus::from_raw(EXIT_MEMORY_LIMIT << 8),
            300 * MIB,
            true,
        );
        assert!(
            matches!(over, Some(ApiError::ParseMemoryLimit { limit_mb: 300 })),
            "{over:?}"
        );
        assert!(matches!(
            exit_error(ExitStatus::from_raw(EXIT_POOL_FAILED << 8), MIB, false),
            Some(ApiError::ParseWorkerDied(reason)) if reason.contains("geometry thread pool")
        ));
        let killed = exit_error(ExitStatus::from_raw(9), MIB, true);
        assert!(
            matches!(killed, Some(ApiError::ParseWorkerDied(ref m)) if m.contains("signal 9")),
            "{killed:?}"
        );
        assert!(
            exit_error(ExitStatus::from_raw(EXIT_ABANDONED << 8), MIB, true).is_none(),
            "a worker that saw the server stop waiting says nothing new"
        );
        assert!(
            matches!(
                exit_error(ExitStatus::from_raw(EXIT_ABANDONED << 8), MIB, false),
                Some(ApiError::ParseWorkerDied(_))
            ),
            "input that ended without the server ending it is a dead worker"
        );
        let crashed = exit_error(ExitStatus::from_raw(1 << 8), MIB, true);
        assert!(
            matches!(crashed, Some(ApiError::ParseWorkerDied(_))),
            "{crashed:?}"
        );
    }
}
