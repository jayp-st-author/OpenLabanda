import { Button, Dialog } from '../controls.tsx';
import { closeDialog, showDialog } from '../dialogs/ask.tsx';
import { toast, toastError } from '../session.ts';
import { readPresetLink } from './presetLink.ts';
import { freeName, updatePresets } from './userPresets.ts';

export async function offerPresetLink(hash: string, base: string): Promise<void> {
  try {
    const preset = await readPresetLink(hash, base);
    const add = () => {
      try {
        updatePresets((list) => [...list, { ...preset, name: freeName(preset.name, list) }]);
        closeDialog();
        toast({ text: 'Preset added.' });
      } catch (e) { toastError(e); }
    };
    showDialog(
      <Dialog title="Add shared preset" onClose={closeDialog}>
        <p><strong>{preset.name}</strong></p>
        <p>Effects preset</p>
        <div className="ctl-dialog-actions">
          <Button onClick={closeDialog} autoFocus>Not now</Button>
          <Button primary onClick={add}>Add preset</Button>
        </div>
      </Dialog>,
    );
  } catch (e) { toastError(e); }
}
