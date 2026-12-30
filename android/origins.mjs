// Run after assembleDebug and assembleRelease. Match patterns alone cannot distinguish ports.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

for (const [variant, studio, band] of [
  ['debug', 'http://localhost:8173', 'http://127.0.0.1:8174'],
  ['release', 'https://openlabanda.studio', 'https://www.bandlab.com'],
]) {
  const read = path => readFileSync(new URL('./build/generated/' + variant + '/assets/' + path, import.meta.url), 'utf8');
  for (const origin of [studio, band, studio + '.example.org', band + '.example.org', 'http://localhost:8175', 'http://127.0.0.1:8175']) {
    const page = { location: { origin } };
    page.top = page.window = page;
    if (origin !== studio) runInNewContext(read('bridge/studio.js'), page);
    if (origin !== band) {
      runInNewContext(read('exporter/quiet.js'), page);
      assert.equal(page.openlabandaQuiet, undefined);
      runInNewContext(read('exporter/openlabanda-exporter.js'), page);
    }
  }
}
