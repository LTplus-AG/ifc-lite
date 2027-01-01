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
| `src/core/` | What all calls share, see below |
| `src/model.ts` | Puts the calls of a model together |
| all other folders in `src/` | One folder for each job |
| `contract/` | Tests for what the design promises |

`src/viewer/stage.ts` is the line between the rules of the viewer and the picture. Everything above it is tested without a graphics card.

## What all calls share (`src/core/`)

- **`OpenedFile`** is what every call gets first. `now()` gives the current `State`. Read it once at the start of a call and stay with it.
- **`State`** is the whole model at one moment, complete in itself: data, ids, shapes, problems. After an edit, its `store` already holds the edited data, as if the file had been saved and opened again. **So there is one way to read, and nobody needs to know about changes.** A `State` never changes, so anything worked out from it can be kept in a `WeakMap`. Only `edit()` makes a new one, and `undo` goes back to the old one. How `edit()` makes the new data is its own business and can become faster without anybody noticing.
- **`Key`** is the number an element has inside. In an IFC file it's also the number of its record. Elements from IFCX and added ones have a `Key`, but no record. An element keeps its id and its `Key` over all edits.
- **`ShapeSource`** gives parts with a `Key`, before the data is read if need be. `shapes()` adds the id and the wholes.
- **`Alignment`**: parts are in the coordinates that aligned models share. A point, direction or plane from a caller belongs to the model: turn it on the way in, and back on the way out. `placeOwn()` and `placeParts()` in `between.ts` lay one model over another: the first while it is being opened, the second when its parts already are where they are.
- **`Reports`** collects what is missing in one state. Work that may still find something is announced with `expect()`, and `all()` waits for it. What concerns only one result stays in that result.
- **`tree.ts`, `choose.ts`:** what a class, a whole or a storey stands for. The same answer for every call.
- **The end of a model** is handled in `ending.ts` and `model.ts`: whoever waits gets the reason, whatever the call is doing. A call only has to stop its own work when `file.ended` says so.

## Working on a job

1. `contract/gaps/` has a test for each promise that is still open. It is written with `openGap`, names the missing call, and has to fail because exactly that call isn't built.
2. Build the call in its folder, then change `openGap` to `it`.
3. `contract/surface.txt` lists every public name. If it changes, people can call something new or different. That needs its own yes.
