/** Things that float: tooltips, menus, dialogs. Menus and dialogs use the browser's own top layer. */
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentProps, KeyboardEvent, ReactElement, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { Icon, type IconName } from './icons.tsx';
import { IconButton } from './buttons.tsx';
import { useEscape } from './escape.ts';
import { useView } from './view.ts';

const between = (v: number, size: number, max: number) => Math.max(4, Math.min(v, max - size - 4));

/** Wraps one control. Shows its name, and optionally a shortcut, on hover and on keyboard focus. */
export function Tooltip({ text, shortcut, children }: { text: string; shortcut?: string; children: ReactElement }) {
  const [box, setBox] = useState<DOMRect | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const show = (el: Element, delay: number) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setBox((el.firstElementChild ?? el).getBoundingClientRect()), delay);
  };
  const hide = () => { clearTimeout(timer.current); setBox(null); };
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    const el = tip.current;
    if (!el || !box) return;
    // The top layer, so it also shows over dialogs.
    el.showPopover();
    const below = box.bottom + 6 + el.offsetHeight < innerHeight;
    el.style.left = `${between(box.left + box.width / 2 - el.offsetWidth / 2, el.offsetWidth, innerWidth)}px`;
    el.style.top = `${below ? box.bottom + 6 : box.top - el.offsetHeight - 6}px`;
  }, [box, text]);
  return (
    <span
      style={{ display: 'contents' }}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') show(e.currentTarget, 450); }}
      onPointerLeave={hide} onPointerDown={hide} onKeyDown={hide}
      onFocus={(e) => { if (e.target.matches(':focus-visible')) show(e.currentTarget, 100); }}
      onBlur={hide}
    >
      {children}
      {box && createPortal(<div ref={tip} popover="manual" className="ctl-tip" role="tooltip">{text}{shortcut && <kbd>{shortcut}</kbd>}</div>, document.body)}
    </span>
  );
}

// A phone sheet fills the top layer. Its empty space receives the whole tap, including the final click.
export function Popover({ className, children, close, ...props }: ComponentProps<'div'> & { close(): void }) {
  const phone = useView((v) => v.size === 'phone');
  if (!phone) return <div className={className} {...props}>{children}</div>;
  return (
    <div {...props} className="phone-sheet"
      onPointerDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); e.stopPropagation(); } }}
      onClick={(e) => { if (e.target === e.currentTarget) { e.stopPropagation(); close(); } }}
    >
      {children && <Sheet close={close} className={className}>{children}</Sheet>}
    </div>
  );
}

// More can open another sheet. Back and Escape only dismiss the last one, and never one behind a dialog.
const sheets: (() => boolean)[] = [];
export const closeSheet = (): boolean => sheets.at(-1)?.() ?? false;

function Sheet({ className, children, close }: { className?: string; children: ReactNode; close(): void }) {
  const body = useRef<HTMLDivElement>(null);
  const latest = useRef(close);
  latest.current = close;
  useLayoutEffect(() => {
    const dismiss = () => {
      if ((body.current?.closest('dialog') ?? undefined) !== topDialog()) return false;
      latest.current();
      return true;
    };
    sheets.push(dismiss);
    return () => { sheets.splice(sheets.indexOf(dismiss), 1); };
  }, []);
  useEscape((e) => !e.defaultPrevented && closeSheet());
  return <div ref={body} className={className}>{children}</div>;
}

interface Place { x: number; y: number }
export type MenuItem =
  /** `more` for an item that opens another menu, at the place it is given. */
  | { label: string; run(at?: Place): void; more?: boolean; about?: string; icon?: IconName; swatch?: string; checked?: boolean; shortcut?: string; disabled?: boolean }
  | { heading: string }
  | 'line';

interface OpenMenu { x: number; y: number; items: MenuItem[]; label: string; anchor: Element | null; from: Element | null }
const closed = { by: null as Element | null, at: 0 };
const useMenu = create<{ menu: OpenMenu | null }>(() => ({ menu: null }));

/** Open a menu at a point (right-click) or under an element. */
export function openMenu(at: Place | Element, items: MenuItem[], label = 'Menu'): void {
  const box = at instanceof Element ? at.getBoundingClientRect() : null;
  // The press that closed this button's menu ends in a click on the button; that must not open it again.
  if (at instanceof Element && at === closed.by && performance.now() - closed.at < 400) return;
  const point = box ? { x: box.left, y: box.bottom + 4 } : at as Place;
  useMenu.setState({ menu: { ...point, items, label, anchor: at instanceof Element ? at : null, from: document.activeElement } });
}

