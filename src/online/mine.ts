import type { MySound } from '../storage/db.ts';
import { ask } from './client.ts';

/** What is known of an own sound without its file. */
export type AboutSound = Omit<MySound, 'file' | 'account'>;
/** `ready`: its file is there. */
export type SoundOnline = AboutSound & { changedAt: number; ready: boolean };
/** `gone`: when which sound was deleted. `used` and `total` are bytes. */
export interface MyList { sounds: SoundOnline[]; gone: Record<string, number>; used: number; total: number }

// `as` is whose sounds these are, so that none of it goes out under another account.
export const myList = (as: string | null, signal?: AbortSignal) => ask<MyList>('own', {}, { as, signal });
/** `kept`: false when it was changed or deleted later on another device. `changedAt` is the time that counts from now on. */
export const keepMine = ({ id, name, tags, bpm, key, follows, duration, ext, addedAt, changedAt = addedAt }: AboutSound, as: string | null, signal?: AbortSignal) => (
  ask<{ kept: boolean; changedAt: number }>('ownKeep', { id, name, tags, bpm, key, follows, duration, ext, addedAt, changedAt }, { as, signal })
);
/** For all my devices, unless it was changed after that time. Songs that use it keep it. */
export const endMine = (id: string, changedAt: number, as: string | null, signal?: AbortSignal) => ask<{ gone: boolean }>('ownEnd', { id, changedAt }, { as, signal });
