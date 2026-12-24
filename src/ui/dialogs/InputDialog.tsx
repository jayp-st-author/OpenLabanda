/** Choose and check the recording input. */
import { useEffect, useState } from 'react';
import type { InputDevice } from '../../engine/recorder.ts';
import { Button, Dialog, Meter, NumberField, Select, Switch } from '../controls.tsx';
import { closeUnlessArmed, openInput, recorder, setInput, useInput } from '../recording.ts';
import { messageOf } from '../toast.ts';
import { holdMicrophone } from '../wake.ts';
import { closeDialog } from './ask.tsx';

export function InputDialog() {
  const input = useInput();
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    const wasOpen = recorder.isOpen;
    holdMicrophone(true);
    (async () => {
      if (!wasOpen) await openInput();
      // Names are only known once the browser has allowed the microphone.
      setDevices(await recorder.devices());
    })().catch((e) => setError(messageOf(e)));
    return () => { closeUnlessArmed(); holdMicrophone(false); };
  }, []);
  const set = (change: Parameters<typeof setInput>[0]) => { setError(''); setInput(change).catch((e) => setError(messageOf(e))); };
  return (
    <Dialog title="Recording input" onClose={closeDialog}>
      <div className="form">
        <Select
          label="Input" value={input.deviceId} onChange={(deviceId) => set({ deviceId })}
          options={[{ value: '', label: 'The default input' }, ...devices.filter((d) => d.id && d.id !== 'default').map((d) => ({ value: d.id, label: d.name }))]}
        />
        <Meter read={() => recorder.level()} label="Input level" />
        <Switch label="Stereo" checked={input.stereo} onChange={(stereo) => set({ stereo })} />
        <Switch label="Hear yourself (use headphones, or it howls)" checked={input.monitoring} onChange={(monitoring) => set({ monitoring })} />
        <NumberField label="Timing correction" value={input.calibration * 1000} min={-200} max={500} digits={0} unit="ms" onChange={(ms) => set({ calibration: ms / 1000 })} />
        <p className="dim">Recordings are lined up by the delay your equipment reports. If they still land late, raise this; if early, lower it.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
      <div className="ctl-dialog-actions"><Button primary onClick={closeDialog}>Done</Button></div>
    </Dialog>
  );
}
