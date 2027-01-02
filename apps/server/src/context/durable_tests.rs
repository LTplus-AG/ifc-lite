// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::*;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};

struct Root(PathBuf);
impl Root {
    fn new() -> Self {
        static SERIAL: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!("context-lock-{}-{}", std::process::id(), SERIAL.fetch_add(1,Ordering::Relaxed)));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Root {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}
fn child(root: &Path, mode: &str) -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args(["--exact", "context::durable::tests::writer_lock_subprocess_probe", "--nocapture"])
        .env("IFC_CONTEXT_LOCK_TEST_ROOT", root)
        .env("IFC_CONTEXT_LOCK_TEST_MODE", mode);
    command
}

#[test]
fn writer_lock_subprocess_probe() {
    let Some(root) = std::env::var_os("IFC_CONTEXT_LOCK_TEST_ROOT") else { return; };
    let root = PathBuf::from(root);
    if std::env::var("IFC_CONTEXT_LOCK_TEST_MODE").unwrap() == "busy" {
        assert!(writer_lock(&root).unwrap_err().contains("busy"));
    } else {
        let _lock = writer_lock(&root).unwrap();
        println!("CONTEXT_LOCK_READY");
        std::io::stdout().flush().unwrap();
        loop { std::thread::park(); }
    }
}

#[test]
fn p7_varied_queries_evict_cold_owned_entries_without_exhausting_preview_capacity() {
    let root = Root::new();
    let bytes = serde_json::to_vec(&serde_json::json!({
        "version":"2.0", "complete":true, "diagnostics":[],
        "metadata":{"artifact_kind":"context-footprint-intermediate-v1"},
        "features":[{"id":"one", "object_type":"Building", "parents":[], "children":[], "attributes":{}, "origin":[0,0,0],
            "mesh":{"positions":[0,0,0,1,0,0,0,1,0], "normals":[0,0,1,0,0,1,0,0,1], "indices":[0,1,2], "parts":[{"name":"GroundSurface","first_index":0,"index_count":3,"geometry_index":0,"surface_index":0,"boundary_path":[0],"lod":"0","semantic":null}]}}]
    })).unwrap();
    let cancel = AtomicBool::new(false);
    for i in 0..32 {
        let key = format!("{i:064x}");
        publish(&root.0, &key, bytes.clone(), &cancel).unwrap();
        File::open(root.0.join(key)).unwrap().set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(i + 1)).unwrap();
    }
    let hot = format!("{:064x}",0);
    assert!(load(&root.0, &hot).unwrap().is_some());
    publish(&root.0, &format!("{:064x}",32), bytes.clone(), &cancel).unwrap();
    assert!(load(&root.0, &format!("{:064x}",1)).unwrap().is_none());
    assert_eq!(load(&root.0, &hot).unwrap().unwrap().bytes[0], bytes);
    assert_eq!(fs::read_dir(&root.0).unwrap().filter(|e|e.as_ref().unwrap().file_type().unwrap().is_dir()).count(),32);
}

#[test]
fn p7_writer_lock_excludes_other_handles_and_processes_without_changing_data() {
    let root = Root::new();
    let key = "a".repeat(64);
    let directory = root.0.join(&key);
    fs::create_dir(&directory).unwrap();
    fs::write(directory.join("footprints.citymodel.json"), b"existing immutable bytes").unwrap();
    let lock = writer_lock(&root.0).unwrap();
    assert!(writer_lock(&root.0).unwrap_err().contains("busy"));
    assert!(publish(&root.0, &"b".repeat(64), Vec::new(), &AtomicBool::new(false)).unwrap_err().contains("busy"));
    assert!(child(&root.0,"busy").stdout(Stdio::null()).stderr(Stdio::null()).status().unwrap().success());
    assert_eq!(fs::read(directory.join("footprints.citymodel.json")).unwrap(), b"existing immutable bytes");
    drop(lock);
    assert!(writer_lock(&root.0).is_ok());
}

