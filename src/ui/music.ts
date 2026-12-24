/** The choices behind the time signature and key menus. */
export const TIME_SIGNATURES = ['2/4', '3/4', '4/4', '5/4', '6/4', '7/4', '3/8', '5/8', '6/8', '7/8', '9/8', '12/8'];
const TONICS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_TONICS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
export const KEYS = [...TONICS, ...MINOR_TONICS.map((t) => `${t}m`)];

/** The list, with the song's own value in it even when it is an unusual one. */
export const withCurrent = (list: readonly string[], current: string): string[] => (list.includes(current) || !current ? [...list] : [current, ...list]);
