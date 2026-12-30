/** Small things every dock panel uses: the selection, editing, sound on touch, and a floating panel. */
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Id, MidiRegion, Note, Project, Region, Track } from '../../model/types.ts';
import { barLength, editTrack, regionEnd } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import type { InstrumentDef } from '../../instruments/types.ts';
import { fallbackInstrument, instrumentById } from '../../instruments/registry.ts';
import { edit, endGesture } from '../actions.ts';
import { noteOff, noteOn, onFrame, player, syncPlayer, transport, useTransportState, useView } from '../session.ts';
import { Icon, type IconName } from '../icons.tsx';
import { Popover } from '../overlays.tsx';
import { editChain } from './chain.ts';
import { putNotes, toContent } from './noteEdits.ts';

export { edit, endGesture };

/** The track the dock is about: the selected one, or the one holding the selected clip. */
export function useDockTrack(): Track | null {
  const held = useView((v) => v.heldDock);
  return useStudio((s) => (held ? s.project.tracks.find((t) => t.id === held) : undefined) ?? s.project.tracks.find((t) => t.id === s.selection.trackId)
    ?? s.project.tracks.find((t) => t.regions.some((r) => s.selection.regionIds.has(r.id))) ?? null);
}

/** The selected clip. With several selected, the earliest one on the dock's track. */
export function useDockClip(track: Track | null): Region | null {
  const ids = useStudio((s) => s.selection.regionIds);
  let first: Region | null = null;
  for (const r of track?.regions ?? []) if (ids.has(r.id) && (!first || r.start < first.start)) first = r;
  return first;
}

export const changeTrack = (label: string, id: Id, change: (t: Track) => Track, mergeKey?: string): void => (
  edit(label, (p) => editTrack(p, id, change), mergeKey)
);

export const saveNotes = (label: string, clip: MidiRegion, notes: Note[], mergeKey?: string): void => (
  edit(label, (p) => putNotes(p, clip, notes, barLength(p)), mergeKey)
);

/** Change the effects of a track or bus with an edit made for tracks. */
export const changeChain = (label: string, id: Id, run: (p: Project) => Project, mergeKey?: string): void => (
  edit(label, (p) => editChain(p, id, run), mergeKey)
);

export interface PadInfo { pitch: number; name: string }

/** The pads a track can play: the sampler's own, the kit's, or none for melodic instruments. */
export function padsOf(track: Track): PadInfo[] {
  const ref = track.instrument;
  if (ref?.id === 'sampler') return [...ref.pads ?? []].sort((a, b) => a.pitch - b.pitch).map(({ pitch, name }) => ({ pitch, name }));
  return instrumentOf(track).pads ?? [];
}
/** What the track plays. Without a choice, or with one this version doesn't know, the engine uses the same stand-in. */
export const instrumentOf = (track: Track): InstrumentDef => (
  (track.instrument && instrumentById(track.instrument.id)) ?? fallbackInstrument(track.kind)
);

/** Whether its notes are pitches, and not the pads of a kit. */
export const playsKeys = (track: Track): boolean => {
  const { id, pads } = instrumentOf(track);
  return !pads && (id !== 'sampler' || track.instrument?.params.mode === 'keys');
};

// --- Sound on touch -------------------------------------------------------------------------

const held = new Map<string, number>();
/** Let an edited note be heard. Never recorded. */
export function hear(trackId: Id, pitch: number, velocity = 0.8, ms = 220): void {
  const key = `${trackId}:${pitch}`;
  clearTimeout(held.get(key));
  if (held.has(key)) player.noteOff(trackId, pitch);
  player.noteOn(trackId, pitch, velocity);
  held.set(key, window.setTimeout(() => { held.delete(key); player.noteOff(trackId, pitch); }, ms));
}

const LET_GO = ['pointerup', 'pointercancel', 'blur'] as const;
/**
 * Hold a key or pad until the pointer lets go, wherever that happens, or the window loses the focus.
 * Returns what ends it sooner; ending twice does no harm.
 */
export function holdNote(trackId: Id, pitch: number, velocity: number, onEnd?: () => void): () => void {
  syncPlayer();
  noteOn(trackId, pitch, velocity);
  let on = true;
  const end = () => {
    if (!on) return;
    on = false;
    for (const type of LET_GO) window.removeEventListener(type, end);
    noteOff(trackId, pitch);
    onEnd?.();
  };
  for (const type of LET_GO) window.addEventListener(type, end);
  return end;
}