/** Mounted once by the app; draws whichever menu is open. */
export function MenuHost() {
  const menu = useMenu((s) => s.menu);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => {
    if (useMenu.getState().menu !== menu) return;
    if (menu?.from instanceof HTMLElement) menu.from.focus({ preventScroll: true });
    useMenu.setState({ menu: null });
  };
  // Closed by hand: the browser's own dismissal would also close a menu that was opened by pressing, on release.
  useEffect(() => {
    if (!menu) return undefined;
    const onPress = (e: Event) => {
      if (useView.getState().size === 'phone') return;
      if (ref.current?.contains(e.target as Node)) return;
      closed.by = menu.anchor?.contains(e.target as Node) ? menu.anchor : null;
      closed.at = performance.now();
      useMenu.setState((s) => (s.menu === menu ? { menu: null } : s));
    };
    const away = () => useMenu.setState((s) => (s.menu === menu ? { menu: null } : s));
    window.addEventListener('pointerdown', onPress, true);
    window.addEventListener('blur', away);
    return () => { window.removeEventListener('pointerdown', onPress, true); window.removeEventListener('blur', away); };
  }, [menu]);
  useLayoutEffect(() => {
    const el = ref.current;
    // In a dialog that has just closed there is no place for it. OnTop draws it anew outside.
    if (!el?.isConnected || !menu) return;
    el.showPopover();
    el.style.left = `${between(menu.x, el.offsetWidth, innerWidth)}px`;
    el.style.top = `${between(menu.y, el.offsetHeight, innerHeight)}px`;
    (el.querySelector<HTMLElement>('button[aria-checked="true"]') ?? el.querySelector('button'))?.focus({ focusVisible: false } as FocusOptions);
  }, [menu]);
  if (!menu) return null;
  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? -1 : null;
    if (to !== null) { e.preventDefault(); buttons.at(to % buttons.length)?.focus(); return; }
    if (e.key === 'Tab' || e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key.length === 1 && e.key !== ' ') {
      const key = e.key.toLowerCase();
      [...buttons.slice(i + 1), ...buttons].find((b) => b.textContent?.toLowerCase().startsWith(key))?.focus();
    }
  };
  // Then the words of all of them start at the same place.
  const icons = menu.items.some((item) => item !== 'line' && 'icon' in item && item.icon);
  const run = (item: Exclude<MenuItem, 'line' | { heading: string }>) => {
    close();
    item.run({ x: menu.x, y: menu.y });
  };
  return (
    <Popover
      key={`${menu.x},${menu.y},${menu.label}`} ref={ref} popover="manual" role="menu" aria-label={menu.label} className="ctl-menu" close={close}
      onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}
    >
      {menu.items.map((item, i) => (
        <Fragment key={i}>
          {item === 'line' ? <hr /> : 'heading' in item ? <h3 role="presentation">{item.heading}</h3> : (
            <button
              type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked} aria-haspopup={item.more && 'menu'}
              disabled={item.disabled} onClick={() => run(item)}
            >
              <span className="ctl-menu-mark">{item.checked && <Icon name="check" size={14} />}</span>
              {item.swatch && <span className="ctl-swatch" style={{ background: item.swatch }} />}
              {item.icon ? <Icon name={item.icon} /> : icons && !item.swatch && <span className="ctl-menu-gap" />}
              <span className="ctl-menu-text">{item.label}{item.about && <small> {item.about}</small>}</span>
              {item.shortcut && <kbd>{item.shortcut}</kbd>}
              {item.more && <Icon name="chevronRight" size={14} />}
            </button>
          )}
        </Fragment>
      ))}
    </Popover>
  );
}

/** A control that opens a menu. `children` is what the button shows. */
export function Menu({ label, items, children, className = 'ctl-icon' }: {
  label: string; items: MenuItem[] | (() => MenuItem[]); children: ReactNode; className?: string;
}) {
  return (
    <button
      type="button" className={className} aria-label={label} aria-haspopup="menu"
      onClick={(e) => openMenu(e.currentTarget, typeof items === 'function' ? items() : items, label)}
    >
      {children}
    </button>
  );
}

/** The open dialogs, the topmost last. The browser lets nobody press or hear anything outside that one, not even in its top layer. */
const useOpen = create<{ dialogs: HTMLDialogElement[] }>(() => ({ dialogs: [] }));
const without = (el: HTMLDialogElement | null) => useOpen.setState((s) => ({ dialogs: s.dialogs.filter((d) => d !== el) }));
export const topDialog = (): HTMLDialogElement | undefined => useOpen.getState().dialogs.at(-1);

/** For what has to stay in reach whatever is open: draws it inside the topmost dialog, or in place when there is none. */
export function OnTop({ children }: { children: ReactNode }) {
  const dialog = useOpen((s) => s.dialogs.at(-1));
  return dialog ? createPortal(children, dialog) : children;
}

export function Dialog({ title, onClose, wide, children }: { title: string; onClose(): void; wide?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  // Without a field or button in it, the browser goes to Close: a link at the end would scroll the beginning away.
  // Not useEffect: its clean-up comes when the dialog is already off the page, and then the browser can't give the focus back.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !el.open) {
      el.showModal();
      useOpen.setState((s) => ({ dialogs: [...s.dialogs, el] }));
      el.querySelector<HTMLElement>('.ctl-dialog-body :is(input, select, [aria-checked="true"], button)')?.focus();
    }
    return () => { el?.close(); without(el); };
  }, []);
  return (
    <dialog
      ref={ref} className={`ctl-dialog${wide ? ' wide' : ''}`} aria-labelledby={id}
      onCancel={(e) => { e.preventDefault(); onClose(); }} onClose={() => without(ref.current)} onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation(); }}
    >
      <div className="ctl-dialog-head">
        <h2 id={id}>{title}</h2>
        <IconButton icon="close" label="Close" onClick={onClose} />
      </div>
      <div className="sr-only" aria-live="polite" data-said="" />
      <div className="ctl-dialog-body">{children}</div>
    </dialog>
  );
}
