/** The panel under the timeline: tabs, height, and whichever tab is open. */
import { useRef } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { clamp } from '../model/ops.ts';
import { IconButton } from './controls.tsx';
import { Dock } from './dock/Dock.tsx';
import { Icon, type IconName } from './icons.tsx';
import { Mixer } from './Mixer.tsx';
import { TrackSheet } from './phone/TrackSheet.tsx';
import { type DockTab, showDock, useView } from './view.ts';
import './dockframe.css';

const TRACK = { id: 'track', label: 'Track', icon: 'wave' } as const;
const TABS: { id: DockTab; label: string; icon: IconName }[] = [
  { id: 'clip', label: 'Clip', icon: 'pencil' }, { id: 'sound', label: 'Sound', icon: 'keys' },
  { id: 'effects', label: 'Effects', icon: 'effects' }, { id: 'mixer', label: 'Mixer', icon: 'mixer' },
];
const MIN = 160;
const most = () => Math.max(MIN, innerHeight - 260);

export function DockFrame() {
  const { shown, phone, dockOpen, dockHeight } = useView(useShallow((v) => ({ shown: v.dockTab, phone: v.size === 'phone', dockOpen: v.dockOpen, dockHeight: v.dockHeight })));
  const tabs = phone ? [TRACK, ...TABS] : TABS;
  // The window may have grown since.
  const dockTab = shown === 'track' && !phone ? 'clip' : shown;
  const drag = useRef<{ y: number; height: number } | null>(null);
  const resize = (height: number) => useView.setState({ dockHeight: clamp(height, MIN, most()) });
  const onTabKey = (e: KeyboardEvent) => {
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const next = tabs[(tabs.findIndex((t) => t.id === dockTab) + by + tabs.length) % tabs.length]!;
    showDock(next.id);
    document.getElementById(`dock-tab-${next.id}`)?.focus();
  };
  return (
    <section className={`dock${dockOpen ? ' open' : ''}`} aria-label="Dock">
      {dockOpen && (
        <div
          className="dock-resize" role="separator" aria-orientation="horizontal" aria-label="Dock height" tabIndex={0}
          aria-valuenow={Math.round(dockHeight)} aria-valuemin={MIN} aria-valuemax={most()}
          onPointerDown={(e: PointerEvent<HTMLElement>) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { y: e.clientY, height: dockHeight }; }}
          onPointerMove={(e) => { if (drag.current) resize(drag.current.height + drag.current.y - e.clientY); }}
          onPointerUp={() => { drag.current = null; }}
          onKeyDown={(e) => {
            const by = e.key === 'ArrowUp' ? 20 : e.key === 'ArrowDown' ? -20 : 0;
            if (by) { e.preventDefault(); resize(dockHeight + by); }
          }}
        />
      )}
      <div className="dock-bar">
        <div role="tablist" aria-label="Dock" onKeyDown={onTabKey}>
          {tabs.map((t) => (
            <button
              key={t.id} id={`dock-tab-${t.id}`} type="button" role="tab" aria-selected={dockOpen && dockTab === t.id} aria-controls="dock-panel"
              tabIndex={dockTab === t.id ? 0 : -1} onClick={() => (dockOpen && dockTab === t.id ? useView.setState({ dockOpen: false }) : showDock(t.id))}
            >
              <Icon name={t.icon} size={phone ? 18 : 14} />{t.label}
            </button>
          ))}
        </div>
        <IconButton small icon="chevron" className={dockOpen ? '' : 'dock-up'} label={dockOpen ? 'Close the dock' : 'Open the dock'} onClick={() => useView.setState({ dockOpen: !dockOpen })} />
      </div>
      {dockOpen && (
        <div id="dock-panel" className="dock-panel" role="tabpanel" aria-labelledby={`dock-tab-${dockTab}`} style={{ height: dockHeight }}>
          {dockTab === 'mixer' ? <Mixer /> : dockTab === 'track' ? <TrackSheet /> : <Dock tab={dockTab} onTab={showDock} />}
        </div>
      )}
    </section>
  );
}
