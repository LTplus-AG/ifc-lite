#!/bin/bash
# Saves the census reports and logs of the #14671 R6 job as a data-only commit.
J=$HOME/job; R=$J/repo; O=$HOME/n13r6/out; mkdir -p $O; cd $R
g=rust/geometry/tests/manifests/watertightness_census.tsv; git show "45af911c10874d42e01c54609ba21055b8ed4664:$g" > $O/census-golden.tsv
for v in default alt; do
  f=$J/census-$v.tsv; if [ ! -s $f ]; then echo "$v: NO census report"; continue; fi
  cp $f $O/census-$v.tsv; diff <(sort $O/census-golden.tsv) <(sort $f) > $O/census-$v.diff
  echo "== $v rows=$(wc -l < $f) moved: <$(grep -ac '^<' $O/census-$v.diff) >$(grep -ac '^>' $O/census-$v.diff)"
  grep -a -E '^[<>]' $O/census-$v.diff | grep -a -v '^[<>] #' | head -6 | cut -c1-170
done
for f in $J/extra-*.log $J/red-1.log $J/compact.txt $J/nextest-run.log; do [ -f $f ] && sed -e "s|$R|.|g" -e "s|$HOME|~|g" $f | grep -avE '^ *(Compiling|Downloading|Downloaded|Locking|Updating|Adding|PASS) ' | tail -c 200000 > $O/$(basename ${f%.*}).txt; done
leak=$(grep -rlaE '/Users/|/home/|/root/|\.t3/|ghp_|sk-ant|BEGIN .*PRIVATE' $O | wc -l); kib=$(du -sk $O | cut -f1); echo "scan leak=$leak kib=$kib"
if [ $leak = 0 ] && [ $kib -lt 8000 ]; then
  export GIT_INDEX_FILE=$HOME/n13r6/idx
  for f in $O/*; do git update-index --add --cacheinfo "100644,$(git hash-object -w --no-filters "$f"),$(basename "$f")"; done
  export GIT_AUTHOR_NAME='Louis Trümpler' GIT_AUTHOR_EMAIL=78563314+louistrue@users.noreply.github.com; export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
  c=$(git commit-tree $(git write-tree) -m "chore: temporary measurement data")
  git push -q origin "$c:refs/heads/cloud/n13r6-out-45af911c" >$HOME/n13r6/push.log 2>&1; echo "push rc=$? commit=$c"
fi
