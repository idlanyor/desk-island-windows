// Inline SVG icons (24×24, stroked with currentColor; colour comes from CSS).
const svg = (body) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const SUN_RAYS = "M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4";
const CLOUD = "M7.5 19h9.5a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 7 10.6 4.2 4.2 0 0 0 7.5 19z";

export const TIME_ICONS = {
  // sunrise: horizon, half sun, arrow up
  pagi: svg(`<path d="M3 18h18M7 18a5 5 0 0 1 10 0M12 3v5M9.5 5.5 12 3l2.5 2.5M4.9 11.9l1.4 1.4M19.1 11.9l-1.4 1.4M5 21h14"/>`),
  // full sun
  siang: svg(`<circle cx="12" cy="12" r="4.2"/><path d="${SUN_RAYS}"/>`),
  // sunset: horizon, half sun, arrow down
  sore: svg(`<path d="M3 18h18M7 18a5 5 0 0 1 10 0M12 3v5M9.5 5.5 12 8l2.5-2.5M4.9 11.9l1.4 1.4M19.1 11.9l-1.4 1.4M5 21h14"/>`),
  // crescent moon + star
  malam: svg(`<path d="M19.5 14.8A8 8 0 1 1 9.2 4.5a6.4 6.4 0 0 0 10.3 10.3z"/><path d="M17.5 3.5v3M16 5h3"/>`),
};

// Mosque dome, used for prayer reminders.
export const PRAYER_ICON = svg(
  `<path d="M12 2.5v1.5M12 4c-1 2-5 3.6-5 7.5h10C17 7.6 13 6 12 4z"/><path d="M5 21v-9.5h14V21M3 21h18M10 21v-3.5a2 2 0 0 1 4 0V21"/>`,
);

export const GEAR_ICON = svg(
  `<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>`,
);

// Media controls (filled shapes read better at small sizes).
const fillSvg = (body) => `<svg viewBox="0 0 24 24" fill="currentColor">${body}</svg>`;
export const MEDIA_ICONS = {
  play: fillSvg(`<path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/>`),
  pause: fillSvg(`<rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/>`),
  next: fillSvg(`<path d="M4.5 6.2v11.6a.9.9 0 0 0 1.4.75L14 13v4.8a.9.9 0 0 0 1.4.75l8-5.8a.9.9 0 0 0 0-1.5l-8-5.8A.9.9 0 0 0 14 6.2V11L5.9 5.45a.9.9 0 0 0-1.4.75z" transform="scale(.92) translate(1 1)"/>`),
  prev: fillSvg(`<path d="M19.5 6.2v11.6a.9.9 0 0 1-1.4.75L10 13v4.8a.9.9 0 0 1-1.4.75l-8-5.8a.9.9 0 0 1 0-1.5l8-5.8A.9.9 0 0 1 10 6.2V11l8.1-5.55a.9.9 0 0 1 1.4.75z" transform="scale(.92) translate(1 1)"/>`),
  music: svg(`<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>`),
};

/** Speaker icon with waves for the given level (0..100), or crossed out when muted. */
export function volumeIcon(level, muted) {
  const speaker = `<path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1z" fill="currentColor" stroke="none"/>`;
  if (muted || level === 0) return svg(`${speaker}<path d="m16 9.5 5 5M21 9.5l-5 5"/>`);
  const waves = [`<path d="M15.5 9.5a3.5 3.5 0 0 1 0 5"/>`];
  if (level > 33) waves.push(`<path d="M18 7.5a6.5 6.5 0 0 1 0 9"/>`);
  if (level > 66) waves.push(`<path d="M20.5 5.5a9.5 9.5 0 0 1 0 13"/>`);
  return svg(speaker + waves.join(""));
}

/** Wi-Fi fan with `bars` (0..5) lit; unlit arcs are dimmed. */
export function wifiIcon(bars = 5) {
  const lit = Math.ceil((Math.max(0, Math.min(5, bars)) / 5) * 3); // 0..3 arcs
  const arc = (d, i) => `<path d="${d}" opacity="${i < lit ? 1 : 0.3}"/>`;
  return svg(
    `<circle cx="12" cy="18.5" r="1.3" fill="currentColor" stroke="none"/>` +
      arc("M8.6 15.2a4.8 4.8 0 0 1 6.8 0", 0) +
      arc("M5.6 12.2a9 9 0 0 1 12.8 0", 1) +
      arc("M2.6 9.2a13.2 13.2 0 0 1 18.8 0", 2),
  );
}
export const ETHERNET_ICON = svg(`<rect x="4" y="13" width="16" height="7" rx="1.5"/><path d="M8 13v-3h8v3M12 10V4M8 17h.01M12 17h.01M16 17h.01"/>`);
export const OFFLINE_ICON = svg(`<path d="M2 2l20 20M8.6 15.2a4.8 4.8 0 0 1 6.8 0M5.6 12.2a9 9 0 0 1 3.2-2M2.6 9.2a13 13 0 0 1 4.5-3M16.5 10.5a9 9 0 0 1 1.9 1.7M13 5.1a13.2 13.2 0 0 1 8.4 4.1"/><circle cx="12" cy="18.5" r="1.3" fill="currentColor" stroke="none"/>`);

