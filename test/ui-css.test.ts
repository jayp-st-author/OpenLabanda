/** Two layout faults that no other test can see, because nothing here lays anything out: so this reads the stylesheets. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

interface Rule { selector: string; media: string; set: [string, string][] }
/** Every rule with its whole selector, one for each part between commas. Knows nesting, and nothing about strings with braces or semicolons. */
function rulesOf(css: string): Rule[] {
  const out: Rule[] = [];
  const open: { selectors: string[]; media: string; set: [string, string][] }[] = [{ selectors: [''], media: '', set: [] }];
  let text = '';
  for (const [part] of css.replace(/\/\*[^]*?\*\//g, '').matchAll(/[^{};]+|[{};]/g)) {
    const now = open.at(-1)!;
    if (part === '{') {
      const head = text.trim().replace(/\s+/g, ' ');
      const next = head.startsWith('@') ? { ...now, media: `${now.media}${head}`, set: [] }
        : { selectors: now.selectors.flatMap((s) => head.split(/,\s*(?![^(]*\))/).map((h) => `${s} ${h}`.trim())), media: now.media, set: [] as [string, string][] };
      open.push(next);
      out.push(...next.selectors.map((selector) => ({ selector, media: next.media, set: next.set })));
    } else if (part === ';' || part === '}') {
      const [, name, value] = /^\s*([\w-]+)\s*:\s*([^]+?)\s*$/.exec(text) ?? [];
      if (name) now.set.push([name, value!]);
      if (part === '}') open.pop();
    } else { text = part; continue; }
    text = '';
  }
  expect(open).toHaveLength(1);
  return out;
}

/** The selector without what it asks of the page, such as `html[data-size='phone']`, and that. */
const apart = (selector: string): [string, string] => {
  const [, page = '', own = selector] = /^(html\S*) (.+)$/.exec(selector) ?? [];
  return [page, own];
};
/**
 * What an element gets in each situation it has rules of its own for: the more specific rule wins, then the later one.
 * It only knows an element by one selector. What other selectors give the same element, it doesn't see.
 */
function situations(rules: Rule[], element: string) {
  const mine = rules.map((r) => ({ ...r, page: apart(r.selector)[0], own: apart(r.selector)[1] })).filter((r) => r.own === element);
  const all = new Map([['|', { page: '', media: '' }], ...mine.map(({ page, media }) => [`${page}|${media}`, { page, media }] as const)]);
  const weight = (page: string) => page.split('[').length;
  return [...all.values()].map(({ page, media }) => {
    const style: Record<string, string> = {};
    for (const r of mine.filter((x) => page.startsWith(x.page) && (!x.media || x.media === media)).sort((a, b) => weight(a.page) - weight(b.page))) {
      for (const [name, value] of r.set) {
        if (name === 'overflow') [style['overflow-x'], style['overflow-y']] = [value.split(' ')[0]!, value.split(' ').at(-1)!];
        else style[name] = value;
      }
    }
    return { page, media, style };
  });
}
const elements = (rules: Rule[]) => [...new Set(rules.map((r) => apart(r.selector)[1]))];

/** Columns that scroll, but put their content in the middle: as soon as it is longer than they are, its top is out of reach. */
const cutOff = (rules: Rule[]) => elements(rules).filter((e) => situations(rules, e).some(({ style: s }) => (
  /flex$/.test(s.display ?? '') && /^column/.test(s['flex-direction'] ?? '') && /auto|scroll/.test(s['overflow-y'] ?? '') && /^(center|end|flex-end)$/.test(s['justify-content'] ?? '')
)));
/** What scrolls but hides its scrollbar where there may be a mouse: nobody sees that there is more. */
const hidden = (rules: Rule[]) => rules.filter((r) => !r.selector.startsWith('html[data-size=\'phone\']') && r.set.some(([name, value]) => name === 'scrollbar-width' && value === 'none')).map((r) => r.selector);

const folder = join(import.meta.dirname, '../src/ui');
const read = (file: string) => readFileSync(join(folder, file), 'utf8');
const every = readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css')).flatMap((f) => rulesOf(read(f)));

it('the Library on a phone begins at its top, however long it is', () => {
  const css = read('home/home.css');
  const phone = (rules: Rule[], element: string) => situations(rules, element).find((s) => s.page === 'html[data-size=\'phone\']')!.style;
  expect(phone(rulesOf(css), '.home-body')).toMatchObject({ display: 'flex', 'flex-direction': 'column', 'overflow-y': 'auto', 'justify-content': 'flex-start' });
  expect(phone(rulesOf(css), '.home-main').flex).toBe('none');
  // How it was: the middle came from the rule for wide windows.
  const old = rulesOf(css.replace('justify-content: flex-start; ', ''));
  expect([phone(old, '.home-body')['justify-content'], cutOff(old)]).toEqual(['center', ['.home-body']]);
});

it('the links of the Library go on in a second line on a phone, instead of out of sight', () => {
  const nav = situations(rulesOf(read('home/home.css')), '.home-side nav').find((s) => s.page === 'html[data-size=\'phone\']')!.style;
  expect(nav['flex-flow']).toBe('row wrap');
  expect(nav).not.toHaveProperty('overflow-x');
});

it('no column that scrolls puts its content in the middle', () => {
  expect(every.length).toBeGreaterThan(500);
  expect(cutOff(every)).toEqual([]);
});

it('nothing that scrolls hides that there is more, except on phones', () => {
  expect(hidden(rulesOf('.a { scrollbar-width: none; } html[data-size=\'phone\'] .b { scrollbar-width: none; }'))).toEqual(['.a']);
  expect(hidden(every)).toEqual([]);
});

it('the knob of the Looper\'s volume ends in line with the pads on a phone', () => {
  const phone = (file: string, element: string) => situations(rulesOf(read(file)), element).find((s) => s.page === 'html[data-size=\'phone\']')!.style;
  const right = (padding: string) => parseFloat(padding.split(' ')[1]!);
  const looper = rulesOf(read('looper/looper.css'));
  const knob = parseFloat(phone('phone/phone.css', '.ctl-fader-thumb').width!);
  const end = right(phone('looper/looper.css', '.looper header').padding!) + parseFloat(phone('looper/looper.css', '.looper header .ctl-fader')['margin-right']!) - knob / 2;
  expect(end).toBe(right(situations(looper, '.looper-body')[0]!.style.padding!));
});

it('messages in a song on a phone stay off the tracks, and in a dialog they stay below its Close button', () => {
  const phone = rulesOf(read('phone/phone.css'));
  const inset = (selector: string) => phone.find((r) => r.selector === selector)?.set.find(([name]) => name === 'inset')?.[1];
  expect(inset('html[data-size=\'phone\']:not([data-keyboard]):has(.studio) .toasts:not(.ctl-dialog > *)')).toMatch(/^auto /);
  expect(phone.some((r) => r.selector === 'html[data-size=\'phone\'] .ctl-dialog > .toasts')).toBe(true);
});
