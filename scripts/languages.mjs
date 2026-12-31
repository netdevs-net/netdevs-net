#!/usr/bin/env node
//
// Build the "Languages" card from every account I actually build in.
//
// Why this exists, rather than github-readme-stats' top-langs:
//
//   top-langs queries `user.repositories(ownerAffiliations: OWNER)`. That means repos
//   owned by the user account, so none of webdevs-net's or aibacus's work is visible to
//   it — including all 5.3 MB of Rust in loquio. The card was not under-reporting; it
//   was correctly reporting a set that happens to contain none of the work I am known
//   for. This script reads all four accounts instead.
//
//   It also drops two kinds of repo whose bytes are not code anyone here wrote:
//
//     client WordPress sites   A site checkout carries WordPress core, plus third-party
//                              plugins and themes. MariasPlace-4.5 alone is 60 MB of
//                              PHP, essentially none of it mine. Detected by structure
//                              (see looksLikeWordPressSite), not by a hand-kept list,
//                              so a new client site is excluded the day it is pushed.
//
//     vendor and third-party   bWAPP (a deliberately vulnerable training app), the UEFI
//                              tree, and pipelite (a private copy of an MIT project).
//                              These have no structural tell, so they are named in
//                              languages.config.json with a reason attached.
//
//   Generated markup (HTML, CSS and friends) is hidden rather than excluded: it is real
//   output, but it is emitted by a build, and counting it says nothing about what I write.
//
// Bytes, not commits. Linguist measures files on the default branch as they stand now,
// which is the same basis GitHub uses everywhere else, so the number is comparable to
// every other language bar on the site. It does mean a language in one large repo can
// outweigh one spread thinly, and that a repo's bytes count in full regardless of who
// on the team wrote them. That is a property of the measure, not a defect in it.
//
// Needs GH_TOKEN with `repo` and `read:org`, so private repos are counted.

import { writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';

const CONFIG = JSON.parse(readFileSync(new URL('./languages.config.json', import.meta.url), 'utf8'));
const TOKEN = process.env.GH_TOKEN;
if (!TOKEN) {
  console.error('GH_TOKEN is not set. Needs `repo` and `read:org` to see private and org repos.');
  process.exit(1);
}

async function graphql(query) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      authorization: `bearer ${TOKEN}`,
      'content-type': 'application/json',
      'user-agent': 'languages-card',
    },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error(`GitHub returned ${res.status} ${res.statusText}`);
  const body = await res.json();
  if (body.errors) throw new Error(body.errors.map((e) => e.message).join('; '));
  return body.data;
}

/* A site checkout, as opposed to a plugin or theme I wrote. Three shapes show up in
   practice: a full WordPress root, a bare wp-content, and a bare plugins+themes pair.
   Matching on structure means a new client site needs no edit here. */
function looksLikeWordPressSite(entries) {
  const names = new Set(entries.map((e) => e.name.toLowerCase()));
  const rootMarkers = ['wp-content', 'wp-blog-header.php', 'wp-activate.php', 'wp-load.php', 'wp-settings.php'];
  if (rootMarkers.some((m) => names.has(m))) return true;
  return names.has('plugins') && names.has('themes');
}

async function reposFor({ login, kind }) {
  const out = [];
  let cursor = null;
  for (;;) {
    const after = cursor ? `, after: "${cursor}"` : '';
    const data = await graphql(`
      query {
        ${kind}(login: "${login}") {
          repositories(first: 50, isFork: false, ownerAffiliations: OWNER${after}) {
            pageInfo { hasNextPage endCursor }
            nodes {
              nameWithOwner
              defaultBranchRef {
                target { ... on Commit { tree { entries { name } } } }
              }
              languages(first: 30, orderBy: { field: SIZE, direction: DESC }) {
                edges { size node { name } }
              }
            }
          }
        }
      }
    `);
    const page = data[kind].repositories;
    out.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) break;
    cursor = page.pageInfo.endCursor;
  }
  return out;
}

const excluded = new Set(CONFIG.excludeRepos);
const hidden = new Set(CONFIG.hideLanguages);
const totals = new Map();
const skipped = { wordpress: [], listed: [] };
let counted = 0;

for (const owner of CONFIG.owners) {
  for (const repo of await reposFor(owner)) {
    if (excluded.has(repo.nameWithOwner)) {
      skipped.listed.push(repo.nameWithOwner);
      continue;
    }
    const entries = repo.defaultBranchRef?.target?.tree?.entries ?? [];
    if (CONFIG.excludeWordPressSites && looksLikeWordPressSite(entries)) {
      skipped.wordpress.push(repo.nameWithOwner);
      continue;
    }
    counted += 1;
    for (const { size, node } of repo.languages.edges) {
      if (hidden.has(node.name)) continue;
      totals.set(node.name, (totals.get(node.name) ?? 0) + size);
    }
  }
}