/** Battery outline filled to `percent`, with a bolt when charging. */
export function batteryIcon(percent, charging) {
  const w = Math.round((Math.max(0, Math.min(100, percent)) / 100) * 13);
  const bolt = charging ? `<path d="M11.5 8.5 9.5 12h3l-2 3.5" stroke="#000" stroke-width="1.6"/>` : "";
  return svg(
    `<rect x="2.5" y="7" width="17" height="10" rx="2.2"/><path d="M21.5 10.5v3"/>` +
      `<rect x="4.5" y="9" width="${w}" height="6" rx="1" fill="currentColor" stroke="none"/>` + bolt,
  );
}

export const CLIP_ICON = svg(`<rect x="7" y="4" width="10" height="4" rx="1.2"/><path d="M8 6H6.5A1.5 1.5 0 0 0 5 7.5v12A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-12A1.5 1.5 0 0 0 17.5 6H16"/>`);

const WX = {
  sun: svg(`<circle cx="12" cy="12" r="4.2"/><path d="${SUN_RAYS}"/>`),
  moon: svg(`<path d="M19.5 14.8A8 8 0 1 1 9.2 4.5a6.4 6.4 0 0 0 10.3 10.3z"/>`),
  partlyDay: svg(`<path d="M8.5 4v1.2M3.9 5.9l.9.9M2.5 10.5h1.2M5.3 10.2a3.4 3.4 0 0 1 6.2-2"/><path d="M9 20h8.5a3.5 3.5 0 0 0 .5-6.96A4.8 4.8 0 0 0 8.8 12.6 3.7 3.7 0 0 0 9 20z"/>`),
  partlyNight: svg(`<path d="M11 6.6A4 4 0 0 1 6 11.5a4 4 0 0 0 3.6-7.4A4 4 0 0 1 11 6.6z"/><path d="M9 20h8.5a3.5 3.5 0 0 0 .5-6.96A4.8 4.8 0 0 0 8.8 12.6 3.7 3.7 0 0 0 9 20z"/>`),
  cloud: svg(`<path d="${CLOUD}"/>`),
  fog: svg(`<path d="M4 9h16M3 13h18M5 17h14"/>`),
  drizzle: svg(`<path d="M7.5 15h9.5a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 7 6.6 4.2 4.2 0 0 0 7.5 15z"/><path d="M9 18.5v.5M12 19.5v.5M15 18.5v.5"/>`),
  rain: svg(`<path d="M7.5 15h9.5a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 7 6.6 4.2 4.2 0 0 0 7.5 15z"/><path d="m9 17.5-1 3M13 17.5l-1 3M17 17.5l-1 3"/>`),
  storm: svg(`<path d="M7.5 15h9.5a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 7 6.6 4.2 4.2 0 0 0 7.5 15z"/><path d="m12.5 15-2 3.5h3l-2 3.5"/>`),
};

/** WMO weather code → Indonesian label + icon + css class. */
export function weatherInfo(code, isDay) {
  const map = [
    [[0], "Cerah", isDay ? "sun" : "moon"],
    [[1], "Cerah berawan", isDay ? "partlyDay" : "partlyNight"],
    [[2], "Berawan", isDay ? "partlyDay" : "partlyNight"],
    [[3], "Mendung", "cloud"],
    [[45, 48], "Berkabut", "fog"],
    [[51, 53, 55, 56, 57], "Gerimis", "drizzle"],
    [[61, 66, 80], "Hujan ringan", "rain"],
    [[63, 81], "Hujan", "rain"],
    [[65, 67, 82], "Hujan lebat", "rain"],
    [[95, 96, 99], "Badai petir", "storm"],
  ];
  const hit = map.find(([codes]) => codes.includes(code)) ?? [[], "—", "cloud"];
  return { label: hit[1], icon: WX[hit[2]], kind: hit[2] };
}
