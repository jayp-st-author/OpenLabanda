/** What a finger can do to the chosen clip. Moving, trimming and fades are done on the clip itself. */
import { useStudio } from '../../model/store.ts';
import { deleteSelection, duplicateSelection, selectedRegions, song, splitAt } from '../actions.ts';
import { openMenu } from '../controls.tsx';
import { takesOf, trackOf } from '../edits.ts';
import { Icon, type IconName } from '../icons.tsx';
import { showDock, transport } from '../session.ts';
import { toggleTakes } from '../takes-view.ts';
import { clipMenu, takeMenu } from '../timeline/menus.ts';

export function ClipBar() {
  const chosen = useStudio((s) => s.selection.regionIds);
  // The clip may have changed under the same selection.
  useStudio((s) => s.project);
  const [clip] = selectedRegions();
  if (!chosen.size || !clip) return null;
  const takes = takesOf(song(), clip);
  const button = (icon: IconName, text: string, run: (at: Element) => void) => (
    <button type="button" onClick={(e) => run(e.currentTarget)}><Icon name={icon} size={20} /><span>{text}</span></button>
  );
  return (
    <div className="clipbar" role="toolbar" aria-label={chosen.size > 1 ? `${chosen.size} clips` : clip.name}>
      {button('split', 'Split', () => splitAt(transport.position()))}
      {takes.length > 0 && button('mic', 'Takes', (at) => { if (!toggleTakes(trackOf(song(), clip.id)!.id, clip.id)) openMenu(at, takeMenu(clip), 'Takes'); })}
      {button('copy', 'Duplicate', duplicateSelection)}
      {button('trash', 'Delete', deleteSelection)}
      {button('pencil', 'Edit', () => showDock('clip'))}
      {button('more', 'More', (at) => openMenu(at, clipMenu(clip, transport.position()), clip.name))}
    </div>
  );
}
