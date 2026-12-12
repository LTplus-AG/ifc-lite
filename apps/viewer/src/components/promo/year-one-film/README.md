# Year-one film

The empty viewer offers the film from 12 December 2026 through 28 February 2027 UTC.
The callout and compact chip share a trigger and a Radix dialog. Activation mounts
the native player. A file pick retires the invitation for this welcome screen.
Dismissal uses the tour notice store. The 4K master is a link only.

The English WebVTT groups consecutive words in `lyrics-sync-v6.json` by line,
from the first word’s `t_on` through the last word’s `t_off`. Only the product
spelling changes, from “I-F-C Lite” to “IFClite”.

## How to remove

- [ ] Delete this folder, including its tests.
- [ ] Remove the import and mount in `components/viewer/welcome/ViewportWelcome.tsx`.
- [ ] Remove `promo.year-one-film` and the empty `promo` group from both feature
      catalogues, the deployment ID assertion and the deployment guide entry.
- [ ] Delete the `yearOneFilm.` block from English pack 38 and the German,
      French, Italian and Russian `viewport-lighting.ts` files.
- [ ] Delete `apps/viewer/public/year-one.en.vtt`.
