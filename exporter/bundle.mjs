/** Joins core.js and panel.js into openlabanda-exporter.js, the one file both versions run. `node exporter/bundle.mjs` */
import { readFileSync, writeFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

export const bundle = () => `// Made from core.js and panel.js by bundle.mjs. Change those, not this.
(() => {
'use strict';
${[read('core.js'), read('panel.js')].join('\n').replace(/^import .*\n/gm, '').replace(/^export /gm, '')}
openPanel();
})();
`;

if (process.argv[1]?.endsWith('bundle.mjs')) writeFileSync(new URL('openlabanda-exporter.js', import.meta.url), bundle());
