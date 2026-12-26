/** Words in other apps' sound names, most specific first. `vague` ones only hint at the sound. */
type Rule = [words: RegExp, id: string, vague?: 'vague'];

/** Patterns match whole words only; ` .. ` stands for any words between two others. */
const compile = (list: [words: string, id: string, vague?: 'vague'][]): Rule[] =>
  list.map(([words, id, vague]) => [new RegExp(`\\b(${words.replaceAll(' .. ', ' (.* )?')})\\b`), id, vague]);

const melodic = compile([
  // Winds named after a bass or a growl
  ['sax|saxes|saxophones?|(tenor|alto|baritone|soprano) reed', 'reed-lead'],
  ['(bass|contra|alto) clarinet', 'clarinet'],

  // Basses: "808", "sub" and "bass" outrank any adjective next to them.
  ['808s?|boom bass|trap bass', 'boom-bass'],
  ['(upright|double|acoustic|contra) ?bass', 'upright-bass'],
  ['(acid|squelch|squelchy) .. bass|303', 'acid-bass'],
  ['reese|(growl|wobble|dubstep|neuro|detuned|wide|dnb) .. bass|bass (growl|wobble)', 'detuned-bass'],
  ['sub', 'sub-bass'],
  ['(pick|picked|rock|punk|slap) .. bass', 'pick-bass'],
  ['(electric|finger|fingered|fretless|funk|clean) .. bass|bass guitar', 'electric-bass'],
  ['(fm|metal|digital|solid) .. bass', 'fm-bass'],
  ['(synth|analog|moog|saw|square|house|deep|pluck) .. bass|bass synth', 'synth-bass'],
  ['bass', 'electric-bass', 'vague'],

  // Mallets, bells and plucked things that contain other instruments' names
  ['music ?box|toy piano', 'music-box'],
  ['thumb piano|kalimba|mbira', 'kalimba'],
  ['celest[ae]', 'celesta'],
  ['glocken|glockenspiel', 'glockenspiel'],
  ['vibraphone|vibes?', 'vibraphone'],
  ['marimba|balafon|gamelan', 'marimba'],
  ['xylo|xylophone', 'xylophone'],
  ['(tubular|church|tower) (bells?|chimes?)|chimes?', 'tubular-bells'],
  ['(steel|tongue|hand) ?(drum|pan)s?|hang', 'steel-pan'],
  ['bells?', 'glass-bell'],
  ['mallets?', 'marimba', 'vague'],

  // Keys
  ['harpsi|harpsichord', 'harpsichord'],
  ['clavi?|clavinet|clavichord|funk keys', 'funk-keys'],
  ['accordion|harmonium|(pump|reed) organ|melodica|harmonica|bandoneon', 'reed-organ'],
  ['(church|pipe|cathedral) .. organ', 'pipe-organ'],
  ['(rock|dirty|distorted|overdriven?) .. organ', 'rock-organ'],
  ['organs?|hammond|drawbars?', 'drawbar-organ'],
  ['wurl[a-z]*|reed (electric )?(piano|ep)|suitcase', 'reed-piano'],
  ['dx ?7?|(fm|digital|glass|crystal) .. (piano|keys|ep)', 'glass-piano'],
  ['rhodes|electric (grand )?(piano|keys)|e ?piano|ep|tine', 'tine-piano'],
  ['(felt|soft|mellow|intimate|muted|dark|lo ?fi) .. (piano|keys)', 'felt-piano'],
  ['(upright|honky|tack|old|saloon|vintage|ragtime) .. piano', 'upright-piano'],
  ['(bright|pop|rock|house|dance|stage) .. piano', 'bright-piano'],
  ['pianos?|pianoforte|fortepiano|grand|steinway', 'grand-piano'],

  // Strings, winds and voices
  ['pizz|pizzicato', 'pizzicato'],
  ['(synth|analog) .. strings?|string machine', 'synth-strings'],
  ['(warm|slow|soft|lush|legato|dark) .. strings?', 'warm-strings'],
  ['violins?|violas?|cellos?|violoncello|fiddle|erhu|solo strings?', 'solo-strings'],
  ['ooh?s?|ohh?s?', 'choir-ooh'],
  ['choirs?|vocals?|voices?|a+h+s?', 'choir'],
  ['clarinets?|oboe|bassoon|english horn|cor anglais|woodwinds?|duduk|reeds?', 'clarinet'],
  ['flutes?|piccolo|recorder|ocarina|shakuhachi|pan ?(pipes?|flute)', 'flute'],
  ['whistl(e|es|er|ing)|theremin', 'whistle-lead'],
  ['(synth|analog) .. (brass|horns?)', 'synth-brass'],
  ['french horns?|flugel|flugelhorn|tuba|euphonium|soft horn', 'soft-horn'],
  ['trumpets?|cornet', 'trumpet'],
  ['brass|horns?|trombones?', 'brass-section'],

  // Guitars and their relatives
  ['harps?', 'harp'],
  ['(muted?|palm muted?|funk) .. guitar', 'muted-guitar'],
  ['(distort[a-z]*|overdriv[a-z]*|drive|heavy|metal|rock|lead|crunch|fuzz|grunge) .. guitar|power chords?', 'drive-guitar'],
  ['nylon|classical guitar|spanish|flamenco|ukulele|uke|lute', 'nylon-guitar'],
  ['(electric|clean|jazz|surf|indie) .. guitar', 'clean-guitar'],
  ['steel guitar|(12|twelve) string|banjo|mandolin|acoustic|folk', 'steel-guitar'],
  ['koto|sitar|zither|kantele|psaltery|autoharp|dulcimer|shamisen|guzheng|santoor|cimbalom', 'zither'],
  ['guitars?', 'steel-guitar', 'vague'],
  ['strings?|orchestras?|orchestral|symphon(y|ic)', 'string-ensemble'],

  // Synths
  ['(soft|mellow|warm|gentle) .. pluck(s|ed)?', 'soft-pluck'],
  ['(square|hollow|bouncy) .. pluck(s|ed)?', 'square-pluck'],
  ['pluck(s|ed|y)?', 'saw-pluck'],
  ['(super|hyper) ?saws?|trance|festival|stacked|unison', 'stacked-lead'],
  ['chip|chiptunes?|8 ?bit|games?|arcade|nes', 'chip-lead'],
  ['sweep|sweeping|motion|evolving', 'sweep-pad'],
  ['(dark|deep|night|drone) .. pads?', 'dark-pad'],
  ['(bright|shiny|shimmer) .. pads?', 'bright-pad'],
  ['(glass|crystal|ice|icy|frozen) .. pads?', 'glass-pad'],
  ['(air|airy|breath|breathy|wind|space|cloud) .. pads?|atmos|atmospher(e|es|ic)|ambient|ambience', 'air-pad'],
  ['pads?', 'warm-pad'],
  ['(square|pulse) .. (leads?|synth)', 'square-lead'],
  ['(soft|sine|smooth|mellow|triangle|portamento) .. (leads?|synth)', 'soft-lead'],
  ['(hollow|nasal|pwm) .. (leads?|synth)', 'hollow-lead'],
  ['saw', 'saw-lead'],
  ['synth keys', 'synth-keys'],
  ['acid|squelch|squelchy', 'acid-bass', 'vague'],
  ['growl|wobble|dubstep|neuro', 'detuned-bass', 'vague'],
  ['leads?', 'saw-lead', 'vague'],
  ['keys|poly|polysynth|stabs?|chords?|synth', 'synth-keys', 'vague'],
]);

