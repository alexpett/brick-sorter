// Bundled reference data (parts, colours, categories) built from Rebrickable’s downloads.
let loading = null;

export const ref = {
  loaded: false,
  parts: [], // [part_num, name, category id]
  lower: [], // lower-case "part_num name" for searching
  byNum: new Map(), // lower-case part_num -> index in parts
  colors: [], // { id, name, rgb, is_trans }
  colorById: new Map(),
  categories: new Map(), // id -> name
};

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn’t load ${url} (${res.status}).`);
  return res.json();
}

export function loadRef() {
  loading ??= (async () => {
    const [parts, colors, cats] = await Promise.all([
      getJson('data/parts.json'),
      getJson('data/colors.json'),
      getJson('data/categories.json'),
    ]);
    ref.parts = parts;
    ref.lower = parts.map((p) => `${p[0]} ${p[1]}`.toLowerCase());
    ref.byNum = new Map(parts.map((p, i) => [p[0].toLowerCase(), i]));
    ref.colors = colors.map((c) => ({
      id: c[0],
      name: c[1],
      rgb: /^[0-9a-f]{6}$/i.test(c[2]) ? c[2] : '999999',
      is_trans: !!c[3],
      popularity: Number(c[4]) || 0,
    }));
    ref.colorById = new Map(ref.colors.map((c) => [c.id, c]));
    ref.categories = new Map(Object.entries(cats).map(([k, v]) => [Number(k), v]));
    ref.loaded = true;
  })().catch((e) => { loading = null; throw e; });
  return loading;
}

const asPart = (i) => ({ part_num: ref.parts[i][0], name: ref.parts[i][1], cat_id: ref.parts[i][2] });


// ---------- searching ----------
// Words in any order, "1x1" the same as "1 x 1" (and "2 x 1" finds "1 x 2"), plural or singular,
// grey or gray, tyre or tire. Everything is compared in a plain, lower-case form.
export function normText(text) {
  const t = String(text || '').toLowerCase().replace(/×/g, 'x')
    .replace(/(\d)\s*x\s*(?=\d)/g, '$1 x ')
    .replace(/[^a-z0-9.]+/g, ' ').replace(/\.(?!\d)/g, ' ').trim();
  return ` ${t} `;
}
const DIMS = /\d+(?: x \d+)+/g;
const SYN = [['grey', 'gray'], ['tire', 'tyre'], ['minifigure', 'minifig']];
function wordAlts(w) {
  const alts = new Set([w]);
  if (w.length > 3 && w.endsWith('s')) alts.add(w.slice(0, -1));
  for (const [a, b] of SYN) { if (w.includes(a)) alts.add(w.replace(a, b)); if (w.includes(b)) alts.add(w.replace(b, a)); }
  return [...alts];
}
// Builds a test for a normalised ' text ' (from normText). null when the query has nothing to look for.
export function makeMatcher(query) {
  const q = normText(query);
  const dims = (q.match(DIMS) || []).map((d) => d.split(' x ').map(Number).sort((a, b) => a - b));
  const words = q.replace(DIMS, ' ').split(' ').filter((w) => w && w !== 'x').map(wordAlts);
  if (!dims.length && !words.length) return null;
  return (hay) => {
    for (const alts of words) { let ok = false; for (const a of alts) if (hay.includes(a)) { ok = true; break; } if (!ok) return false; }
    if (dims.length) {
      const groups = (hay.match(DIMS) || []).map((d) => d.split(' x ').map(Number));
      for (const need of dims) {
        const found = groups.some((g) => { const pool = [...g]; return need.every((n) => { const i = pool.indexOf(n); if (i < 0) return false; pool.splice(i, 1); return true; }); });
        if (!found) return false;
      }
    }
    return true;
  };
}

// Part number first, then parts from your own sets, then everything else.
export function searchParts(query, yours = new Set(), limit = 40) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const match = makeMatcher(q);
  const exact = ref.byNum.get(q);
  const hits = [];
  if (!match) return exact !== undefined ? [asPart(exact)] : [];
  ref.norm ??= new Array(ref.parts.length);
  for (let i = 0; i < ref.parts.length; i++) {
    if (i === exact) continue;
    const hay = (ref.norm[i] ??= normText(ref.lower[i]));
    if (!match(hay)) continue;
    const pn = ref.parts[i][0].toLowerCase();
    const rank = pn.startsWith(q) ? 1 : yours.has(ref.parts[i][0]) ? 2 : 3;
    hits.push([rank, ref.parts[i][1].length, i]);
    if (hits.length >= 4000) break;
  }
  hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = hits.slice(0, limit).map((h) => asPart(h[2]));
  return exact !== undefined ? [asPart(exact), ...out.slice(0, limit - 1)] : out;
}

export function categoryName(id) {
  return ref.categories.get(id) || (id == null ? 'Other' : `Category ${id}`);
}

// Colours offered in the picker: everything except Rebrickable’s placeholder entries.
export function pickerColors() {
  return ref.colors
    .filter((c) => c.id !== -1 && c.id !== 9999)
    .sort((a, b) => Number(a.is_trans) - Number(b.is_trans) || a.name.localeCompare(b.name));
}

// Window frames that are normally sold with glass, and the part number of that glass.
const GLASS_FOR = { 60592: '60601', 60593: '60602', 60594: '60603', 3853: '3855' };
export const CLEAR_GLASS = 47; // Trans-Clear
export const BLACK = 0;
// 'glass' for a frame with known glass, 'tyre' for a wheel (the tyre is chosen), otherwise null.
export function companionKind(part) {
  if (!part || part.unrec) return null;
  if (glassFor(part.part_num)) return 'glass';
  return part.cat_id === 29 && /^Wheel\b/i.test(part.name || '') ? 'tyre' : null;
}
// Tyres, the ones you use most first (usage: part_num -> count), then same width as the wheel, then by name.
export function tyresFor(wheel, query = '', usage = new Map()) {
  const w = /(\d+(?:\.\d+)?) x (\d+(?:\.\d+)?)/.exec(wheel?.name || '');
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (let i = 0; i < ref.parts.length; i++) {
    const [num, name, cat] = ref.parts[i];
    if (cat !== 29 || !/^Tyre\b/i.test(name)) continue;
    const hay = ref.lower[i];
    if (terms.some((t) => !hay.includes(t))) continue;
    const m = /(\d+(?:\.\d+)?) x (\d+(?:\.\d+)?)/.exec(name);
    out.push({ part_num: num, name, cat_id: cat, used: usage.get(String(num)) || 0, near: !!(w && m && m[2] === w[2]) });
  }
  return out.sort((a, b) => b.used - a.used || Number(b.near) - Number(a.near) || a.name.localeCompare(b.name));
}
export function glassFor(partNum) {
  const g = GLASS_FOR[String(partNum)];
  const i = g === undefined ? undefined : ref.byNum.get(g);
  return i === undefined ? null : { part_num: ref.parts[i][0], name: ref.parts[i][1], cat_id: ref.parts[i][2] };
}

// The scanner returns BrickLink numbers, which are not always Rebrickable’s. Best local guess:
// drop the print suffix (87079pb0722L -> 87079), drop an assembly suffix (60592c01 -> 60592, a window with its
// glass already fitted), and try the usual letter variants (3069 -> 3069b).
export function guessCatalogue(id) {
  const lower = String(id).toLowerCase();
  const unassembled = lower.replace(/c\d+(pb\d+|pr\d+)?[a-z]*$/, '');
  const base = unassembled.replace(/pb\d+[a-z]*$/, '').replace(/(pr|pat)\d+[a-z]*$/, '');
  const tries = [...new Set([base, `${base}b`, `${base}a`, `${base}c`])].filter((x) => x !== lower);
  for (const t of tries) {
    const i = ref.byNum.get(t);
    if (i !== undefined) return { part_num: ref.parts[i][0], name: ref.parts[i][1], cat_id: ref.parts[i][2], approx: true, assembly: unassembled !== lower };
  }
  return null;
}

// Groups shown in the picker’s "All" tab, in this order.
export const COLOR_GROUPS = ['Black & white', 'Greys', 'Reds', 'Oranges & yellows', 'Greens', 'Blues', 'Pinks & purples', 'Browns', 'Metallic', 'Translucent'];

export function colorGroup(c) {
  const n = c.name.toLowerCase();
  if (c.is_trans) return 'Translucent';
  if (/gr[ae]y/.test(n)) return 'Greys';
  if (/metallic|chrome|pearl|glitter|speckle|copper|silver|gold|bronze/.test(n)) return 'Metallic';
  if (/(^|\s)(black|white)$/.test(n)) return 'Black & white';
  if (/brown|\btan\b|nougat|flesh|dark orange/.test(n)) return 'Browns';
  if (/pink|magenta|purple|lavender|lilac/.test(n)) return 'Pinks & purples';
  const r = parseInt(c.rgb.slice(0, 2), 16) / 255, g = parseInt(c.rgb.slice(2, 4), 16) / 255, b = parseInt(c.rgb.slice(4, 6), 16) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (d < 0.08) return mx < 0.2 || mx > 0.92 ? 'Black & white' : 'Greys';
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (h < 15 || h >= 345) return 'Reds';
  if (h < 70) return 'Oranges & yellows';
  if (h < 165) return 'Greens';
  if (h < 255) return 'Blues';
  return 'Pinks & purples';
}

// Picture for a part. Parts from your sets use the picture Rebrickable gave us;
// anything else is a best-effort guess and is hidden if it fails to load.
export function partImg(partNum, colorId, known) {
  if (known) return known;
  if (!partNum) return null;
  return `https://cdn.rebrickable.com/media/parts/ldraw/${colorId ?? 15}/${encodeURIComponent(partNum)}.png`;
}

