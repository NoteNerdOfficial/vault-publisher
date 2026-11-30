/**
 * Test decks for edit mode's Insert panel: a "tiny" one and a "large" one,
 * both shaped like the generated decks Insert has to cope with.
 *
 *   <main class="deck">
 *     <div class="slide" data-shelf style="display:none">   component shelf, first
 *       <article class="shelf-item">one real component</article> ...
 *     </div>
 *     <section class="slide is-current" data-layout="..." style="display:grid">
 *       <header>..</header> <div class="slide-body">..</div> <footer>..</footer> <aside>..</aside>
 *     </section>
 *     <section class="slide" data-layout="..." style="display:none"> ... </section>
 *     <div class="template-library" data-slide-library style="display:none">
 *       <section class="slide" data-layout="..." data-tpl-group="..." data-density="..."> ...
 *     </div>
 *   </main>
 *
 * The shelf is a div among sections, so it is never counted as a page of
 * the deck. Every slide is header / div / footer / aside, never plain
 * headings and lists.
 *
 * The large variant adds ~40 filler slides of ~150 nested elements and ~80
 * library layouts, so the page has more than 13,000 elements; the shelf
 * stays first. Its last slide holds a component found nowhere else
 * (`div.risk-card`), which a scan that stops early never reaches.
 *
 * Usage: node scripts/make-deck-fixture.mjs [dir]
 *
 * Writes <dir>/kpi-deck-tiny/index.html and <dir>/kpi-deck-large/index.html,
 * overwriting those two files and nothing else. With no dir, writes into
 * the "fixtures" folder of the vault `npm run deploy` uses (an argument,
 * VAULT_PUBLISHER_VAULT, or the gitignored .vault-path).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Deterministic PRNG, so two runs write the same decks. */
function rng(seed) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

const CSS = `
  body { margin: 0; background: #0f1115; color: #eef0f3; font: 16px/1.4 system-ui, -apple-system, sans-serif; }
  .deck { position: relative; width: 100vw; height: 100vh; overflow: hidden; }
  .slide { box-sizing: border-box; width: 100%; height: 100%; padding: 6vh 6vw; display: none;
    grid-template-columns: 1fr 240px; grid-template-rows: auto 1fr auto; gap: 24px;
    grid-template-areas: "head head" "body side" "foot foot"; background: #161a22; }
  .slide.is-current { display: grid; }
  .slide > header { grid-area: head; }
  .slide > .slide-body { grid-area: body; display: flex; flex-wrap: wrap; gap: 16px; align-content: flex-start; }
  .slide > footer { grid-area: foot; color: #8b93a1; font-size: 13px; }
  .slide > aside { grid-area: side; display: flex; flex-direction: column; gap: 8px; color: #b8bfcc; font-size: 14px; }
  .slide h1 { margin: 0; font: 600 40px/1.1 Georgia, serif; }
  .slide h2 { margin: 0; font: 600 28px/1.15 Georgia, serif; color: #ffd27a; }
  .slide p { margin: 0; }
  .stat-tile { display: flex; flex-direction: column; gap: 4px; width: 160px; padding: 16px; border-radius: 12px; background: #222838; }
  .stat-tile b { font-size: 34px; color: #7ee0a1; }
  .stat-tile span { font-size: 13px; color: #b8bfcc; }
  .info-card { width: 260px; padding: 16px 18px; border-radius: 12px; background: #1d2230; border: 1px solid #2c3346; }
  .info-card h3 { margin: 0 0 6px; font-size: 18px; }
  .info-card p { margin: 0; color: #b8bfcc; }
  .status-badge { display: inline-block; padding: 3px 10px; border-radius: 999px; background: #1f4d36; color: #7ee0a1; font-size: 12px; font-weight: 600; }
  .risk-card { width: 280px; padding: 16px; border-radius: 12px; background: #3a1d22; border: 1px solid #6b2f37; }
  .risk-card h3 { margin: 0 0 4px; color: #ff9aa6; font-size: 17px; }
  .metric-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; width: 100%; }
  .metric-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px; background: #1b2030; border-radius: 6px; font-size: 13px; }
  .metric-name { flex: 1; }
  .metric-delta { color: #7ee0a1; }
  .spark { display: flex; align-items: flex-end; gap: 2px; height: 16px; }
  .spark i { display: block; width: 3px; background: #5b8def; }
  .nav { position: fixed; right: 16px; bottom: 12px; color: #8b93a1; font-size: 12px; }
`;

