/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BCF file writer
 *
 * Creates .bcfzip files from BCFProject structure
 */

import type JSZip from 'jszip';
import type {
  BCFProject,
  BCFTopic,
  BCFViewpoint,
} from './types.js';
import {
  requireCameraChoice,
  writeOrthogonalCamera,
  writePerspectiveCamera,
} from './writer-camera.js';
import {
  writeLine,
  writeClippingPlane,
  writeBitmap,
} from './writer-markup-elements.js';
import { escapeXml } from './xml-text.js';
import { generateUuid } from '@ifc-lite/encoding';
import { assertNoCaseOnlyGuidClashes, bcfGuid } from './xsd-guid.js';
import type { ViewpointFileName } from './writer-viewpoint-filename.js';
import { BcfArchive, sanitizeZipComponent } from './writer-archive.js';
import { writeComponents } from './writer-components.js';
import { isSnapshotOnlyViewpoint, resolveSnapshotBytes, snapshotExt, writeMarkupFile } from './writer-markup.js';
import { allocateViewpointNames, getKeptProject, keptTopicFiles, writeKeptArchiveFiles } from './archive-kept.js';

/**
 * Write a BCFProject to a .bcfzip file
 *
 * @param project - BCF project to write
 * @returns Blob containing the .bcfzip file
 */
export async function writeBCF(project: BCFProject): Promise<Blob> {
  const zip = new BcfArchive();
  const keptProject = getKeptProject(project);

  // Write version file
  writeVersionFile(zip, project.version);

  // Write project file (optional)
  if (project.projectId || project.name) {
    writeProjectFile(zip, project, project.version);
  }

  const usedFolderNames = new Set<string>();
  // Lower-cased top-level names of kept project files, which no topic folder may take.
  const reservedFolderNames = new Set<string>();
  const deferredKept: Array<{ path: string; entry: JSZip.JSZipObject }> = [];
  for (const [relPath, entry] of keptProject?.files ?? []) {
    const lower = relPath.toLowerCase();
    reservedFolderNames.add(lower.includes('/') ? lower.slice(0, lower.indexOf('/')) : lower);
    deferredKept.push({ path: relPath, entry });
  }

  // Write topics (main entries first so kept files can never crowd them out)
  assertNoCaseOnlyGuidClashes(project.topics.values(), project.version);
  for (const topic of project.topics.values()) {
    await writeTopicFolder(zip, topic, project.version, usedFolderNames, reservedFolderNames, deferredKept);
  }

  await writeKeptArchiveFiles(zip, keptProject, deferredKept);
  return zip.toBlob();
}

/**
 * Write bcf.version file
 * Uses buildingSMART standard format with both xsi and xsd namespaces
 *
 * BCF 2.1's version.xsd declares `<DetailedVersion>` as an optional
 * (minOccurs="0") child of `<Version>`. BCF 3.0's version.xsd redefines
 * `<Version>` with ONLY a required `VersionId` attribute and no content
 * model at all (empty content type) -- emitting `<DetailedVersion>` there,
 * or even just the whitespace/newline of a non-self-closing `<Version>...
 * </Version>` pair, produces "Character content is not allowed, because the
 * content type is empty" (libxml2 treats incidental whitespace as character
 * content against an empty content model). So for 3.0 the element must be
 * self-closing with no child content at all, not merely omit DetailedVersion.
 */
function writeVersionFile(zip: BcfArchive, version: '2.1' | '3.0'): void {
  const content =
    version === '3.0'
      ? `<?xml version="1.0" encoding="UTF-8"?>
<Version xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" VersionId="${version}"/>`
      : `<?xml version="1.0" encoding="UTF-8"?>
<Version xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" VersionId="${version}">
  <DetailedVersion>${version}</DetailedVersion>
</Version>`;

  zip.file('bcf.version', content);
}

