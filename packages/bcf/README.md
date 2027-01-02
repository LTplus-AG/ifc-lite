# @ifc-lite/bcf

BCF (BIM Collaboration Format) support for IFClite. Reads and writes `.bcf` (BCF 2.1 and 3.0; `.bcfzip` files can also be read) — the topic-tracking format every BIM tool speaks (Revit, Archicad, Solibri, BIMcollab, etc.). For live OpenCDE BCF REST servers, use [`@ifc-lite/bcf-api`](https://www.npmjs.com/package/@ifc-lite/bcf-api); in scripts, use `bim.bcf` from [`@ifc-lite/sdk`](https://www.npmjs.com/package/@ifc-lite/sdk).

## Installation

```bash
npm install @ifc-lite/bcf
```

## Read a BCF file

```typescript
import { readBCF } from '@ifc-lite/bcf';

const response = await fetch('coordination.bcf');
if (!response.ok) throw new Error(response.statusText);
const buffer = await response.arrayBuffer();
const project = await readBCF(buffer);

console.log(`${project.topics.size} topics, version ${project.version}`);

for (const topic of project.topics.values()) {
  console.log(`[${topic.priority}] ${topic.title}`);
  console.log(`  by ${topic.creationAuthor}, status: ${topic.topicStatus}`);
  console.log(`  ${topic.comments.length} comments, ${topic.viewpoints.length} viewpoints`);
}
```

## Create a BCF file

```typescript
import { createBCFProject, createBCFTopic, addTopicToProject, writeBCF } from '@ifc-lite/bcf';

const project = createBCFProject({
  name: 'Coordination Pass — Round 3',
  version: '3.0',
});

const topic = createBCFTopic({
  title: 'Missing fire rating on east-facade walls',
  author: 'reviewer@example.com',
  priority: 'High',
  topicStatus: 'Open',
  topicType: 'Issue',
  description: 'Walls on grid F1-F6 have no Pset_WallCommon.FireRating set.',
});

addTopicToProject(project, topic);

const blob = await writeBCF(project);
const url = URL.createObjectURL(blob);
// download the .bcf file
```

## Add a viewpoint with selection

```typescript
import { createBCFTopic, createViewpoint, addViewpointToTopic } from '@ifc-lite/bcf';

const topic = createBCFTopic({
  title: 'Missing fire rating on east-facade walls',
  author: 'reviewer@example.com',
});

const viewpoint = createViewpoint({
  camera: {
    position: { x: 50, y: 30, z: 12 },
    target: { x: 0, y: 0, z: 0 },
    up: { x: 0, y: 0, z: 1 },
    fov: Math.PI / 3, // field of view in radians (60 degrees)
    // Required for BCF 3.0 (viewport width / height, must be > 0). v3_0's
    // visinfo.xsd makes `<AspectRatio>` mandatory on every camera and this
    // package will not invent one, so `writeBCF` throws for the whole archive
    // on the first camera that lacks it. Omit it only when writing 2.1, which
    // has no such element.
    aspectRatio: 16 / 9,
  },
  // Highlight specific entities by their IFC GlobalId
  selectedGuids: ['1abc2def3GhI4jKlM5nOpQ', '2bcd3efg4HiJ5kLmN6oPqR'],
  // Isolate: show only these entities (isolation mode, defaultVisibility=false)
  visibleGuids: ['1abc2def3GhI4jKlM5nOpQ'],
});

addViewpointToTopic(topic, viewpoint);
```

## GlobalId ↔ UUID conversion

BCF identifies elements by IFC GlobalId (22-char base64). The package ships utilities for round-tripping with binary UUIDs:

```typescript
import { ifcGuidToUuid, uuidToIfcGuid } from '@ifc-lite/bcf';

const uuid = ifcGuidToUuid('1abc2def3GhI4jKlM5nOpQ');
// → '649660a7-a290-d0ad-212d-52f585c58cda'

const back = uuidToIfcGuid(uuid);
// → '1abc2def3GhI4jKlM5nOpQ'
```

## Also included

- `createBCFFromIDSReport` - turn an IDS validation report into a BCF file, one topic per failing spec
- `computeMarkerPositions` - viewer-agnostic 3D topic marker positions for any renderer to draw
- Camera round-trip helpers (`cameraToPerspective`, `orthogonalToCamera`, ...) and section-plane conversion
- Comments and status: `createBCFComment`, `addCommentToTopic`, `updateTopicStatus`
- `extractViewpointState` - read camera, selection, visibility and section planes back out of a viewpoint
- `translateViewpoint` / `viewpointFromWorld` - move a viewpoint between world coordinates and a shifted render frame
- `fillMissingSnapshots` / `placeholderSnapshotPng` - give snapshot-less viewpoints a placeholder image for tools that require one
- `toARGBColor` / `parseARGBColor` - BCF `ARGB` hex colours
- `generateIfcGuid`, `generateUuid`, `isValidIfcGuid`, `isValidUuid`

## API

See the [BCF Guide](https://ifclite.dev/docs/guide/bcf/) and [API Reference](https://ifclite.dev/docs/api/typescript/#ifc-litebcf).

## License

[MPL-2.0](https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE)
