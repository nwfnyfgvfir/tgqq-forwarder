import { platformGlyph } from '../components.js?v=20261214-tide';

const feedGlyph = `
  <circle cx="5.2" cy="18.8" r="2.2" fill="currentColor"/>
  <path d="M3.5 10.5a10 10 0 0 1 10 10m-10-17a17 17 0 0 1 17 17" fill="none" stroke="currentColor" stroke-width="3.1"/>`;

// Illustration only. Actual connectivity is reported by the buttons below the chart.
const channels = [
  { name: 'telegram', color: '#229eed', x: 61, y: 77, tilt: -9, line: 'M61 77h25q12 0 22 6l72 42' },
  { name: 'rss', color: '#ff922e', x: 75, y: 201, tilt: -7, line: 'M75 201v-5q0-9 12-16l94-49' },
  { name: 'qq', color: '#7a81f2', x: 309, y: 77, tilt: 8, line: 'M192 126l73-42q12-7 24-7h20' },
  { name: 'weixin', color: '#17bc75', x: 303, y: 201, tilt: 8, line: 'M195 131l95 49q13 7 13 16v5' },
];

function cable({ name, color, line }) {
  return `<g fill="none" stroke-linecap="round">
    <defs><path id="wire-${name}" d="${line}" pathLength="100"/></defs>
    <use href="#wire-${name}" stroke="${color}" stroke-width="12" opacity=".16"/>
    <use href="#wire-${name}" stroke="${color}" stroke-width="4" opacity=".8"/>
    <use href="#wire-${name}" stroke="var(--wire)" stroke-width="1.3"/>
    <use class="message-pulse" href="#wire-${name}" stroke="white" stroke-width="4.5" stroke-dasharray="3 97" stroke-dashoffset="-46"/>
  </g>`;
}

function channel({ name, color, x, y, tilt }) {
  return `<g transform="translate(${x} ${y})" style="--platform-color:${color}">
    <ellipse rx="40" ry="13" fill="url(#platform-glow)"/>
    <ellipse rx="26" ry="8" stroke="${color}" fill="none" opacity=".7"/>
    <ellipse rx="16" ry="4" fill="${color}" opacity=".75"/>
    <g transform="translate(0 -32) rotate(${tilt})">
      <rect x="-26" y="-21" width="52" height="52" rx="15" fill="${color}"/>
      <rect x="-26" y="-21" width="52" height="52" rx="15" fill="#09173c" opacity=".37"/>
      <rect x="-26" y="-26" width="52" height="52" rx="15" fill="${color}"/>
      <rect x="-26" y="-26" width="52" height="52" rx="15" fill="url(#app-shine)" stroke="#fff" stroke-opacity=".48" stroke-width="1.3"/>
      <g transform="translate(-18 -18) scale(1.5)" color="white">${name === 'rss' ? feedGlyph : platformGlyph[name]}</g>
    </g>
  </g>`;
}