/**
 * Write project.bcfp file
 * Uses buildingSMART standard format
 *
 * The root element is renamed between versions: 2.1's project.xsd declares
 * root element `<ProjectExtension>` as the sequence `Project?`,
 * `ExtensionSchema` -- where `ExtensionSchema` is an `xs:anyURI` with no
 * `minOccurs`, so it is REQUIRED; 3.0's project.xsd instead declares root
 * element `<ProjectInfo>` containing just a required `<Project>`, and has no
 * `ProjectExtension`/`ExtensionSchema` concept at all. The inner
 * `<Project ProjectId="...">`/`<Name>` shape is unchanged between versions.
 *
 * `<ExtensionSchema>` used to be omitted entirely, which made `project.bcfp`
 * fail 2.1 validation ("Element 'ProjectExtension': Missing child element(s).
 * Expected is ( ExtensionSchema )") in EVERY 2.1 archive this package writes
 * -- 2.1 is the default version and `createBCFProject` always sets a project
 * id, so the file is always present. It is now emitted empty. An empty
 * `xs:anyURI` is a valid instance of the type (verified against the vendored
 * schema), and it is the honest value here: this writer ships no
 * `extensions.xsd`, and `BCFProject.extensions` is not serialized, so there is
 * no extension schema to point at. Naming a file we do not write would trade
 * the schema error for a dangling reference; omitting the element keeps the
 * schema error. Empty does neither.
 */
function writeProjectFile(zip: BcfArchive, project: BCFProject, version: '2.1' | '3.0'): void {
  const projectId = project.projectId || generateUuid();
  const nameElement = project.name ? `\n    <Name>${escapeXml(project.name)}</Name>` : '';
  const rootElement = version === '3.0' ? 'ProjectInfo' : 'ProjectExtension';
  const extensionSchema = version === '3.0' ? '' : '\n  <ExtensionSchema/>';

  const content = `<?xml version="1.0" encoding="UTF-8"?>
<${rootElement} xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <Project ProjectId="${escapeXml(projectId)}">${nameElement}
  </Project>${extensionSchema}
</${rootElement}>`;

  zip.file('project.bcfp', content);
}

/** Write a topic folder with all its contents. */
async function writeTopicFolder(
  zip: BcfArchive,
  topic: BCFTopic,
  version: '2.1' | '3.0',
  usedFolderNames: Set<string>,
  reservedFolderNames: ReadonlySet<string>,
  deferredKept: Array<{ path: string; entry: JSZip.JSZipObject }>,
): Promise<void> {
  const folderName = sanitizeZipComponent(bcfGuid(topic.guid, version), usedFolderNames, 'topic', reservedFolderNames);

  // Sanitize each viewpoint GUID once, up front, so the markup <Viewpoint>
  // reference (written below) and the zip entry (written in
  // writeViewpointFiles) always agree on the same file name. A topic-scoped
  // usedNames set disambiguates viewpoint GUIDs that sanitize identically,
  // the same way topic folders are disambiguated above.
  const usedViewpointNames = new Set<string>();
  const viewpointBaseNames = topic.viewpoints.map((vp) =>
    sanitizeZipComponent(bcfGuid(vp.guid, version), usedViewpointNames, 'viewpoint'),
  );

  // Resolve each viewpoint's snapshot ONCE, before markup.bcf is written, so
  // the `<Snapshot>` reference and the archive entry it names are driven off
  // the SAME decode attempt and can never disagree (#3962): previously the
  // reference was written based on `viewpoint.snapshot`/`snapshotData`'s mere
  // presence, and the actual file write -- which could fail decoding a
  // malformed `data:` URL -- happened later, independently.
  const snapshotBytes = topic.viewpoints.map((vp) => resolveSnapshotBytes(vp));

  // Derive archive file names ONCE, keeping main's names unless a kept file collides (#3612, #16140).
  const specs = topic.viewpoints.map((vp, i) => ({
    guid: bcfGuid(vp.guid, version),
    needsBcfv: !isSnapshotOnlyViewpoint(vp, snapshotBytes[i], version),
    snapshotExt: snapshotBytes[i] !== undefined ? snapshotExt(vp) : undefined,
  }));
  const keptFiles = keptTopicFiles(topic, specs);
  const viewpointFileNames = allocateViewpointNames(viewpointBaseNames, specs, keptFiles);

  // Write markup.bcf
  writeMarkupFile(zip, folderName, topic, version, viewpointFileNames, snapshotBytes);

  // Write viewpoints
  for (let i = 0; i < topic.viewpoints.length; i++) {
    await writeViewpointFiles(zip, folderName, topic.viewpoints[i], viewpointFileNames[i], version, snapshotBytes[i]);
  }
  for (const [relPath, entry] of keptFiles ?? []) deferredKept.push({ path: `${folderName}/${relPath}`, entry });
}

