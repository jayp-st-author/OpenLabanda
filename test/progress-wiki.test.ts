/** The progress wiki leaves nothing of the roadmap out, and its numbers are the roadmap's. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { count, readAreas, readMilestones, wikiPage } from '../wiki/page.ts';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const roadmap = read('ROADMAP.md');
const page = (changes = {}) => wikiPage({ roadmap, changelog: read('CHANGELOG.md'), scope: read('docs/scope.md'), css: '', js: '', repo: 'https://example.com/repo', fonts: '', today: new Date('2026-12-25'), ...changes });

it('counts what the table at the top of the roadmap says', () => {
  const said = [...roadmap.matchAll(/^\| \[(.+?)\]\(#(.+?)\) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \|$/gm)].map((m) => m.slice(1).join(' '));
  const found = readAreas(roadmap).map((a) => {
    const n = count(a.features);
    return [a.name, a.id, n.works, n.partly, n.missing, n.no, a.features.length].join(' ');
  });
  expect(found).toEqual(said);
});

it('shows every feature once, and every link inside the page leads somewhere', () => {
  const html = page();
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  expect(new Set(ids).size).toBe(ids.length);
  for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) expect(ids).toContain(id);
  expect(html.match(/<tr id=/g)).toHaveLength(readAreas(roadmap).flatMap((a) => a.features).length);
  expect(html).not.toMatch(/undefined|NaN|\]\(|\*\*/);
});

it('says so when a milestone links to a section that is gone, and shows text as text', () => {
  expect(readMilestones(roadmap).length).toBeGreaterThan(5);
  expect(() => page({ roadmap: roadmap.replace('## Phones', '## Handsets') })).toThrow('#phones');
  expect(page({ roadmap: roadmap.replace('| Tuner |', '| Tuner <img src=x> |') })).not.toContain('<img src=x>');
});