const kits = compile([
  // The hip hop of Atlanta is trap, with a long 808 for a kick.
  ['atlanta', 'trap-kit'],
  ['lo ?fi|dusty|vinyl|chill|chillhop|boom bap|tape|jazz ?hop|hip ?hop', 'dusty-kit'],
  ['trap|drill|phonk|rage', 'trap-kit'],
  ['909|club|dance|edm|trance|electro ?house|big room', 'club-kit'],
  ['808s?|boom|miami|electro', 'boom-kit'],
  ['techno|industrial|warehouse|hardcore', 'warehouse-kit'],
  ['house|garage|disco|funk|funky', 'house-kit'],
  ['percussion|perc|congas?|bongos?|latin|afro|afrobeats?|world|tribal|cajon', 'percussion-kit'],
  ['rock|metal|punk|heavy|arena|stadium', 'rock-kit'],
  ['acoustic|studio|live|jazz|brush|brushes|natural|pop|standard|vintage', 'studio-kit'],
  ['electronic', 'boom-kit', 'vague'],
]);

export const rules = { melodic, kits };

/**
 * Names that the rules above know nothing or little about. They are only asked then, so that a song brought over again
 * gets the instruments it had. The last word is the family: where the rules above still guess one, it has to be the same.
 */
type More = [words: RegExp, id: string, family: string];
const family = (name: string, list: [words: string, id: string][]): More[] => compile(list).map(([re, id]) => [re, id, name]);

