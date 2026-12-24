export CARGO_TERM_COLOR=never IFC_LITE_REQUIRE_FIXTURES=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=line-tables-only CARGO_PROFILE_TEST_DEBUG=line-tables-only
run() { n=$1; shift; "$@" > "$TMPDIR/$n" 2>&1; rc=$?; echo "RC $rc $n $(grep -aE '^test result' "$TMPDIR/$n" | awk '{p+=$4; f+=$6; i+=$8} END{if (NR) print p" passed "f" failed "i" ignored in "NR" binaries"}')"; [ $rc = 0 ] || grep -aE -A12 '^error|^test .*FAILED|panicked at|suggest|requires' "$TMPDIR/$n" | head -60; }
run lockfile cargo metadata --locked --format-version 1 --no-deps
run core cargo test -p ifc-lite-core --no-fail-fast
run export cargo test -p ifc-lite-export --features parquet-bos --no-fail-fast
echo "RC - ran: parity $(grep -acE '^test .*(parity|ts_exporter).* ok' "$TMPDIR/export"), golden: $(grep -aE 'Running .*(golden|step_log_parity)' "$TMPDIR/export" | sed -E 's/.*tests\/([a-z_]+).*/\1/' | tr '\n' ' ')"
grep -aE '^test .*ignored' "$TMPDIR/core" "$TMPDIR/export" | sed 's/.*test /RC - ignored /' | head -10
run clippy cargo clippy -p ifc-lite-core -p ifc-lite-export --features ifc-lite-export/parquet-bos --all-targets -- -D warnings
rustup target add wasm32-unknown-unknown > /dev/null 2>&1
run wasm32 cargo check -p ifc-lite-core -p ifc-lite-export --target wasm32-unknown-unknown
run semver-install cargo install cargo-semver-checks --locked
run semver node scripts/check-rust-semver.mjs
