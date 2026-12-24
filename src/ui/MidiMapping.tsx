/** While mapping: every control that can be mapped is outlined and says what moves it. */
import { useEffect } from 'react';
import { useStudio } from '../model/store.ts';
import { Button } from './controls.tsx';
import { buttonAt, choose, forgetAll, placeOf, sourceName, useMap } from './midi-map.ts';
import { toggleMapping } from './midi-input.ts';
import './midi-mapping.css';

/** `aria-description` is the small label and what a screen reader says. */
function label(): void {
  const { map, waiting } = useMap.getState();
  for (const el of document.querySelectorAll('[data-midi]')) {
    const place = placeOf(el.getAttribute('data-midi')!);
    const text = place && (place === waiting ? '…' : map[place] && sourceName(map[place]));
    if (!text) el.removeAttribute('aria-description');
    else if (el.getAttribute('aria-description') !== text) el.setAttribute('aria-description', text);
  }
}

/** A click on a control chooses it, and never reaches the control itself. */
function catchClick(e: Event): void {
  const el = e.target instanceof Element ? e.target.closest('[data-midi]') : null;
  if (e instanceof KeyboardEvent) {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
      e.stopPropagation();
      if (useMap.getState().waiting) useMap.setState({ waiting: null }); else toggleMapping();
      return;
    }
    if (e.key !== 'Enter' && e.key !== ' ') return;
  }
  if (!el) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.type !== 'click' && e.type !== 'keydown') return;
  const place = placeOf(el.getAttribute('data-midi')!);
  if (place) choose(place);
}
const EVENTS = ['pointerdown', 'mousedown', 'click', 'dblclick', 'keydown'];

export default function MidiMapping() {
  const waiting = useMap((s) => s.waiting);
  const any = useMap((s) => Object.keys(s.map).length > 0);
  useEffect(() => {
    label();
    document.documentElement.dataset.mapping = '';
    const seen = new MutationObserver(label);
    seen.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-midi'] });
    const off = [useMap.subscribe(label), useStudio.subscribe(label)];
    for (const type of EVENTS) window.addEventListener(type, catchClick, true);
    return () => {
      seen.disconnect();
      for (const stop of off) stop();
      for (const type of EVENTS) window.removeEventListener(type, catchClick, true);
      delete document.documentElement.dataset.mapping;
      for (const el of document.querySelectorAll('[data-midi]')) el.removeAttribute('aria-description');
      useMap.setState({ waiting: null });
    };
  }, []);
  return (
    <section className="midi-mapping" aria-label="MIDI controls">
      <p role="status">
        {!waiting ? 'Click an outlined control to map it. Click a mapped one to remove it.'
          : buttonAt(waiting) ? 'Now press a button or pad on your controller.' : 'Now move a knob or fader on your controller, until its number appears.'}
      </p>
      <div>
        <Button data-midi="stop" icon="stop">Stop</Button>
        <Button disabled={!any} onClick={forgetAll}>Remove all</Button>
        <Button primary onClick={toggleMapping}>Done</Button>
      </div>
    </section>
  );
}
