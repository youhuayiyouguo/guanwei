/**
 * 观微（Guanwei）内联 SVG 图标白名单（仅 currentColor，无外链、无内联样式）。
 */

const PATHS = {
  eye: '<path d="M2.6 12c2.4-3.9 5.6-5.9 9.4-5.9s7 2 9.4 5.9c-2.4 3.9-5.6 5.9-9.4 5.9S5 15.9 2.6 12Z"/><circle cx="12" cy="12" r="2.9"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>',
  check: '<path d="m5 12.5 4.2 4.2L19 7"/>',
  alert: '<path d="M12 3.5 21.5 20h-19L12 3.5Z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="16.8" r="0.9" fill="currentColor" stroke="none"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.8" r="0.9" fill="currentColor" stroke="none"/>',
  sparkle: '<path d="M12 3.2 13.9 9l5.8 1.9-5.8 1.9L12 18.6l-1.9-5.8L4.3 10.9 10.1 9 12 3.2Z"/><path d="M19 16.5v3M17.5 18h3"/>',
  'bell-off': '<path d="M3 3l18 18"/><path d="M8.2 5.3A6.5 6.5 0 0 1 18.5 10v3l1.7 2.5H8"/><path d="M6 10v3l-1.7 2.5H8"/><path d="M10 19a2 2 0 0 0 4 0"/>',
  'arrow-right': '<path d="M4.5 12h15M13.5 6l6 6-6 6"/>',
  'rotate-ccw': '<path d="M4 4v5.5h5.5"/><path d="M5.2 14a7.5 7.5 0 1 0 1.6-7.6L4 9.5"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7"/>',
  shield: '<path d="M12 21.5s7.5-3.6 7.5-9.5V5.4L12 2.5 4.5 5.4V12c0 5.9 7.5 9.5 7.5 9.5Z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
  play: '<path d="M8 5.5v13l10.5-6.5L8 5.5Z"/>',
  pause: '<path d="M9 5.5v13M15 5.5v13"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  'chevron-right': '<path d="m9 5 7 7-7 7"/>',
  'chevron-down': '<path d="m5 9 7 7 7-7"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.8v2.2M12 19v2.2M2.8 12H5M19 12h2.2M5.5 5.5 7 7M17 17l1.5 1.5M18.5 5.5 17 7M7 17l-1.5 1.5"/>',
  terminal: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="m7.5 9.5 3 2.5-3 2.5M12.5 15h4"/>',
  layers: '<path d="M12 3.5 21 8l-9 4.5L3 8l9-4.5Z"/><path d="m3 12.5 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>',
  brain: '<path d="M9.5 4.5a3 3 0 0 0-3 3 2.7 2.7 0 0 0-2 4.4A3 3 0 0 0 6 17a3 3 0 0 0 5.5 1.6V5.6a2.4 2.4 0 0 0-2-1.1Z"/><path d="M14.5 4.5a3 3 0 0 1 3 3 2.7 2.7 0 0 1 2 4.4A3 3 0 0 1 18 17a3 3 0 0 1-5.5 1.6V5.6a2.4 2.4 0 0 1 2-1.1Z"/>',
  braces: '<path d="M8.5 4.5C6.8 4.5 6 5.4 6 7v2.6c0 1.2-.8 2-2 2.4 1.2.4 2 1.2 2 2.4V17c0 1.6.8 2.5 2.5 2.5"/><path d="M15.5 4.5c1.7 0 2.5.9 2.5 2.5v2.6c0 1.2.8 2 2 2.4-1.2.4-2 1.2-2 2.4V17c0 1.6-.8 2.5-2.5 2.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5.2l3.2 2"/>',
  gauge: '<path d="M4 17a8.5 8.5 0 1 1 16 0"/><path d="m12 13 3.8-3.8"/><circle cx="12" cy="14" r="1.4"/>',
  database: '<ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.5 6v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6"/><path d="M4.5 12v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/>',
  activity: '<path d="M3 12h4l2.5-7 5 14 2.5-7h4"/>',
  coins: '<ellipse cx="12" cy="6.5" rx="7" ry="2.8"/><path d="M5 6.5v5c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-5"/><path d="M5 11.5v5c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-5"/>',
  flag: '<path d="M5.5 21V4"/><path d="M5.5 4.5h12l-2.2 3.8 2.2 3.9h-12"/>',
  trash: '<path d="M4.5 7h15"/><path d="M9.5 7V4.8h5V7"/><path d="M6.5 7l.9 12.2A1.8 1.8 0 0 0 9.2 21h5.6a1.8 1.8 0 0 0 1.8-1.8L17.5 7"/>',
  'pause-circle': '<circle cx="12" cy="12" r="9"/><path d="M10 9v6M14 9v6"/>',
  'play-circle': '<circle cx="12" cy="12" r="9"/><path d="m10 8.5 6 3.5-6 3.5v-7Z"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4.5V10h-5.5"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'
};

export function icon(name, size = 14, extraClass = '') {
  const path = PATHS[name] || PATHS.info;
  const cls = extraClass ? `ic ${extraClass}` : 'ic';
  return `<svg class="${cls}" viewBox="0 0 24 24" width="${Number(size)}" height="${Number(size)}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

export const ICON_NAMES = Object.freeze(Object.keys(PATHS));
