/** Packs the extension for the stores into exporter/dist, which git leaves out. `npm run exporter:zip` */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { bundle } from './bundle.mjs';
import { createZip } from './core.js';

const read = (name) => readFileSync(new URL(name, import.meta.url));
const { version, icons } = JSON.parse(read('manifest.json').toString());
const parts = [];
const zip = createZip((bytes) => parts.push(bytes));
for (const name of ['manifest.json', 'background.js', 'quiet.js', ...Object.values(icons)]) await zip.add(name, new Uint8Array(read(name)));
await zip.add('openlabanda-exporter.js', new TextEncoder().encode(bundle()));
await zip.finish();
mkdirSync(new URL('dist/', import.meta.url), { recursive: true });
const name = `dist/openlabanda-exporter-${version}.zip`;
writeFileSync(new URL(name, import.meta.url), Buffer.concat(parts));
console.log(`exporter/${name}`);
