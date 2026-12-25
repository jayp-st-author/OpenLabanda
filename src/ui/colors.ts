/** The colours of tracks, groups and pads, with names for everyone who can't tell them apart. */
import { TRACK_COLORS } from '../model/ops.ts';
import type { MenuItem } from './controls.tsx';

const NAMES = ['Amber', 'Teal', 'Orange', 'Green', 'Pink', 'Blue', 'Tan', 'Purple'];

export const colorItems = (current: string | undefined, choose: (color: string) => void): MenuItem[] => (
  TRACK_COLORS.map((color, i) => ({ label: NAMES[i]!, swatch: color, checked: color === current, run: () => choose(color) }))
);
export const colorName = (color: string): string => NAMES[(TRACK_COLORS as readonly string[]).indexOf(color)] ?? 'its own';
