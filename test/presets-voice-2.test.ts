import { checkPresets } from './preset-kit.ts';

checkPresets((p) => p.group === 'Vocals' && !['Lead', 'Rap', 'Backing', 'Spoken word'].includes(p.part));
