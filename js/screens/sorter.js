// The brick-sorting panel shared by the Add and Scan screens: part, colour, quantity, flags
// and the bin buttons. Tapping a bin saves the brick there.
import * as db from '../db.js';
import * as refdata from '../data.js';
import * as swatchLib from '../swatch.js';
import * as bins from '../bins.js';
import { $, esc, fmt, toast, notify, openDialog } from '../ui.js';
import { celebrate } from '../rewards.js';

const MAX_RECENT = 6;
const FLAGS = [['sticker', 'Sticker'], ['printed', 'Printed'], ['other', 'Other']];

// Shared lookups, refreshed whenever bins or sets change.
export const info = { setTheme: new Map(), ctx: null, yours: new Set(), imgByPart: new Map(), neededBy: new Map(), yourColorIds: [], colorCounts: new Map() };

let colorId = null;
let recent = [];

const colorOf = (id) => refdata.ref.colorById.get(id);

// The colour that stands for a set: the one with most bricks, unless that is black, white or grey and a
// real colour makes up a fair share of the set, in which case that colour.
const NEUTRAL = (c) => c.id === 0 || c.id === 15 || /gr[ae]y|^black$|^white$/i.test(c.name || '');
export function dominantColour(list) {
  const total = list.reduce((n, c) => n + c.n, 0) || 1;
  const sorted = [...list].sort((a, b) => b.n - a.n);
  let pick = sorted[0];
  if (pick && NEUTRAL(pick)) {
    const chroma = sorted.find((c) => !NEUTRAL(c) && !/^trans/i.test(c.name || ''));
    if (chroma && chroma.n / total >= 0.12) pick = chroma;
  }
  const hex = pick && /^[0-9a-f]{6}$/i.test(pick.rgb || '') ? `#${pick.rgb}` : '#5b6b7a';
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return { bg: hex, ink: 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#1d1b1a' : '#ffffff' };
}

export async function refreshInfo() {
  info.ctx = await bins.loadContext();
  info.swatch = await swatchLib.getSwatch();
  info.swatchFirst = await swatchLib.swatchOpensFirst();
  info.yours = new Set();
  info.imgByPart = new Map();
  const colors = new Map();
  const perSet = new Map(); // set -> colour -> { n, rgb, name }
  for (const l of await db.all('setParts')) {
    info.yours.add(l.part_num);
    const n = Number(l.qty) || 0;
    colors.set(l.color_id, (colors.get(l.color_id) || 0) + n);
    if (l.img && !info.imgByPart.has(l.part_num)) info.imgByPart.set(l.part_num, l.img);
    if (!perSet.has(l.set_num)) perSet.set(l.set_num, new Map());
    const m = perSet.get(l.set_num);
    const c = m.get(l.color_id) || { n: 0, rgb: l.rgb, name: l.color_name, id: l.color_id };
    c.n += n;
    m.set(l.color_id, c);
  }
  info.setTheme = new Map([...perSet].map(([setNum, m]) => [setNum, dominantColour([...m.values()])]));
  info.colorCounts = colors;
  info.yourColorIds = [...colors.keys()].sort((a, b) => colors.get(b) - colors.get(a));
  info.neededBy = new Map();
  for (const a of info.ctx.active) {
    for (const [k, need] of a.need) {
      const [pn, cid] = k.split('|');
      const held = a.held.get(k) || 0;
      if (!info.neededBy.has(pn)) info.neededBy.set(pn, []);
      info.neededBy.get(pn).push({ bin: a.bin, set: a.set, colorId: Number(cid), need, held, rem: need - held });
    }
  }
}

export async function loadColorState() {
  const last = await db.getSetting('lastColor');
  colorId = last === undefined || last === null ? null : last;
  recent = ((await db.getSetting('recentColors')) || []).slice(0, MAX_RECENT);
}

// A part no active set asks for, but another mould of the same piece is still needed (1927 hollow clip vs 73983
// solid clip). Only pointed out: the app never treats them as the same.
function similarNeeded(pn) {
  const me = refdata.ref.byNum?.get(String(pn).toLowerCase());
  if (me === undefined) return null;
  const key = refdata.looseKey(refdata.ref.parts[me][1]);
  if (!key) return null;
  for (const [other, entries] of info.neededBy) {
    if (other === pn) continue;
    const oi = refdata.ref.byNum.get(String(other).toLowerCase());
    if (oi === undefined || refdata.looseKey(refdata.ref.parts[oi][1]) !== key) continue;
    const bins = [...new Set(entries.filter((e) => e.rem > 0).map((e) => e.bin.number))].sort((a, b) => a - b);
    if (bins.length) return { pn: other, bins };
  }
  return null;
}

export function partTag(pn) {
  const entries = info.neededBy.get(pn) || [];
  const open = [...new Set(entries.filter((e) => e.rem > 0).map((e) => e.bin.number))].sort((a, b) => a - b);
  if (open.length) return ` <span class="tag ok">needed: ${open.map((n) => `Bin ${n}`).join(', ')}</span>`;
  if (entries.length) return ' <span class="tag ok">active set has all it needs</span>';
  const alike = similarNeeded(pn);
  if (alike) return ` <span class="tag">looks like ${esc(alike.pn)}, needed: ${alike.bins.map((n) => `Bin ${n}`).join(', ')}</span>`;
  return info.yours.has(pn) ? ' <span class="tag ok">in your sets</span>' : '';
}

export function thumb(partNum, cid) {
  const url = refdata.partImg(partNum, cid, info.imgByPart.get(partNum));
  return `<span class="thumb">${url ? `<img src="${esc(url)}" alt="" loading="lazy">` : ''}</span>`;
}

// Colours of this part that active sets still need, most bricks remaining first, ties alphabetical.
export function colourSuggestions(partNum) {
  const by = new Map();
  for (const e of info.neededBy.get(partNum) || []) {
    if (e.rem <= 0 || !colorOf(e.colorId)) continue;
    if (!by.has(e.colorId)) by.set(e.colorId, { id: e.colorId, rem: 0, bins: new Set() });
    const x = by.get(e.colorId);
    x.rem += e.rem;
    x.bins.add(e.bin.number);
  }
  return [...by.values()].sort((a, b) => b.rem - a.rem || colorOf(a.id).name.localeCompare(colorOf(b.id).name));
}

const swatchHtml = (c, extra = '') => `<span class="swatch${c.is_trans ? ' trans' : ''}${extra}" style="--c:#${esc(c.rgb)}"></span>`;

// ---------- colour picker (a dialog) ----------

async function chooseColor(id) {
  colorId = id;
  recent = [id, ...recent.filter((x) => x !== id)].slice(0, MAX_RECENT);
  await db.setSetting('lastColor', id);
  await db.setSetting('recentColors', recent);
}

// Opens the colour picker dialog. Resolves with a colour id, or null if cancelled.
// The Colour Wall: every LEGO colour, in groups, plus Recent and Your colours.
//  allOnly   - only the grouped list (no Recent / Your colours tabs)
//  only      - a Map of colour id -> pieces: show just those colours (the colours in a bin), with counts
//  multi     - an array of colour ids already chosen: tapping toggles, Done returns the whole list
//  clearLabel- adds a button that resolves 'clear' (e.g. "Show all colours")
// Resolves a colour id, an array (multi), 'clear', or null if cancelled.
export async function pickColor(current = colorId, { allOnly = false, only = null, multi = null, clearLabel = '', title = 'Colour Wall', swatch = false } = {}) {
  swatch = swatch && !allOnly; // your Swatch is offered wherever you choose colours (filters and colour rules included)
  if (swatch && !(info.swatch && info.swatch.length)) info.swatch = await swatchLib.getSwatch();
  const swatchFirst = swatch ? await swatchLib.swatchOpensFirst() : false; // the Settings choice applies wherever the Swatch is offered
  allOnly = allOnly || !!only || !!multi;
  return new Promise((resolve) => {
    const d = $('#dlg');
    let tab = swatch && swatchFirst ? 'swatch' : allOnly ? 'all' : recent.length ? 'recent' : 'yours';
    let backTab = allOnly ? 'all' : recent.length ? 'recent' : 'yours'; // where the Swatch button returns to
    let filter = '';
    let open = null; // the one group that is expanded (the current colour’s, if there is one)
    const cur0 = Number.isInteger(current) ? refdata.ref.colorById.get(current) : null;
    if (allOnly && cur0) open = refdata.colorGroup(cur0);
    d.innerHTML = `<form method="dialog">
      <h2>${esc(title)}</h2>
      <div class="segmented" id="cpTabs" role="tablist"></div>
      <input id="cfilter" type="search" placeholder="Filter colours" autocomplete="off" spellcheck="false" hidden>
      <div id="cgrid"></div>
      <div class="row">${swatch ? '<button type="button" class="btn swatchbtn" id="swatchBtn"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2" fill="currentColor"/><rect x="13" y="3" width="8" height="8" rx="2" fill="currentColor" opacity=".55"/><rect x="3" y="13" width="8" height="8" rx="2" fill="currentColor" opacity=".55"/><rect x="13" y="13" width="8" height="8" rx="2" fill="currentColor"/></svg> Swatch</button>' : ''}${clearLabel ? `<button class="btn" value="clear" formnovalidate>${esc(clearLabel)}</button>` : ''}<span class="grow"></span><button class="btn" value="cancel" formnovalidate>Cancel</button>${multi ? '<button class="btn primary" value="done" formnovalidate>Done</button>' : ''}</div>
    </form>`;
    const picked = new Set(multi || []);
    const every = () => (only ? [...only.keys()].map(colorOf).filter(Boolean) : refdata.pickerColors());
    const byRank = only ? (a, b) => (only.get(b.id) || 0) - (only.get(a.id) || 0) || a.name.localeCompare(b.name) : (a, b) => b.popularity - a.popularity || a.name.localeCompare(b.name);
    const yoursRank = (a, b) => (info.colorCounts.get(b.id) || 0) - (info.colorCounts.get(a.id) || 0) || a.name.localeCompare(b.name);
    const swatches = (colors) => `<div class="cgrid">${colors.map((c) => `
      <button type="button" class="cswatch" data-color="${c.id}" aria-pressed="${multi ? picked.has(c.id) : c.id === current}" title="${esc(c.name)}">
        ${swatchHtml(c, ' lg')}<span class="cn">${esc(c.name)}${only ? ` · ${fmt(only.get(c.id) || 0)}` : ''}</span>
      </button>`).join('')}</div>`;
    const draw = () => {
      const yours = info.yourColorIds.map(colorOf).filter(Boolean).sort(yoursRank);
      d.querySelector('#cpTabs').hidden = allOnly;
      if (!allOnly) d.querySelector('#cpTabs').innerHTML = [['recent', `Recent (${recent.length})`], ['yours', `Your colours (${yours.length})`], ['all', 'All']]
        .map(([id, label]) => `<button type="button" role="tab" data-tab="${id}" aria-selected="${tab === id}">${esc(label)}</button>`).join('');
      const sb = d.querySelector('#swatchBtn');
      if (sb) sb.setAttribute('aria-pressed', String(tab === 'swatch'));
      d.querySelector('#cfilter').hidden = tab === 'recent' || tab === 'swatch';
      if (tab === 'swatch') {
        d.querySelector('#cgrid').innerHTML = `${swatchLib.swatchGrid(info.swatch, { current: multi ? null : current, marked: multi ? picked : null, only })}<p class="swname" id="swName" aria-live="polite">Press and hold a square to see its colour name.</p>`;
        return;
      }
      const needle = filter.trim().toLowerCase();
      const match = (c) => !needle || c.name.toLowerCase().includes(needle);
      const box = d.querySelector('#cgrid');
      let colors;
      if (tab === 'recent') colors = recent.map(colorOf).filter(Boolean);
      else if (tab === 'yours') colors = yours.filter(match);
      else if (needle || (only && every().length <= 12)) colors = every().filter(match).sort(byRank); // a short list needs no groups
      if (colors) {
        box.innerHTML = colors.length ? swatches(colors) : `<p class="hint">${tab === 'recent' ? 'Colours you pick will appear here.' : 'No colours match.'}</p>`;
        return;
      }
      // All, no filter: collapsible groups, each ranked by how widely the colour is used.
      const all = every();
      box.innerHTML = `<div class="cgroups">${refdata.COLOR_GROUPS.map((g) => {
        const list = all.filter((c) => refdata.colorGroup(c) === g).sort(byRank);
        if (!list.length) return '';
        const isOpen = open === g;
        return `<section class="cgroup">
          <button type="button" class="cghead" data-group="${esc(g)}" aria-expanded="${isOpen}">
            <span class="cgname">${esc(g)} <small>${list.length}</small></span>
            <span class="cgprev">${list.slice(0, 5).map((c) => swatchHtml(c)).join('')}</span>
            <span class="cgarrow" aria-hidden="true">${isOpen ? '▾' : '▸'}</span>
          </button>
          ${isOpen ? swatches(list) : ''}
        </section>`;
      }).join('')}</div>`;
    };
    let pressTimer = null;
    let held = false; // a long press just showed a name: the lift of the finger must not also pick
    const swName = (c) => { const el = d.querySelector('#swName'); if (el) el.textContent = c ? c.name : ''; };
    d.onpointerdown = (e) => {
      const cell = e.target.closest('[data-swcolor]');
      if (!cell) return;
      held = false;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => { held = true; swName(colorOf(Number(cell.dataset.swcolor))); navigator.vibrate?.(15); }, 450);
    };
    const endPress = () => clearTimeout(pressTimer);
    d.onpointerup = endPress; d.onpointercancel = endPress; d.onpointerleave = endPress;
    d.oncontextmenu = (e) => { if (e.target.closest('.swcell')) e.preventDefault(); };
    d.onclick = (e) => {
      const sw = e.target.closest('[data-swcolor]');
      if (sw) {
        if (held) { held = false; return; }
        const id = Number(sw.dataset.swcolor);
        if (only && !only.has(id)) { const n = d.querySelector('#swName'); if (n) n.textContent = `${colorOf(id)?.name || 'That colour'}: none here.`; return; }
        if (multi) { if (picked.has(id)) picked.delete(id); else picked.add(id); draw(); return; }
        d.close(sw.dataset.swcolor); return;
      }
      if (e.target.closest('#swatchBtn')) { if (tab === 'swatch') tab = backTab; else { backTab = tab; tab = 'swatch'; } filter = ''; draw(); return; }
      const t = e.target.closest('[data-tab],[data-color],[data-group]');
      if (!t) return;
      if (t.dataset.group) {
        const g = t.dataset.group;
        open = open === g ? null : g;
        draw();
        if (open) { // bring the opened group to the top of the list
          const head = [...d.querySelectorAll('.cghead')].find((h) => h.dataset.group === g);
          const box = d.querySelector('.cgroups');
          if (head && box) box.scrollTop += head.getBoundingClientRect().top - box.getBoundingClientRect().top - 4;
        }
        return;
      }
      if (t.dataset.tab) { tab = t.dataset.tab; filter = ''; const f = d.querySelector('#cfilter'); f.value = ''; draw(); return; }
      if (multi) { // toggle, keeping the list where it is
        const id = Number(t.dataset.color);
        if (picked.has(id)) picked.delete(id); else picked.add(id);
        const box = d.querySelector('.cgroups');
        const top = box ? box.scrollTop : 0;
        draw();
        const nb = d.querySelector('.cgroups');
        if (nb) nb.scrollTop = top;
        return;
      }
      d.close(t.dataset.color);
    };
    d.oninput = (e) => { if (e.target.id === 'cfilter') { filter = e.target.value; draw(); } };
    d.onkeydown = (e) => { if (e.key === 'Enter' && e.target.id === 'cfilter') e.preventDefault(); };
    d.onclose = () => {
      clearTimeout(pressTimer);
      d.onclick = null; d.oninput = null; d.onkeydown = null; d.onpointerdown = null; d.onpointerup = null; d.onpointercancel = null; d.onpointerleave = null; d.oncontextmenu = null;
      const v = d.returnValue;
      if (v === 'done') resolve([...picked]);
      else if (v === 'clear') resolve('clear');
      else resolve(v && v !== 'cancel' ? Number(v) : null);
    };
    d.returnValue = '';
    draw();
    d.showModal();
    d.querySelector('.cswatch[aria-pressed="true"]')?.scrollIntoView({ block: 'center' });
    d.setAttribute('tabindex', '-1');
    d.focus({ preventScroll: true });
  });
}

