import { checkPresets } from './preset-kit.ts';

checkPresets((p) => ['Guitar', 'Bass'].includes(p.group));
