/** Words in other apps' sound names, most specific first. `vague` ones only hint at the sound. */
type Rule = [words: RegExp, id: string, vague?: 'vague'];

const melodic: Rule[] = [
  // Basses first: "808", "sub" and "bass" outrank any adjective next to them.
  [/ (bass|contra|alto) clarinet /, 'clarinet'],
  [/808|boom bass| trap bass/, 'boom-bass'],
  [/ (upright|double|acoustic|contra) ?bass| contrabass/, 'upright-bass'],
  [/ (acid|squelch|303) /, 'acid-bass'],
  [/reese|growl|wobble|dubstep|neuro| (detuned|wide|dnb) .*bass /, 'detuned-bass'],
  [/ sub /, 'sub-bass'],
  [/ (pick|picked|rock|punk|slap) .*bass /, 'pick-bass'],
  [/ (electric|finger|fingered|fretless|funk|clean) .*bass | bass guitar /, 'electric-bass'],
  [/ (fm|metal|digital|solid) .*bass /, 'fm-bass'],
  [/ (synth|analog|moog|saw|square|house|deep|pluck) .*bass | bass synth /, 'synth-bass'],
  [/ bass /, 'electric-bass', 'vague'],

  // Mallets, bells and plucked things that contain other instruments' names
  [/music ?box|toy piano/, 'music-box'],
  [/thumb piano|kalimba|mbira/, 'kalimba'],
  [/celest/, 'celesta'],
  [/glocken/, 'glockenspiel'],
  [/vibraphone| vibes? /, 'vibraphone'],
  [/marimba|balafon|gamelan/, 'marimba'],
  [/xylo/, 'xylophone'],
  [/ (tubular|church|tower) (bells?|chimes?)| chimes? /, 'tubular-bells'],
  [/ (steel|tongue|hand) ?(drum|pan)s? | hang /, 'steel-pan'],
  [/ bells? /, 'glass-bell'],
  [/mallet/, 'marimba', 'vague'],

  // Keys
  [/harpsi/, 'harpsichord'],
  [/clav/, 'clavinet'],
  [/accordion|harmonium|pump organ|melodica|harmonica|bandoneon/, 'reed-organ'],
  [/ (church|pipe|cathedral) .*organ | pipe organ /, 'pipe-organ'],
  [/ (rock|dirty|distorted|overdriven?) .*organ /, 'rock-organ'],
  [/organ|hammond|drawbar/, 'drawbar-organ'],
  [/wurl|reed (electric )?(piano|ep)| suitcase /, 'reed-piano'],
  [/ dx ?7? | (fm|digital|glass|crystal) .*(piano|keys|ep) /, 'glass-piano'],
  [/rhodes|electric (grand )?(piano|keys)| e ?piano | ep | tine /, 'tine-piano'],
  [/ (felt|soft|mellow|intimate|muted|dark|lofi|lo fi) .*(piano|keys) /, 'felt-piano'],
  [/ (upright|honky|tack|old|saloon|vintage|ragtime) .*piano /, 'upright-piano'],
  [/ (bright|pop|rock|house|dance|stage) .*piano /, 'bright-piano'],
  [/piano| grand | steinway /, 'grand-piano'],

  // Strings, winds and voices
  [/pizz/, 'pizzicato'],
  [/ (synth|analog|string machine) .*strings? | string machine /, 'synth-strings'],
  [/ (warm|slow|soft|lush|legato|dark) .*strings? /, 'warm-strings'],
  [/violin|viola|cello|fiddle|erhu|solo string/, 'solo-strings'],
  [/choir|vocal|voice|voices| (aah|ahh|ah|aahs|ahhs) /, 'choir'],
  [/ (ooh|oohs|oh|ohs) /, 'choir-ooh'],
  [/sax/, 'reed-lead'],
  [/clarinet|oboe|bassoon|woodwind|duduk| reeds? /, 'clarinet'],
  [/flute|piccolo|recorder|ocarina|shakuhachi|pan ?pipe/, 'flute'],
  [/whistl|theremin/, 'whistle-lead'],
  [/ (synth|analog) .*(brass|horns?) /, 'synth-brass'],
  [/french horn|flugel|tuba|euphonium| soft horn /, 'soft-horn'],
  [/trumpet|cornet/, 'trumpet'],
  [/brass|horns?|trombone/, 'brass-section'],

  // Guitars and their relatives
  [/ (muted?|palm mute[d]?|funk) .*guitar /, 'muted-guitar'],
  [/ (distort\w*|overdriv\w*|drive|heavy|metal|rock|lead|crunch|fuzz|grunge) .*guitar | power chords? /, 'drive-guitar'],
  [/nylon|classical guitar|spanish|flamenco|ukulele| uke | lute /, 'nylon-guitar'],
  [/ (electric|clean|jazz|surf|indie) .*guitar | electric guitar /, 'clean-guitar'],
  [/steel guitar|acoustic guitar|12 string|twelve string|banjo|mandolin| (acoustic|folk) /, 'steel-guitar'],
  [/koto|sitar|zither|dulcimer|shamisen|guzheng|santoor|cimbalom/, 'zither'],
  [/ harps? /, 'harp'],
  [/guitar/, 'steel-guitar', 'vague'],
  [/strings?|orchestra|symphon/, 'string-ensemble'],

  // Synths
  [/ (soft|mellow|warm|gentle) .*pluck/, 'soft-pluck'],
  [/ (square|hollow|bouncy) .*pluck/, 'square-pluck'],
  [/pluck/, 'saw-pluck'],
  [/super ?saw|hyper ?saw|trance|festival|stacked|unison/, 'stacked-lead'],
  [/chip|8 ?bit|game|arcade|nes /, 'chip-lead'],
  [/ (sweep|sweeping|motion|evolving) /, 'sweep-pad'],
  [/ (dark|deep|night|drone) .*pad/, 'dark-pad'],
  [/ (bright|shiny|shimmer) .*pad/, 'bright-pad'],
  [/ (glass|crystal|ice|icy|frozen) .*pad/, 'glass-pad'],
  [/ (air|airy|breath|breathy|wind|space|cloud) .*pad|atmos|ambient|ambience/, 'air-pad'],
  [/ pads? /, 'warm-pad'],
  [/ (square|pulse) .*(lead|synth)/, 'square-lead'],
  [/ (soft|sine|smooth|mellow|triangle|portamento) .*(lead|synth)/, 'soft-lead'],
  [/ (hollow|nasal|pwm) .*(lead|synth)/, 'hollow-lead'],
  [/ saw /, 'saw-lead'],
  [/ leads? /, 'saw-lead', 'vague'],
  [/ (keys|poly|polysynth|stab|chords?|synth) /, 'synth-keys', 'vague'],
];