/** The deck's own runtime: hides the shelf, turns pages with the arrow keys. */
const RUNTIME = `
(function () {
  var shelf = document.querySelector("[data-shelf]");
  if (shelf) shelf.style.display = "none";
  function slides() {
    return Array.prototype.slice.call(document.querySelectorAll(".deck > section.slide"));
  }
  function show(i) {
    var all = slides();
    i = Math.max(0, Math.min(all.length - 1, i));
    all.forEach(function (s, j) {
      s.classList.toggle("is-current", j === i);
      s.style.display = j === i ? "grid" : "none";
    });
    var n = document.querySelector(".nav");
    if (n) n.textContent = i + 1 + " / " + all.length;
  }
  function at() {
    var all = slides();
    for (var i = 0; i < all.length; i++) if (all[i].classList.contains("is-current")) return i;
    return 0;
  }
  document.addEventListener("keydown", function (e) {
    if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
    if (e.key === "ArrowRight" || e.key === "PageDown") show(at() + 1);
    if (e.key === "ArrowLeft" || e.key === "PageUp") show(at() - 1);
  });
  show(at());
})();
`;

const SHELF = [
  '  <div class="slide" data-shelf style="display:none">',
  '    <article class="shelf-item"><div class="stat-tile"><b>81%</b><span>Goal set</span></div></article>',
  '    <article class="shelf-item"><div class="info-card"><h3>Title</h3><p>Body</p></div></article>',
  '    <article class="shelf-item"><span class="status-badge">On track</span></article>',
  "  </div>",
];

/** One header / div / footer / aside slide. */
function slide({ layout, current = false, title, body, footer, aside, attrs = "", hidden = true }) {
  const style = current ? ' style="display:grid"' : hidden ? ' style="display:none"' : "";
  return [
    `  <section class="slide${current ? " is-current" : ""}" data-layout="${layout}"${attrs}${style}>`,
    `    <header><h1>${title}</h1></header>`,
    `    <div class="slide-body">${body}</div>`,
    `    <footer>${footer}</footer>`,
    ...(aside ? [`    <aside>${aside}</aside>`] : []),
    "  </section>",
  ].join("\n");
}

const GROUPS = ["Story", "Strategy", "Results", "Operations", "Strategy and leadership"];
const DENSITIES = ["standard", "dense", "packed"];
const BASE_LAYOUTS = [
  "KPI dashboard", "Decision memo", "Agenda", "Title", "Section break", "Big number", "Two column",
  "Timeline", "Quote", "Team", "Roadmap", "Risks", "Comparison", "Funnel", "Scorecard", "Next steps",
  "Org chart", "Customer story", "Market map", "Pricing", "Q&A", "Appendix", "Closing",
];

function libraryBody(random, elements) {
  // A few tiles and cards, then a metric grid filling up to about `elements`.
  const parts = [];
  let count = 0;
  const tiles = 1 + Math.floor(random() * 3);
  for (let i = 0; i < tiles; i++) {
    parts.push(`<div class="stat-tile"><b>${Math.floor(random() * 90) + 10}%</b><span>Metric ${i + 1}</span></div>`);
    count += 3;
  }
  parts.push('<div class="info-card"><h3>Point</h3><p>Say what changed.</p></div>');
  count += 3;
  if (elements > count + 2) {
    const rows = [];
    count += 1;
    while (count + 10 <= elements) {
      rows.push(`<div class="metric-row"><span class="metric-name">Line</span><span class="metric-value">0</span><span class="metric-delta">+0</span><div class="spark"><i></i><i></i><i></i><i></i><i></i></div></div>`);
      count += 10;
    }
    parts.push(`<div class="metric-grid">${rows.join("")}</div>`);
  }
  return parts.join("");
}

