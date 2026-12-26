/**
 * Runs components without a browser. Hooks, memo, refs, focus and bubbling events behave as in React; nothing is laid
 * out or painted, and elements are stand-ins that only know their attributes.
 */
import React from 'react';
import type { ReactElement } from 'react';

interface Hook { value?: unknown; deps?: readonly unknown[]; cleanup?: unknown; layout?: boolean; run?: () => unknown; get?: () => unknown }
interface Fiber { type: unknown; key: unknown; props: Record<string, unknown>; hooks: Hook[]; kids: Fiber[]; parent: Fiber | null; el?: Stand; dirty?: boolean }
type Any = Record<string, unknown>;

const page = new EventTarget();
export const focused = { el: null as Stand | null };

/** An element with sizes that never change. */
export class Stand extends EventTarget {
  nodeType = 1;
  isConnected = true;
  style: Any = {};
  dataset: Record<string, string> = {};
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  clientWidth = 600; clientHeight = 200; offsetWidth = 600; offsetHeight = 200; scrollLeft = 0; scrollTop = 0;
  get scrollWidth() { return 600; }
  selectionStart = 0;
  value = '';
  fiber: Fiber;
  constructor(fiber: Fiber) { super(); this.fiber = fiber; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 600, bottom: 200, width: 600, height: 200 }; }
  getContext() { return null; }
  get children(): Stand[] { return this.fiber.kids.flatMap(hosts).map((f) => f.el!); }
  /** Its text, as somebody reads it. */
  get words(): string { return read(this.fiber).trim(); }
  setPointerCapture() {} scrollTo() {} select() {} showPopover() {} hidePopover() {} showModal() {} close() {}
  matches(selector: string): boolean {
    return selector.split(',').some((part) => {
      const [, tag, attribute, value] = /^\s*(\w*)(?:\[([\w-]+)(?:="?([^"\]]*)"?)?\])?\s*$/.exec(part) ?? [];
      const { type, props } = this.fiber;
      return (tag || attribute) !== undefined && (!tag || type === tag) && (!attribute || (attribute in props && (value === undefined || String(props[attribute]) === value)));
    });
  }
  closest(selector: string): Stand | null {
    for (let f: Fiber | null = this.fiber; f; f = placeOf(f)) if (f.el?.matches(selector)) return f.el;
    return null;
  }
  querySelector(selector: string): Stand | null { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector: string): Stand[] {
    const parts = [...selector.matchAll(/\[[^\]]+\]/g)].map((m) => m[0]);
    return hosts(this.fiber).map((f) => f.el!).filter((el) => parts.length > 0 && parts.every((p) => el.matches(p)));
  }
  focus() {
    if (focused.el === this) return;
    focused.el?.blur();
    focused.el = this;
    bubble(this, 'onFocus', {});
  }
  blur() {
    if (focused.el !== this) return;
    focused.el = null;
    bubble(this, 'onBlur', {});
  }
}

