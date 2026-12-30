/** Drum patterns as rows of steps. The cells are a view of the clip's notes; see patterns.ts. */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent, ReactNode, RefObject } from 'react';
import type { MidiRegion, Note, Project, Track } from '../../model/types.ts';
import { addRegion, barLength, mapRegions, newProject, regionEnd, setTempo } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { inOneStep } from '../actions.ts';
import { formatPercent, plural } from '../format.ts';
import { Button, IconButton, Knob, NumberField, Switch, openMenu } from '../controls.tsx';
import { toast, transport, useTransportState, useView } from '../session.ts';
import { PadGrid } from './PadGrid.tsx';
import { setLoop } from './audioEdits.ts';
import { launch, liveNow, machine, playPattern, toggleLive, usePatternPlay, withPatterns } from './pattern-play.ts';
import { type DrumPattern, drumNotes } from './drum-patterns.ts';
import { changedSound, soundMenu } from './drumSounds.ts';
import { toContent } from './noteEdits.ts';
import { noteName } from './music.ts';
import { PatternList } from './PatternList.tsx';
import {
  type StepGrid as Grid, SLOT_NAMES, type StepKind, clearRow, clipFromPattern, fillRow, freeBar, inGrid, keepSlot, patternKey, patternLength, patternNotes,
  patternSlots, readRow, readSwing, rebase, roomFor, setPatternLength, setStep, setSwing, snapToSteps, stepCount, stepGrid, stepOf, stepStart,
} from './patterns.ts';
import { Choice, MoreTools, type PadInfo, Pop, edit, endGesture, flash, holdNote, padsOf, useFrame, usePlayedNotes } from './shared.tsx';

const LEVELS = [{ value: 'soft', label: 'Soft', velocity: 0.4 }, { value: 'medium', label: 'Medium', velocity: 0.75 }, { value: 'loud', label: 'Loud', velocity: 1 }] as const;
const KINDS = [{ value: '16', label: '1/16' }, { value: '32', label: '1/32' }, { value: '16T', label: 'Triplet' }] as const;
const BARS = [1, 2, 4] as const;
/** Bars shown at once; longer clips turn pages. On a phone one bar is already wider than the screen. */
const PAGE = { computer: 4, phone: 1 };
/** Pixels a finger may wander and still be a tap. */
const SLOP = 8;

/** Set once somebody knows how the grid moves sideways under a finger. */
const MOVED = 'openlab:grid-moved';
const knowsMoving = (): boolean => { try { return localStorage.getItem(MOVED) !== null; } catch { return false; } };

let copied: { notes: Note[]; length: number } | null = null;
let strokes = 0;

