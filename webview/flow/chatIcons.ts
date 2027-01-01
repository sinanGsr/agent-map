// The few icons of the chat, drawn here so no font or image file is needed.
const PATHS = {
  branch: 'M5 5.5v5M5 5.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM5 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM11 6.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM11 6.5c0 2.5-6 1.5-6 4',
  cloud: 'M4.8 12.5a3 3 0 0 1-.3-6 3.8 3.8 0 0 1 7.3.9 2.6 2.6 0 0 1-.3 5.1z',
  send: 'M8 13V3.5M3.8 7.5 8 3.3l4.2 4.2',
  stop: 'M4.5 4.5h7v7h-7z',
  add: 'M8 3v10M3 8h10',
  chevron: 'M4 6l4 4 4-4',
  check: 'M3.5 8.5l3 3 6-7',
  clock: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11M8 5v3.2l2.1 1.3',
  slash: 'M3 3h10v10H3zM9.4 5.5l-2.8 5',
  fold: 'M2.5 3h11v10h-11zM10 3v10',
  chat: 'M2.5 3.5h11v7.5H7.5L4.5 13.5V11h-2z',
  remove: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  file: 'M4.5 2.5h4.6l2.9 2.9v8.1H4.5zM9 2.7v2.8h2.8',
};

export function icon(name: keyof typeof PATHS): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', `c-icon ${name}`);
  svg.setAttribute('aria-hidden', 'true'); // the button carries the name
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}
