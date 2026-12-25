/** The bar above the on-screen keyboard: what one key does, for every way of playing. */
import { useStudio } from '../../model/store.ts';
import { NumberField, Select, Switch } from '../controls.tsx';
import { setPlaying, usePlaying } from '../play.ts';
import { useView } from '../session.ts';
import { ARP_PATTERNS, CHORD_SIZES, keyName, LIVE_CHORDS, noteName } from './music.ts';
import { ArpFields } from './RollTools.tsx';
import { Pop } from './shared.tsx';

/** Drum kits have no chords, arpeggios or scales: `keys` is false for them. */
export function PlayBar({ keys }: { keys: boolean }) {
  const s = usePlaying();
  const key = useStudio((st) => st.project.key);
  const phone = useView((v) => v.size === 'phone');
  const chords = LIVE_CHORDS.map((c) => (c.value === 'key' ? { ...c, label: key ? `In key (${keyName(key)})` : 'In key (the song has none)' } : c));
  return (
    <div className="dock-tools dock-play" role="toolbar" aria-label="Playing">
      {keys && (
        <>
          <Select label="Chords" value={s.chord} options={chords} onChange={(chord) => setPlaying({ chord })} />
          {s.chord !== 'off' && <Select label="Notes in the chord" hideLabel value={s.size} options={CHORD_SIZES} onChange={(size) => setPlaying({ size })} />}
          <span className="dock-gap" />
          <Switch label="Arp" checked={s.arp.on} onChange={(on) => setPlaying({ arp: { ...s.arp, on } })} />
          {s.arp.on && (
            <Pop label={`${s.arp.rate} ${ARP_PATTERNS.find((p) => p.value === s.arp.pattern)!.label}`} title="How the arpeggio plays">
              <ArpFields arp={s.arp} onChange={(change) => setPlaying({ arp: { ...s.arp, ...change } })} />
            </Pop>
          )}
          <span className="dock-gap" />
        </>
      )}
      <Switch label="Fixed velocity" checked={s.fixed} onChange={(fixed) => setPlaying({ fixed })} />
      {s.fixed && <NumberField label="Velocity of every key" hideLabel width={48} min={1} max={127} digits={0} value={s.velocity} onChange={(v) => setPlaying({ velocity: Math.round(v) })} />}
      <span className="dock-gap" />
      <Switch label="Sustain" checked={s.sustain || s.tab} onChange={(sustain) => setPlaying({ sustain })} />
      {keys && !phone && (
        <>
          <span className="dock-gap" />
          <Select
            label="Letter keys" value={s.layout} options={[{ value: 'piano', label: 'Piano' }, { value: 'scale', label: key ? `Scale (${keyName(key)})` : 'Scale (C)' }]}
            onChange={(layout) => setPlaying({ layout })}
          />
        </>
      )}
      <span className="dock-push" />
      {/* Not a live region: reading out every note would drown the music. */}
      <span className="num dock-last" title="The note played last, and its velocity">
        <span className="sr-only">Last note: </span>{s.last ? `${noteName(s.last.pitch)} · ${Math.max(1, Math.round(s.last.velocity * 127))}` : '–'}
      </span>
    </div>
  );
}