export function StepGrid({ track, clip, onRoll }: { track: Track; clip: MidiRegion; onRoll(): void }) {
  const project = useStudio((s) => s.project);
  const bar = barLength(project);
  const [kind, setKind] = useState<StepKind>(() => guessKind(clip, bar, project.bpm));
  const [velocity, setVelocity] = useState(0.75);
  // Kept only until the pattern has a note on a late step, which then says it itself.
  const [plannedSwing, setPlannedSwing] = useState(0);
  const [linked, setLinked] = useState(true);
  const [page, setPage] = useState(0);
  const phone = useView((v) => v.size === 'phone');
  const perPage = phone ? PAGE.phone : PAGE.computer;
  const [lastCursor, setCursor] = useState({ row: 0, step: 0 });
  // Another pattern opens in its own step size; the level and the link setting stay as they were.
  const [shown, setShown] = useState(clip.id);
  if (shown !== clip.id) {
    setShown(clip.id);
    setKind(guessKind(clip, bar, project.bpm));
    setPage(0);
    setPlannedSwing(0);
  }

  // A drum track without any notes offers patterns first. Once this clip has had notes or was left empty on purpose, it is a grid.
  const [begun, setBegun] = useState('');
  if (clip.notes.length > 0 && begun !== clip.id) setBegun(clip.id);

  const length = patternLength(clip);
  const allBars = Math.max(1, Math.ceil(length / bar - 1e-3));
  const pages = Math.ceil(allBars / perPage);
  const at = Math.min(page, pages - 1);
  const bars = Math.min(perPage, allBars - at * perPage);
  const whole = useMemo(() => stepGrid(clip.offset, allBars, bar, project.bpm, kind), [clip.offset, allBars, bar, project.bpm, kind]);
  const swing = useMemo(() => readSwing(whole, clip.notes) ?? plannedSwing, [whole, clip.notes, plannedSwing]);
  const grid = useMemo(() => stepGrid(clip.offset + at * perPage * bar, bars, bar, project.bpm, kind, swing), [clip.offset, at, perPage, bars, bar, project.bpm, kind, swing]);

  const pads = useMemo(() => {
    const known = padsOf(track);
    const names = new Set(known.map((p) => p.pitch));
    const extra = [...new Set(clip.notes.map((n) => n.pitch))].filter((p) => !names.has(p)).sort((a, b) => a - b);
    return [...known, ...extra.map((pitch): PadInfo => ({ pitch, name: noteName(pitch) }))];
  }, [track.instrument, clip.notes]);

  const steps = stepCount(grid);
  // The pattern or the kit may have become smaller.
  const cursor = { row: Math.max(0, Math.min(pads.length - 1, lastCursor.row)), step: Math.min(steps - 1, lastCursor.step) };

  const slots = useMemo(() => patternSlots(track.regions), [track.regions]);
  const slot = slots.find((s) => s.clips.some((c) => c.id === clip.id));
  const twins = slot?.clips.length ?? 1;
  const more = slots.filter((s) => Number(s.name)).length;

  /** Change the pattern here, and in every clip that plays the same one when they are linked. A drag keeps the clips it began with. */
  const group = useRef<{ key: string; ids: Set<string> } | null>(null);
  const change = (label: string, run: (r: MidiRegion) => MidiRegion, mergeKey?: string) => edit(label, (p) => {
    const now = p.tracks.find((t) => t.id === track.id)?.regions ?? [];
    const self = now.find((r) => r.id === clip.id);
    if (self?.type !== 'midi') return p;
    const key = patternKey(self);
    const ids = mergeKey && group.current?.key === mergeKey ? group.current.ids
      : new Set(now.filter((r) => r.id === clip.id || (linked && r.type === 'midi' && patternKey(r) === key)).map((r) => r.id));
    group.current = mergeKey ? { key: mergeKey, ids } : null;
    const changed = keepSlot(now, ids, (r) => run(rebase(r)));
    return mapRegions(p, ids, (r) => (r.type === 'midi' ? changed(r) : r));
  }, mergeKey);
  /** Change the notes; each clip counts them from its own start. */
  const changeNotes = (label: string, run: (g: Grid, notes: Note[]) => Note[], mergeKey?: string, g = grid) => (
    change(label, (r) => ({ ...r, notes: run({ ...g, origin: g.origin - clip.offset + r.offset }, r.notes) }), mergeKey)
  );

  const stroke = useRef<{ on: boolean; key: string; last: string } | null>(null);
  const paint = (row: number, step: number, hear?: typeof holdNote) => {
    const pad = pads[row];
    const s = stroke.current;
    if (!pad || !s || s.last === `${row}:${step}`) return;
    s.last = `${row}:${step}`;
    setCursor({ row, step });
    changeNotes('Draw beat', (g, notes) => setStep(g, notes, pad.pitch, step, s.on ? velocity : null), s.key);
    if (s.on) hear?.(track.id, pad.pitch, velocity);
  };
  const cellOf = (e: { clientX: number; clientY: number }) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-step]');
    return el ? { row: Number(el.dataset.row), step: Number(el.dataset.step) } : null;
  };
  const isOn = (row: number, step: number) => {
    const note = pads[row] && readRow(grid, clip.notes, pads[row].pitch).on.get(step);
    return note ?? null;
  };
  /** Pressing a step at another level changes its level; pressing it again at the same level clears it. */
  const wants = (row: number, step: number) => {
    const note = isOn(row, step);
    return !note || Math.abs(note.velocity - velocity) > 0.02;
  };
  const beginStroke = (row: number, step: number, hear?: typeof holdNote) => {
    stroke.current = { on: wants(row, step), key: `steps-${++strokes}`, last: '' };
    paint(row, step, hear);
  };
  const endStroke = () => { if (stroke.current) { stroke.current = null; endGesture(); } };

  /** Where each finger is. The browser scrolls up and down by itself and then takes the finger away; see touch-action in roll.css. */
  const fingers = useRef(new Map<number, number>());
  /** A finger on a step that may still become a tap, a line along the row or scrolling. */
  const waiting = useRef<{ row: number; step: number; x: number; y: number } | null>(null);
  const onPointerDown = (e: PointerEvent) => {
    const hit = e.button === 0 ? cellOf(e) : null;
    if (e.pointerType === 'touch' || e.pointerType === 'pen') {
      if (e.isPrimary) fingers.current.clear();
      fingers.current.set(e.pointerId, e.clientX);
      endStroke();
      waiting.current = hit && fingers.current.size === 1 ? { ...hit, x: e.clientX, y: e.clientY } : null;
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    if (!hit) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    beginStroke(hit.row, hit.step, holdNote);
  };
  const onPointerMove = (e: PointerEvent) => {
    const x = fingers.current.get(e.pointerId);
    if (x !== undefined) {
      fingers.current.set(e.pointerId, e.clientX);
      if (fingers.current.size > 1) {
        // Two fingers go the same way, so following one is enough.
        if (e.isPrimary) scroller.current!.scrollLeft -= e.clientX - x;
        return;
      }
      const from = waiting.current;
      if (from) {
        const [along, across] = [Math.abs(e.clientX - from.x), Math.abs(e.clientY - from.y)];
        if (Math.max(along, across) < SLOP) return;
        waiting.current = null;
        if (across >= along) return;
        beginStroke(from.row, from.step, holdNote);
      }
    }
    const hit = stroke.current && cellOf(e);
    if (hit) paint(hit.row, hit.step);
  };
  const onPointerCancel = (e: PointerEvent) => {
    fingers.current.delete(e.pointerId);
    waiting.current = null;
    endStroke();
  };
  const onPointerUp = (e: PointerEvent) => {
    const tapped = waiting.current;
    // Heard a moment later, or this same letting go would end the note.
    if (tapped) beginStroke(tapped.row, tapped.step, (id, pitch, level) => { setTimeout(() => tapNote(id, pitch, level)); return () => {}; });
    onPointerCancel(e);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-step]');
    if (!cell || e.altKey) return;
    if (e.ctrlKey || e.metaKey) {
      if (e.key === 'c') copy(); else if (e.key === 'v') paste(); else return;
    } else {
      const to = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
      const { row, step } = cursor;
      if (to) {
        const next = { row: Math.max(0, Math.min(pads.length - 1, row + to[0]!)), step: Math.max(0, Math.min(steps - 1, step + to[1]!)) };
        setCursor(next);
        table.current?.querySelector<HTMLElement>(`[data-row="${next.row}"][data-step="${next.step}"]`)?.focus();
      } else if (e.key === ' ' || e.key === 'Enter') {
        beginStroke(row, step);
        endStroke();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        changeNotes('Draw beat', (g, notes) => setStep(g, notes, pads[row]!.pitch, step, null));
      } else if (/^[123]$/.test(e.key)) {
        changeNotes('Change level', (g, notes) => setStep(g, notes, pads[row]!.pitch, step, LEVELS[Number(e.key) - 1]!.velocity));
      } else return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const copy = () => { copied = { notes: patternNotes(clip), length }; toast({ text: 'Pattern copied' }); };
  const paste = () => {
    const from = copied;
    if (!from) { toast({ text: 'Copy a pattern first' }); return; }
    change('Paste pattern', (r) => ({ ...setPatternLength(r, from.length), offset: 0, notes: from.notes.map((n) => ({ ...n })) }));
  };

  const table = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const begin = () => {
    // The pressed button goes away, so someone using the keyboard goes on in the grid.
    if (document.activeElement?.closest('.dock-start')) requestAnimationFrame(() => table.current?.querySelector<HTMLElement>('[data-step][tabindex="0"]')?.focus());
    setBegun(clip.id);
  };
  /** With nothing else in it, a song at the tempo every new one has takes over that of the pattern. */
  const isNew = useTransportState((s) => !s.recording) && project.bpm === newProject().bpm && project.tracks.every((t) => t.regions.every((r) => r.id === clip.id));
  const bpmFor = (d: DrumPattern) => (isNew ? d.bpm : project.bpm);
  const choosePattern = (d: DrumPattern) => {
    begin();
    const label = `Pattern: ${d.name}`, bpm = bpmFor(d), long = barLength({ ...project, bpm });
    const notes = drumNotes(d, long, bpm, new Set(padsOf(track).map((p) => p.pitch)));
    inOneStep(() => {
      edit(label, (p) => setTempo(p, bpm));
      const { regions } = useStudio.getState().project.tracks.find((t) => t.id === track.id)!;
      change(label, (r) => {
        const room = roomFor(regions, r, d.bars * long, long);
        return { ...setPatternLength(r, room), offset: 0, notes: notes.filter((n) => n.start < room - 1e-6) };
      });
    });
    endGesture();
    if (bpm !== project.bpm) toast({ text: `The song's tempo is ${bpm} BPM now.` });
    setKind(d.steps);
    setPlannedSwing(d.swing);
    setPage(0);
  };
  const clearPattern = () => change('Clear pattern', (r) => ({ ...r, notes: [] }));

  const place = (notes: readonly Note[], long: number, name: string, label: string, slot?: string) => {
    const made = clipFromPattern(notes, long, freeBar(track.regions, transport.position(), long, bar), name, slot);
    edit(label, (p) => addRegion(p, track.id, made));
    useStudio.getState().selectRegions([made.id], track.id);
  };
  const setBars = (n: number) => {
    setPage(0);
    change('Change pattern length', (r) => setPatternLength(r, n * bar));
  };

  const loose = useMemo(() => clip.notes.filter((n) => inGrid(grid, n) && stepOf(grid, n) < 0).length, [clip.notes, grid]);

  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: Event) => { machine.open = box.current?.contains(e.target as Node) ? { trackId: track.id, clip } : null; };
    if (machine.open) machine.open = { trackId: track.id, clip };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [track.id, clip]);
  useEffect(() => () => { machine.open = null; }, []);
  const playing = useTransportState((s) => s.playing);
  const alone = usePatternPlay((s) => s.alone?.trackId === track.id) && playing;
  const live = usePatternPlay((s) => s.live === track.id);
  const turns = usePatternPlay((s) => s.turns);
  /** In live mode: the clips whose patterns play now and next. */
  const [heard, setHeard] = useState('');
  useFrame(() => {
    const now = liveNow(track);
    setHeard(now ? `${now.clipId} ${now.next ?? ''}` : '');
  });
  const [nowId, nextId] = heard.split(' ');
  // The pads light up with what is heard, which in live mode isn't what stands in the song.
  const liveTrack = useMemo(() => (live ? withPatterns({ ...project, tracks: [track] }).tracks[0]! : track), [live, turns, track, project]);

  const pick = useRef<HTMLDivElement>(null);
  usePlayedNotes(live ? noClips : [clip], (pitch) => flash(table.current?.querySelector(`[data-pad="${pitch}"]`)));
  useFrame(() => {
    const el = pick.current;
    if (!el) return;
    const now = transport.position();
    const into = now >= clip.start && now < regionEnd(clip) ? (toContent(clip, now) - grid.origin) / (grid.bars * bar) : -1;
    el.style.visibility = into >= 0 && into < 1 ? 'visible' : 'hidden';
    el.style.left = `${(into * 100).toFixed(2)}%`;
  });

  const level = LEVELS.find((l) => Math.abs(l.velocity - velocity) < 0.005)?.value ?? null;
  // Rows draw only when their notes change, so they reach the newest menu through this.
  const openRow = useRef<(el: Element, pad: PadInfo) => void>(() => {});
  openRow.current = (el, pad) => openMenu(el, rowMenu(pad, grid, project, velocity, changeNotes), pad.name);
  const openSound = useRef<(el: Element, pad: PadInfo) => void>(() => {});
  openSound.current = (el, pad) => openMenu(el, soundMenu(track, pad), `Sound of ${pad.name}`);
  const next = Math.min(Infinity, ...track.regions.filter((r) => r.id !== clip.id && r.start >= regionEnd(clip) - 1e-6).map((r) => r.start));
  const start = !live && pads.length > 0 && begun !== clip.id && !track.regions.some((r) => r.type === 'midi' && r.notes.length > 0);
  const [hint, setHint] = useState(false);
  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => setHint(!start && !live && el.scrollWidth > el.clientWidth && !knowsMoving() && (phone || matchMedia('(pointer: coarse)').matches));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [start, live, phone, steps, pads.length]);
  const endHint = () => {
    setHint(false);
    try { localStorage.setItem(MOVED, '1'); } catch { /* Storage can be disabled. It comes back then. */ }
  };
  const slotsBar = (
    <div className="dock-slots" role="group" aria-label="Patterns">
      {SLOT_NAMES.map((name) => {
        const s = slots.find((x) => x.name === name);
        const plays = (id?: string) => !!s && !!id && s.clips.some((c) => c.id === id);
        const now = live ? plays(nowId) : !!s && s === slot;
        return (
          <span key={name} className={`dock-slot${now ? ' on' : ''}${live && plays(nextId) ? ' next' : ''}${s ? '' : ' empty'}`}>
            <button
              type="button" aria-pressed={now} title={s ? `Pattern ${name}, ${plural(s.clips.length, 'clip')}` : `Start pattern ${name}`}
              aria-label={s ? `Pattern ${name}, ${plural(s.clips.length, 'clip')}` : `Start pattern ${name}`}
              onClick={() => {
                if (!s) { place([], bar, `Pattern ${name}`, 'New pattern', name); return; }
                useStudio.getState().selectRegions([s.clips[0]!.id], track.id);
                if (live) launch(s.clips[0]!.id);
              }}
            >
              {name}
            </button>
            {s && (
              <button
                type="button" aria-label={`Place pattern ${name} in the song`} title="Place in the song, in the next free bar from the playhead"
                onClick={() => place(patternNotes(s.clips[0]!), patternLength(s.clips[0]!), s.clips[0]!.name, 'Place pattern', s.clips[0]!.slot)}
              >+</button>
            )}
          </span>
        );
      })}
      {more > 0 && <span className="dim">{plural(more, 'more pattern')} in the song{slot && Number(slot.name) ? `, this is number ${slot.name}` : ''}</span>}
      {track.sparePatterns?.map((pattern) => (
        <Button key={pattern.name} title="Place this saved pattern in the next free bar"
          onClick={() => place(pattern.notes, pattern.duration, pattern.name, 'Place pattern')}>+ {pattern.name}</Button>
      ))}
      {twins > 1 && <Switch label={`Change all ${twins} clips with this pattern`} checked={linked} onChange={setLinked} />}
    </div>
  );
  /** First on a phone, where the tools are one line that scrolls. */
  const turn = pages > 1 && (
    <>
      <IconButton icon="chevron" className="dock-turn-left" label="Earlier bars" disabled={at === 0} onClick={() => setPage(at - 1)} />
      <span className="num">{bars > 1 ? `Bars ${at * perPage + 1}–${at * perPage + bars}` : `Bar ${at * perPage + 1}`} of {allBars}</span>
      <IconButton icon="chevronRight" label="Later bars" disabled={at === pages - 1} onClick={() => setPage(at + 1)} />
    </>
  );
  return (
    <div ref={box} className="dock-steps">
      {!start && (
        <div className="dock-tools" role="toolbar" aria-label="Step grid">
          {phone && turn}
          <IconButton
            icon={alone ? 'stop' : 'play'} on={alone} label={alone ? 'Stop the pattern' : 'Play this pattern alone'}
            onClick={() => { if (playing && !alone) transport.stop(); playPattern(track.id, clip); }}
          />
          <Button aria-pressed={live} className={live ? 'dock-live-on' : ''} title={phone ? 'Pattern buttons switch at the next bar' : 'Pattern buttons switch at the next bar (Shift+L)'} onClick={toggleLive}>Live</Button>
          <MoreTools>
            {phone && !live && slotsBar}
            <Button icon="keys" onClick={onRoll}>Piano roll</Button>
            <Choice label="Pattern length" value={BARS.includes(allBars as 1) ? String(allBars) : null} options={BARS.map((n) => ({ value: String(n), label: n === 1 ? '1 bar' : `${n} bars` }))} onChange={(v) => setBars(Number(v))} />
            <Choice label="Steps" value={kind} options={KINDS} onChange={(v) => setKind(v)} />
            <Switch
              label="Loop" checked={clip.loopLength > 0}
              onChange={(on) => edit(on ? 'Loop clip' : 'Stop looping clip', (p) => mapRegions(p, new Set([clip.id]), (r) => setLoop(r, on, next)))}
            />
            <Choice label="Level of new hits" value={level} options={LEVELS} onChange={(v) => setVelocity(LEVELS.find((l) => l.value === v)!.velocity)} />
            <NumberField label="Exact level" hideLabel width={56} unit="%" min={1} max={100} digits={0} value={velocity * 100} onChange={(v) => setVelocity(v / 100)} />
            <Knob
              bare size={26} label="Swing" value={swing} min={0} max={1} defaultValue={0} format={formatPercent} disabled={kind === '16T'}
              onCommit={() => { group.current = null; endGesture(); }}
              onChange={(v) => { setPlannedSwing(v); changeNotes('Swing', (g, notes) => setSwing(g, notes, v), 'steps-swing', { ...whole, swing }); }}
            />
            <span className="dim">Swing {formatPercent(swing)}</span>
            <span className="dock-push" />
            {loose > 0 && <Button title="Move them to the nearest step" onClick={() => changeNotes('Snap to steps', snapToSteps)}>{plural(loose, 'hit')} off the grid: snap</Button>}
            {!phone && turn}
            {pads.length > 0 && <Pop label="Patterns">{(close) => <PatternList track={track} bpmFor={bpmFor} onPick={(d) => { close(); choosePattern(d); }} />}</Pop>}
            <Button icon="trash" disabled={!clip.notes.length} onClick={clearPattern}>Clear pattern</Button>
            <IconButton icon="copy" label="Copy pattern" onClick={copy} />
            <IconButton icon="bring" label="Paste pattern here" onClick={paste} />
          </MoreTools>
        </div>
      )}
      {(!phone || start || live) && slotsBar}
      {hint && (
        <div className="dock-grid-hint" role="note">
          Two fingers move the grid sideways.
          <IconButton small icon="close" label="Close this hint" onClick={endHint} />
        </div>
      )}
      <div ref={scroller} className="dock-grid-scroll" onScroll={(e) => { if (hint && e.currentTarget.scrollLeft) endHint(); }}>
        {pads.length === 0 ? <p className="dim dock-pad">Choose a drum kit for this track to get pads here.</p> : live ? <PadGrid track={liveTrack} pads={pads} /> : start ? (
          <div className="dock-start">
            <div className="dock-row">
              <h3>Start with a pattern</h3>
              <span className="dim">or</span>
              <Button title="Start with an empty grid" onClick={begin}>Empty</Button>
              <span className="dim">Each shows the tempo it is made for. {isNew ? 'Your song takes it over.' : 'Your song keeps its own.'}</span>
            </div>
            <PatternList track={track} bpmFor={bpmFor} onPick={choosePattern} />
          </div>
        ) : (
          <div
            ref={table} className="dock-grid" role="grid" aria-label={`Steps of ${clip.name}. Arrow keys move, Space sets a step, 1 to 3 set its level.`}
            style={{ '--steps': steps, '--pad-color': track.color } as CSSProperties}
            // Clicked steps don't take the focus, so Space still plays.
            onMouseDown={(e) => { if (cellOf(e)) e.preventDefault(); }}
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} onKeyDown={onKeyDown}
            onContextMenu={(e) => {
              e.preventDefault();
              // Holding a finger on a step is drawing.
              if (stroke.current || waiting.current) return;
              openMenu({ x: e.clientX, y: e.clientY }, [
                { label: 'Copy pattern', icon: 'copy', run: copy },
                { label: 'Paste pattern here', icon: 'bring', run: paste },
                'line',
                { label: 'Clear pattern', icon: 'trash', disabled: !clip.notes.length, run: clearPattern },
              ], 'Pattern');
            }}
          >
            <div className="dock-grid-head" aria-hidden="true"><Counts grid={grid} project={project} first={at * perPage} /></div>
            {pads.map((pad, i) => (
              <Row
                key={pad.pitch} pad={pad} index={i} trackId={track.id} grid={grid} first={at * perPage} notes={notesFor(clip.notes, pad.pitch)}
                cursor={cursor.row === i ? cursor.step : -1} count={countLengthOf(project, grid)}
                menu={openRow} sound={changedSound(track, pad.pitch)} soundMenu={openSound}
              />
            ))}
            <div className="dock-grid-over"><div ref={pick} className="dock-grid-playhead" /></div>
          </div>
        )}
      </div>
    </div>
  );
}

