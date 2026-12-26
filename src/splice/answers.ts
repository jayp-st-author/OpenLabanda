/**
 * Reading what Splice's tools answer. All of that is in this file.
 *
 * ASSUMED: nobody has seen a real answer yet (December 2026). Known is only that the tools give names, tempo, key, tags,
 * length, "Asset UUID" and links to Splice. So each answer is looked for in three places: `structuredContent`, JSON in
 * the text, and a numbered list in the text. The names of the fields in `NAMES` are guesses. The address of a sound that is
 * downloaded is read in doorman/api/splice.ts (`addressIn`), because it never reaches the browser.
 *
 * What comes from Splice is only ever shown as text, and only addresses that begin with https are used.
 */
import { keyName, parseKey } from '../ui/dock/music.ts';
import { SpliceError } from './account.ts';

export interface Found {
  /** Splice's Asset UUID, in lower case. */
  id: string;
  name: string;
  pack: string;
  type: 'loop' | 'oneshot' | null;
  bpm: number | null;
  /** Such as "F#m". Null when only the note is known: taken for major, it would be moved to the wrong key. */
  key: string | null;
  /** What Splice says about the key, to show. */
  keyText: string;
  seconds: number | null;
  tags: string[];
  /** Its page at Splice. */
  page: string | null;
  preview: string | null;
  /** Of `find_compatible_sounds`: semitones to move it by, so that it goes with the other sound. */
  shift: number | null;
}
export interface Answer { content?: unknown; structuredContent?: unknown }

const NAMES = {
  id: ['assetuuid', 'uuid', 'sampleuuid', 'assetid', 'id'], name: ['name', 'title', 'samplename', 'filename'], pack: ['pack', 'packname', 'packtitle'], type: ['type', 'samplecategory', 'assetcategory', 'sampletype', 'category'],
  bpm: ['bpm', 'tempo'], key: ['key', 'musicalkey', 'rootkey'], scale: ['scale', 'chordtype', 'mode'], ms: ['durationms', 'lengthms'], seconds: ['durationseconds', 'durationsec', 'duration', 'length'], tags: ['tags', 'tag'],
  page: ['spliceurl', 'splicelink', 'link', 'url', 'weburl', 'pageurl', 'permalink'], preview: ['previewurl', 'preview', 'previewaudiourl', 'audiopreviewurl', 'audiourl', 'previewlink'],
  shift: ['pitchoffset', 'pitchoffsetsemitones', 'pitchshift', 'semitones', 'semitoneoffset', 'transpose', 'transposesemitones', 'suggestedpitchoffset'],
};
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
type Fields = Record<string, unknown>;

