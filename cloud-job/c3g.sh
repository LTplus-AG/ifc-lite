#!/bin/bash
# C3 #14824 job G: golden dumps and repin print. Measurement only.
R5D=86ba59a67af4b0a4f20bab75e113cfa31f8b6ee7; BAD=129a83d14987038c9ac297132d9f61fa03f56226; C=5bc4463955401d6efe7610f6713313f40719965c
W=$HOME/err; O=$W/out/golden; mkdir -p $W/tools $O/r5 $O/base $W/dump-r5 $W/dump-base; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 IFC_LITE_REQUIRE_FIXTURES=1
unset CI IFC_LITE_REPIN_GOLDEN
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$W/tools/bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; echo "-- HEAD ${1:0:8} fixtures rc=$? dirty=$(git status --porcelain | wc -l)"; }
t() { local n=$1; shift; "$@" >$W/$n.log 2>&1; local rc=$?
  echo "$n rc=$rc $(grep -aE '^test result' $W/$n.log | awk '{p+=$4; f+=$6; i+=$8} END{print "pass="p+0" fail="f+0" ign="i+0}')"
  [ $rc = 0 ] && return; [ "$quiet" = 1 ] && return
  grep -a -A3 -E 'panicked at|^error(\[|:)' $W/$n.log | grep -av '^note' | head -6 | cut -c1-140 | head -c 500; echo; }
four() { local p=$1; shift
  t $p-export cargo test -p ifc-lite-export --features parquet-bos --test export_golden $NF
  t $p-rhino cargo test -p ifc-lite-export --test rhino_scene $NF "$@"
  t $p-ffi cargo test -p ifc-lite-ffi $NF ffi_parse_buffers_match_their_pins
  t $p-server cargo test -p ifc-lite-server $NF route_golden_tests; }
{
for h in r5:$R5D base:$BAD; do
  n=${h%%:*}; go ${h#*:}; quiet=1; NF=--no-fail-fast
  GOLDEN_DUMP_14824=$W/dump-$n four dump-$n
  echo "dump-$n files=$(ls $W/dump-$n | wc -l)"
done
# files whose bytes differ (or exist on one side only)
( for f in $( (ls $W/dump-r5; ls $W/dump-base) | sort -u); do
    a=$W/dump-r5/$f; b=$W/dump-base/$f; cmp -s $a $b && continue
    echo "$f r5=$(stat -c %s $a 2>/dev/null || echo -) base=$(stat -c %s $b 2>/dev/null || echo -)"
  done ) > $O/differ.txt
echo "differ=$(wc -l <$O/differ.txt)"; cat $O/differ.txt | head -60
for n in r5 base; do
  cp $W/dump-$n/obj__* $W/dump-$n/ffi-parse__* $O/$n/ 2>/dev/null
  for f in $(awk '{print $1}' $O/differ.txt | grep '^route-parse__'); do cp $W/dump-$n/$f $O/$n/ 2>/dev/null; done
  (cd $O/$n && sha256sum * > ../$n.sha256); echo "keep-$n files=$(ls $O/$n | wc -l) bytes=$(du -sb $O/$n | cut -f1)"
done
quiet=0; NF=; go $C
export IFC_LITE_REPIN_GOLDEN=1; four repin -- --exact rhino_scene_golden; unset IFC_LITE_REPIN_GOLDEN
git diff --binary > $O/r5-repin.patch; git status --short > $O/r5-repin-status.txt
echo "repin patch bytes=$(wc -c <$O/r5-repin.patch) sha=$(sha256sum $O/r5-repin.patch | cut -c1-16)"; cat $O/r5-repin-status.txt
four verify -- --exact rhino_scene_golden
git checkout -q -f --detach $C; git status --porcelain | wc -l
t det-native cargo test -p ifc-lite-processing --test mesh_determinism
if rustup target add wasm32-unknown-unknown >$W/wt.log 2>&1 && cargo install wasm-pack --locked --root $W/tools >$W/wp.log 2>&1; then
  for n in mesh_determinism wasm32_op_parity; do t wasm-$n wasm-pack test --node rust/wasm-bindings --test $n; done
else echo "wasm-pack NOT available: $(grep -aE '^error' $W/wp.log $W/wt.log | head -2 | cut -c1-160)"; fi
# data-only orphan commit
leak=$(grep -rlaE '/Users/|/home/user|/root/|\.t3/|ghp_|sk-ant' $W/out | wc -l); big=$(du -sk $W/out | cut -f1); max=$(find $W/out -type f -size +50M | wc -l)
echo "scan leak=$leak kib=$big over50M=$max"
if [ $leak = 0 ] && [ $big -lt 150000 ] && [ $max = 0 ]; then
  export GIT_INDEX_FILE=$W/idx
  while IFS= read -r p; do git update-index --add --cacheinfo "100644,$(git hash-object -w --no-filters "$W/out/$p"),$p"; done < <(cd $W/out && find . -type f | sed 's|^\./||')
  export GIT_AUTHOR_NAME="Louis Trümpler" GIT_AUTHOR_EMAIL=78563314+louistrue@users.noreply.github.com GIT_COMMITTER_NAME="Louis Trümpler" GIT_COMMITTER_EMAIL=78563314+louistrue@users.noreply.github.com
  c=$(git commit-tree $(git write-tree) -m "chore: temporary measurement data")
  git push -q origin "$c:refs/heads/cloud/c3g-golden-out-86ba59a6" >$W/push.log 2>&1; echo "push rc=$? commit=$c"; grep -aE 'rejected|error|fatal' $W/push.log | head -3 | cut -c1-200
fi
df -h . | tail -1
} 2>&1