/**
 * Write viewpoint files (bcfv and snapshot)
 */
async function writeViewpointFiles(
  zip: BcfArchive, folderName: string,
  viewpoint: BCFViewpoint,
  fileNames: ViewpointFileName,
  version: '2.1' | '3.0',
  snapshot: Uint8Array | undefined,
): Promise<void> {
  // Shared viewpointFileName() result (#3612) -- the SAME one the caller
  // wrote into the markup reference, so the two can never disagree.
  const filename = fileNames.viewpointFile;
  const snapshotName = `${fileNames.snapshotBase}.${snapshotExt(viewpoint)}`;

  // BCF 3.0 snapshot-only viewpoint (no visualization-info content): markup
  // omitted `<Viewpoint>`, so write only the snapshot file and skip `.bcfv` (#15599).
  if (isSnapshotOnlyViewpoint(viewpoint, snapshot, version)) {
    if (snapshot !== undefined) {
      zip.file(`${folderName}/${snapshotName}`, snapshot);
    }
    return;
  }

  // Write viewpoint XML - use buildingSMART standard format
  let content = `<?xml version="1.0" encoding="UTF-8"?>
<VisualizationInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" Guid="${escapeXml(bcfGuid(viewpoint.guid, version))}">`;

  // Write components
  if (viewpoint.components) {
    content += writeComponents(viewpoint.components, version);
  }

  // Every number below reaches an XSD numeric type, so each goes through
  // `numeric.ts`'s write-side guards; `where` is what puts the offending
  // viewpoint's guid in the error, as the camera checks already do.
  const where = `viewpoint "${viewpoint.guid}"`;

  // Write the cameras. ORTHOGONAL FIRST -- see requireCameraChoice for why the
  // order is not free, and for the 3.0 cardinality rule enforced here.
  requireCameraChoice(viewpoint, version);

  if (viewpoint.orthogonalCamera) {
    content += writeOrthogonalCamera(viewpoint.orthogonalCamera, version, viewpoint.guid);
  }

  if (viewpoint.perspectiveCamera) {
    content += writePerspectiveCamera(viewpoint.perspectiveCamera, version, viewpoint.guid);
  }

  // Write lines
  if (viewpoint.lines && viewpoint.lines.length > 0) {
    content += `\n  <Lines>`;
    for (const line of viewpoint.lines) {
      content += writeLine(line, where);
    }
    content += `\n  </Lines>`;
  }

  // Write clipping planes
  if (viewpoint.clippingPlanes && viewpoint.clippingPlanes.length > 0) {
    content += `\n  <ClippingPlanes>`;
    for (const plane of viewpoint.clippingPlanes) {
      content += writeClippingPlane(plane, where);
    }
    content += `\n  </ClippingPlanes>`;
  }

  // Write bitmaps
  //
  // The wrapper and inner shape both change between versions (v2_1/visinfo.xsd
  // vs v3_0/visinfo.xsd):
  // - 2.1: `<Bitmap>` entries sit DIRECTLY under `<VisualizationInfo>`, no
  //   wrapping element (there is no `<Bitmaps>` in the 2.1 schema at all).
  // - 3.0: entries are wrapped in a `<Bitmaps>` container.
  // See {@link writeBitmap} for the further divergence inside each entry.
  if (viewpoint.bitmaps && viewpoint.bitmaps.length > 0) {
    if (version === '3.0') {
      content += `\n  <Bitmaps>`;
      for (const bitmap of viewpoint.bitmaps) {
        content += writeBitmap(bitmap, version, where);
      }
      content += `\n  </Bitmaps>`;
    } else {
      for (const bitmap of viewpoint.bitmaps) {
        content += writeBitmap(bitmap, version, where);
      }
    }
  }

  content += `\n</VisualizationInfo>`;

  zip.file(`${folderName}/${filename}`, content);

  // Write the snapshot the caller already resolved (see writeTopicFolder /
  // resolveSnapshotBytes) -- this function no longer decodes the `data:` URL
  // itself, so it can never write a file that the markup reference (written
  // earlier, off the same resolution) disagrees with (#3962).
  if (snapshot !== undefined) {
    zip.file(`${folderName}/${snapshotName}`, snapshot);
  }
}

