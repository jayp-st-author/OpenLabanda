/** After a recording on a phone: keep it, or throw it away and go again from the same place, in one tap. */
import { useStudio } from '../../model/store.ts';
import { run, undo } from '../actions.ts';
import { toggleRecording } from '../recording.ts';
import { toast, transport, useTransportState, useView } from '../session.ts';

export function watchRetakes(): () => void {
  let from = 0;
  let before = useStudio.getState().project;
  return useTransportState.subscribe((s, old) => {
    if (s.recording === old.recording) return;
    if (s.recording) {
      from = transport.position();
      before = useStudio.getState().project;
      return;
    }
    const step = useStudio.getState().past.at(-1);
    // Nothing was kept, for example because it stopped during the count-in.
    if (useView.getState().size !== 'phone' || step?.label !== 'Record' || useStudio.getState().project === before) return;
    const isLast = () => useStudio.getState().past.at(-1) === step;
    const again = () => {
      if (!isLast()) return;
      undo();
      transport.seek(from);
      run(toggleRecording());
    };
    const dismiss = toast({ text: 'Keep this recording?', actions: [{ label: 'Keep', run: () => {} }, { label: 'Record again', run: again }] });
    const off = useStudio.subscribe(() => { if (!isLast()) { off(); dismiss(); } });
  });
}