/** The same array for the same notes, so unchanged rows don't draw again. */
const rowCache = new WeakMap<readonly Note[], Map<number, Note[]>>();
const lastRows = new Map<number, Note[]>();
function notesFor(notes: readonly Note[], pitch: number): Note[] {
  let rows = rowCache.get(notes);
  if (!rows) {
    rows = new Map<number, Note[]>();
    for (const n of notes) {
      const list = rows.get(n.pitch);
      if (list) list.push(n);
      else rows.set(n.pitch, [n]);
    }
    for (const [p, list] of rows) {
      const old = lastRows.get(p);
      if (old && old.length === list.length && old.every((n, i) => n === list[i])) rows.set(p, old);
      else lastRows.set(p, list);
    }
    rowCache.set(notes, rows);
  }
  return rows.get(pitch) ?? none;
}
const none: Note[] = [];
const noClips: MidiRegion[] = [];

/** Steps per counted beat, for the stronger lines; a beat in 7/8 is an eighth. */
const countLengthOf = (p: Project, g: Grid): number => Math.max(1, Math.round(g.barLength / p.timeSignature[0] / g.stepLength));

function rowMenu(pad: PadInfo, grid: Grid, project: Project, velocity: number, change: (label: string, run: (g: Grid, notes: Note[]) => Note[]) => void) {
  const beat = countLengthOf(project, grid);
  const fill = (every: number, from = 0) => () => change('Fill row', (g, notes) => fillRow(g, notes, pad.pitch, every, from, velocity));
  return [
    { heading: `Fill ${pad.name}` },
    { label: 'Every step', run: fill(1) }, { label: 'Every 2nd step', run: fill(2) },
    { label: 'Every beat', run: fill(beat) }, { label: 'Between the beats', disabled: beat < 2, run: fill(beat, Math.floor(beat / 2)) },
    'line' as const,
    { label: 'Clear row', icon: 'trash' as const, run: () => change('Clear row', (g, notes) => clearRow(g, notes, pad.pitch)) },
  ];
}

