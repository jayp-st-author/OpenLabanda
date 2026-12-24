/** The panel under the timeline: tabs, height, and whichever tab is open. */
import { useRef } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { clamp } from '../model/ops.ts';
import { IconButton } from './controls.tsx';
import { Dock } from './dock/Dock.tsx';
import { Icon, type IconName } from './icons.tsx';
import { Mixer } from './Mixer.tsx';
import { type DockTab, showDock, useView } from './view.ts';
import './dockframe.css';

const TABS: { id: DockTab; label: string; icon: IconName }[] = [
  { id: 'clip', label: 'Clip', icon: 'pencil' }, { id: 'sound', label: 'Sound', icon: 'keys' },
  { id: 'effects', label: 'Effects', icon: 'effects' }, { id: 'mixer', label: 'Mixer', icon: 'mixer' },
];
const MIN = 160;
const most = () => Math.max(MIN, innerHeight - 260);

export function DockFrame() {
  const { dockTab, dockOpen, dockHeight } = useView(useShallow(({ dockTab, dockOpen, dockHeight }) => ({ dockTab, dockOpen, dockHeight })));
  const drag = useRef<{ y: number; height: number } | null>(null);
  const resize = (height: number) => useView.setState({ dockHeight: clamp(height, MIN, most()) });
  const onTabKey = (e: KeyboardEvent) => {
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const next = TABS[(TABS.findIndex((t) => t.id === dockTab) + by + TABS.length) % TABS.length]!;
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
          {TABS.map((t) => (
            <button
              key={t.id} id={`dock-tab-${t.id}`} type="button" role="tab" aria-selected={dockOpen && dockTab === t.id} aria-controls="dock-panel"
              tabIndex={dockTab === t.id ? 0 : -1} onClick={() => (dockOpen && dockTab === t.id ? useView.setState({ dockOpen: false }) : showDock(t.id))}
            >
              <Icon name={t.icon} size={14} />{t.label}
            </button>
          ))}
        </div>
        <IconButton small icon="chevron" className={dockOpen ? '' : 'dock-up'} label={dockOpen ? 'Close the dock' : 'Open the dock'} onClick={() => useView.setState({ dockOpen: !dockOpen })} />
      </div>
      {dockOpen && (
        <div id="dock-panel" className="dock-panel" role="tabpanel" aria-labelledby={`dock-tab-${dockTab}`} style={{ height: dockHeight }}>
          {dockTab === 'mixer' ? <Mixer /> : <Dock tab={dockTab} onTab={showDock} />}
        </div>
      )}
    </section>
  );
}
