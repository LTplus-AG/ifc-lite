# Every break in one short line; first the totals and what was not caught
/^MUT NOT CAUGHT / { miss[++m]=$0; next }
/^MUT .*: # tests/ { n=$0; sub(/^MUT /,"",n); sub(/: # tests.*/,"",n); f=$NF; if (n ~ / \(other files\)$/) { other++; k=n; sub(/ \(other files\)$/,"",k); val[k]=val[k] "+" f } else { o[++c]=n; val[n]=f; if (seen[n]++) dup++ } next }
/^MUT .*: *$/ { none[++z]=$0; next }
/^RC / { rc[++r]=$0; next }
END { printf "RC breaks and comparison runs: %d (63 expected), twice: %d, needed the other files: %d, NOT CAUGHT: %d, without a result: %d\n", c, dup, other, m, z
  for(i=1;i<=m;i++) print "RC " miss[i]; for(i=1;i<=z;i++) print "RC NO RESULT " none[i]; for(i=1;i<=r;i++) print rc[i]
  for(i=1;i<=c;i++) print "RC   " val[o[i]] " red: " o[i] }
