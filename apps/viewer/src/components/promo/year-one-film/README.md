# Year-one film

The empty viewer offers the film from 12 December 2026 through 28 February 2027 UTC.
The callout and compact chip share a trigger and a Radix dialog. Activation mounts
the native player. A file pick retires the invitation for this welcome screen.
Dismissal uses the tour notice store. The 4K master is a link only.

The English WebVTT uses one cue per lyric line. Each cue starts when the first
word begins and ends when the last word finishes. The lyrics are unchanged
except for writing the product name as “IFClite”.

## How to remove

- [ ] Delete this folder, including its tests.
- [ ] In `components/viewer/welcome/ViewportWelcome.tsx`, delete the `YearOneFilm`
      import. Replace the entire `data-welcome-mark` wrapper after
      `<ViewportWelcomeCard {...props} />`, including the film mount, with the
      original wide-only mark below. This removes the narrow wrapper and the
      `@container relative` positioning.

      ```tsx
      {wide && (
        <div className="h-[min(560px,64vh)] min-h-[320px]" data-welcome-mark={idle ? 'mounted' : 'deferred'}>
          {idle && (
            <Suspense fallback={null}>
              <WelcomeLayerScene />
            </Suspense>
          )}
        </div>
      )}
      ```

- [ ] Remove `promo.year-one-film` and the empty `promo` group from both feature
      catalogues, the deployment ID assertion and the deployment guide entry.
- [ ] Delete the `yearOneFilm.` block from English pack 38 and the German,
      French, Italian and Russian `viewport-lighting.ts` files.
- [ ] Delete `apps/viewer/public/year-one.en.vtt`.