const sum = [...totals.values()].reduce((a, b) => a + b, 0);
if (sum === 0) {
  console.error('No languages counted — refusing to write an empty card.');
  process.exit(1);
}

const langs = [...totals.entries()]
  .map(([name, bytes]) => ({ name, pct: (bytes / sum) * 100 }))
  .filter((l) => l.pct >= CONFIG.minPercent)
  .sort((a, b) => b.pct - a.pct)
  .slice(0, CONFIG.maxLanguages);

console.log(`counted ${counted} repos; skipped ${skipped.wordpress.length} WordPress sites, ${skipped.listed.length} listed`);
for (const l of langs) console.log(`  ${l.name.padEnd(12)} ${l.pct.toFixed(1)}%`);

/* Colours from github-linguist, so the bar matches the language dots GitHub itself
   draws. Anything unlisted falls back to the card's accent. */
const COLORS = {
  Python: '#3572A5', TypeScript: '#3178c6', JavaScript: '#f1e05a', Go: '#00ADD8',
  Rust: '#dea584', Shell: '#89e051', Swift: '#F05138', Svelte: '#ff3e00',
  PHP: '#4F5D95', Ruby: '#701516', C: '#555555', 'C++': '#f34b7d', Java: '#b07219',
  Kotlin: '#A97BFF', PLpgSQL: '#336790', Solidity: '#AA6746', Nix: '#7e7eff',
  HCL: '#844FBA', Dockerfile: '#384d54', PowerShell: '#012456', Lua: '#000080',
};
const ACCENT = '#BB9A38';
const colorFor = (n) => COLORS[n] ?? ACCENT;

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* Presentation attributes, not a <style> block. GitHub sanitizes SVGs it serves from a
   repository and strips <style>, which would leave every label unstyled — black text on
   a near-black card, i.e. invisible. Attributes survive the sanitizer. */
const FAMILY = `font-family="Segoe UI, Ubuntu, Sans-Serif"`;
const TITLE_FONT  = `${FAMILY} font-size="18" font-weight="600" fill="${ACCENT}"`;
const LEGEND_FONT = `${FAMILY} font-size="12" font-weight="400" fill="#c9d1d9"`;
const NOTE_FONT   = `${FAMILY} font-size="9"  font-weight="400" fill="#6e7681"`;

const W = 300;
const PAD = 25;
const BAR_W = W - PAD * 2;
const BAR_Y = 55;
const ROW_H = 20;
const COLS = 2;
const rows = Math.ceil(langs.length / COLS);
const H = BAR_Y + 22 + rows * ROW_H + 10;

/* Square segments drawn inside one rounded clip, so only the bar's outer ends are
   rounded. Rounding each segment instead notches the joins and turns a thin trailing
   segment into a circle. The last segment is stretched to the bar's end to absorb
   sub-pixel drift from the percentages, which otherwise leaves a sliver of background. */
let x = PAD;
const segments = langs.map((l, i) => {
  const last = i === langs.length - 1;
  const w = last ? PAD + BAR_W - x : (l.pct / 100) * BAR_W;
  const seg = `<rect x="${x.toFixed(2)}" y="${BAR_Y}" width="${Math.max(w, 0).toFixed(2)}" height="9" fill="${colorFor(l.name)}"/>`;
  x += w;
  return seg;
}).join('\n      ');

const legend = langs.map((l, i) => {
  const col = i % COLS;
  const row = Math.floor(i / COLS);
  const lx = PAD + col * (BAR_W / COLS);
  const ly = BAR_Y + 32 + row * ROW_H;
  return `<g transform="translate(${lx.toFixed(2)}, ${ly})">
      <circle cx="5" cy="-4" r="5" fill="${colorFor(l.name)}"/>
      <text x="16" y="0" ${LEGEND_FONT}>${esc(l.name)} ${l.pct.toFixed(1)}%</text>
    </g>`;
}).join('\n    ');

const svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
  <title id="title">Languages I build in</title>
  <desc id="desc">${esc(langs.map((l) => `${l.name} ${l.pct.toFixed(1)}%`).join(', '))}</desc>
  <rect x="0.5" y="0.5" rx="10" width="${W - 1}" height="${H - 1}" fill="#0d1117" stroke="${ACCENT}"/>
  <text x="${PAD}" y="33" ${TITLE_FONT}>Languages I build in</text>
  <text x="${PAD}" y="46" ${NOTE_FONT}>all four accounts, client sites excluded</text>
  <defs>
    <clipPath id="bar">
      <rect x="${PAD}" y="${BAR_Y}" width="${BAR_W}" height="9" rx="4.5"/>
    </clipPath>
  </defs>
  <g clip-path="url(#bar)">
      ${segments}
  </g>
  <g>
    ${legend}
  </g>
</svg>
`;

writeFileSync(new URL('../assets/languages.svg', import.meta.url), svg);
console.log('wrote assets/languages.svg');