// ---------- colour families (for “all the greens”) ----------
export const COLOUR_FAMILIES = ['Reds', 'Oranges', 'Yellows', 'Greens', 'Blues', 'Purples', 'Pinks', 'Browns and tans', 'Black, white and greys', 'Transparent'];

// A colour’s family, worked out from its RGB so new colours sort themselves.
export function colourFamily(c) {
  if (!c) return null;
  if (c.is_trans || /^(glitter |opal )?trans-/i.test(c.name)) return 'Transparent';
  // Official names are the best guide; the RGB decides only what the name doesn’t.
  const n = c.name.toLowerCase();
  if (/pink|salmon|coral/.test(n)) return 'Pinks';
  if (/purple|lavender|violet|lilac|magenta/.test(n)) return 'Purples';
  if (/brown|tan\b|nougat|copper|dark orange|terracotta|sienna|umber/.test(n)) return 'Browns and tans';
  if (/gr[ae]y|black|white|silver|titanium|charcoal|metal\b/.test(n)) return 'Black, white and greys';
  if (/green|lime/.test(n)) return 'Greens';
  if (/blue|azure|turquoise/.test(n)) return 'Blues';
  if (/orange/.test(n)) return 'Oranges';
  if (/yellow|gold/.test(n)) return 'Yellows';
  if (/\bred\b|rust/.test(n)) return 'Reds';
  const r = parseInt(c.rgb.slice(0, 2), 16) / 255, g = parseInt(c.rgb.slice(2, 4), 16) / 255, b = parseInt(c.rgb.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  if (sat < 0.14 || l < 0.1) return 'Black, white and greys';
  if (h >= 8 && h < 55 && (l < 0.42 || sat < 0.5)) return 'Browns and tans';
  if (h >= 300 && h < 350) return 'Pinks';
  if (h >= 350 || h < 8) return l > 0.68 ? 'Pinks' : 'Reds';
  if (h < 42) return l > 0.68 && sat < 0.9 ? 'Pinks' : 'Oranges';
  if (h < 68) return 'Yellows';
  if (h < 170) return 'Greens';
  if (h < 255) return 'Blues';
  return 'Purples';
}
export function coloursInFamily(family) {
  return ref.colors.filter((c) => c.id >= 0 && c.id < 9999 && colourFamily(c) === family);
}

// A name with the mould-specific details taken out ("[Complete Assembly]", "Hollow Clip", "Solid Pin"), so two
// moulds of the same piece look alike. Used only to point out possible matches; the app never acts on it.
export const looseKey = (name) => String(name || '').toLowerCase()
  .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\b(hollow|solid)\s+(clip|pin|stud|studs)\b/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ').trim();

// ---------- near matches by name ----------
// Two parts that are probably the same brick listed under different names or moulds
// ("Brick Sloped Inverted 33° 3 x 1 with Internal Stopper..." and "...34° 3 x 1 without Internal Stopper").
const STOP = new Set(['with', 'and', 'without', 'the', 'of', 'no', 'a', 'x']);
const tokens = (name) => normText(name).split(' ').filter(Boolean);
const keyTokens = (name) => new Set(tokens(name).filter((w) => !STOP.has(w)));
export const dimsOf = (name) => (normText(name).match(DIMS) || []).map((d) => d.split(' x ').map(Number).sort((a, b) => a - b).join('x')).sort();
// Share of the shorter name's words that the other name has too (0 to 1), and 0 when the names are too different in length.
export function nameSimilarity(a, b) {
  // Names that start the same way for most of their length ("Support Round 2 x 2 x 2 Stand with ..." then a different ending).
  const ta = tokens(a), tb = tokens(b);
  let lead = 0; while (lead < ta.length && lead < tb.length && ta[lead] === tb[lead]) lead++;
  const prefix = lead >= 4 ? lead / Math.min(ta.length, tb.length) : 0;
  const A = keyTokens(a), B = keyTokens(b);
  if (!A.size || !B.size) return prefix >= 0.6 ? Math.max(prefix, 0.7) : 0;
  let shared = 0; for (const w of A) if (B.has(w)) shared++;
  const words = shared / Math.max(A.size, B.size) < 0.5 ? 0 : shared / Math.min(A.size, B.size);
  return Math.max(words, prefix >= 0.6 ? Math.max(prefix, 0.7) : 0);
}
// Sizes must agree when either name has one; names with no size at all (bushes, pins) can still be compared.
export const sameDims = (a, b) => dimsOf(a).join('|') === dimsOf(b).join('|');
// The words that differ, for showing in the info dialog.
export function nameDiff(a, b) {
  const A = tokens(a).filter((w) => w !== 'x'), B = tokens(b).filter((w) => w !== 'x');
  const sa = new Set(A), sb = new Set(B);
  return { onlyA: [...new Set(A.filter((w) => !sb.has(w)))], onlyB: [...new Set(B.filter((w) => !sa.has(w)))] };
}