/** Keys that change the selected clip. A focused handle keeps them to itself, also those it has no use for. */
export const isClipKey = (key: string): boolean => key.startsWith('Arrow') || key === 'Delete' || key === 'Backspace';

/** Calls back on every frame while mounted. The callback writes to the DOM, never to state. */
export function useFrame(callback: () => void): void {
  const latest = useRef(callback);
  latest.current = callback;
  useEffect(() => onFrame(() => latest.current()), []);
}

/** Flash the pads being played. `show` gets the pitches that started since the last frame. */
export function usePlayedNotes(clips: readonly Region[], show: (pitch: number) => void): void {
  const before = useRef(0);
  useFrame(() => {
    const now = transport.position();
    const last = before.current;
    before.current = now;
    if (!useTransportState.getState().playing || now <= last || now - last > 0.25) return;
    for (const r of clips) {
      if (r.type !== 'midi' || r.muted || now < r.start || last >= regionEnd(r)) continue;
      const b = toContent(r, now);
      const a = toContent(r, Math.max(r.start, last));
      for (const n of r.notes) {
        if (a <= b ? n.start >= a && n.start < b : n.start < b || (n.start >= a && n.start < r.offset + r.loopLength)) show(n.pitch);
      }
    }
  });
}

/** Light an element for a moment. */
export function flash(el: Element | null | undefined): void {
  if (!el) return;
  el.classList.add('dock-lit');
  clearTimeout(Number((el as HTMLElement).dataset.lit));
  (el as HTMLElement).dataset.lit = String(window.setTimeout(() => el.classList.remove('dock-lit'), 110));
}

// --- Layout pieces --------------------------------------------------------------------------

/** A button that opens a panel of controls. Escape or a click elsewhere closes it. */
export function Pop({ label, icon, children, title, on, bare }: {
  label: string; icon?: IconName; children: ReactNode | ((close: () => void) => ReactNode); title?: string; on?: boolean;
  /** Only the icon is written on the button. */
  bare?: boolean;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    panel.current?.hidePopover();
    if (useView.getState().size === 'phone') button.current?.focus({ preventScroll: true });
  };
  const place = () => {
    const el = panel.current!;
    const box = button.current!.getBoundingClientRect();
    el.style.left = `${Math.max(4, Math.min(box.left, innerWidth - el.offsetWidth - 4))}px`;
    const below = box.bottom + 4;
    el.style.top = `${Math.max(4, below + el.offsetHeight < innerHeight ? below : box.top - el.offsetHeight - 4)}px`;
  };
  // Also when what is in it grows, or it could reach past the edge of the window.
  useEffect(() => {
    if (!open) return;
    const watch = new ResizeObserver(place);
    watch.observe(panel.current!);
    return () => watch.disconnect();
  }, [open]);
  return (
    <>
      <button
        ref={button} type="button" className={`${bare ? 'ctl-icon' : 'ctl-button dock-pop-button'}${on ? ' on' : ''}`} popoverTarget={id} aria-expanded={open}
        aria-haspopup="dialog" aria-label={bare ? label : undefined} title={title ?? (bare ? label : undefined)}
      >
        {icon && <Icon name={icon} />}{!bare && <>{label}<Icon name="chevron" size={12} /></>}
      </button>
      <Popover
        ref={panel} id={id} popover="auto" role="dialog" aria-label={label} className="dock-pop" close={close}
        onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.newState === 'open'); }}
      >
        {open && (typeof children === 'function' ? children(close) : children)}
      </Popover>
    </>
  );
}

/** A single row above the editor on a phone. Keep the same controls and tab order inside More. */
export function MoreTools({ children }: { children: ReactNode }) {
  const phone = useView((v) => v.size === 'phone');
  return phone ? (
    <Pop bare icon="more" label="More">{(close) => (
      <>
        <div className="phone-heading"><h3>More</h3><button type="button" className="ctl-button" onClick={close}>Done</button></div>
        <div className="dock-wrap">{children}</div>
      </>
    )}</Pop>
  ) : children;
}

export const Empty = ({ children }: { children: ReactNode }) => <div className="dock-empty">{children}</div>;

/** Radio-style row of short choices. */
export function Choice<T extends string>({ label, value, options, onChange }: {
  label: string; value: T | null; options: readonly { value: T; label: string }[]; onChange(value: T): void;
}) {
  return (
    <div className="dock-choice" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}
