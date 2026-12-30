/** One hand-drawn set: 16px grid, 1.5px strokes, round joins. Solid shapes only for transport. */
import type { ReactNode, SVGProps } from 'react';

const line = (d: string): ReactNode => <path d={d} />;
const solid = (d: string): ReactNode => <path d={d} fill="currentColor" stroke="none" />;
const dot = (cx: number, cy: number, r = 1.2): ReactNode => <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" />;

const shapes = {
  play: solid('M4.5 2.6v10.8a.6.6 0 0 0 .9.5l8.6-5.4a.6.6 0 0 0 0-1L5.4 2.1a.6.6 0 0 0-.9.5Z'),
  stop: solid('M4 3h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z'),
  toStart: <>{line('M3 3v10')}{solid('M13 3.4v9.2a.5.5 0 0 1-.8.4L5.6 8.4a.5.5 0 0 1 0-.8L12.200 3a.5.5 0 0 1 .8.4Z')}</>,
  record: <circle cx="8" cy="8" r="4.8" fill="currentColor" stroke="none" />,
  loop: line('M11 2l2.500 2.500L11 7M13.200 4.500H5A2.700 2.700 0 0 0 2.300 7.200v.6M5 14l-2.500-2.500L5 9M2.800 11.500H11a2.700 2.700 0 0 0 2.700-2.700v-.6'),
  metronome: line('M6 2h4l2.700 12H3.300L6 2ZM4.300 10h7.400M8 10l4.600-6.500'),
  undo: line('M5.500 3 2.500 6l3 3M2.800 6H10a3.500 3.500 0 0 1 0 7H6.500'),
  redo: line('M10.500 3l3 3-3 3M13.200 6H6a3.500 3.500 0 0 0 0 7h3.500'),
  chevron: line('M4 6l4 4 4-4'),
  chevronRight: line('M6 4l4 4-4 4'),
  plus: line('M8 3v10M3 8h10'),
  minus: line('M3 8h10'),
  close: line('M4 4l8 8M12 4l-8 8'),
  menu: line('M2.500 4.500h11M2.500 8h11M2.500 11.500h11'),
  more: <>{dot(3.500, 8)}{dot(8, 8)}{dot(12.500, 8)}</>,
  check: line('M3 8.500l3.300 3.300L13 5'),
  lock: <>{line('M5.500 7V5a2.500 2.500 0 0 1 5 0v2')}{solid('M4.200 7h7.600a.7.7 0 0 1 .7.7v5.100a.7.7 0 0 1-.7.7H4.200a.7.7 0 0 1-.7-.7V7.700a.7.7 0 0 1 .7-.7Z')}</>,
  mic: line('M8 2a2 2 0 0 1 2 2v3.500a2 2 0 0 1-4 0V4a2 2 0 0 1 2-2ZM3.800 7.500a4.200 4.200 0 0 0 8.400 0M8 11.700V14M5.800 14h4.400'),
  keys: line('M2.500 3.500h11v9h-11v-9ZM6.200 8.500v4M9.800 8.500v4M5.200 3.500v5h2v-5M8.800 3.500v5h2v-5'),
  note: line('M6 12V3.500l7.500-1.500v8.500M6 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM13.500 10.500a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z'),
  keyboard: line('M1.500 4h13v8h-13V4ZM4 6.500h.5M7.750 6.500h.5M11.500 6.500h.5M5 9.500h6'),
  drums: line('M2.500 6c0-1.400 2.500-2.300 5.500-2.300s5.500.9 5.500 2.300S11 8.300 8 8.300 2.500 7.400 2.500 6ZM2.500 6v5c0 1.400 2.500 2.300 5.500 2.300s5.500-.9 5.500-2.300V6M9.500 5.500 14 1.800'),
  wave: line('M2 8h1.500M5 5v6M7.300 2.500v11M9.600 5.500v5M11.900 4v8M14 7v2'),
  folder: line('M2 4.500a1 1 0 0 1 1-1h3.200l1.500 1.700H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4.500Z'),
  file: line('M4 2h5l3 3v9H4V2ZM9 2v3h3'),
  picture: line('M2.500 3h11v10h-11V3ZM2.500 11l3.300-3.500 2.700 2.800 1.500-1.500 3.500 3.300M10.500 5.800v.1'),
  bring: line('M8 2v7.500M5 6.700 8 9.700l3-3M2.500 10v2.500a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V10'),
  send: line('M8 9.700V2.200M5 5l3-3 3 3M2.500 10v2.500a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V10'),
  copy: line('M5.500 5.500h8v8h-8v-8ZM10.500 5.500v-3h-8v8h3'),
  cut: line('M5.600 10.200 12.500 2.500M10.400 10.200 3.500 2.500M4.200 13.800a1.900 1.900 0 1 0 0-3.800 1.900 1.900 0 0 0 0 3.800ZM11.800 13.800a1.900 1.900 0 1 0 0-3.800 1.900 1.900 0 0 0 0 3.800Z'),
  split: line('M8 1.500v13M5.500 5h-3v6h3M10.500 5h3v6h-3'),
  trash: line('M2.500 4.500h11M6 4.500V2.800h4v1.700M4 4.500l.6 9h6.800l.6-9M6.700 7v4M9.300 7v4'),
  pencil: line('M3 13l.7-3 7.200-7.200 2.300 2.300L6 12.300 3 13Z'),
  pointer: line('M4 2.500l8.500 5-3.900 1-1.900 3.700L4 2.500Z'),
  stretch: line('M2 3v10M14 3v10M4.500 8h7M6.500 6l-2 2 2 2M9.500 6l2 2-2 2'),
  automation: <>{line('M2 11.500 6 5l4 5 4-6')}{dot(6, 5, 1.700)}{dot(10, 10, 1.700)}</>,
  magnet: line('M3.500 2.500v5.200a4.500 4.500 0 0 0 9 0V2.500H9.800v5.200a1.800 1.800 0 0 1-3.600 0V2.500H3.500ZM3.500 5h2.700M9.800 5h2.700'),
  follow: line('M8 2v12M3 5l2.500 3L3 11M10.500 5 13 8l-2.500 3'),
  marker: line('M4 14V2.500h8L9.800 5.500 12 8.500H4'),
  headphones: line('M2.500 11V8a5.500 5.500 0 0 1 11 0v3M2.500 9.500h2.200v4H3.500a1 1 0 0 1-1-1v-3ZM13.500 9.500h-2.200v4h1.200a1 1 0 0 0 1-1v-3Z'),
  mute: line('M2.500 6v4H5l3.500 3V3L5 6H2.500ZM11 6l3 4M14 6l-3 4'),
  speaker: line('M2.500 6v4H5l3.500 3V3L5 6H2.500ZM11 5.700a3.200 3.200 0 0 1 0 4.600M12.800 3.800a6 6 0 0 1 0 8.400'),
  zoomIn: line('M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10ZM10.700 10.700 14 14M7 5v4M5 7h4'),
  zoomOut: line('M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10ZM10.700 10.700 14 14M5 7h4'),
  sort: line('M2 4h12M2 8h8M2 12h4'),
  search: line('M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10ZM10.700 10.700 14 14'),
  history: line('M2.500 8a5.500 5.500 0 1 0 1.800-4M2.300 2.500l1.600 1.800 2-1.200M8 5v3.300l2.200 1.300'),
  warning: <>{line('M8 2.500 14 13H2L8 2.500ZM8 6.500v3')}{dot(8, 11.300, .8)}</>,
  info: <>{line('M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM8 7.300V11')}{dot(8, 5.200, .9)}</>,
  mixer: line('M4 2v12M8 2v12M12 2v12M2.500 9.500h3M6.500 5h3M10.500 11h3'),
  effects: line('M2 5h3.500M8.500 5H14M7 3.500A1.500 1.500 0 1 0 7 6.500 1.500 1.500 0 0 0 7 3.500ZM2 11h6M11 11h3M9.500 9.500a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3Z'),
  reverse: line('M13.500 4 8.500 8l5 4V4ZM7.500 4l-5 4 5 4V4Z'),
  power: line('M8 2v5.500M4.700 4.200a5 5 0 1 0 6.600 0'),
  grip: <>{dot(6, 4, 1)}{dot(10, 4, 1)}{dot(6, 8, 1)}{dot(10, 8, 1)}{dot(6, 12, 1)}{dot(10, 12, 1)}</>,
  group: line('M2.500 3.500h11M5 7h8.500M5 10h8.500M5 13h8.500M2.500 3.500V13'),
  snowflake: line('M8 1.500v13M2.400 4.700l11.200 6.600M13.600 4.700 2.400 11.300M6.200 2.600 8 4.400l1.800-1.800M6.200 13.400 8 11.600l1.800 1.800'),
  heart: line('M8 13.300 3.200 8.400a3 3 0 0 1 4.300-4.200L8 4.700l.5-.5a3 3 0 0 1 4.300 4.200L8 13.300Z'),
  pause: solid('M4 3h2.800v10H4V3Zm5.200 0H12v10H9.200V3Z'),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof shapes;

export function Icon({ name, size = 16, ...rest }: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}
    >
      {shapes[name]}
    </svg>
  );
}

const PETAL = 'M-2.6-2.5C-7.9-10.6-15.8-20.2-18-29C-18.5-39.6-10.1-44 0-44S18.5-39.6 18-29C15.8-20.2 7.9-10.6 2.6-2.5C1.7-1.1-1.7-1.1-2.6-2.5Z';

/** The mark: a flower of five guitar picks, one of them cream. While `busy`, the cream goes from petal to petal. */
export function Mark({ size = 20, busy = false }: { size?: number; busy?: boolean }) {
  return (
    <svg className={busy ? 'mark busy' : 'mark'} width={size} height={size} viewBox="11 11 106 106" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <path key={i} d={PETAL} transform={`translate(64.78 63.62) rotate(${72 * i - 24}) translate(0 -6.5)`} style={busy ? { animationDelay: `${0.3 * i}s` } : undefined} />
      ))}
    </svg>
  );
}
