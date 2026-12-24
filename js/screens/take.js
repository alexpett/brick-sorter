// Take mode on the Log screen: find a brick you are looking for, see everywhere it is stored, and set how
// many to take from each place. Nothing changes until "Take"; then each line goes down by that amount.
import * as db from '../db.js';
import * as bins from '../bins.js';
import * as refdata from '../data.js';
import { esc, fmt, toast } from '../ui.js';
import { info, refreshInfo, thumb, offerUndo, pickColor } from './sorter.js';

const safe = (rgb) => (/^[0-9a-f]{6}$/i.test(rgb || '') ? rgb : '999999');

export function createTaker(el, { onDone, onChangePart } = {}) {
  const st = { part: null, rows: [], take: new Map(), colour: null, flags: new Set(), open: new Set() }; // take: line id -> how many; open: bin ids expanded
  el.classList.add('taker');
  el.hidden = true;

  // Every stored line of this part (and other moulds of the same piece), outside the sets being built.
  function collect(part) {
    const ctx = info.ctx;
    const byId = new Map(ctx.bins.map((b) => [b.id, b]));
    const key = refdata.looseKey(part.name);
    const mine = []; const alike = [];
    for (const lines of ctx.byBin.values()) {
      for (const l of lines) {
        const b = byId.get(l.bin_id);
        if (!b || b.deleted || b.type === 'active' || !(l.qty > 0)) continue;
        const row = { line: l, bin: b, label: bins.binLabel(b, ctx.setsByNum) };
        if (l.part_num === part.part_num) mine.push(row);
        else if (key && refdata.looseKey(l.name) === key) alike.push(row);
      }
    }
    const order = (a, b) => String(a.line.color_name).localeCompare(b.line.color_name) || b.line.qty - a.line.qty;
    return { mine: mine.sort(order), alike: alike.sort(order) };
  }

  function rowHtml(r) {
    const l = r.line; const n = st.take.get(l.id) || 0;
    return `<li class="takerow${n ? ' on' : ''}" data-line="${esc(l.id)}">
      <span class="pinfo">
        <span class="pname"><span class="swatch${/^Trans/i.test(l.color_name) ? ' trans' : ''}" style="--c:#${esc(safe(l.rgb))}"></span>${esc(l.color_name)}${l.part_num !== st.part.part_num ? ` · ${esc(l.part_num)}` : ''}</span>
        <span class="pmeta"><strong>${fmt(l.qty)}</strong> ${l.qty === 1 ? 'brick' : 'bricks'}${l.note ? ` · <em>${esc(l.note)}</em>` : ''}</span>
      </span>
      <span class="takectl">
        <span class="stepper pickstep" role="group" aria-label="How many to take">
          <button type="button" data-d="-1" aria-label="One fewer">−</button>
          <input type="number" inputmode="numeric" min="0" max="${l.qty}" step="1" value="${n}" aria-label="Number to take from ${esc(r.label)}">
          <button type="button" data-d="1" aria-label="One more">+</button>
        </span>
        <button type="button" class="btn small lozenge" data-all>All</button>
      </span>
    </li>`;
  }

  const FLAGS = [['sticker', 'Sticker'], ['printed', 'Printed'], ['other', 'Other']];
  const visible = (rows) => rows.filter((r) => (st.colour === null || r.line.color_id === st.colour) && (!st.flags.size || [...st.flags].some((f) => r.line[f])));

  // One heading per storage bin (icon, name, how many); tap it to open the bricks inside.
  function groupsHtml(rows, pre) {
    const by = new Map();
    for (const r of rows) { if (!by.has(r.bin.id)) by.set(r.bin.id, { bin: r.bin, label: r.label, rows: [] }); by.get(r.bin.id).rows.push(r); }
    const groups = [...by.values()].sort((x, y) => (x.bin.type === 'storage' ? 0 : 1) - (y.bin.type === 'storage' ? 0 : 1) || (x.bin.order ?? 0) - (y.bin.order ?? 0) || String(x.label).localeCompare(y.label));
    return groups.map((g) => {
      const n = g.rows.reduce((a, r) => a + r.line.qty, 0);
      const picked = g.rows.reduce((a, r) => a + (st.take.get(r.line.id) || 0), 0);
      const open = groups.length === 1 || st.open.has(pre + g.bin.id) || picked > 0;
      return `<div class="takegroup">
        <button type="button" class="card binrow pickgroup" data-tg="${esc(pre + g.bin.id)}" aria-expanded="${open}">
          <span class="binchip big${g.bin.type === 'storage' ? ' store' : ''}"${bins.chipStyle(g.bin)}>${esc(g.bin.type === 'active' ? `Bin ${g.bin.number}` : bins.binShort(g.bin))}</span>
          <div class="cardtext"><div class="cardname">${esc(g.label)}</div><div class="cardmeta">${fmt(n)} ${n === 1 ? 'brick' : 'bricks'}${picked ? ` · <strong>taking ${fmt(picked)}</strong>` : ''}</div></div>
          <span class="chev" aria-hidden="true">${open ? '⌄' : '›'}</span>
        </button>
        ${open ? `<ul class="parts takelist">${g.rows.map(rowHtml).join('')}</ul>` : ''}
      </div>`;
    }).join('');
  }

  function draw() {
    const mine = visible(st.rows.mine); const alike = visible(st.rows.alike);
    const total = [...st.take.values()].reduce((a, b) => a + b, 0);
    const have = mine.reduce((n, r) => n + r.line.qty, 0);
    const colours = new Map();
    for (const r of [...st.rows.mine, ...st.rows.alike]) { const c = colours.get(r.line.color_id) || { n: 0, name: r.line.color_name, rgb: r.line.rgb }; c.n += r.line.qty; colours.set(r.line.color_id, c); }
    const cur = st.colour === null ? null : colours.get(st.colour);
    const all = [...st.rows.mine, ...st.rows.alike];
    const anyFlags = all.some((r) => r.line.sticker || r.line.printed || r.line.other);
    st.colours = colours;
    el.innerHTML = `
      <div class="selpart">
        ${thumb(st.part.part_num, null)}
        <span class="pinfo"><span class="pname">${esc(st.part.name)}</span><span class="pmeta">${esc(st.part.part_num)}</span></span>
        <button type="button" class="btn small lozenge" id="takeChange">Change</button>
      </div>
      ${colours.size > 1 || cur || anyFlags || st.flags.size ? `<div class="takefilters"><button type="button" class="btn small lozenge redout" id="takeColour">${cur ? `<span class="swatch${/^Trans/i.test(cur.name) ? ' trans' : ''}" style="--c:#${esc(safe(cur.rgb))}"></span>${esc(cur.name)}` : 'Colour'}</button>${cur ? '<button type="button" class="btn small" id="takeColourClear">Clear</button>' : ''}${FLAGS.filter(([k]) => anyFlags || st.flags.has(k)).map(([k, n]) => `<button type="button" class="chip" data-flag="${k}" aria-pressed="${st.flags.has(k)}">${n}</button>`).join('')}</div>` : ''}
      ${mine.length ? `<h3 class="takehead">In storage · ${fmt(have)} ${have === 1 ? 'brick' : 'bricks'}</h3>${groupsHtml(mine, 'm:')}`
        : `<p class="empty">${st.colour === null && !st.flags.size ? 'None of this brick is in storage.' : 'Nothing matches that filter.'}</p>`}
      ${alike.length ? `<h3 class="takehead">Other versions of this brick</h3><p class="hint">Same piece under another part number. Nothing is chosen for you.</p>${groupsHtml(alike, 'a:')}` : ''}
      ${mine.length || alike.length ? `<button type="button" class="btn primary block" id="takeGo" ${total ? '' : 'disabled'}>${total ? `Take ${fmt(total)} ${total === 1 ? 'brick' : 'bricks'}` : 'Choose how many to take'}</button>` : ''}`;
  }

  const rowOf = (id) => [...st.rows.mine, ...st.rows.alike].find((r) => r.line.id === id);
  function setTake(id, n) {
    const r = rowOf(id); if (!r) return;
    const v = Math.max(0, Math.min(r.line.qty, Number.isFinite(n) ? Math.trunc(n) : 0));
    if (v) st.take.set(id, v); else st.take.delete(id);
    // update in place so the keyboard and scroll position stay put
    const li = el.querySelector(`.takerow[data-line="${CSS.escape(id)}"]`);
    const hd = li?.closest('.takegroup');
    if (li) { li.classList.toggle('on', v > 0); const inp = li.querySelector('input'); if (document.activeElement !== inp) inp.value = v; }
    if (hd) {
      const picked = [...hd.querySelectorAll('.takerow')].reduce((a, x) => a + (st.take.get(x.dataset.line) || 0), 0);
      const meta = hd.querySelector('.cardmeta'); const base = meta.textContent.split(' · taking')[0];
      meta.innerHTML = `${esc(base)}${picked ? ` · <strong>taking ${fmt(picked)}</strong>` : ''}`;
    }
    const total = [...st.take.values()].reduce((a, b) => a + b, 0);
    const go = el.querySelector('#takeGo');
    if (go) { go.disabled = !total; go.textContent = total ? `Take ${fmt(total)} ${total === 1 ? 'brick' : 'bricks'}` : 'Choose how many to take'; }
  }

  el.addEventListener('click', async (e) => {
    if (e.target.closest('#takeChange')) { onChangePart?.(); return; }
    const fl = e.target.closest('[data-flag]');
    if (fl) { const k = fl.dataset.flag; if (st.flags.has(k)) st.flags.delete(k); else st.flags.add(k); st.take = new Map(); draw(); return; }
    if (e.target.closest('#takeColourClear')) { st.colour = null; st.take = new Map(); draw(); return; }
    if (e.target.closest('#takeColour')) {
      const only = new Map([...st.colours].map(([cid, c]) => [cid, c.n]));
      const r = await pickColor(st.colour, { only, swatch: true, clearLabel: 'Show all colours', title: 'Colour Wall · in storage' });
      if (r === null) return;
      st.colour = r === 'clear' ? null : r; st.take = new Map(); draw();
      return;
    }
    const tg = e.target.closest('[data-tg]');
    if (tg) { const id = tg.dataset.tg; if (st.open.has(id)) st.open.delete(id); else st.open.add(id); draw(); return; }
    const li = e.target.closest('.takerow');
    if (li) {
      const id = li.dataset.line; const cur = st.take.get(id) || 0;
      const d = e.target.closest('[data-d]');
      if (d) setTake(id, cur + Number(d.dataset.d));
      else if (e.target.closest('[data-all]')) setTake(id, rowOf(id).line.qty);
      return;
    }
    if (e.target.closest('#takeGo')) await commit();
  });
  el.addEventListener('input', (e) => {
    const li = e.target.closest('.takerow');
    if (li && e.target.matches('input')) setTake(li.dataset.line, e.target.value === '' ? 0 : Number(e.target.value));
  });

  async function commit() {
    const picks = [...st.take].map(([id, n]) => [rowOf(id), n]).filter(([r, n]) => r && n > 0);
    if (!picks.length) return;
    const before = await bins.snapshotAll();
    const now = new Date().toISOString();
    for (const [r, n] of picks) {
      // always from the stored line as it is now, in case it changed since the page drew
      const cur = await db.get('inventory', r.line.id);
      if (!cur || cur.deleted) continue;
      const left = Math.max(0, cur.qty - n);
      await db.put('inventory', left ? { ...cur, qty: left, updated: now } : { ...cur, qty: 0, deleted: true, updated: now });
    }
    const total = picks.reduce((a, [, n]) => a + n, 0);
    const where = picks.map(([r, n]) => `${n} from ${r.label} (${Math.max(0, r.line.qty - n)} left)`).join(', ');
    await refreshInfo();
    toast(`Took ${fmt(total)} × ${st.part.name}: ${where}.`);
    offerUndo(async () => { await bins.restoreSnapshot(before); await refreshInfo(); toast('Put back.'); onDone?.(); }, 'Undo last take');
    onDone?.();
  }

  return {
    setPart(part) {
      st.part = part; st.take = new Map(); st.colour = null; st.flags = new Set(); st.open = new Set(); st.rows = collect(part);
      el.hidden = false; draw();
    },
    clear() { st.part = null; st.take = new Map(); el.hidden = true; el.innerHTML = ''; },
    get part() { return st.part; },
  };
}
