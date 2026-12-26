/** The user's own chains, kept on this computer and shareable as a JSON file. */
import { create } from 'zustand';
import type { ParamValue } from '../../model/types.ts';
import { clamp } from '../../model/ops.ts';
import type { Chain, ChainItem } from './chain.ts';

export interface UserPreset extends Chain { name: string }
const KEY = 'openlab:presets';
const FORMAT = 'openlab-presets';

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function readItem(x: unknown): ChainItem | null {
  if (!isRecord(x) || typeof x.type !== 'string' || !x.type) return null;
  const params = Object.entries(isRecord(x.params) ? x.params : {})
    .filter((e): e is [string, ParamValue] => ['string', 'boolean'].includes(typeof e[1]) || Number.isFinite(e[1]));
  return { type: x.type, params: Object.fromEntries(params), bypass: x.bypass === true };
}

/** Read a presets file. Anything can be in it, so only what is understood is taken. */
export function parsePresets(text: string): UserPreset[] {
  let data: unknown;
  try { data = JSON.parse(text); } catch { data = null; }
  const list = isRecord(data) && data.format === FORMAT && Array.isArray(data.presets) ? data.presets : null;
  if (!list) throw new Error('This file has no OpenLabanda.Studio presets in it. Choose a file made with Export presets.');
  return list.flatMap((x): UserPreset[] => {
    if (!isRecord(x) || typeof x.name !== 'string' || !x.name.trim() || !Array.isArray(x.effects)) return [];
    const mix = Number(x.fxMix ?? 1);
    // As many as a song may have in one chain, see `tooMuch` in validate.ts.
    const effects = x.effects.slice(0, 200).map(readItem).filter((e) => e !== null);
    return [{ name: x.name.trim().slice(0, 80), fxMix: Number.isFinite(mix) ? clamp(mix, 0, 1) : 1, effects }];
  });
}

export const writePresets = (presets: readonly UserPreset[]): string => JSON.stringify({ format: FORMAT, version: 1, presets }, null, 2);

/** `name`, or `name 2`, `name 3`... when it is taken. */
export function freeName(name: string, taken: readonly { name: string }[]): string {
  const used = new Set(taken.map((p) => p.name));
  let next = name;
  for (let i = 2; used.has(next); i++) next = `${name} ${i}`;
  return next;
}

function load(): UserPreset[] {
  try { return parsePresets(localStorage.getItem(KEY) ?? ''); } catch { return []; }
}

export const useUserPresets = create<{ presets: UserPreset[] }>(() => ({ presets: typeof localStorage === 'undefined' ? [] : load() }));

/** Change the list and store it. Throws with a readable reason when the browser won't store it. */
export function updatePresets(change: (presets: UserPreset[]) => UserPreset[]): void {
  const presets = change(useUserPresets.getState().presets);
  try {
    localStorage.setItem(KEY, writePresets(presets));
  } catch {
    throw new Error('Your browser has no room left for presets. Export some and delete them, then try again.');
  }
  useUserPresets.setState({ presets });
}
