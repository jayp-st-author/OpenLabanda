/**
 * The progress wiki at /progress-wiki/: ROADMAP.md, CHANGELOG.md and docs/scope.md as one page.
 * Nothing on it is kept anywhere else, so it is up to date whenever those files are.
 */
export type State = 'works' | 'partly' | 'missing' | 'no';
export interface Feature { id: string; name: string; state: State; note: string; paid: boolean; byHand: boolean }
export interface Area { id: string; name: string; intro: string; features: Feature[] }
export interface Milestone { name: string; when: string; text: string; areas: Area[] }
export interface Sources { roadmap: string; changelog: string; scope: string; css: string; js: string; repo: string; fonts: string; today: Date }

const STATES: Record<string, State> = { '✅': 'works', '🟡': 'partly', '⬜': 'missing', '➖': 'no' };
const LABELS: Record<State, string> = { works: 'Works', partly: 'Partly', missing: 'Missing', no: 'Not planned' };
const DEADLINE = '2027-01-22';

/** The same ids that GitHub gives to headings. */
const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} -]/gu, '').trim().replace(/ /g, '-');
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const cells = (line: string) => line.split('|').slice(1, -1).map((c) => c.trim());
const lines = (s: string) => s.split(/\r?\n/);

/** The part of a Markdown file under one heading, up to the next heading of that level. */
function under(text: string, heading: string): string[] {
  const all = lines(text);
  const from = all.indexOf(heading);
  if (from < 0) throw new Error(`The progress wiki needs "${heading}", and it is gone.`);
  const level = `${heading.split(' ')[0]} `;
  const to = all.findIndex((l, i) => i > from && l.startsWith(level));
  return all.slice(from + 1, to < 0 ? undefined : to);
}