/// A child process being started holds a copy of every open handle until it execs,
/// so closing the lock file alone may not free it (#14540 workspace run).
#[cfg(unix)]
#[test]
fn p7_dropped_lock_is_free_while_a_copy_of_its_handle_is_open() {
    let root = Root::new();
    let lock = writer_lock(&root.0).unwrap();
    let copy = lock.0.try_clone().unwrap();
    drop(lock);
    let next = writer_lock(&root.0).unwrap();
    // Closing the stale copy leaves the next owner's lock in place.
    drop(copy);
    assert!(writer_lock(&root.0).unwrap_err().contains("busy"));
    drop(next);
}

#[test]
fn p7_terminated_writer_releases_lock_and_recovers_only_recognized_abandoned_files() {
    let root = Root::new();
    let mut process = child(&root.0,"hold").stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
    let mut output = BufReader::new(process.stdout.take().unwrap());
    let mut ready = false;
    let mut line = String::new();
    while output.read_line(&mut line).unwrap() > 0 {
        if line.contains("CONTEXT_LOCK_READY") { ready = true; break; }
        line.clear();
    }
    assert!(ready);
    assert!(writer_lock(&root.0).is_err());
    // Mimic the interrupted writer's partial file; the OS releases its lock on termination.
    let temporary = root.0.join(format!(".tmp-{}-0", process.id()));
    fs::create_dir(&temporary).unwrap();
    fs::write(temporary.join("footprints.citymodel.json"), b"partial").unwrap();
    let existing = root.0.join("c".repeat(64));
    fs::create_dir(&existing).unwrap();
    fs::write(existing.join("footprints.citymodel.json"),b"keep").unwrap();
    process.kill().unwrap(); process.wait().unwrap();
    let _lock = writer_lock(&root.0).unwrap();
    admit_root(&root.0).unwrap();
    assert!(!temporary.exists());
    assert_eq!(fs::read(existing.join("footprints.citymodel.json")).unwrap(),b"keep");
    assert_eq!(fs::metadata(root.0.join(".lock")).unwrap().len(),0);
}

#[test]
fn p7_orphan_recovery_refuses_unknown_namespace_before_removing_anything() {
    let root = Root::new();
    let _lock = writer_lock(&root.0).unwrap();
    let temporary = root.0.join(".tmp-12345-0");
    fs::create_dir(&temporary).unwrap();
    fs::write(temporary.join("catalog.json"), b"partial").unwrap();
    fs::write(temporary.join("user-file.txt"), b"must preserve").unwrap();
    assert!(admit_root(&root.0).unwrap_err().contains("unexpected"));
    assert_eq!(fs::read(temporary.join("user-file.txt")).unwrap(),b"must preserve");
    fs::remove_file(temporary.join("user-file.txt")).unwrap();
    let unexpected = root.0.join(".tmp-not-our-transaction");
    fs::create_dir(&unexpected).unwrap();
    assert!(admit_root(&root.0).is_err());
    assert!(temporary.join("catalog.json").exists());
}

#[cfg(unix)]
#[test]
fn p7_lock_and_orphan_symlinks_are_refused_and_targets_survive() {
    use std::os::unix::fs::symlink;
    let root = Root::new();
    let target = Root::new();
    fs::write(target.0.join("keep"),b"keep").unwrap();
    symlink(target.0.join("keep"),root.0.join(".lock")).unwrap();
    assert!(writer_lock(&root.0).is_err());
    fs::remove_file(root.0.join(".lock")).unwrap();
    let _lock = writer_lock(&root.0).unwrap();
    symlink(&target.0,root.0.join(".tmp-12345-0")).unwrap();
    assert!(admit_root(&root.0).is_err());
    fs::remove_file(root.0.join(".tmp-12345-0")).unwrap();
    fs::create_dir(root.0.join(".tmp-12345-0")).unwrap();
    symlink(target.0.join("keep"),root.0.join(".tmp-12345-0/catalog.json")).unwrap();
    assert!(admit_root(&root.0).is_err());
    assert_eq!(fs::read(target.0.join("keep")).unwrap(),b"keep");
}