/** Where it is on the page, which for a portal is the element it draws into. */
const placeOf = (f: Fiber): Fiber | null => (f.type === PORTAL ? (f.props.into as Stand).fiber : f.parent);
const hosts = (f: Fiber): Fiber[] => [...(f.el ? [f] : []), ...f.kids.flatMap(hosts)];
const internals = (React as unknown as Record<string, { H: unknown }>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE!;
const same = (a?: readonly unknown[], b?: readonly unknown[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
const roots = new Set<{ update(): void; close(): void }>();
let queue: (() => void)[] = [];
let ids = 0;

function dispatcher(f: Fiber) {
  let i = 0;
  const hook = (make: () => Hook): Hook => { const at = i++; return f.hooks[at] ??= make(); };
  const effect = (run: () => unknown, deps?: readonly unknown[], layout = false) => {
    const h = hook(() => ({ layout }));
    if (same(h.deps, deps)) return;
    h.deps = deps;
    queue.push(() => { (h.cleanup as (() => void) | undefined)?.(); h.cleanup = run(); });
  };
  const state = (first: unknown) => {
    const h = hook(() => ({ value: typeof first === 'function' ? first() : first }));
    return [h.value, (to: unknown) => {
      const next = typeof to === 'function' ? to(h.value) : to;
      if (!Object.is(next, h.value)) { h.value = next; f.dirty = true; }
    }];
  };
  const memo = (make: () => unknown, deps?: readonly unknown[]) => {
    const h = hook(() => ({}));
    if (!same(h.deps, deps)) { h.value = make(); h.deps = deps; }
    return h.value;
  };
  return {
    useState: state, useMemo: memo, useEffect: effect, useLayoutEffect: (run: () => unknown, deps?: readonly unknown[]) => effect(run, deps, true), useInsertionEffect: effect, useDebugValue() {},
    useCallback: (fn: unknown, deps?: readonly unknown[]) => memo(() => fn, deps),
    useRef: (value: unknown) => hook(() => ({ value: { current: value } })).value,
    useId: () => hook(() => ({ value: `id${++ids}` })).value,
    useContext: (context: { _currentValue: unknown }) => context._currentValue,
    useSyncExternalStore(_: unknown, get: () => unknown) { const h = hook(() => ({})); h.get = get; return h.value = get(); },
  };
}

const stale = (f: Fiber): boolean => f.dirty || f.hooks.some((h) => h.get && !Object.is(h.get(), h.value)) || f.kids.some(stale);
const PORTAL = Symbol.for('react.portal');
const childrenOf = (node: unknown): ReactElement[] => (
  Array.isArray(node) ? node.flatMap(childrenOf) : isPortal(node) ? [{ type: PORTAL, key: node.key, props: { into: node.containerInfo, children: node.children } } as never] : node && typeof node === 'object' && 'type' in node ? [node as ReactElement] : []
);

const isPortal = (node: unknown): node is { key: string | null; containerInfo: Stand; children: unknown } => (node as Any | null)?.$$typeof === PORTAL;

function render(old: Fiber | undefined, element: ReactElement, parent: Fiber | null): Fiber {
  const props = element.props as Any;
  let type = element.type as unknown as { type?: unknown; compare?: ((a: Any, b: Any) => boolean) | null };
  const f: Fiber = old ?? { type, key: element.key, props, hooks: [], kids: [], parent };
  const before = f.props;
  f.props = props;
  f.parent = parent;
  const memo = typeof type === 'object' && type !== null && 'compare' in type;
  if (memo) {
    const equal = type.compare ?? ((a: Any, b: Any) => { const k = Object.keys(b); return k.length === Object.keys(a).length && k.every((x) => Object.is(a[x], b[x])); });
    // React keeps showing what an equal set of props drew before.
    if (old && equal(before, props) && !stale(f)) { f.props = before; return f; }
    type = type.type as typeof type;
  }
  let inside: unknown = props.children;
  if (typeof type === 'function') {
    let rounds = 0;
    do {
      if (++rounds > 25) throw new Error('renders for ever');
      f.dirty = false;
      const outer = internals.H;
      internals.H = dispatcher(f);
      try { inside = (type as (p: Any) => unknown)(props); } finally { internals.H = outer; }
    } while (f.dirty);
  } else if (typeof type === 'string') {
    f.el ??= new Stand(f);
    for (const [k, v] of Object.entries(props)) if (k.startsWith('data-')) f.el.dataset[k.slice(5)] = String(v);
    const ref = props.ref as { current: unknown } | ((el: unknown) => void) | undefined;
    if (typeof ref === 'function') ref(f.el); else if (ref) ref.current = f.el;
  }
  const earlier = f.kids;
  const kept = new Set<Fiber>();
  const pairs = childrenOf(inside).map((child, i) => {
    const match = earlier.find((k, at) => !kept.has(k) && k.type === child.type && k.props.into === (child.props as Any).into && k.key === child.key && (child.key !== null || at === i));
    if (match) kept.add(match);
    return [match, child] as const;
  });
  earlier.filter((k) => !kept.has(k)).forEach(remove);
  f.kids = pairs.map(([match, child]) => render(match, child, f));
  return f;
}
/** As in React, layout effects are cleaned up while the elements are still on the page, and the others after that. */
function remove(f: Fiber): void {
  cleanUp(f, true);
  for (const { el } of hosts(f)) { el!.isConnected = false; if (focused.el === el) focused.el = null; }
  cleanUp(f, false);
}
function cleanUp(f: Fiber, layout: boolean): void {
  for (const kid of f.kids) cleanUp(kid, layout);
  for (const h of f.hooks) if (!!h.layout === layout) (h.cleanup as (() => void) | undefined)?.();
}

function update(): void { for (const r of [...roots]) r.update(); }
/** Let a handler run, then draw what it changed. Returns what became of the event. */
function bubble(el: Stand, name: string, more: Any): { stopped: boolean; prevented: boolean } {
  const seen = { stopped: false, prevented: false };
  const event = {
    button: 0, buttons: 1, pointerId: 1, clientX: 0, clientY: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, repeat: false, key: '',
    target: el, currentTarget: el, preventDefault() { seen.prevented = true; }, stopPropagation() { seen.stopped = true; }, ...more,
  };
  for (let f: Fiber | null = el.fiber; f && !seen.stopped; f = f.parent) {
    if (!f.el) continue;
    event.currentTarget = f.el;
    (f.props[name] as ((e: unknown) => void) | undefined)?.(event);
  }
  update();
  return seen;
}

export interface Shown {
  /** The element with this accessible name, or this text. */
  get(name: string | RegExp): Stand;
  find(name: string | RegExp): Stand | undefined;
  all(selector: string): Stand[];
  text(): string;
  set(props: object): void;
  close(): void;
}
const textOf = (node: unknown): string => (
  typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : ''
);
const read = (f: Fiber): string => {
  const own = typeof f.type === 'string' ? (Array.isArray(f.props.children) && f.kids.length ? f.props.children.filter((c) => typeof c !== 'object').map(textOf).join('') : textOf(f.props.children)) : '';
  return own + f.kids.map(read).join(' ');
};

export function show<P extends object>(component: (props: P) => unknown, props: P): Shown {
  let element = React.createElement(component as never, props as never) as ReactElement;
  let tree: Fiber | undefined;
  const root = {
    update() {
      for (let i = 0; i < 25; i++) {
        tree = render(tree, element, null);
        const run = queue;
        queue = [];
        for (const job of run) job();
        if (!run.length && !stale(tree)) return;
      }
    },
    close() { roots.delete(root); if (tree) remove(tree); },
  };
  roots.add(root);
  root.update();
  const find = (name: string | RegExp) => {
    const fits = (s: unknown) => typeof s === 'string' && (typeof name === 'string' ? s === name : name.test(s));
    const every = hosts(tree!);
    return (every.find((f) => fits(f.props['aria-label'])) ?? every.findLast((f) => fits(read(f).trim())))?.el;
  };
  return {
    find,
    get(name) { const el = find(name); if (!el) throw new Error(`Nothing is called ${name}. There is: ${read(tree!)}`); return el; },
    all: (selector) => hosts(tree!).map((f) => f.el!).filter((el) => el.matches(selector)),
    text: () => read(tree!),
    set(to) { element = React.createElement(component as never, { ...props, ...to } as never) as ReactElement; update(); },
    close: root.close,
  };
}

/** Between tests. */
export const closeAll = (): void => { for (const r of [...roots]) r.close(); focused.el = null; };
export const fire = (el: Stand, name: string, more: Any = {}) => bubble(el, name, more);
export const press = (el: Stand, key: string, more: Any = {}) => bubble(el, 'onKeyDown', { key, ...more });
export const attribute = (el: Stand, name: string): unknown => el.fiber.props[name];
/** Something happened outside the components, such as an edit or a finished promise. */
export const settle = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); update(); };
export const refresh = update;
export const onWindow = (type: string) => { page.dispatchEvent(new Event(type)); update(); };

const kept = new Map<string, string>();
class SilentContext extends OfflineAudioContext { outputLatency = 0; baseLatency = 0; constructor() { super(2, 128, 44100); } }
Object.assign(globalThis, {
  window: globalThis, innerWidth: 1440, innerHeight: 900, Element: Stand, HTMLElement: Stand, AudioContext: SilentContext,
  document: { get activeElement() { return focused.el; }, elementFromPoint: () => null, getElementById: () => null, querySelector: () => null, body: null, createElement: () => ({ getContext: () => null }), addEventListener() {}, removeEventListener() {} },
  addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), dispatchEvent: page.dispatchEvent.bind(page),
  requestAnimationFrame: () => 1, cancelAnimationFrame() {}, ResizeObserver: class { observe() {} disconnect() {} },
  localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) },
});