function library(layouts, random, perSlide) {
  return [
    '  <div class="template-library" data-slide-library style="display:none">',
    ...layouts.map((name, i) =>
      slide({
        layout: name,
        hidden: false,
        attrs: ` data-tpl-group="${GROUPS[i % GROUPS.length]}" data-density="${DENSITIES[i % DENSITIES.length]}"`,
        title: name,
        body: perSlide ? libraryBody(random, perSlide) : '<div class="stat-tile"><b>0%</b><span>Metric</span></div>',
        footer: "Source: add a source",
        aside: '<span class="status-badge">Draft</span><p>Speaker cue</p>',
      }).replace(/^ {2}/gm, "    "),
    ),
    "  </div>",
  ];
}

function page(title, body) {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    `<style>${CSS}</style>`,
    "</head>",
    "<body>",
    '<main class="deck">',
    ...body,
    "</main>",
    '<div class="nav"></div>',
    `<script>${RUNTIME}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

const FIRST = slide({
  layout: "KPI dashboard",
  current: true,
  title: "Every measure beat target",
  body: '<div class="stat-tile"><b>18%</b><span>Lift</span></div>',
  footer: "Source: pilot data",
});
const AGENDA = slide({
  layout: "Agenda",
  title: "Where we are going",
  body: '<div class="info-card"><h3>First</h3><p>The numbers</p></div><div class="info-card"><h3>Then</h3><p>The asks</p></div>',
  footer: "Agenda",
  aside: '<span class="status-badge">On track</span>',
});

/** The tiny deck: the shelf, two slides and a 23-layout library. */
export function tinyDeck() {
  return page("KPI deck (tiny)", [...SHELF, FIRST, AGENDA, ...library(BASE_LAYOUTS, rng(7), 0)]);
}

/** The large deck: the tiny one plus ~40 filler slides and ~80 library layouts, over 13,000 elements. */
export function largeDeck() {
  const random = rng(20261130);
  const filler = [];
  for (let i = 0; i < 40; i++) {
    const rows = [];
    for (let r = 0; r < 13; r++) {
      rows.push(
        `<div class="metric-row"><span class="metric-name">Region ${r + 1}</span><span class="metric-value">${Math.floor(random() * 900)}</span>` +
          `<span class="metric-delta">+${Math.floor(random() * 20)}%</span><div class="spark">${"<i></i>".repeat(6)}</div></div>`,
      );
    }
    filler.push(
      slide({
        layout: BASE_LAYOUTS[i % BASE_LAYOUTS.length],
        title: `Filler slide ${i + 1}`,
        body: `<div class="stat-tile"><b>${i}%</b><span>Change</span></div><div class="metric-grid">${rows.join("")}</div>`,
        footer: `Source: filler ${i + 1}`,
        aside: '<span class="status-badge">On track</span><p>Note</p>',
      }),
    );
  }
  const last = slide({
    layout: "Risks",
    title: "What could go wrong",
    body: '<div class="risk-card"><h3>Supply</h3><p>One vendor for the chips.</p></div>',
    footer: "Source: risk register",
  });
  const layouts = [...BASE_LAYOUTS];
  for (let i = layouts.length; i < 80; i++) layouts.push(`${BASE_LAYOUTS[i % BASE_LAYOUTS.length]} ${Math.floor(i / BASE_LAYOUTS.length) + 1}`);
  return page("KPI deck (large)", [...SHELF, FIRST, AGENDA, ...filler, last, ...library(layouts, random, 95)]);
}

function vaultDir() {
  if (process.env.VAULT_PUBLISHER_VAULT) return process.env.VAULT_PUBLISHER_VAULT;
  const file = resolve(fileURLToPath(new URL("..", import.meta.url)), ".vault-path");
  if (!existsSync(file)) return null;
  return readFileSync(file, "utf8").trim().replace(/^~(?=\/|$)/, homedir());
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const vault = vaultDir();
  const dir = process.argv[2] ?? (vault ? join(vault, "fixtures") : null);
  if (!dir) {
    console.error("No directory given and no vault configured.");
    console.error("  node scripts/make-deck-fixture.mjs /path/to/vault/fixtures");
    process.exit(1);
  }
  for (const [name, html] of [["kpi-deck-tiny", tinyDeck()], ["kpi-deck-large", largeDeck()]]) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, "index.html"), html);
    const elements = (html.match(/<[a-z][a-z0-9-]*[\s>]/gi) ?? []).length;
    console.log(`${join(dir, name, "index.html")}: ${elements} elements`);
  }
}