export function readAreas(roadmap: string): Area[] {
  return lines(roadmap).filter((l) => l.startsWith('## ')).map((heading) => {
    const name = heading.slice(3);
    const id = slug(name);
    const body = under(roadmap, heading);
    const features = body.map(cells).filter((c) => c.length === 3 && STATES[c[1]!]).map(([title, state, note]) => ({
      id: `${id}--${slug(title!)}`, name: title!.replace(' ◆', ''), state: STATES[state!]!, note: note!,
      paid: title!.includes('◆'), byHand: note!.includes('by hand'),
    }));
    return { id, name, intro: body.filter((l) => l && !/^[|#-]/.test(l)).join(' '), features };
  }).filter((a) => a.features.length);
}

export function readMilestones(roadmap: string): Milestone[] {
  const areas = readAreas(roadmap);
  return under(roadmap, '## Milestones').map(cells).filter((c) => c.length === 3).slice(2).map(([name, when, text]) => ({
    name: name!, when: when!, text: text!,
    areas: [...text!.matchAll(/\]\(#([^)]+)\)/g)].map(([, id]) => {
      const area = areas.find((a) => a.id === id);
      if (!area) throw new Error(`The milestone "${name}" links to #${id}, and the roadmap has no such section.`);
      return area;
    }),
  }));
}

export function count(features: Feature[]) {
  const n = { works: 0, partly: 0, missing: 0, no: 0 };
  for (const f of features) n[f.state]++;
  return { ...n, planned: features.length - n.no };
}

export function wikiPage({ roadmap, changelog, scope, css, js, repo, fonts, today }: Sources): string {
  const areas = readAreas(roadmap);
  const milestones = readMilestones(roadmap);
  const features = areas.flatMap((a) => a.features);
  const all = count(features);
  const working = features.filter((f) => f.state === 'works');
  const byHand = working.filter((f) => f.byHand).length;
  const days = Math.max(1, Math.ceil((Date.parse(DEADLINE) - today.getTime()) / 864e5));

  const inline = (s: string) => escape(s)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, text, url) => `<a href="${/^(#|https?:)/.test(url) ? url : `${repo}/blob/main/${url}`}">${text}</a>`)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>')
    .replace(/✅|🟡|⬜|➖/gu, (s) => `<i class="step ${STATES[s]}"></i><span class="vh">${LABELS[STATES[s]!].toLowerCase()}</span>`);
  const bullets = (body: string[]) => body.filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
  const paid = '<span class="paid" title="Paid on BandLab, free here">◆</span>';

  const grid = areas.map((a) => {
    const n = count(a.features);
    const steps = (Object.keys(LABELS) as State[]).flatMap((s) => a.features.filter((f) => f.state === s))
      .map((f) => `<a class="step ${f.state}" href="#${f.id}" tabindex="-1" title="${escape(f.name)}: ${LABELS[f.state].toLowerCase()}"></a>`).join('');
    return `<li><a href="#${a.id}">${escape(a.name)}</a><span class="steps" aria-hidden="true">${steps}</span><span class="sum">${n.works} of ${n.planned}<span class="vh"> work, ${n.partly} partly, ${n.missing} missing</span></span></li>`;
  }).join('\n');

  const clip = (m: Milestone, kind: 'done' | 'goal' | 'later') => {
    const n = count(m.areas.flatMap((a) => a.features));
    const progress = kind === 'goal' && n.planned
      ? `<span class="meter" aria-hidden="true"><i class="works" style="flex:${n.works}"></i><i class="partly" style="flex:${n.partly}"></i><i style="flex:${n.missing}"></i></span><span class="sum">${n.works} of ${n.planned} features work, ${n.partly} partly</span>` : '';
    return `<li class="clip ${kind}"><h4>${inline(m.name)}</h4>${kind === 'done' ? `<span class="when">${escape(m.when)}</span>` : ''}<p>${inline(m.text)}</p>${progress}</li>`;
  };
  const goals = milestones.filter((m) => m.when.startsWith('By '));
  const later = milestones.filter((m) => m.when.startsWith('After'));
  const done = milestones.filter((m) => !goals.includes(m) && !later.includes(m));

  const news = (['Added', 'Changed', 'Fixed'] as const).map((kind) => {
    const items = bullets(under(under(changelog, '## Unreleased').join('\n'), `### ${kind}`)).slice(0, 4).map((text) => {
      const first = /^.*?[.!?](?= |$)/.exec(text)?.[0] ?? text;
      const rest = text.slice(first.length).trim();
      return `<li>${rest ? `<details><summary>${inline(first)}</summary><p>${inline(rest)}</p></details>` : inline(first)}</li>`;
    });
    return `<div><h3>${kind}</h3><ul>${items.join('\n')}</ul></div>`;
  }).join('\n');

  const tables = areas.map((a) => {
    const n = count(a.features);
    const rows = a.features.map((f) => {
      const is = [f.state, f.paid && 'paid', f.state === 'works' && !f.byHand && 'untried'].filter(Boolean).join(' ');
      return `<tr id="${f.id}" data-is="${is}"><td class="state"><i class="step ${f.state}"></i>${LABELS[f.state]}</td><th scope="row">${inline(f.name)}${f.paid ? ` ${paid}` : ''}</th><td>${inline(f.note)}</td></tr>`;
    }).join('\n');
    return `<section class="area" id="${a.id}"><h3>${escape(a.name)} <span class="sum">${n.works} of ${n.planned} work</span></h3>${a.intro ? `<p>${inline(a.intro)}</p>` : ''}
<table><thead class="vh"><tr><th>State</th><th>Feature</th><th>What is missing or good to know</th></tr></thead><tbody>
${rows}
</tbody></table></section>`;
  }).join('\n');

  const filters = ([
    ['all', 'All', features.length], ['works', 'Works', all.works], ['partly', 'Partly', all.partly], ['missing', 'Missing', all.missing], ['no', 'Not planned', all.no],
    ['untried', 'Not tried by hand', working.length - byHand], ['paid', '◆ Paid on BandLab', features.filter((f) => f.paid).length],
  ] as const).map(([is, label, n]) => `<button type="button" data-show="${is}" aria-pressed="${is === 'all'}">${label} <span>${n}</span></button>`).join('');

  const refused = under(scope, "## We don't want").map(cells).filter((c) => c[0]?.startsWith('**'))
    .map(([what, such]) => `<li>${inline(what!)}<p>${inline(such!)}</p></li>`).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#171412">
<title>Progress wiki | OpenLabanda.Studio</title>
<meta name="description" content="Every feature of OpenLabanda.Studio: what works, what's missing, and the milestones to January 22, 2027.">
<meta property="og:title" content="OpenLabanda.Studio: ${all.works} of ${all.planned} features work">
<meta property="og:description" content="What works, what's missing, and the milestones to January 22, 2027.">
<link rel="icon" href="../mark.svg" type="image/svg+xml">
<style>
${fonts}
${css}</style>
</head>
<body>
<header class="top">
<a class="logo" href="../"><img src="../mark.svg" alt="" width="26" height="26"><span>OpenLa<b>banda</b></span></a><span class="here">Progress wiki</span>
<nav><a href="#map">Milestones</a><a href="#features">Features</a><a href="${repo}">GitHub</a><a class="open" href="../">Open the studio</a></nav>
</header>
<main>
<h1>${all.works} of ${all.planned} features work</h1>
<p class="lead">OpenLabanda.Studio is a free studio that should do everything BandLab Studio does. ${all.partly} more features work partly, and ${all.missing} are missing. <span id="left" data-until="${DEADLINE}">On January 22, 2027, BandLab Studio starts to need a paid plan.</span></p>

<figure>
<ol class="grid">
${grid}
</ol>
<figcaption><span><i class="step works"></i>Works</span><span><i class="step partly"></i>Works partly</span><span><i class="step missing"></i>Missing</span><span><i class="step no"></i>Not planned</span><span>Each step is one feature.</span></figcaption>
</figure>
<p class="fine">${byHand} of the ${all.works} working features have been tried by hand. Automatic tests check the others.</p>

<h2 id="map">Milestones</h2>
<div class="map" style="--days:${days}">
<section class="zone"><h3>Done</h3><ul>
${done.map((m) => clip(m, 'done')).join('\n')}
</ul></section>
<section class="zone now"><h3><span class="flag">Today</span> ${escape(goals[0]?.when ?? '')}</h3><ol>
${goals.map((m) => clip(m, 'goal')).join('\n')}
</ol></section>
<section class="zone"><h3>${escape(later[0]?.when ?? '')}</h3><ul>
${later.map((m) => clip(m, 'later')).join('\n')}
</ul></section>
</div>

<h2 id="new">New lately</h2>
<div class="news">
${news}
</div>
<p><a href="${repo}/blob/main/CHANGELOG.md">Read the whole changelog</a></p>

<h2 id="features">Every feature</h2>
<p>"Tests" in a note means that automatic tests check the feature. ${paid} means BandLab asks money for it. Here it is free.</p>
<div class="features">
<div class="tools" hidden><div class="filters" role="group" aria-label="Show">${filters}</div><input type="search" id="find" placeholder="Search features" aria-label="Search features"></div>
<p id="none" role="status" hidden>No feature matches. Try another word, or choose All.</p>
${tables}
</div>

<div class="ends">
<section><h2 id="further">Further than BandLab</h2><ul>
${bullets(under(roadmap, '## What goes further than BandLab')).map((l) => `<li>${inline(l)}</li>`).join('\n')}
</ul></section>
<section><h2 id="never">What we won't build</h2><ul>
${refused}
</ul></section>
</div>
</main>
<footer>
<p>This page is made from the <a href="${repo}/blob/main/ROADMAP.md">roadmap</a> each time a new version goes online, last on ${new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(today)}. If something here is wrong or missing, <a href="${repo}/issues">tell us on GitHub</a>.</p>
<p>OpenLabanda.Studio is an independent project. It is not affiliated with, endorsed by or connected to BandLab Technologies.</p>
</footer>
<script>
${js}</script>
</body>
</html>
`;
}