function Counts({ grid, project, first }: { grid: Grid; project: Project; first: number }) {
  const beat = countLengthOf(project, grid);
  const out: ReactNode[] = [];
  for (let s = 0; s < stepCount(grid); s++) {
    const inBar = s % grid.perBar;
    if (inBar % beat) continue;
    const left = ((stepStart({ ...grid, swing: 0 }, s) - grid.origin) / (grid.bars * grid.barLength)) * 100;
    out.push(<span key={s} className={inBar ? '' : 'first'} style={{ left: `${left}%` }}>{inBar ? `${inBar / beat + 1}` : `${first + Math.floor(s / grid.perBar) + 1}.1`}</span>);
  }
  return out;
}

const Row = memo(function Row({ pad, index, trackId, grid, first, notes, cursor, count, menu, sound, soundMenu: openSound }: {
  pad: PadInfo; index: number; trackId: string; grid: Grid; /** Bars of the pattern before the ones shown. */ first: number; notes: Note[]; cursor: number; count: number; menu: RefObject<(el: Element, pad: PadInfo) => void>;
  /** Where its sound is from when it isn't the kit's own; null when it can't be changed here. */
  sound: string | null; soundMenu: RefObject<(el: Element, pad: PadInfo) => void>;
}) {
  const { on, off } = readRow(grid, notes, pad.pitch);
  const total = grid.bars * grid.barLength;
  const cells: ReactNode[] = [];
  for (let s = 0; s < stepCount(grid); s++) {
    const note = on.get(s);
    const inBar = s % grid.perBar;
    // The last step of an odd bar can be shorter than the others.
    const size = Math.min(grid.stepLength, grid.barLength - inBar * grid.stepLength);
    const look = `dock-step${inBar === 0 ? ' first' : inBar % count === 0 ? ' beat' : ''}${Math.floor(inBar / count) % 2 ? ' odd' : ''}`;
    cells.push(
      <div
        key={s} role="gridcell" className={look} data-row={index} data-step={s} tabIndex={cursor === s ? 0 : -1}
        style={{ width: `${(size / total) * 100}%` }} aria-selected={!!note}
        aria-label={`${pad.name}, bar ${first + Math.floor(s / grid.perBar) + 1}, step ${inBar + 1}${note ? `, level ${formatPercent(note.velocity)}` : ', off'}`}
      >
        {note && <i style={{ height: `${25 + 75 * note.velocity}%`, opacity: 0.45 + 0.55 * note.velocity }} />}
      </div>,
    );
  }
  return (
    <div className="dock-grid-row" role="row">
      <div className="dock-grid-pad" role="rowheader">
        <button
          type="button" data-pad={pad.pitch} title={sound === null ? `Play ${pad.name}` : `${pad.name}, ${sound ? `sound from ${sound}` : 'the kit\'s own sound'}. ${useView.getState().size === 'phone' ? 'Tap' : 'Click'} to change it`}
          aria-haspopup={sound === null ? undefined : 'menu'} aria-label={sound ? `${pad.name}, sound from ${sound}` : undefined}
          onClick={(e) => { if (sound !== null) openSound.current(e.currentTarget, pad); }}
          onPointerDown={(e) => { if (e.button === 0) { e.stopPropagation(); holdNote(trackId, pad.pitch, 0.85); } }}
          onKeyDown={(e) => {
            if ((e.key !== 'Enter' && e.key !== ' ') || e.repeat) return;
            e.stopPropagation();
            // The key goes on to press the button, which opens the menu.
            if (sound === null) e.preventDefault();
            tapNote(trackId, pad.pitch);
          }}
        >
          {pad.name}{sound && <small> {sound}</small>}
        </button>
        <IconButton small icon="more" label={`Fill or clear ${pad.name}`} onClick={(e) => menu.current(e.currentTarget, pad)} />
      </div>
      <div className="dock-grid-cells">
        {cells}
        {off.map((n, i) => (
          <b
            key={i} title={`Off the grid, level ${formatPercent(n.velocity)}`}
            style={{ left: `${((n.start - grid.origin) / total) * 100}%`, height: `${25 + 75 * n.velocity}%` }}
          />
        ))}
      </div>
    </div>
  );
}, (a, b) => a.notes === b.notes && a.grid === b.grid && a.first === b.first && a.sound === b.sound && a.pad.name === b.pad.name && a.pad.pitch === b.pad.pitch && a.cursor === b.cursor
  && a.index === b.index && a.trackId === b.trackId && a.count === b.count);

function tapNote(trackId: string, pitch: number, velocity = 0.85): void {
  setTimeout(holdNote(trackId, pitch, velocity), 150);
}

/** Open a clip in the step size most of its notes sit on. */
function guessKind(clip: MidiRegion, bar: number, bpm: number): StepKind {
  const bars = Math.max(1, Math.ceil(patternLength(clip) / bar - 1e-3));
  const hits = (kind: StepKind) => {
    const g = stepGrid(clip.offset, bars, bar, bpm, kind);
    const swing = readSwing(g, clip.notes) ?? 0;
    return clip.notes.filter((n) => readRow({ ...g, swing }, [n], n.pitch).on.size).length;
  };
  const [plain, fine, triplet] = [hits('16'), hits('32'), hits('16T')];
  return triplet > plain && triplet > fine ? '16T' : fine > plain * 1.05 ? '32' : '16';
}