// ---------- the panel ----------

// A small "Undo" pill after each save. It fades after a few seconds and only ever undoes the last save.
let undoEl = null, undoTimer = null;
export function hideUndo() {
  clearTimeout(undoTimer);
  if (undoEl) { undoEl.classList.remove('show'); undoEl.disabled = true; }
}
export function offerUndo(fn, label = 'Undo last save') {
  clearTimeout(undoTimer);
  if (!undoEl) {
    undoEl = document.createElement('button');
    undoEl.type = 'button';
    undoEl.id = 'undoPill';
    undoEl.textContent = '↶';
    undoEl.setAttribute('aria-label', label);
    document.body.appendChild(undoEl);
    window.addEventListener('hashchange', hideUndo);
  }
  const btn = undoEl;
  btn.setAttribute('aria-label', label);
  btn.onclick = async () => { hideUndo(); try { await fn(); } catch (e) { toast(e.message || 'Could not undo.'); } };
  btn.disabled = false;
  void btn.offsetWidth; // restart the fade
  btn.classList.add('show');
  undoTimer = setTimeout(hideUndo, 9000);
}

export function createSorter(el, { onSaved, onChangePart, onUndo } = {}) {
  const st = { comp: { on: false, colorId: refdata.CLEAR_GLASS, part: null }, part: null, qtyText: '1', flags: { sticker: false, printed: false, other: false }, note: '', saving: false, sugOpen: true };
  el.classList.add('sorter');
  el.hidden = true;

  const qty = () => {
    const n = Number(st.qtyText);
    return st.qtyText.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 9999 ? n : null;
  };

  // Where the brick would go by default.
  function suggest() {
    const q = qty();
    if (q === null || colorId === null || !st.part) return null;
    if (st.part.unrec) return { dest: [{ binId: 'unrecognised', qty: q }], needsRule: false, allocations: [] };
    const { allocations, storageQty } = bins.allocate(info.ctx, st.part.part_num, colorId, q);
    const storageBin = storageQty > 0 ? bins.resolveStorage(info.ctx, st.part, colorId) : null;
    const dest = allocations.map((a) => ({ binId: a.bin.id, qty: a.qty }));
    if (storageQty > 0 && storageBin) dest.push({ binId: storageBin, qty: storageQty });
    return { dest, needsRule: storageQty > 0 && !storageBin, allocations, leftover: storageQty };
  }

  function suggestionsHtml() {
    if (!st.part || st.part.unrec) return '';
    const list = colourSuggestions(st.part.part_num);
    const hasCur = colorId !== null && !!colorOf(colorId);
    if (!list.length && !hasCur) return '';
    if (list.length && !st.sugOpen) return `<div class="suggest"><button type="button" class="linkbtn" id="showSug">Show colours needed by your sets (${list.length})</button></div>`;
    return `<div class="suggest">
      <p class="suggest-label">Your current colour and the ones your sets need — tap to use</p>
      <div class="flagrow">${(() => {
        // The colour already chosen comes first, so keeping it is one tap like any other.
        const items = list.slice();
        const at = items.findIndex((c) => c.id === colorId);
        const cur = at >= 0 ? items.splice(at, 1)[0] : (colorId !== null && colorOf(colorId) ? { id: colorId, rem: 0, bins: new Set() } : null);
        if (cur) items.unshift({ ...cur, current: true });
        return items.map((c) => {
          const col = colorOf(c.id);
          const bl = [...c.bins].sort((a, b) => a - b).map((n) => `Bin ${n}`).join(', ');
          return `<button type="button" class="chip${c.current ? ' current' : ''}" data-usecolor="${c.id}" aria-pressed="${c.id === colorId}">${swatchHtml(col)} ${esc(col.name)}${c.rem > 0 ? ` · ${fmt(c.rem)}` : ''} <small>${c.current ? `Current${bl ? ` · ${bl}` : ''}` : bl}</small></button>`;
        }).join('');
      })()}</div>
    </div>`;
  }

  // Things that come as a pair: a frame and its glass, or a wheel and its tyre. Logged together, each in its own colour.
  function glassHtml() {
    const kind = refdata.companionKind(st.part);
    if (!kind) return '';
    const word = kind === 'glass' ? 'glass' : 'tyre';
    const c = st.comp;
    const cc = colorOf(c.colorId);
    return `<div class="glassrow">
      <button type="button" class="chip" id="glassToggle" aria-pressed="${c.on}">With ${word}</button>
      ${c.on && kind === 'tyre' ? `<button type="button" class="btn lozenge${c.part ? '' : ' primary'}" id="tyreBtn">${c.part ? `Tyre: ${esc(c.part.name)}` : 'Choose the tyre'}</button>` : ''}
      ${c.on ? `<button type="button" class="colorbtn colortile" id="glassColorBtn" aria-label="${word} colour">${cc ? `${swatchHtml(cc, ' lg')}<span>${kind === 'glass' ? 'Glass' : 'Tyre'}: ${esc(cc.name)}</span>` : `<span>Choose the ${word} colour</span>`}</button>` : ''}
      ${c.on && c.part ? `<p class="hint">Also logs ${esc(c.part.part_num)} ${esc(c.part.name)}.</p>` : ''}
    </div>`;
  }

  // Pick the tyre for this wheel: the tyres you use most come first (instant, no lookup), then the rest.
  async function chooseTyre() {
    const usage = new Map();
    const add = (num, n) => usage.set(String(num), (usage.get(String(num)) || 0) + n);
    for (const r of await db.all('setParts')) add(r.part_num, r.qty || 0);
    for (const r of await db.all('inventory')) if (!r.deleted) add(r.part_num, r.qty || 0);
    const mine = ((await db.getSetting('wheelTyres')) || {})[st.part.part_num];
    if (mine !== undefined) add(mine, 1e6); // the one you chose for this wheel before
    let q = '';
    for (;;) {
      const list = refdata.tyresFor(st.part, q, usage).slice(0, 30);
      const { value, data } = await openDialog(`
        <h2>Choose the tyre</h2>
        <label for="tq" class="sr">Search tyres</label>
        <div class="searchrow"><input id="tq" name="q" type="search" placeholder="Search, e.g. 24 x 14" autocomplete="off" value="${esc(q)}"><button class="btn lozenge" value="search" formnovalidate>Search</button></div>
        <p class="hint">Most used first. Check the tyre fits the wheel before you log it.</p>
        <ul class="parts results">${list.map((t) => `<li><button class="result" value="t:${esc(t.part_num)}" formnovalidate>
          <span class="thumb"><img src="${esc(refdata.partImg(t.part_num, refdata.BLACK))}" alt="" loading="lazy"></span>
          <span class="pinfo"><span class="pname">${esc(t.name)}</span><span class="pmeta">${esc(t.part_num)}${t.used >= 1e6 ? ' · you used this before' : t.used ? ` · ${fmt(t.used)} in your collection` : ''}</span></span></button></li>`).join('') || '<li class="empty">No tyres match.</li>'}</ul>
        <div class="row"><button class="btn" value="cancel" formnovalidate>Cancel</button></div>`, { data: true });
      if (value === 'search') { q = String(data.get('q') || ''); continue; }
      if (typeof value === 'string' && value.startsWith('t:')) return list.find((t) => t.part_num === value.slice(2)) || null;
      return null;
    }
  }

  function renderTop() {
    const p = st.part;
    if (!p) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    const cur = colorId === null ? null : colorOf(colorId);
    el.innerHTML = `
      <div class="selpart">
        ${p.unrec ? '<span class="thumb"></span>' : thumb(p.part_num, colorId)}
        <div class="pinfo">
          <div class="pname">${esc(p.name)}</div>
          <div class="pmeta">${p.unrec ? 'Goes to the Unrecognised bin' : `${esc(p.part_num)} · ${esc(refdata.categoryName(p.cat_id))}${partTag(p.part_num)}`}</div>
        </div>
        <button class="btn small" id="changePart" type="button">Change</button>
      </div>
      <div class="cqrow">
        <button type="button" class="colorbtn${cur ? ' colortile' : ' empty'}" id="colorBtn" aria-label="Colour">
          ${cur ? `${swatchHtml(cur, ' lg')}<span>${esc(cur.name)}</span>` : '<span>Choose a colour</span>'}
        </button>
        <div class="stepper" role="group" aria-label="Quantity">
          <button type="button" id="qtyMinus" aria-label="One fewer">−</button>
          <input id="qty" inputmode="numeric" pattern="[0-9]*" autocomplete="off" aria-label="Quantity">
          <button type="button" id="qtyPlus" aria-label="One more">+</button>
        </div>
      </div>
      ${suggestionsHtml()}
      ${glassHtml()}
      <div class="flagrow" role="group" aria-label="Flags">
        ${FLAGS.map(([id, label]) => `<button type="button" class="chip" data-flag="${id}" aria-pressed="${st.flags[id]}">${esc(label)}</button>`).join('')}
      </div>
      ${st.flags.other || p.unrec ? `
        <label for="note" class="sr">Note</label>
        <input id="note" placeholder="${p.unrec ? 'What does it look like?' : 'Add a note'}" autocomplete="off" maxlength="200">` : ''}
      <h2 class="storagehead">Storage</h2>
      <div id="dest"></div>`;
    el.querySelector('#qty').value = st.qtyText;
    const n = el.querySelector('#note');
    if (n) n.value = st.note;
    renderDest();
  }

  // A full-width button for the first predicted bin: the set’s picture on the colour that dominates the set.
  // It does exactly what tapping that bin’s tile does (an active bin takes only what its set needs).
  function sugButton() {
    const sug = suggest();
    if (!sug || !sug.dest.length || st.part.unrec) return '';
    const ctx = info.ctx;
    const first = ctx.bins.find((x) => x.id === sug.dest[0].binId);
    if (!first) return '';
    const isActive = first.type === 'active';
    const set = isActive ? ctx.setsByNum.get(first.set_num) : null;
    const theme = (isActive && info.setTheme.get(first.set_num)) || { bg: '#ffffff', ink: '#1d1b1a' };
    const need = isActive ? (info.neededBy.get(st.part.part_num) || []).filter((x) => x.bin.id === first.id && x.colorId === colorId).reduce((n, x) => n + Math.max(0, x.rem), 0) : 0;
    const q = qty() || 0;
    const take = isActive ? Math.min(q, need) : q;
    const title = isActive ? `Bin ${first.number}${set ? ` · ${set.name}` : ''}` : first.label;
    const sub = isActive ? `Takes ${fmt(take)}${take < q ? ` of ${fmt(q)}` : ''} · set needs ${fmt(need)}` : `Storage · ${fmt(q)} here`;
    const pic = set?.img ? `<img src="${esc(set.img)}" alt="">` : `<span>${esc(isActive ? String(first.number) : bins.binShort(first))}</span>`;
    return `<button type="button" class="sugbtn" data-bin="${esc(first.id)}" style="background:${esc(theme.bg)};color:${theme.ink}">
      <span class="sugpic"${isActive ? '' : (bins.chipStyle(first) || ' style="background:#5b6b7a;color:#fff"')}>${pic}</span>
      <span class="sugtext"><strong>${esc(title)}</strong><small>${esc(sub)}</small></span>
      <span class="sugarrow" aria-hidden="true">›</span>
    </button>`;
  }

  function renderDest() {
    const box = el.querySelector('#dest');
    if (!box) return;
    const ctx = info.ctx;
    const q = qty();
    const sug = suggest();
    const sugMap = new Map((sug?.dest || []).map((d) => [d.binId, d.qty]));
    const remFor = (b) => {
      if (b.type !== 'active' || st.part.unrec || colorId === null) return 0;
      const e = (info.neededBy.get(st.part.part_num) || []).find((x) => x.bin.id === b.id && x.colorId === colorId);
      return e ? Math.max(0, e.rem) : 0;
    };
    const split = sug && sug.dest.length > 1 && !sug.needsRule;
    const partial = !!(sug && sug.needsRule && sug.allocations.length); // some go to active bins, the rest need a storage choice
    let usable = ctx.bins.filter((b) => !b.deleted);
    usable = st.part.unrec ? usable.filter((b) => b.id === 'unrecognised') : usable.filter((b) => b.id !== 'unrecognised');
    const active = usable.filter((b) => b.type === 'active').sort((a, b) => a.number - b.number);
    const storage = usable.filter((b) => b.type === 'storage').sort((a, b) => (a.order || 0) - (b.order || 0));
    const tile = (b) => {
      const isActive = b.type === 'active';
      const label = isActive ? `Bin ${b.number}` : bins.binShort(b);
      const name = isActive ? (ctx.setsByNum.get(b.set_num)?.name || '') : b.label;
      const s = sugMap.has(b.id);
      // An active bin only takes what its set still needs.
      const full = !isActive && !!b.full;
      const blocked = (isActive && remFor(b) <= 0) || full;
      return `
        <button type="button" class="tile${s ? ' suggested' : ''}" data-bin="${esc(b.id)}"${q === null || colorId === null || blocked ? ' disabled' : ''}${blocked ? ` title="${full ? 'This bin is full' : 'This set doesn’t need this brick'}"` : ''}>
          <span class="binchip big${isActive ? '' : ' store'}"${bins.chipStyle(b)}>${esc(label)}</span>
          <span class="tilename">${esc(name)}</span>
          ${full ? '<span class="tilebadge full">Full</span>' : ''}
          ${isActive && !blocked && colorId !== null && !st.part.unrec ? `<span class="tilebadge" title="${fmt(remFor(b))} still needed to complete this set"><span aria-hidden="true">${fmt(remFor(b))}</span><span class="sr">needs ${fmt(remFor(b))} more</span></span>` : ''}
        </button>`;
    };

    let note = '';
    if (colorId === null) note = '<p class="hint">Choose a colour first.</p>';
    else if (q === null) note = '<p class="hint">Enter a whole number from 1 to 9,999.</p>';
    else if (partial) {
      const lbl = (id) => { const b = ctx.bins.find((x) => x.id === id); return b.type === 'active' ? `Bin ${b.number}` : b.label; };
      note = `<p class="hint">${sug.dest.map((d) => `${fmt(d.qty)} → ${esc(lbl(d.binId))}`).join(', ')}. Tap a storage bin for the ${fmt(sug.leftover)} left over${st.part.cat_id != null ? ` (it will be remembered for “${esc(refdata.categoryName(st.part.cat_id))}”)` : ''}.</p>`;
    } else if (split) {
      const lbl = (id) => { const b = ctx.bins.find((x) => x.id === id); return b.type === 'active' ? `Bin ${b.number}` : b.label; };
      note = `<p class="hint">Suggested split: ${sug.dest.map((d) => `${fmt(d.qty)} → ${esc(lbl(d.binId))}`).join(', ')}. <button type="button" class="linkbtn" id="useSplit">Use this split</button></p>`;
    } else if (sug?.needsRule && st.part && !st.part.unrec && bins.ruleBinId(ctx, st.part)) {
      const fb = ctx.bins.find((x) => x.id === bins.ruleBinId(ctx, st.part));
      note = `<p class="hint">${esc(fb?.label || 'The usual bin')} is full. Choose another storage bin and the app will use it from now on.</p>`;
    } else if (sug?.needsRule) {
      note = `<p class="hint">No storage rule for this part yet. Tap a storage bin and the app will remember it for ${st.part.cat_id != null ? `every part in “${esc(refdata.categoryName(st.part.cat_id))}”` : 'this part'}.</p>`;
    }
    const addTile = st.part.unrec ? '' : `
        <button type="button" class="tile addtile" data-addbin="1">
          <span class="binchip big addchip" aria-hidden="true">+</span>
          <span class="tilename">Add bin</span>
        </button>`;
    // Preferred bins come first (the suggestion, in the order it fills them), then the other bins
    // that can take this brick, and bins that can’t (set doesn’t need it, storage full) go last.
    const isBlocked = (b) => (b.type === 'active' && remFor(b) <= 0) || (b.type === 'storage' && !!b.full);
    let ordered = [...active, ...storage];
    if (colorId !== null && !st.part.unrec) {
      const sugOrder = (sug?.dest || []).map((d) => d.binId);
      const rank = (b) => {
        const si = sugOrder.indexOf(b.id);
        if (si >= 0) return si;
        if (isBlocked(b)) return 1000;
        return b.type === 'active' ? 100 : 200;
      };
      ordered = ordered.map((b, i) => ({ b, i, r: rank(b) })).sort((x, y) => x.r - y.r || x.i - y.i).map((x) => x.b);
    }
    box.innerHTML = `${sugButton()}${note}<div class="tiles">${ordered.map(tile).join('')}${addTile}</div>`;
    const sb = box.querySelector('.sugbtn');
    const first = box.querySelector('.tile');
    if (sb && first) sb.style.height = `${first.offsetHeight}px`; // same height as the tiles below
  }

  // Create a storage bin without leaving the Log screen, with the same dialog as the Store screen
  // (name, short name, colour, sorting rule). The new bin is shown but not chosen.
  async function addBinFlow() {
    const { editBinDialog } = await import('./bins.js');
    const made = await editBinDialog(null, await bins.loadContext(), []);
    if (!made) return;
    await refreshInfo();
    renderDest();
    toast('Added the storage bin.');
  }

  async function commit(items, { keep = 0 } = {}) {
    if (st.saving) return;
    const q = qty();
    if (q === null || colorId === null || !st.part) return;
    st.saving = true;
    try {
      const part = st.part;
      for (const it of items) {
        const b = info.ctx.bins.find((x) => x.id === it.binId);
        if (b?.type !== 'active') continue;
        const e = (info.neededBy.get(part.part_num) || []).find((x) => x.bin.id === b.id && x.colorId === colorId);
        if (!e || e.rem < it.qty) { toast(`Bin ${b.number} doesn’t need that many.`); return; }
      }
      const suggestedStore = part.unrec ? null : bins.resolveStorage(info.ctx, part, colorId);
      const rulesBefore = await bins.rulesSnapshot();
      const before = { comp: { ...st.comp }, part, colorId, qty: st.qtyText, flags: { ...st.flags }, note: st.note };
      if (refdata.companionKind(part) === 'tyre' && st.comp.on && !st.comp.part) { toast('Choose the tyre first.'); return; }
      let receipt = await bins.saveToBins({ part, color: colorOf(colorId), flags: st.flags, note: st.note.trim(), items });
      const kind = refdata.companionKind(part);
      const glassPart = kind && st.comp.on ? st.comp.part : null;
      const wordC = kind === 'tyre' ? 'Tyre' : 'Glass';
      let glassNote = '';
      if (glassPart && colorOf(st.comp.colorId)) {
        const gItems = [];
        let skipped = 0;
        for (const it of items) {
          const b = info.ctx.bins.find((x) => x.id === it.binId);
          let binId = it.binId;
          if (b?.type === 'active') {
            const e = (info.neededBy.get(glassPart.part_num) || []).find((x) => x.bin.id === b.id && x.colorId === st.comp.colorId);
            if (!e || e.rem < it.qty) binId = bins.resolveStorage(info.ctx, glassPart, st.comp.colorId); // the set doesn’t need it: store it
          }
          if (binId) gItems.push({ binId, qty: it.qty }); else skipped += it.qty;
        }
        if (gItems.length) {
          const gr = await bins.saveToBins({ part: glassPart, color: colorOf(st.comp.colorId), flags: { sticker: false, printed: false, other: false }, note: '', items: gItems });
          receipt = { log: [...receipt.log, ...gr.log], inv: [...receipt.inv, ...gr.inv] };
        }
        glassNote = skipped ? ` ${wordC} for ${fmt(skipped)} has no bin yet, so log it separately.` : ` ${wordC} saved too.`;
      }
      offerUndo(async () => {
        await bins.undoSave(receipt, rulesBefore);
        await refreshInfo();
        Object.assign(st, { comp: before.comp, part: before.part, qtyText: before.qty, flags: before.flags, note: before.note, sugOpen: true });
        await chooseColor(before.colorId);
        onUndo?.();
        renderTop();
        toast('Undone. Choose the right bin.');
      });
      const where = items.map((it) => {
        const b = info.ctx.bins.find((x) => x.id === it.binId);
        return `${fmt(it.qty)} in ${b?.type === 'active' ? `Bin ${b.number}` : b?.label || 'storage'}`;
      }).join(', ');
      let extra = '';
      const stores = items.map((it) => info.ctx.bins.find((x) => x.id === it.binId)).filter((b) => b && b.type === 'storage' && !b.locked);
      const target = stores.length === 1 ? stores[0] : null;
      if (target && !part.unrec) {
        extra = await bins.learnStorage({
          part, chosenId: target.id, suggestedId: suggestedStore, ctx: info.ctx, colorId,
          catName: part.cat_id != null ? refdata.categoryName(part.cat_id) : '',
        });
      }
      if (glassPart && refdata.companionKind(part) === 'tyre') {
        const m = (await db.getSetting('wheelTyres')) || {};
        await db.setSetting('wheelTyres', { ...m, [part.part_num]: glassPart.part_num });
      }
      toast(`Saved to ${where}.${glassNote}${extra}`);
      await refreshInfo();
      if (keep > 0) {
        // Only part of the quantity fitted in that bin: keep the brick in the panel for the rest.
        st.qtyText = String(keep);
        renderTop();
        const b0 = info.ctx.bins.find((x) => x.id === items[0].binId);
        await notify({
          title: `${fmt(keep)} still to place`,
          body: `${b0?.type === 'active' ? `Bin ${b0.number}` : 'That bin'} only needed ${fmt(items[0].qty)}, so ${fmt(items[0].qty)} ${items[0].qty === 1 ? 'was' : 'were'} saved there. The other ${fmt(keep)} need to go in a different bin — choose one now.`,
        });
        await celebrate();
        return;
      }
      st.part = null;
      st.qtyText = '1';
      st.note = '';
      st.flags = { sticker: false, printed: false, other: false };
      renderTop();
      onSaved?.();
      await celebrate();
    } catch (e) {
      toast(e.message || 'Could not save.');
    } finally {
      st.saving = false;
    }
  }

  el.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-bin],[data-flag],[data-usecolor],#changePart,#colorBtn,#showSug,#glassToggle,#glassColorBtn,#tyreBtn,[data-addbin],#qtyMinus,#qtyPlus,#useSplit');
    if (!t) return;
    if (t.dataset.addbin) { await addBinFlow(); return; }
    if (t.dataset.bin) {
      const sug = suggest();
      const b = info.ctx.bins.find((x) => x.id === t.dataset.bin);
      if (sug && sug.needsRule && sug.allocations.length && b?.type === 'storage') {
        await commit([...sug.dest, { binId: b.id, qty: sug.leftover }]); // active bins as suggested, the rest here
      } else if (b?.type === 'active') {
        const e = (info.neededBy.get(st.part.part_num) || []).find((x) => x.bin.id === b.id && x.colorId === colorId);
        const room = e ? Math.max(0, e.rem) : 0;
        if (room <= 0) { toast('That set doesn’t need this piece.'); return; }
        const take = Math.min(qty(), room);
        await commit([{ binId: b.id, qty: take }], { keep: qty() - take });
      } else {
        await commit([{ binId: t.dataset.bin, qty: qty() }]);
      }
      return;
    }
    if (t.dataset.usecolor !== undefined) { st.sugOpen = false; await chooseColor(Number(t.dataset.usecolor)); renderTop(); return; }
    if (t.dataset.flag) {
      st.flags[t.dataset.flag] = !st.flags[t.dataset.flag];
      renderTop();
      return;
    }
    switch (t.id) {
      case 'showSug': st.sugOpen = true; renderTop(); break;
      case 'glassToggle': st.comp.on = !st.comp.on; renderTop(); break;
      case 'tyreBtn': { const t = await chooseTyre(); if (t) { st.comp.part = t; renderTop(); } break; }
      case 'glassColorBtn': {
        const id = await pickColor(st.comp.colorId, { swatch: true });
        if (id !== null) { st.comp.colorId = id; renderTop(); }
        break;
      }
      case 'changePart': st.part = null; renderTop(); onChangePart?.(); break;
      case 'colorBtn': {
        const id = await pickColor(undefined, { swatch: true });
        if (id !== null) { st.sugOpen = false; await chooseColor(id); renderTop(); }
        break;
      }
      case 'qtyMinus': case 'qtyPlus': {
        const n = (qty() ?? 1) + (t.id === 'qtyPlus' ? 1 : -1);
        st.qtyText = String(Math.min(9999, Math.max(1, n)));
        el.querySelector('#qty').value = st.qtyText;
        renderDest();
        break;
      }
      case 'useSplit': { const s = suggest(); if (s) await commit(s.dest); break; }
      default: break;
    }
  });
  el.addEventListener('input', (e) => {
    if (e.target.id === 'qty') { st.qtyText = e.target.value; renderDest(); }
    else if (e.target.id === 'note') st.note = e.target.value;
  });

  return {
    async setPart(part) {
      hideUndo();
      st.part = part;
      const kind = refdata.companionKind(part);
      const wheelTyres = kind === 'tyre' ? ((await db.getSetting('wheelTyres')) || {}) : {};
      const known = kind === 'tyre' && wheelTyres[part.part_num] !== undefined ? refdata.ref.byNum.get(String(wheelTyres[part.part_num]).toLowerCase()) : undefined;
      st.comp = {
        on: (kind === 'glass' && !!part.assembly) || known !== undefined, // a camera hit on an assembled part means the glass is fitted
        colorId: kind === 'tyre' ? refdata.BLACK : refdata.CLEAR_GLASS,
        part: kind === 'glass' ? refdata.glassFor(part.part_num) : known === undefined ? null : { part_num: refdata.ref.parts[known][0], name: refdata.ref.parts[known][1], cat_id: refdata.ref.parts[known][2] },
      };
      st.sugOpen = true;
      st.qtyText = '1';
      st.note = '';
      st.flags = { sticker: false, printed: false, other: false };
      await refreshInfo();
      renderTop();
    },
    clear() { st.part = null; renderTop(); },
    get part() { return st.part; },
  };
}
