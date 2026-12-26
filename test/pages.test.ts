/** The pages next to the studio: what they say has to be what the code does. */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { KEEP_DAYS } from '../src/ui/song.ts';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const words = (html: string) => html.replace(/<!--[^]*?-->|<style>[^]*?<\/style>|<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const privacy = read('public/privacy.html'), terms = read('public/terms.html'), shell = read('index.html');

it('the privacy page has the numbers and addresses of the code', () => {
  const door = read('doorman/api/index.ts');
  const text = words(privacy);
  const of = (test: RegExp) => { const found = test.exec(door); expect(found, `${test}`).not.toBeNull(); return found!.slice(1).map(Number); };
  const [link] = of(/^const LINK = (\d+) \* MINUTE;/m), [late] = of(/^const LATE = (\d+) \* MINUTE;/m), [named, open] = of(/until: now\(\) \+ \(mail \|\| person \? (\d+) : (\d+)\) \* DAY/);
  expect(text).toContain("The program doesn't store or log the key, what you search for or what you get.");
  expect(read('doorman/api/splice.ts')).not.toMatch(/console\.|process\.std|writeFile|node:fs/);
  expect(text).toContain(`stays under Deleted songs for ${KEEP_DAYS} days`);
  expect(text).toContain(`works for up to ${link} minutes`);
  expect(text).toContain(`within about the last ${link! + late!} minutes`);
  expect(text).toContain(`Invitations run out after ${named} days, and links without an address after ${open} days`);
  const env = Object.fromEntries(read('.env.production').split(/\r?\n/).filter((x) => x.includes('=')).map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]));
  for (const address of [new URL(env.VITE_FIREBASE_DATABASE_URL!).host, new URL(env.VITE_DOORMAN_URL!).host, env.VITE_FIREBASE_AUTH_DOMAIN!]) expect(privacy).toContain(`<code>${address}</code>`);
});

it('the pages load nothing from elsewhere, and name one contact in one place', () => {
  for (const page of [privacy, terms, read('public/404.html')]) {
    expect(page).toContain("default-src 'none'");
    expect(page).not.toMatch(/<script|<img|<iframe|(?:<link rel="(?:stylesheet|icon)" href=|src=)"https?:/);
  }
  expect(privacy.match(/OpenLabanda\/issues">/g)).toHaveLength(1);
  expect(terms).not.toContain('/issues');
  expect(terms).toContain('./privacy.html#contact');
  // What they call things is what the studio calls them.
  const ui = ['Account', 'YourAccount', 'Listen'].map((x) => read(`src/ui/online/${x}.tsx`)).join() + read('src/ui/home/Home.tsx');
  for (const name of ['Your account', 'Your profile', 'Delete account', 'Report', 'Deleted songs']) { expect(ui).toContain(name); expect(privacy + terms).toContain(name); }
});

it('the link preview is there, and as large as it says', () => {
  const png = readFileSync(new URL('../public/preview.png', import.meta.url));
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  for (const x of ['og:image:width" content="1200"', 'og:image:height" content="630"', 'og:image" content="https://openlabanda.studio/preview.png"', 'rel="canonical" href="https://openlabanda.studio/"']) expect(shell).toContain(x);
});

it('a browser that can\'t run the studio is told so', () => {
  const code = /<script>([^]*?)<\/script>/.exec(shell)![1]!;
  const look = (change: object = {}, newer = true, blocked = false) => {
    const node = (tag: string) => ({ tag, style: {}, kids: [] as unknown[], setAttribute() {}, appendChild(x: unknown) { this.kids.push(x); }, ...(tag === 'script' && newer ? { noModule: false } : {}) });
    const root = node('div');
    const page: Record<string, unknown> = { document: { createElement: node, createTextNode: (x: string) => x, getElementById: () => root, body: node('body') }, location: { protocol: 'http:', href: 'http://studio.test/#x' }, indexedDB: {}, localStorage: {}, AudioWorkletNode() {}, isSecureContext: true, ...change };
    page.window = page;
    // As a browser does it that blocks what sites store.
    if (blocked) Object.defineProperty(page, 'localStorage', { get() { throw new Error('SecurityError'); } });
    runInNewContext(code, page);
    return JSON.stringify(root.kids);
  };
  expect(look()).toBe('[]');
  for (const it of [look({ indexedDB: undefined }), look({ AudioWorkletNode: undefined }), look({}, false), look({}, true, true), look({ Function: () => { throw new SyntaxError('static'); } })]) expect(it).toContain("doesn't work in this browser");
  expect(look({ AudioWorkletNode: undefined, isSecureContext: false })).toContain('https://studio.test/#x');
  // Only words that a browser of 2015 reads too.
  expect(code).not.toMatch(/=>|`|\b(?:const|let)\b|\?\.|catch \{/);
  expect(read('src/main.tsx')).toContain('if (!root.firstChild)');
  expect(shell).toContain('<noscript>');
});