export const messageRelay = `
<svg class="message-relay" viewBox="0 0 372 232" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="app-shine" x2=".35" y2="1">
      <stop stop-color="#fff" stop-opacity=".55"/>
      <stop offset=".55" stop-color="#fff" stop-opacity="0"/>
      <stop offset="1" stop-color="#001453" stop-opacity=".12"/>
    </linearGradient>
    <radialGradient id="platform-glow">
      <stop stop-color="#fff" stop-opacity=".72"/>
      <stop offset="1" stop-color="var(--relay)" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="relay-edge">
      <stop stop-color="var(--relay-edge)"/>
      <stop offset=".48" stop-color="var(--relay-side)"/>
      <stop offset=".52" stop-color="var(--relay-edge)"/>
      <stop offset="1" stop-color="var(--relay-side)"/>
    </linearGradient>
    <linearGradient id="relay-cover" x2=".25" y2="1">
      <stop stop-color="var(--relay-side)"/>
      <stop offset="1" stop-color="var(--relay)"/>
    </linearGradient>
    <linearGradient id="envelope-flap" x2="0" y2="1">
      <stop stop-color="white"/>
      <stop offset="1" stop-color="#d8efff"/>
    </linearGradient>
    <path id="relay-deck" d="M-60 -5 -11 -30Q0 -35 11 -30L60 -5Q70 0 60 5L11 30Q0 35 -11 30L-60 5Q-70 0 -60 -5Z"/>
    <g id="relay-layer">
      <path d="M-65 0v9q0 3 5 6l49 25q11 5 22 0l49-25q5-3 5-6V0Z" fill="url(#relay-edge)"/>
      <use href="#relay-deck" fill="url(#relay-cover)" stroke="var(--relay-glint)" stroke-width="1.4"/>
      <path d="M-55 13l14 7m5 2.5 3 1.5" stroke="var(--relay-glint)" stroke-width="2.1" stroke-linecap="round"/>
    </g>
    <path id="relay-star" d="M0-6Q.8-.8 6 0 .8.8 0 6-.8.8-6 0-.8-.8 0-6Z"/>
  </defs>
  <g stroke="var(--relay)" fill="none">
    <path opacity=".32" stroke-dasharray="4 6" d="M9 126 169 40q17-9 34 0l158 86-158 86q-17 9-34 0Z"/>
    <path opacity=".24" d="M3 95h29q10 0 21 6l49 27q8 4 0 9l-33 17M370 104h-36q-12 0-24 7l-35 19q-8 4 0 9l59 32h38M121 221l43-23q11-6 22 0l75 41"/>
    <circle cx="104" cy="132" r="3" fill="var(--relay)" opacity=".7"/>
    <circle cx="334" cy="104" r="3" fill="var(--relay)" opacity=".7"/>
  </g>
  ${channels.map(cable).join('')}
  <g transform="translate(186 121)">
    <ellipse cy="30" rx="76" ry="38" fill="#04132d" opacity=".18"/>
    <use href="#relay-layer" y="22"/>
    <use href="#relay-layer" y="11"/>
    <use href="#relay-layer"/>
    <use href="#relay-deck" transform="scale(.83)" fill="none" stroke="var(--relay-glint)" stroke-opacity=".6"/>
    <ellipse cy="-6" rx="52" ry="23" fill="url(#platform-glow)"/>
    <g transform="translate(-2 -38) rotate(-8)">
      <rect x="-42" y="-26" width="84" height="58" rx="10" fill="var(--relay-edge)"/>
      <rect x="-42" y="-29" width="84" height="58" rx="10" fill="#a2cbee" stroke="white" stroke-width="1.5"/>
      <path d="M-40 25-8-4H8L40 25Q38 29 32 29H-32Q-38 29-40 25Z" fill="#e2f5ff"/>
      <path d="M-42-19-6 9Q0 14 6 9L42-19V-12L6 15Q0 19-6 15L-42-12Z" fill="#6b9fcc" opacity=".5"/>
      <path d="M-42-19Q-42-29-32-29H32Q42-29 42-19L6 8Q0 13-6 8Z" fill="url(#envelope-flap)" stroke="white" stroke-width="1.5"/>
    </g>
    <g transform="translate(32 -17)">
      <circle r="19" fill="var(--relay-side)" stroke="var(--relay-glint)" stroke-width="2"/>
      <path d="M-11 8q2-13 12-13v-6l11 10L1 9V3Q-6 2-11 8Z" fill="white"/>
    </g>
  </g>
  ${channels.map(channel).join('')}
  <g fill="var(--relay)">
    <use href="#relay-star" x="122" y="41"/>
    <use href="#relay-star" x="246" y="26"/>
    <use href="#relay-star" x="254" y="200"/>
    <use href="#relay-star" x="35" y="126"/>
    <circle cx="141" cy="23" r="2"/><circle cx="263" cy="58" r="2.5"/>
    <circle cx="124" cy="188" r="2"/><circle cx="347" cy="134" r="2.5"/>
  </g>
</svg>`;
