// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::process::Command;

use ifc_lite_cache::FORMAT_VERSION;

#[test]
fn issue_11337_version_flags_report_crate_and_cache_format_versions() {
    let expected = format!(
        "ifc-build-cache {} (format v{FORMAT_VERSION})\n",
        env!("CARGO_PKG_VERSION")
    );
    for flag in ["--version", "-V"] {
        let output = Command::new(env!("CARGO_BIN_EXE_ifc-build-cache"))
            .arg(flag)
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(0), "{flag}: {output:?}");
        assert_eq!(output.stdout, expected.as_bytes(), "{flag}");
        assert!(output.stderr.is_empty(), "{flag}: {output:?}");
    }
}

/// The input may be a pipe, which has no length to ask for: the tool reads to
/// its end and builds the cache of those bytes.
#[cfg(unix)]
#[test]
fn a_piped_input_builds_the_same_cache_as_the_file() {
    use std::process::Stdio;

    let ifc = concat!(env!("CARGO_MANIFEST_DIR"), "/../../apps/viewer/public/samples/hello-wall.ifc");
    let folder = std::env::temp_dir().join(format!("ifc-build-cache-pipe-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let build = |input: &str, stdin: Stdio, name: &str| {
        let output = folder.join(name);
        let run = Command::new(env!("CARGO_BIN_EXE_ifc-build-cache"))
            .arg(input)
            .arg(&output)
            .stdin(stdin)
            .output()
            .unwrap();
        assert_eq!(run.status.code(), Some(0), "{input}: {run:?}");
        std::fs::read(output).unwrap()
    };

    let from_file = build(ifc, Stdio::null(), "file.ifclite");
    let mut cat = Command::new("cat").arg(ifc).stdout(Stdio::piped()).spawn().unwrap();
    let from_pipe = build("/dev/stdin", cat.stdout.take().unwrap().into(), "pipe.ifclite");
    cat.wait().unwrap();
    std::fs::remove_dir_all(&folder).unwrap();

    assert!(from_pipe == from_file, "{} and {} bytes", from_pipe.len(), from_file.len());
}