const isObject = (x: unknown): x is Fields => typeof x === 'object' && x !== null && !Array.isArray(x);
const words = (x: unknown, most = 200): string => (typeof x === 'string' ? x.replace(/[\s\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, most).trim() : isObject(x) ? words(x.name ?? x.label ?? x.title, most) : '');
/** "Asset UUID" and `asset_uuid` are the same. */
const plain = (record: Fields): Fields => Object.fromEntries(Object.entries(record).map(([k, v]) => [k.toLowerCase().replace(/[^a-z]/g, ''), v]));
const pick = (record: Fields, names: string[]): unknown => names.map((n) => record[n]).find((v) => v !== undefined && v !== null && v !== '');
function number(x: unknown): number | null {
  const n = typeof x === 'number' ? x : typeof x === 'string' ? Number(/[+-]?\d+(?:\.\d+)?/.exec(x)?.[0] ?? NaN) : NaN;
  return Number.isFinite(n) ? n : null;
}
function web(x: unknown, fits: (host: string) => boolean = () => true): string | null {
  try {
    const url = new URL(typeof x === 'string' ? x : '');
    return url.protocol === 'https:' && !url.username && fits(url.hostname) ? url.href : null;
  } catch { return null; }
}
const atSplice = (host: string): boolean => host === 'splice.com' || host.endsWith('.splice.com');

function lengthOf(r: Fields): number | null {
  const ms = number(pick(r, NAMES.ms));
  if (ms !== null) return ms > 0 ? ms / 1000 : null;
  const said = pick(r, NAMES.seconds);
  const [, minutes, rest] = typeof said === 'string' ? /^\s*(\d+):(\d+(?:\.\d+)?)/.exec(said) ?? [] : [];
  if (rest) return Number(minutes) * 60 + Number(rest);
  const n = number(said);
  if (!n || n < 0) return null;
  // ASSUMED: nothing at Splice is longer than 100 seconds, and a number like 7680 stands for milliseconds.
  return n >= 100 || (typeof said === 'string' && /\d\s*ms\b/i.test(said)) ? n / 1000 : n;
}
function keyOf(r: Fields): Pick<Found, 'key' | 'keyText'> {
  const said = words(pick(r, NAMES.key), 20), scale = words(pick(r, NAMES.scale), 20);
  const both = /m(in|aj)|[A-G][#b♯♭]?m$/i.test(said) ? said : `${said} ${/^min/i.test(scale) ? 'minor' : /^maj/i.test(scale) ? 'major' : ''}`.trim();
  const found = parseKey(both);
  if (!found) return { key: null, keyText: '' };
  const name = keyName(both), sure = /m(in|aj)|m$/i.test(both);
  // The song's own way of writing it has no ♭.
  return { key: sure ? name.replace('♭', 'b') : null, keyText: name };
}

function soundFrom(record: Fields): Found | null {
  const r = plain(record);
  const id = NAMES.id.map((n) => r[n]).find((v): v is string => typeof v === 'string' && v.length === 36 && UUID.test(v))?.toLowerCase();
  const name = words(pick(r, NAMES.name)).split('/').at(-1)!.replace(/\.(wav|mp3|aiff?|flac)$/i, '');
  if (!id || !name) return null;
  const kind = words(pick(r, NAMES.type));
  const bpm = number(pick(r, NAMES.bpm)), shift = number(pick(r, NAMES.shift));
  const tags = pick(r, NAMES.tags);
  return {
    id, name, pack: words(pick(r, NAMES.pack)), type: /loop/i.test(kind) ? 'loop' : /one.?shot/i.test(kind) ? 'oneshot' : null,
    bpm: bpm !== null && bpm >= 20 && bpm <= 400 ? bpm : null, ...keyOf(r), seconds: lengthOf(r),
    tags: [...new Set((Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(',') : []).map((t) => words(t, 60)).filter(Boolean))].slice(0, 20),
    page: NAMES.page.map((n) => web(r[n], atSplice)).find(Boolean) ?? null, preview: NAMES.preview.map((n) => web(r[n])).find(Boolean) ?? null,
    shift: shift !== null && Math.abs(shift) <= 24 ? shift : null,
  };
}

/** The list of sounds in it, from the outside in. One that is empty counts only when there is nothing else. */
function listIn(x: unknown): Fields[] | null {
  const lists: Fields[][] = [];
  for (let level = [x], depth = 0; level.length && depth < 5; depth++) {
    lists.push(...level.filter((v): v is Fields[] => Array.isArray(v) && v.every(isObject)));
    level = level.flatMap((v) => (isObject(v) ? Object.values(v) : []));
  }
  return lists.find((l) => l.some(soundFrom)) ?? lists.find((l) => l.length) ?? lists[0] ?? null;
}
const inJson = (text: string): unknown => { try { return JSON.parse(text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '')); } catch { return null; } };

/** "1. **Name**" and below it lines such as "BPM: 90", or all of it in one line with | or · between. */
function fromText(text: string): Fields[] {
  return text.split(/^[ \t]*(?:#+[ \t]*|\*\*)?\d+[.)][ \t]+/m).slice(1).map((block) => {
    const clean = block.replace(/\*\*|__|`/g, '').replace(/\[([^\]\n]*)\]\((https?:[^)\s]+)\)/g, '$1 $2');
    const parts = clean.split(/\n|\s[|·•]\s|,\s+(?=[A-Z][\w ]{0,20}:)/).map((p) => p.replace(/^[\s\-*•]+/, '').trim()).filter(Boolean);
    const record: Fields = { name: parts[0]?.replace(/^name:\s*/i, '').replace(/\s*https?:\S+/, '').replace(/\s[(–—-]\s?(by|from)\b.*$/i, '') };
    for (const part of parts.slice(1)) {
      const [, label, value] = /^([A-Za-z][\w ()]{0,30}?):\s*(.+)$/.exec(part) ?? [];
      if (label) record[label] = /https?:/.test(value!) ? /https?:\S+/.exec(value!)![0] : value;
      else if (/^\d+(\.\d+)?\s*bpm$/i.test(part)) record.bpm = part;
      else if (/^(loop|one.?shot)$/i.test(part)) record.type = part;
    }
    record.uuid ??= UUID.exec(clean)?.[0];
    record.semitones ??= /([+-]?\d+)\s*semitones?/i.exec(clean)?.[1];
    record.link ??= /https:\/\/(?:[\w-]+\.)*splice\.com\/\S*/.exec(clean)?.[0];
    return record;
  });
}

const odd = () => new SpliceError('Splice answered in a way this version doesn\'t understand yet.', 0);
function soundsIn({ content, structuredContent }: Answer): Found[] {
  const text = (Array.isArray(content) ? content : []).flatMap((c) => (isObject(c) && typeof c.text === 'string' ? [c.text] : []));
  const all = text.join('\n');
  let records = listIn(structuredContent) ?? text.map((t) => listIn(inJson(t))).find(Boolean);
  if (!records) {
    records = fromText(all);
    if (!records.length && !/\b(no|0)\b[^.\n]{0,40}\b(sounds?|samples?|results?|match(es)?)\b/i.test(all)) throw odd();
  }
  const sounds = records.flatMap((r) => soundFrom(r) ?? []);
  // One without an id can't be got, but a list of nothing else is something this doesn't know.
  if (records.length && !sounds.length) throw odd();
  return [...new Map(sounds.map((s) => [s.id, s])).values()];
}

/** One page of a search has ten, so with fewer there are no more. */
export function readDescribed(answer: Answer): { sounds: Found[]; more: boolean } {
  const sounds = soundsIn(answer);
  return { sounds, more: sounds.length >= 10 };
}
export const readSimilar = (answer: Answer): Found[] => soundsIn(answer);
export const readCompatible = (answer: Answer): Found[] => soundsIn(answer);
