/** Before a sound may cost one of the user's Splice credits. */
import { useEffect, useRef, useState } from 'react';
import { beSure } from '../../splice/account.ts';
import { Button, Dialog } from '../controls.tsx';
import { closeDialog } from '../dialogs/ask.tsx';

export function CreditDialog({ name, done }: { name: string; done(yes: boolean): void }) {
  const [sure, setSure] = useState(false);
  const said = useRef(false);
  const answer = (yes: boolean) => {
    if (said.current) return;
    said.current = true;
    if (yes && sure) beSure();
    closeDialog();
    done(yes);
  };
  // Another dialog came in its place.
  useEffect(() => () => { if (!said.current) { said.current = true; done(false); } }, []);
  return (
    <Dialog title={`Get “${name}”`} onClose={() => answer(false)}>
      <p>This uses one of your Splice credits, unless you already have this sound.</p>
      <label className="splice-sure"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> Don't ask again</label>
      <div className="ctl-dialog-actions">
        <Button onClick={() => answer(false)}>Cancel</Button>
        <Button primary onClick={() => answer(true)}>Get it</Button>
      </div>
    </Dialog>
  );
}
