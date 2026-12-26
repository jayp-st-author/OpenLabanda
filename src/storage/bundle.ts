/** `.olab` project files: a ZIP with project.json and the audio beside it. */
import type { Asset, Id, Project } from '../model/types.ts';
import { usedAssets, validateProject } from './validate.ts';
import { openZip, writeZip } from './zip.ts';

const pathOf = (a: Asset): string => `assets/${a.id}.${a.ext}`;

export async function writeBundle(project: Project, getBytes: (id: Id) => Promise<Blob | undefined>): Promise<Blob> {
  // Better to refuse now than to write a file that can't be opened again.
  validateProject(project);
  const used = usedAssets(project);
  const files = await Promise.all(Object.values(project.assets).map(async (a) => {
    const data = await getBytes(a.id);
    if (!data && used.has(a.id)) throw new Error(`The audio of "${a.name}" is missing, so the project file would be incomplete. Import that file again, or remove its clips.`);
    // Imported tracks shrink to about half this way, and every version of the studio can open it.
    return data ? [{ name: pathOf(a), data, smaller: a.ext === 'wav' }] : [];
  }));
  const zip = await writeZip([{ name: 'project.json', data: JSON.stringify(project) }, ...files.flat()]);
  return new Blob([zip], { type: 'application/x-openlab-project' });
}

export async function readBundle(blob: Blob): Promise<{ project: Project; assets: Map<Id, Blob> }> {
  const zip = await openZip(blob);
  if (!zip.names.includes('project.json')) throw new Error('This is not an OpenLabanda.Studio project file: it has no project inside.');
  let json: unknown;
  try {
    json = JSON.parse(await (await zip.read('project.json')).text());
  } catch (e) {
    throw e instanceof SyntaxError ? new Error('This project file is damaged: the project inside can\'t be read.') : e;
  }
  const project = validateProject(json);
  const assets = new Map<Id, Blob>();
  const used = usedAssets(project);
  for (const a of Object.values(project.assets)) {
    if (zip.names.includes(pathOf(a))) assets.set(a.id, await zip.read(pathOf(a)));
    else if (used.has(a.id)) throw new Error(`This project file is incomplete: the audio of "${a.name}" is missing.`);
  }
  return { project, assets };
}