export const more = {
  melodic: [
    ...family('guitar', [
      ['charangos?', 'andean-charango'], ['cuatro puertorrique ?n?o', 'island-cuatro'], ['cuatros?', 'plains-cuatro'], ['requintos?', 'requinto-guitar'], ['tres cubano|cuban tres', 'cuban-tres'],
      ['ouds?', 'desert-oud'], ['(slide|lap|pedal) .. guitar', 'slide-guitar'], ['resonator', 'cone-guitar'],
    ]),
    ...family('bass', [
      ['guitarron', 'guitarron'], ['dub bass', 'dub-bass'], ['organ bass', 'organ-bass'], ['(trance|psy|psytrance) bass', 'trance-bass'], ['donk .. bass', 'donk-bass'], ['(muted|damped) bass', 'damped-bass'],
      ['(distorted|fuzz|overdriven|dirty|gritty) .. bass', 'gritty-bass'], ['sine bass', 'sine-sub'],
    ]),
    ...family('synth', [['(fuzz|fuzzy|distorted|gritty) .. leads?', 'fuzz-lead'], ['fifths? leads?', 'fifth-lead'], ['octave leads?', 'octave-lead'], ['g ?funk .. leads?', 'whine-lead']]),
    ...family('organ', [['musette', 'musette-accordion'], ['concertinas?|squeezebox', 'button-accordion']]),
    ...family('wind', [['bansuri|quena', 'bamboo-flute'], ['zamponas?|zampo as?|siku', 'andean-pipes'], ['bag ?pipes?', 'highland-pipes'], ['tubas?|sousaphones?', 'low-brass']]),
    ...family('mallet', [['santur', 'hammered-dulcimer'], ['timpani|kettledrums?', 'tuned-timpani'], ['singing bowls?', 'singing-bowl'], ['handbells?', 'brass-handbells']]),
    ...family('strings', [['koras?', 'river-kora']]),
    ...family('voice', [['monks?|gregorian', 'monk-choir'], ['humming', 'humming-choir'], ['whispers?|whispering', 'whisper-choir'], ['vocoder|talk ?box', 'robot-voice']]),
  ],
  kits: family('drums', [
    ['reggaeton|dembow|perreo|moombahton|dancehall', 'dembow-kit'], ['orchestras?|orchestral|cinematic|timpani|taikos?', 'orchestra-kit'], ['sfx|fx|sound effects', 'effects-kit'],
    ['chip|chiptunes?|8 ?bit|pixel|arcade', 'pixel-kit'], ['glitch|idm|modular', 'voltage-kit'], ['amapiano', 'afrobeat-kit'],
  ]),
};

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