const kits: Rule[] = [
  [/lo ?fi|dusty|vinyl|chill|boom bap|tape|jazz ?hop| hip ?hop /, 'dusty-kit'],
  [/trap|drill|phonk|rage/, 'trap-kit'],
  [/909|club|dance| edm |trance|electro ?house|big room/, 'club-kit'],
  [/808|boom|miami|electro/, 'boom-kit'],
  [/techno|industrial|warehouse|hardcore/, 'warehouse-kit'],
  [/house|garage|disco|funk/, 'house-kit'],
  [/percussion| perc |conga|bongo|latin|afro|world|tribal|cajon/, 'percussion-kit'],
  [/rock|metal|punk|heavy|arena|stadium/, 'rock-kit'],
  [/acoustic|studio|live|jazz|brush|natural|pop|standard|vintage/, 'studio-kit'],
];

export const rules = { melodic, kits };

/** Track types, used when the name says nothing. */
export const typeRules: Rule[] = [
  [/bass/, 'synth-bass'],
  [/lead/, 'saw-lead'],
  [/pad/, 'warm-pad'],
  [/pluck/, 'saw-pluck'],
  [/guitar/, 'steel-guitar'],
  [/string|orchestra/, 'string-ensemble'],
  [/brass|horn/, 'brass-section'],
  [/wind|flute/, 'flute'],
  [/choir|vocal/, 'choir'],
  [/organ/, 'drawbar-organ'],
  [/bell|mallet/, 'vibraphone'],
  [/piano/, 'grand-piano'],
  [/synth|keys/, 'synth-keys'],
];
