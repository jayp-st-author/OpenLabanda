import { checkPresets } from './preset-kit.ts';

checkPresets((p) => !['Vocals', 'Guitar', 'Bass'].includes(p.group));
