#!/bin/bash
# PR #15537: full route golden failure list, signal mesh counts on main and head, conditional re-pin.
HERE=$(cd "$(dirname "$0")" && pwd); W=$HOME/g; rm -rf $W; mkdir -p $W/out; O=$W/out; S=$O/summary.txt
M=f820040bd8eb9fdc3783fad1c1ab529ea6912d34; H=2cfa1e27305f76fc1f686391bfed720b20790901
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_INCREMENTAL=0 CARGO_TERM_COLOR=never CARGO_TARGET_DIR=$W/target
git fetch -q origin cloud/pr15537g-2cfa1e27 && git cat-file -e $M && git worktree add -q --detach $W/repo $H && cd $W/repo || { echo "STOP checkout" >> $S; exit 1; }
node scripts/fixtures/fetch-fixtures.mjs > $W/fx.log 2>&1; node scripts/fixtures/fetch-fixtures.mjs --check > $W/fxc.log 2>&1; echo "fixtures-check=$?" >> $S
export IFC_LITE_REQUIRE_FIXTURES=1
for n in main:$M head:$H; do
  v=${n%%:*}; git checkout -q -f --detach ${n#*:}; echo "$v HEAD $(git rev-parse HEAD)" >> $S
  cargo test --locked -p ifc-lite-server route_golden_tests > $W/test-$v.log 2>&1; echo "$v route_golden_tests exit=$? $(grep -a '^test result' $W/test-$v.log | head -1)" >> $S
  cargo build --locked -p ifc-lite-server > $W/build-$v.log 2>&1; echo "$v build exit=$?" >> $S
  env -u IFC_SERVER_API_TOKEN PORT=18537 CACHE_DIR=$W/cache-$v $W/target/debug/ifc-lite-server > $W/server-$v.log 2>&1 & pid=$!
  for i in $(seq 60); do (exec 3<>/dev/tcp/127.0.0.1/18537) 2>/dev/null && break; sleep 1; done
  curl -s --noproxy '*' -o $W/parse-$v.json -w "$v parse http=%{http_code}\n" -F "file=@tests/models/issues/859_linear_placement_of_signal.ifc;filename=parity.ifc;type=application/octet-stream" http://127.0.0.1:18537/api/v1/parse >> $S
  kill $pid; wait $pid 2>/dev/null
done
python3 -I $HERE/counts.py $W/parse-main.json $W/parse-head.json $W/same >> $S 2>&1
python3 -I $HERE/decide.py $W/test-head.log $W/same > $W/decide.txt 2>&1; cat $W/decide.txt >> $S
if grep -qx REPIN $W/decide.txt && grep -q '^main route_golden_tests exit=0' $S; then
  IFC_LITE_REPIN_GOLDEN=1 cargo test --locked -p ifc-lite-server route_golden_tests > $W/repin.log 2>&1; echo "repin exit=$?" >> $S
  cargo test --locked -p ifc-lite-server route_golden_tests > $W/after.log 2>&1; echo "after-repin exit=$? $(grep -a '^test result' $W/after.log | head -1)" >> $S
  git diff apps/server/tests/golden > $O/golden.diff; git status --short >> $S; cp apps/server/tests/golden/route-*.json $O/
fi
sed -i -e "s|$W|~/g|g" -e "s|$HOME|~|g" $S
leak=$(grep -rlaE '/Users/|/home/|/root/|\.t3/|ghp_|sk-ant|BEGIN .*PRIVATE' $O | wc -l); echo "scan leak=$leak kib=$(du -sk $O | cut -f1)"
if [ $leak = 0 ]; then
  export GIT_INDEX_FILE=$W/idx
  for f in $O/*; do git update-index --add --cacheinfo "100644,$(git hash-object -w --no-filters "$f"),$(basename "$f")"; done
  export GIT_AUTHOR_NAME='Louis Trümpler' GIT_AUTHOR_EMAIL=78563314+louistrue@users.noreply.github.com; export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
  c=$(git commit-tree $(git write-tree) -m "chore: temporary golden data")
  git push -q origin "$c:refs/heads/cloud/pr15537g-out-2cfa1e27" >$W/push.log 2>&1; echo "push rc=$? commit=$c"
fi
