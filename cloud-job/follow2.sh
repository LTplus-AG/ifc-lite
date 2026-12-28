#!/bin/bash
# Changeset check for every candidate, plus the results the run logs cut off.
W=$HOME/follow; mkdir -p $W; cd "$(git rev-parse --show-toplevel)"
npm install --silent --ignore-scripts --prefix $W/dep node@22.23.2 pnpm@10.8.1 @changesets/parse@1.1.0 >$W/npm.log 2>&1; echo "dep rc=$?"
export PATH="$W/dep/node_modules/.bin:$PATH"; echo "node $(node -v) pnpm $(pnpm -v)"
git worktree add -q --detach $W/repo HEAD && cd $W/repo && ln -s $W/dep/node_modules node_modules
for p in s3-14918:a6c91511316eaadd7fc18d539bbae38020d76f05 n10-14673:f785496aeb54bd8d032e4f48e97ed3978dd8a6d5 c6-15035:9e7ed235cb3df00366190ff84ca86a42650573c8 c5-15248:a47e8a54659f22b9ea622e4d430fee9ab9ef4497 c6-14697:168f27406e77fbf8b1793de789cf8d1800264b61 a3-15107:a4ecb46f392f3b4d116d104781b1ab91a94084f8 c4-14843:c43556108e5a2e36060b7eb0343469564e5ad44c n15-15128:8dc7434d62029e570b752953a522dbfbdb91fddc a2-15161:6b62e8514aafd393aa94f1823ab2b380fadd6103 r1-14762:cdd97b47fcad64c27ac6de3dd145b53baac84143 r1-14855:735485cc08fc3e860daf6a81550914b34fd8e287 n11-15466:925a95b1acf1ef379bfdde765f2f264085d056bc; do t=${p%%:*}; s=${p#*:}
  git cat-file -e "$s^{commit}" 2>/dev/null || git fetch -q origin "$s" 2>/dev/null
  git checkout -q -f --detach "$s" || { echo "CS $t no-checkout"; continue; }
  node scripts/check-changesets.mjs >$W/cs-$t.log 2>&1; rc=$?; echo "CS $t rc=$rc"; [ $rc = 0 ] || tail -4 $W/cs-$t.log | cut -c1-160
done
