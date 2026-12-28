#!/bin/bash
# Saves the repinned ifcx golden and the logs as a data-only commit.
J=$HOME/job; R=$J/repo; O=$HOME/r1ifcx/out; mkdir -p $O
for f in $J/ifcx.diff $J/ifcx.json $J/compact.txt; do [ -f $f ] && cp $f $O/; done
for f in $J/extra-*.log $J/red-*.log $J/nextest-run.log; do [ -f $f ] && sed -e "s|$R|.|g" -e "s|$HOME|~|g" $f | grep -avE '^ *(Compiling|Downloading|Downloaded|Locking|Updating|Adding|PASS) ' | tail -c 100000 > $O/$(basename ${f%.*}).txt; done
cd $R
leak=$(grep -rlaE '/Users/|/home/|/root/|\.t3/|ghp_|sk-ant|BEGIN .*PRIVATE' $O | wc -l); kib=$(du -sk $O | cut -f1); echo "scan leak=$leak kib=$kib diffbytes=$(wc -c < $O/ifcx.diff)"
if [ $leak = 0 ] && [ $kib -lt 4000 ]; then
  export GIT_INDEX_FILE=$HOME/r1ifcx/idx
  for f in $O/*; do git update-index --add --cacheinfo "100644,$(git hash-object -w --no-filters "$f"),$(basename "$f")"; done
  export GIT_AUTHOR_NAME='Louis Trümpler' GIT_AUTHOR_EMAIL=78563314+louistrue@users.noreply.github.com; export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
  c=$(git commit-tree $(git write-tree) -m "chore: temporary golden data")
  git push -q origin "$c:refs/heads/cloud/r1ifcx-out-6bbca300" >$HOME/r1ifcx/push.log 2>&1; echo "push rc=$? commit=$c"
fi
