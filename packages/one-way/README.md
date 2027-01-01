# One way per job

Private and not published. Every name in here is a working name. The plan and the jobs are in [#16128](https://github.com/LTplus-AG/ifc-lite/issues/16128).

One small set of calls for everything people do with an IFC model: open, read, measure, change, save, show, compare, check, draw. Our viewer and every other program are to use the same ones.

```ts
import { open } from '@ifc-lite/one-way';

const model = await open(file);
const walls = await model.list('IfcWall', ['Pset_WallCommon.FireRating']);
for (const wall of walls) console.log(wall.name, wall.values['Pset_WallCommon.FireRating']);
if (walls.problems.length > 0) console.warn(walls.problems);
```

## Rules

- Every result says itself what it lacks, in its own `problems`. Empty means: nothing known to be missing.
- "Unknown" is never shown as "nothing missing".
- Nothing usable: an `IfcError` with a code.
- A call that isn't built yet throws `NotBuiltError`. It never gives an empty answer.

## How it is put together

| Folder | What |
|---|---|
| `src/types/` | The agreed calls and results. The only place where they are written down |
| `src/index.ts`, `viewer.ts`, `drawing.ts`, `bcf.ts` | The four entries |
| `src/core/` | What all calls share: the opened file, ids, the engine's report on missing parts |
| `src/model.ts` | Puts the calls of a model together |
| all other folders in `src/` | One folder for each job |
| `contract/` | Tests for what the design promises |

`src/viewer/stage.ts` is the line between the rules of the viewer and the picture. Everything above it is tested without a graphics card.

## Working on a job

1. `contract/gaps/` has a test for each promise that is still open. It is written with `openGap` and has to fail because the call isn't built.
2. Build the call in its folder, then change `openGap` to `it`.
3. `contract/surface.txt` lists every public name. If it changes, people can call something new or different. That needs its own yes.
