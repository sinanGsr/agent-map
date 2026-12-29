// The few icons of the chat, drawn here so no font or image file is needed.
const PATHS = {
  send: 'M8 13V3.5M3.8 7.5 8 3.3l4.2 4.2',
  stop: 'M4.5 4.5h7v7h-7z',
  add: 'M8 3v10M3 8h10',
  chevron: 'M4 6l4 4 4-4',
  check: 'M3.5 8.5l3 3 6-7',
  clip: 'M10.8 5.2 6.3 9.7a1.2 1.2 0 0 0 1.7 1.7l4.6-4.6a2.6 2.6 0 0 0-3.7-3.7L4.2 7.8a4 4 0 0 0 5.7 5.7l3.6-3.6',
  clock: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11M8 5v3.2l2.1 1.3',
  slash: 'M10 3 6 13',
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
