import { Dialog } from '../controls.tsx';
import { showKeys } from '../keys.ts';
import { SHORTCUTS } from '../shortcuts.ts';
import { closeDialog } from './ask.tsx';

export function ShortcutsDialog() {
  const groups = [...new Set(SHORTCUTS.map((s) => s.group))];
  return (
    <Dialog title="Keyboard shortcuts" wide onClose={closeDialog}>
      <div className="keys">
        {groups.map((group) => (
          <section key={group}>
            <h3>{group}</h3>
            <dl>
              {SHORTCUTS.filter((s) => s.group === group && s.keys !== 'Backspace').map((s) => (
                <div key={s.keys}><dt>{showKeys(s.keys)}</dt><dd>{s.label}</dd></div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="dim">OpenLabanda.Studio is free software under the GNU AGPL. <a href="./licenses.txt" target="_blank" rel="noreferrer">What it is built with, and the licences</a></p>
    </Dialog>
  );
}
