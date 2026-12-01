/* Watch Dog — offline-first, single-user time clock PWA.
 * Data lives in localStorage/IndexedDB on this device, optionally synced to the user's Google Drive.
 */
(() => {
  'use strict';
  const APP_VERSION = '2.1.0';
  const APP_UPDATED = 'Nov 29, 2026';

  // ---------- Storage ----------
  const KEY = 'timeclock.v1';
  const DEFAULT_SETTINGS = {
    name: '', employer: '', position: '',
    rate: 0, currency: '$', otWeekly: 40, ptoRate: 0.5, ptoStart: 0,
    weekStart: 0, rounding: 0, hoursFmt: 'hm', clock24: false,
    benefitsOn: true, benefitsHours: 40, benefitsCost: 0, benefitsPer: 'month',
    warnHours: 12, mileRate: 0.70,
    retireOn: true, retirePct: 6, matchPct: 100, matchCap: 6,
  };
  let state = load();

  function load() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { s = null; }
    if (!s || !Array.isArray(s.entries)) s = { entries: [], settings: {}, meta: {} };
    s.settings = Object.assign({}, DEFAULT_SETTINGS, s.settings || {});
    s.meta = s.meta || {};
    s.entries = s.entries.filter(validEntry).map(normEntry);
    s.pto = (Array.isArray(s.pto) ? s.pto : []).map(normPto).filter(Boolean);
    s.expenses = (Array.isArray(s.expenses) ? s.expenses : []).map(normExp).filter(Boolean);
    s.holidays = (Array.isArray(s.holidays) ? s.holidays : []).map(normHol).filter(Boolean);
    s.deleted = s.deleted && typeof s.deleted === 'object' ? s.deleted : {}; // id -> time deleted (for sync)
    s.undo = Array.isArray(s.undo) ? s.undo : [];                          // recent punch changes (this device only)
    return s;
  }
  /** Mark a record as changed now (used to merge with other devices). */
  const stamp = (r) => { r.updated = Date.now(); return r; };
  const tombstone = (id) => { state.deleted[id] = Date.now(); };
  // function declarations (hoisted) because load() runs before this point
  function isDay(d) { return /^\d{4}-\d{2}-\d{2}$/.test(d || ''); }
  function str(v) { return typeof v === 'string' ? v : ''; }
  /** A day of PTO used: { id, day: 'YYYY-MM-DD', ms, note } */
  function normPto(p) {
    if (!p || !isDay(p.day) || !(Number(p.ms) > 0)) return null;
    return { id: p.id || uid(), day: p.day, ms: Number(p.ms), note: str(p.note), updated: Number(p.updated) || 0 };
  }
  /** Mileage or expense: { id, day, kind: 'miles'|'expense', miles, amount, vendor, note, photoId } */
  function normExp(x) {
    if (!x || !isDay(x.day) || (x.kind !== 'miles' && x.kind !== 'expense')) return null;
    return { id: x.id || uid(), day: x.day, kind: x.kind, miles: Math.max(0, Number(x.miles) || 0), amount: Math.max(0, Number(x.amount) || 0),
      vendor: str(x.vendor), note: str(x.note), photoId: str(x.photoId), updated: Number(x.updated) || 0 };
  }
  /** An (unpaid) holiday: { id, day, name } */
  function normHol(x) {
    if (!x || !isDay(x.day)) return null;
    return { id: x.id || uid(), day: x.day, name: str(x.name) || 'Holiday', updated: Number(x.updated) || 0 };
  }
  function save(opts) {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch (e) { toast('Could not save — storage is full or blocked.'); }
    if (!(opts && opts.noSync)) scheduleSync();
  }
  function validEntry(e) { return e && Number.isFinite(e.start); }
  function normEntry(e) {
    return {
      id: e.id || uid(),
      start: e.start,
      end: Number.isFinite(e.end) ? e.end : null,
      breakMs: Math.max(0, Number(e.breakMs) || 0),
      breakStart: Number.isFinite(e.breakStart) ? e.breakStart : null,
      note: typeof e.note === 'string' ? e.note : '',
      updated: Number(e.updated) || 0,
    };
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  const S = () => state.settings;

  // ---------- Date helpers ----------
  const MIN = 60000, HOUR = 3600000, DAY = 86400000;
  const startOfDay = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const addDays = (t, n) => { const d = new Date(t); d.setDate(d.getDate() + n); return d.getTime(); };
  const addMonths = (t, n) => { const d = new Date(t); d.setDate(1); d.setMonth(d.getMonth() + n); return d.getTime(); };
  function startOfWeek(t) {
    const d = new Date(startOfDay(t));
    const diff = (d.getDay() - Number(S().weekStart) + 7) % 7;
    d.setDate(d.getDate() - diff);
    return d.getTime();
  }
  const startOfMonth = (t) => { const d = new Date(startOfDay(t)); d.setDate(1); return d.getTime(); };
  const startOfQuarter = (t) => { const d = new Date(startOfMonth(t)); d.setMonth(Math.floor(d.getMonth() / 3) * 3); return d.getTime(); };
  const startOfYear = (t) => { const d = new Date(startOfDay(t)); d.setMonth(0, 1); return d.getTime(); };
  const pad = (n) => String(n).padStart(2, '0');
  const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const toLocalInput = (t) => { const d = new Date(t); return `${dayKey(t)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  function fromLocalInput(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(v || '');
    if (!m) return null;
    return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)).getTime();
  }

  // ---------- Formatting ----------
  const fmtTime = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: !S().clock24 });
  const fmtTimeSec = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: !S().clock24 });
  const fmtDate = (t, o) => new Date(t).toLocaleDateString([], o || { month: 'short', day: 'numeric', year: 'numeric' });
  const fmtDow = (t) => new Date(t).toLocaleDateString([], { weekday: 'short' });
  const fmtDowLong = (t) => new Date(t).toLocaleDateString([], { weekday: 'long' });
  function fmtHM(ms) {
    const m = Math.round(Math.max(0, ms) / MIN);
    return `${Math.floor(m / 60)}:${pad(m % 60)}`;
  }
  const fmtDec = (ms) => (Math.max(0, ms) / HOUR).toFixed(2);
  const fmtH = (ms) => (S().hoursFmt === 'dec' ? fmtDec(ms) : fmtHM(ms));
  function fmtClock(ms) {
    const s = Math.floor(Math.max(0, ms) / 1000);
    return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  }
  function fmtMoney(n) {
    return S().currency + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  const fmtMiles = (n) => (Math.round(n * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 });
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- Time math ----------
  function roundTs(t) {
    const r = Number(S().rounding);
    if (!r) return t;
    const step = r * MIN;
    return Math.round(t / step) * step;
  }
  function breakOf(e, now) {
    return e.breakMs + (e.end == null && e.breakStart ? Math.max(0, now - e.breakStart) : 0);
  }
  function durOf(e, now) {
    const s = roundTs(e.start);
    const en = e.end == null ? now : roundTs(e.end);
    return Math.max(0, en - s - breakOf(e, now));
  }
  const openEntry = () => state.entries.find((e) => e.end == null) || null;
  const sorted = () => state.entries.slice().sort((a, b) => a.start - b.start);

  /** Allocate weekly overtime across entries, chronologically within each week. Returns Map id -> otMs. */
  function computeOT(now) {
    const thr = Number(S().otWeekly) * HOUR;
    const out = new Map();
    if (!(thr > 0)) return out;
    const cum = new Map();
    for (const e of sorted()) {
      const wk = startOfWeek(e.start);
      const before = cum.get(wk) || 0;
      const after = before + durOf(e, now);
      cum.set(wk, after);
      const ot = Math.max(0, after - thr) - Math.max(0, before - thr);
      if (ot > 0) out.set(e.id, ot);
    }
    return out;
  }

  function summarize(from, to, now) {
    now = now || Date.now();
    const otMap = computeOT(now);
    const list = sorted().filter((e) => e.start >= from && e.start < to);
    let total = 0, ot = 0, brk = 0;
    const days = new Set();
    const rows = list.map((e) => {
      const d = durOf(e, now), o = otMap.get(e.id) || 0;
      total += d; ot += o; brk += breakOf(e, now);
      if (d > 0) days.add(dayKey(e.start));
      return { e, dur: d, ot: o, brk: breakOf(e, now) };
    });
    const reg = total - ot;
    const rate = Number(S().rate) || 0;
    // Overtime is paid at the normal rate (no premium) and also banks PTO.
    // PTO used is paid at the regular rate but doesn't count toward overtime or benefits.
    const a = dayKey(from), b = dayKey(addDays(to, -1));
    const ptoList = state.pto.filter((p) => p.day >= a && p.day <= b).sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : 0));
    const ptoUsed = ptoList.reduce((acc, p) => acc + p.ms, 0);
    const paid = total + ptoUsed;
    const pay = rate > 0 ? (paid / HOUR) * rate : null;
    const pto = ot * (Number(S().ptoRate) || 0);
    const inRange = (x) => x.day >= a && x.day <= b;
    const byDay = (x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : 0);
    const expList = state.expenses.filter(inRange).sort(byDay);
    const miles = expList.reduce((acc, x) => acc + (x.kind === 'miles' ? x.miles : 0), 0);
    const mileAmt = miles * (Number(S().mileRate) || 0);
    const expAmt = expList.reduce((acc, x) => acc + (x.kind === 'expense' ? x.amount : 0), 0);
    const holList = state.holidays.filter(inRange).sort(byDay);
    // Retirement: your % of gross pay (incl. PTO pay); employer matches matchPct% of it, up to matchCap% of pay.
    let retYou = null, retMatch = null;
    if (pay != null && S().retireOn !== false) {
      const mine = (Number(S().retirePct) || 0) / 100;
      retYou = pay * mine;
      retMatch = pay * Math.min(mine, (Number(S().matchCap) || 0) / 100) * ((Number(S().matchPct) || 0) / 100);
    }
    return { from, to, rows, total, ot, reg, brk, pay, pto, ptoUsed, ptoList, paid, days: days.size, retYou, retMatch, expList, miles, mileAmt, expAmt, reimb: mileAmt + expAmt, holList };
  }

  /** PTO balance just before `cutoff`: starting balance + earned − used. */
  function ptoBalance(cutoff, now) {
    now = now || Date.now();
    const otMap = computeOT(now);
    const k = Number(S().ptoRate) || 0;
    let earned = 0;
    for (const e of state.entries) if (e.start < cutoff) earned += (otMap.get(e.id) || 0) * k;
    const ck = dayKey(cutoff);
    const used = state.pto.filter((p) => p.day < ck).reduce((acc, p) => acc + p.ms, 0);
    const start = (Number(S().ptoStart) || 0) * HOUR;
    return { start, earned, used, balance: start + earned - used };
  }
  const fmtHs = (ms) => (ms < -MIN / 2 ? '−' : '') + fmtH(Math.abs(ms));

  /**
   * Benefits deal: each week, coverage = hours worked / full-coverage hours (max 100%).
   * A period includes the weeks that start inside it. Returns null when tracking is off.
   */
  function benefitsOn() { return S().benefitsOn !== false && Number(S().benefitsHours) > 0; }
  function weeklyBenefitCost() {
    const c = Number(S().benefitsCost) || 0;
    return S().benefitsPer === 'week' ? c : (c * 12) / 52;
  }
  function benefitWeek(w, now) {
    const thr = Number(S().benefitsHours) * HOUR;
    const hrs = summarize(w, addDays(w, 7), now).total;
    const pct = Math.min(1, hrs / thr);
    const wc = weeklyBenefitCost();
    return { w, hrs, pct, future: w > now, employer: wc * pct, you: wc * (1 - pct), left: Math.max(0, thr - hrs) };
  }
  function benefitWeeks(from, to, now) {
    if (!benefitsOn()) return null;
    now = now || Date.now();
    let weeks = [];
    for (let w = startOfWeek(from); w < to; w = addDays(w, 7)) if (w >= from) weeks.push(w);
    if (!weeks.length) weeks = [startOfWeek(from)];
    const rows = weeks.map((w) => benefitWeek(w, now));
    const past = rows.filter((r) => !r.future);
    const hasCost = (Number(S().benefitsCost) || 0) > 0;
    return {
      rows, hasCost,
      avg: past.length ? past.reduce((a, r) => a + r.pct, 0) / past.length : 0,
      employer: past.reduce((a, r) => a + r.employer, 0),
      you: past.reduce((a, r) => a + r.you, 0),
      full: past.filter((r) => r.pct >= 1).length,
      counted: past.length,
    };
  }
  function otRuleText() {
    const s = S();
    if (!(Number(s.otWeekly) > 0)) return 'None';
    return `After ${s.otWeekly} h/wk: regular pay + ${s.ptoRate} h PTO per OT hour`;
  }
  const pctStr = (x) => `${Math.round(x * 100)}%`;
  function benefitRuleText() {
    const h = S().benefitsHours;
    return `Coverage per week = hours worked ÷ ${h} h, up to 100%.`;
  }

  // ---------- UI helpers ----------
  const $ = (id) => document.getElementById(id);
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }
  function vibrate() { try { navigator.vibrate && navigator.vibrate(30); } catch (e) { /* ignore */ } }

  let currentView = 'clock';
  function showView(v) {
    currentView = v;
    document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === 'view-' + v));
    document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
    try { sessionStorage.setItem('tc.view', v); } catch (e) { /* ignore */ }
    render();
    window.scrollTo(0, 0);
  }
  function render() {
    if (currentView === 'clock') renderClock();
    else if (currentView === 'sheet') renderSheet();
    else if (currentView === 'reports') renderReports();
    else if (currentView === 'stats') renderStats();
    else if (currentView === 'settings') renderSettings();
  }

  // ---------- Undo (per punch entry, for 30 minutes) ----------
  const UNDO_MS = 30 * MIN;
  const UNDO_LABEL = { in: 'clock in', out: 'clock out', brk: 'break', brkEnd: 'end of break', edit: 'edit', add: 'new entry', del: 'delete' };
  function pushUndo(entryId, kind, before) {
    state.undo.push({ id: uid(), entryId, kind, ts: Date.now(), before: before ? JSON.parse(JSON.stringify(before)) : null });
    pruneUndo();
  }
  function pruneUndo() { const cut = Date.now() - UNDO_MS; state.undo = state.undo.filter((u) => u.ts >= cut); }
  function latestUndo(entryId) {
    const cut = Date.now() - UNDO_MS;
    for (let i = state.undo.length - 1; i >= 0; i--) { const u = state.undo[i]; if (u.entryId === entryId && u.ts >= cut) return u; }
    return null;
  }
  function undoBtn(entryId) {
    const u = latestUndo(entryId);
    if (!u) return '';
    const left = Math.max(1, Math.ceil((u.ts + UNDO_MS - Date.now()) / MIN));
    return `<button type="button" class="undo-btn" data-undo="${u.id}" title="Available for ${left} more min">Undo ${UNDO_LABEL[u.kind] || 'change'}</button>`;
  }
  /** Entries deleted in the last 30 minutes (so they can be restored in place). */
  function deletedGhosts(from, to) {
    const out = [];
    const seen = new Set();
    for (let i = state.undo.length - 1; i >= 0; i--) {
      const u = state.undo[i];
      if (seen.has(u.entryId)) continue;
      seen.add(u.entryId);
      if (u.kind === 'del' && u.ts >= Date.now() - UNDO_MS && u.before && u.before.start >= from && u.before.start < to && !state.entries.some((e) => e.id === u.entryId)) out.push(u);
    }
    return out;
  }
  function ghostRow(u, tag) {
    const b = u.before;
    const txt = `Deleted: ${esc(fmtTime(b.start))} → ${b.end == null ? 'open' : esc(fmtTime(b.end))}`;
    return tag === 'li'
      ? `<li class="ghost"><span>${txt}</span><button type="button" class="undo-btn" data-undo="${u.id}">Undo delete</button></li>`
      : `<div class="entry ghost"><span class="times">${txt}</span><span class="dur"><button type="button" class="undo-btn" data-undo="${u.id}">Undo delete</button></span></div>`;
  }
  function doUndo(undoId) {
    const u = state.undo.find((x) => x.id === undoId);
    if (!u || u.ts < Date.now() - UNDO_MS) { toast('Too late to undo'); render(); return; }
    const idx = state.entries.findIndex((e) => e.id === u.entryId);
    if (!u.before) {
      if (idx >= 0) state.entries.splice(idx, 1);
      tombstone(u.entryId);
    } else {
      const restored = stamp(normEntry(u.before));
      if (restored.end == null && state.entries.some((e) => e.end == null && e.id !== restored.id)) { toast('Can’t undo: you’re clocked in on another entry.'); return; }
      if (idx >= 0) state.entries[idx] = restored; else state.entries.push(restored);
      delete state.deleted[u.entryId];
    }
    state.undo = state.undo.filter((x) => x.id !== u.id);
    save();
    vibrate();
    toast(`Undid ${UNDO_LABEL[u.kind] || 'change'}`);
    render();
  }

  // ---------- Clock view ----------
  function renderClock() {
    const now = Date.now();
    $('nowDate').textContent = new Date(now).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    $('nowTime').textContent = fmtTimeSec(now);

    const open = openEntry();
    const punch = $('punchBtn'), brkBtn = $('breakBtn'), status = $('status');
    if (open) {
      punch.textContent = 'Clock Out';
      punch.classList.add('out');
      brkBtn.hidden = false;
      brkBtn.textContent = open.breakStart ? 'End Break' : 'Start Break';
      $('noteWrap').hidden = false;
      const noteInput = $('shiftNote');
      if (document.activeElement !== noteInput) noteInput.value = open.note || '';
      if (open.breakStart) {
        status.textContent = `On break since ${fmtTime(open.breakStart)}`;
        status.className = 'status brk';
        $('shiftTimer').textContent = 'Break ' + fmtClock(now - open.breakStart);
      } else {
        status.textContent = `Clocked in at ${fmtTime(open.start)}${startOfDay(open.start) !== startOfDay(now) ? ' (' + fmtDate(open.start, { month: 'short', day: 'numeric' }) + ')' : ''}`;
        status.className = 'status in';
        $('shiftTimer').textContent = fmtClock(durOf(open, now));
      }
    } else {
      punch.textContent = 'Clock In';
      punch.classList.remove('out');
      brkBtn.hidden = true;
      $('noteWrap').hidden = true;
      const last = sorted().filter((e) => e.end != null).pop();
      status.textContent = last ? `Clocked out at ${fmtTime(last.end)}${startOfDay(last.end) !== startOfDay(now) ? ' on ' + fmtDate(last.end, { weekday: 'short', month: 'short', day: 'numeric' }) : ''}` : 'Not clocked in';
      status.className = 'status out';
      $('shiftTimer').textContent = '';
    }

    const today = summarize(startOfDay(now), addDays(startOfDay(now), 1), now);
    const wk0 = startOfWeek(now);
    const week = summarize(wk0, addDays(wk0, 7), now);
    $('todayTotal').textContent = fmtH(today.total);
    $('weekTotal').textContent = fmtH(week.total);
    $('ptoBal').textContent = fmtHs(ptoBalance(addDays(startOfDay(now), 1), now).balance);

    const thr = Number(S().otWeekly) * HOUR;
    const bar = $('weekBar');
    if (thr > 0) {
      bar.style.width = Math.min(100, (week.total / thr) * 100) + '%';
      bar.classList.toggle('over', week.total > thr);
      $('weekBarLabel').textContent = week.total >= thr
        ? `${fmtH(week.total - thr)} overtime this week → ${fmtH(week.pto)} PTO`
        : `${fmtH(thr - week.total)} until overtime (${S().otWeekly} h)`;
    } else {
      bar.style.width = '0';
      $('weekBarLabel').textContent = '';
    }

    const bw = $('benWrap');
    bw.hidden = !benefitsOn();
    if (benefitsOn()) {
      const b = benefitWeek(wk0, now);
      $('benBar').style.width = (b.pct * 100) + '%';
      $('benBar').classList.toggle('full', b.pct >= 1);
      $('benLabel').textContent = b.pct >= 1
        ? 'Benefits fully covered this week ✓'
        : `Benefits ${pctStr(b.pct)} covered · ${fmtH(b.left)} more for full coverage`;
    }
    $('todayPhotos').innerHTML = photoStrip(dayKey(now));

    const ul = $('todayList');
    const ghosts = deletedGhosts(startOfDay(now), addDays(startOfDay(now), 1)).map((u) => ghostRow(u, 'li')).join('');
    let listHtml;
    if (!today.rows.length && !ghosts) {
      listHtml = '<li class="empty">No punches yet today</li>';
    } else {
      listHtml = today.rows.map(({ e, dur, brk }) =>
        `<li data-id="${e.id}"><span>${esc(fmtTime(e.start))} → ${e.end == null ? '<b>now</b>' : esc(fmtTime(e.end))}${brk >= MIN ? ` <small class="hint">(${Math.round(brk / MIN)}m break)</small>` : ''}${e.note ? `<span class="pnote">${esc(e.note)}</span>` : ''}${undoBtn(e.id)}</span><b>${fmtH(dur)}</b></li>`
      ).join('') + ghosts;
    }
    if (ul._html !== listHtml) { ul.innerHTML = listHtml; ul._html = listHtml; }

    renderWeekSummary(now);
    $('drivePrompt').hidden = !clientId() || !!gMeta() || !!state.meta.drivePromptDismissed;

    // Forgot to clock out?
    const warnH = Number(S().warnHours) || 0;
    const long = open && warnH > 0 && now - open.start > warnH * HOUR;
    $('longWarn').hidden = !long;
    if (long) $('longWarnText').textContent = `You’ve been clocked in for ${fmtHM(now - open.start)} (since ${fmtTime(open.start)}${startOfDay(open.start) !== startOfDay(now) ? ' ' + fmtDate(open.start, { weekday: 'short' }) : ''}). Forgot to clock out?`;
  }

  let punchLock = false;
  function clockIn(at) {
    if (openEntry()) { toast('You are already clocked in.'); return false; }
    const now = Date.now();
    const start = at != null ? at : now;
    if (start > now + MIN) { toast('That clock-in time is in the future.'); return false; }
    const last = sorted().filter((e) => e.end != null).pop();
    if (last && start < last.end) { toast(`That overlaps your last shift (ended ${fmtTime(last.end)}).`); return false; }
    const id = uid();
    state.entries.push({ id, start, end: null, breakMs: 0, breakStart: null, note: '', updated: Date.now() });
    pushUndo(id, 'in', null);
    save();
    toast(`Clocked in at ${fmtTime(start)}`);
    return true;
  }
  function clockOut(at) {
    const open = openEntry();
    if (!open) { toast('You are not clocked in.'); return false; }
    const now = Date.now();
    const end = at != null ? at : now;
    if (end > now + MIN) { toast('That clock-out time is in the future.'); return false; }
    if (end <= open.start) { toast(`Clock out must be after ${fmtTime(open.start)}.`); return false; }
    pushUndo(open.id, 'out', open);
    stamp(open);
    if (open.breakStart) { open.breakMs += Math.max(0, Math.min(end, now) - open.breakStart); open.breakStart = null; }
    const noteEl = $('shiftNote');
    if (document.activeElement === noteEl || noteEl.value.trim() !== (open.note || '')) open.note = noteEl.value.trim();
    open.end = end;
    save();
    toast(`Clocked out at ${fmtTime(end)} — ${fmtH(durOf(open, end))} worked`);
    return true;
  }
  function punch() {
    if (punchLock) return;
    punchLock = true; setTimeout(() => { punchLock = false; }, 900);
    if (openEntry()) clockOut(); else clockIn();
    vibrate();
    render();
  }
  function toggleBreak(want) {
    const open = openEntry();
    if (!open) { toast('You are not clocked in.'); return; }
    const now = Date.now();
    const onBreak = !!open.breakStart;
    if (want === 'start' && onBreak) { toast('Already on break.'); return; }
    if (want === 'end' && !onBreak) { toast('You are not on a break.'); return; }
    pushUndo(open.id, onBreak ? 'brkEnd' : 'brk', open);
    stamp(open);
    if (onBreak) {
      const len = now - open.breakStart;
      open.breakMs += len;
      open.breakStart = null;
      toast(`Break ended (${Math.max(1, Math.round(len / MIN))} min) — back on the clock`);
    } else {
      open.breakStart = now;
      toast('Break started');
    }
    save();
    vibrate();
    render();
  }

  // ---------- Voice ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let activeRec = null;
  function stopListening() { if (activeRec) { try { activeRec.abort(); } catch (e) { /* ignore */ } } }
  /** Listen once; calls onText(finalText) when done. btn gets a listening state. */
  function listen(btn, onText, onInterim) {
    if (!SR) { toast('Voice input is not available here — use the mic key on your keyboard.'); return; }
    if (activeRec) { const same = activeRec._btn === btn; stopListening(); if (same) return; }
    const rec = new SR();
    rec._btn = btn;
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = '';
    rec.onresult = (ev) => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
      }
      if (onInterim) onInterim((finalText + ' ' + interim).trim());
    };
    rec.onerror = (ev) => {
      const msg = {
        'not-allowed': 'Microphone permission was denied. Allow it in your browser settings.',
        'service-not-allowed': 'Voice input is blocked on this device. Use the mic key on your keyboard instead.',
        network: 'This browser needs internet for voice input. Offline, use the mic key on your keyboard instead.',
        'no-speech': 'Didn’t hear anything — try again.',
        'audio-capture': 'No microphone found.',
      }[ev.error];
      if (msg) toast(msg);
    };
    rec.onend = () => {
      btn.classList.remove('listening');
      activeRec = null;
      if (finalText.trim()) onText(finalText.trim());
    };
    try { rec.start(); } catch (e) { toast('Could not start voice input.'); return; }
    activeRec = rec;
    btn.classList.add('listening');
    vibrate();
  }
  function micForField(btn) {
    const el = $(btn.dataset.for);
    const append = btn.dataset.mode === 'append';
    const before = el.value;
    const join = (t) => (append && before.trim() ? before.replace(/\s+$/, '') + ' ' + t : t);
    listen(btn, (t) => {
      const text = append ? t.charAt(0).toUpperCase() + t.slice(1) : t;
      el.value = join(text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, (t) => { el.value = join(t); });
  }

  /** Clock-screen voice commands. */
  function voiceCommand(raw) {
    const t = raw.toLowerCase();
    const P = window.TCParse;
    const timeIn = (txt) => { const x = P.parseTime(txt.replace(/\b(clock|punch|check|sign)(ed|ing)?\s*(me\s*)?(in|out)\b/g, ' ')); return x; };
    const open = openEntry();
    const noteM = /^\s*(?:add\s+(?:a\s+)?)?notes?\b\s*(?:that|:|-)?\s*(.*)$/i.exec(raw);
    if (noteM) {
      if (!open) { toast('Clock in first'); return; }
      const add = noteM[1].trim();
      if (!add) return;
      open.note = (open.note ? open.note.replace(/\s+$/, '') + ' ' : '') + add.charAt(0).toUpperCase() + add.slice(1);
      save(); render(); toast('Note added');
      return;
    }
    if (/\b(end|stop|finish(ed)?|done with|back from|over)\b.*\b(break|lunch)\b|\b(break|lunch)\b.*\b(over|done|finished)\b|\bback to work\b/.test(t)) { toggleBreak('end'); return; }
    if (/\b(start|take|taking|going (on|to)|on|begin)\b.*\b(break|lunch)\b|^\s*(break|lunch)( time)?\s*$/.test(t)) { toggleBreak('start'); return; }
    if (/\b(pto|p\.\s?t\.\s?o|paid time off|vacation|day off|sick day|personal day)\b/i.test(t)) { openPto(null, null, raw); return; }
    if (/\b(miles?|mileage|drove)\b/i.test(t)) { openExp(null, null, 'miles', raw); return; }
    if (/\b(spent|expense|bought|paid for|receipt|purchase)\b|\$\s?\d/i.test(t)) { openExp(null, null, 'expense', raw); return; }
    if (/\bholiday\b/i.test(t)) { openHol(null, window.TCParse.parseDate(raw)); return; }
    const isIn = /\b(clock|punch|check|sign)(ed|ing)?\s*(me\s*)?in\b|\bstart(ing|ed)?\s+(work|my shift|the day|shift)\b/.test(t);
    const isOut = /\b(clock|punch|check|sign)(ed|ing)?\s*(me\s*)?out\b|\b(done|finished|stop(ping)?|quit(ting)?)\b.*\b(work|day|shift)\b|\bend(ing)?\s+(my\s+|the\s+)?(shift|day)\b|\bgoing home\b/.test(t);
    if (isIn || isOut) {
      const tm = timeIn(t);
      if (isIn) {
        const at = tm ? Math.min(P.startTs(startOfDay(Date.now()), tm), Date.now()) : null;
        if (tm && P.startTs(startOfDay(Date.now()), tm) > Date.now() + MIN) { toast('That clock-in time is later than now.'); return; }
        clockIn(at);
      } else {
        const at = tm && open ? P.endTs(open.start, tm) : null;
        clockOut(at);
      }
      vibrate(); render();
      return;
    }
    // Anything else with a time in it: treat as a manual entry
    const p = P.parseEntry(raw);
    if (p.inT) { openEdit(null, null, raw); return; }
    toast(`Didn’t catch that: “${raw}”`);
  }

  // ---------- Weekly summary (shown once a new week starts) ----------
  function renderWeekSummary(now) {
    const card = $('weekSummary');
    const last = addDays(startOfWeek(now), -7);
    const sum = summarize(last, addDays(last, 7), now);
    const any = sum.rows.length || sum.ptoUsed || sum.expList.length;
    const show = any && state.meta.summarySeen !== last;
    card.hidden = !show;
    if (!show) return;
    const ben = benefitWeeks(last, addDays(last, 7), now);
    const items = [
      ['Hours worked', fmtH(sum.total)],
      ['Overtime', sum.ot ? `${fmtH(sum.ot)} → ${fmtH(sum.pto)} PTO` : '0:00'],
      ben ? ['Benefits', pctStr(ben.rows[0].pct) + ' covered'] : null,
      sum.pay != null ? ['Gross pay', fmtMoney(sum.pay)] : null,
      sum.ptoUsed ? ['PTO used', fmtH(sum.ptoUsed)] : null,
      sum.miles ? ['Mileage', `${fmtMiles(sum.miles)} mi · ${fmtMoney(sum.mileAmt)}`] : null,
      sum.expAmt ? ['Expenses', fmtMoney(sum.expAmt)] : null,
      sum.retYou != null ? ['Retirement', `${fmtMoney(sum.retYou)} + ${fmtMoney(sum.retMatch)} match`] : null,
    ].filter(Boolean);
    const html = `<h2>Last week · ${esc(fmtDate(last, { month: 'short', day: 'numeric' }))} – ${esc(fmtDate(addDays(last, 6), { month: 'short', day: 'numeric' }))}</h2>
      <dl class="kv">${items.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
    const body = $('weekSummaryBody');
    if (body._html !== html) { body.innerHTML = html; body._html = html; }
  }

  // ---------- Stats (year to date) ----------
  let statsYear = new Date().getFullYear();
  function renderStats() {
    const now = Date.now();
    const y0 = new Date(statsYear, 0, 1).getTime(), y1 = new Date(statsYear + 1, 0, 1).getTime();
    const thisYear = statsYear === new Date(now).getFullYear();
    const end = thisYear ? addDays(startOfDay(now), 1) : y1;
    $('statsYear').textContent = thisYear ? `${statsYear} · year to date` : String(statsYear);
    $('statsNext').disabled = thisYear;
    const sum = summarize(y0, end, now);
    // benefits: only count weeks since you started using the app
    const firstStart = state.entries.reduce((m, e) => Math.min(m, e.start), Infinity);
    const benFrom = Math.max(y0, isFinite(firstStart) ? startOfWeek(firstStart) : y0);
    const ben = benFrom < end ? benefitWeeks(benFrom, end, now) : null;
    const bal = ptoBalance(end, now);
    // weeks that had any work
    const weeks = new Set(sum.rows.filter((r) => r.dur > 0).map((r) => startOfWeek(r.e.start)));
    const longest = sum.rows.reduce((m, r) => (r.dur > m.dur ? r : m), { dur: 0 });
    const m0 = thisYear ? startOfMonth(now) : null;
    const thisMonth = m0 != null ? summarize(m0, addMonths(m0, 1), now) : null;
    const lastMonth = m0 != null ? summarize(addMonths(m0, -1), m0, now) : null;
    const photos = PH.list.filter((p) => p.day >= dayKey(y0) && p.day < dayKey(y1)).length;
    $('stHours').textContent = fmtH(sum.total);
    $('stPay').textContent = sum.pay != null ? fmtMoney(sum.pay) : '—';
    $('stDays').textContent = sum.days;
    const card = (title, rows) => `<div class="card"><h2>${title}</h2><dl class="kv">${rows.filter(Boolean).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>`;
    let html = '';
    html += card('Time', [
      ['Hours worked', fmtH(sum.total)],
      ['Days worked', String(sum.days)],
      ['Average per day worked', sum.days ? fmtH(sum.total / sum.days) : '—'],
      ['Average per week worked', weeks.size ? fmtH(sum.total / weeks.size) : '—'],
      ['Overtime', fmtH(sum.ot)],
      ['Unpaid breaks', fmtH(sum.brk)],
      longest.dur ? ['Longest shift', `${fmtH(longest.dur)} on ${fmtDate(longest.e.start, { month: 'short', day: 'numeric' })}`] : null,
      thisMonth ? ['This month', fmtH(thisMonth.total)] : null,
      lastMonth ? ['Last month', fmtH(lastMonth.total)] : null,
    ]);
    html += card('Pay & PTO', [
      sum.pay != null ? ['Gross pay', fmtMoney(sum.pay)] : ['Gross pay', 'Add your hourly rate in Settings'],
      ['Paid hours (worked + PTO)', fmtH(sum.paid)],
      ['PTO earned', fmtH(sum.pto)],
      ['PTO used', fmtH(sum.ptoUsed)],
      [thisYear ? 'PTO balance today' : 'PTO balance at year end', fmtHs(bal.balance)],
    ]);
    if (ben) html += card('Benefits', [
      ['Average coverage', ben.counted ? pctStr(ben.avg) : '—'],
      ['Weeks fully covered', `${ben.full} of ${ben.counted}`],
      ben.hasCost ? ['Employer paid', fmtMoney(ben.employer)] : null,
      ben.hasCost ? ['You paid', fmtMoney(ben.you)] : null,
    ]);
    if (sum.retYou != null) html += card('Retirement', [
      ['You put in', fmtMoney(sum.retYou)],
      ['Employer match', fmtMoney(sum.retMatch)],
      ['Total', fmtMoney(sum.retYou + sum.retMatch)],
    ]);
    html += card('Mileage & expenses', [
      ['Miles', fmtMiles(sum.miles)],
      ['Mileage', fmtMoney(sum.mileAmt)],
      ['Expenses', fmtMoney(sum.expAmt)],
      ['Total', fmtMoney(sum.reimb)],
    ]);
    html += card('Other', [
      ['Holidays', String(sum.holList.length)],
      ['Photos', String(photos)],
    ]);
    $('statsCards').innerHTML = html;
    renderWeekChart(thisYear ? now : addDays(y1, -1), now);
  }

  /** Bar chart: hours per week for the 12 weeks ending at `endT`, with the overtime line. */
  function renderWeekChart(endT, now) {
    const lastW = startOfWeek(endT);
    const data = [];
    for (let i = 11; i >= 0; i--) {
      const w = addDays(lastW, -7 * i);
      data.push({ w, hrs: summarize(w, addDays(w, 7), now).total / HOUR });
    }
    const thr = Number(S().otWeekly) || 0;
    const max = Math.max(thr * 1.15, ...data.map((d) => d.hrs), 1);
    const top = Math.ceil(max / 10) * 10;
    const pct = (v) => (v / top) * 100;
    const fmt = (h) => fmtH(h * HOUR);
    const lbl = (w) => fmtDate(w, { month: 'numeric', day: 'numeric' });
    const bars = data.map((d, i) => `<div class="wc-col"><button type="button" class="wc-bar${d.w === startOfWeek(now) ? ' current' : ''}" style="height:${pct(d.hrs).toFixed(2)}%" data-tip="Week of ${esc(fmtDate(d.w, { month: 'short', day: 'numeric' }))}: ${fmt(d.hrs)}" aria-label="Week of ${esc(fmtDate(d.w, { month: 'long', day: 'numeric' }))}: ${fmt(d.hrs)} hours"></button><span class="wc-x">${i % 2 === (data.length - 1) % 2 ? esc(lbl(d.w)) : ''}</span></div>`).join('');
    const grid = [0, 0.5, 1].map((f) => `<div class="wc-grid" style="bottom:${f * 100}%"><span>${Math.round(top * f)}</span></div>`).join('');
    const ref = thr > 0 && thr <= top ? `<div class="wc-ref" style="bottom:${pct(thr)}%"><span>${thr} h</span></div>` : '';
    $('weekChart').innerHTML = `<div class="wc-plot">${grid}${ref}<div class="wc-bars">${bars}</div><div class="wc-tip" id="wcTip" hidden></div></div>`;
    $('weekChartTable').innerHTML = `<thead><tr><th>Week of</th><th>Hours</th></tr></thead><tbody>${data.map((d) => `<tr><td>${esc(fmtDate(d.w, { month: 'short', day: 'numeric', year: 'numeric' }))}</td><td>${fmt(d.hrs)}</td></tr>`).join('')}</tbody>`;
  }
  function showChartTip(bar) {
    const tip = $('wcTip');
    if (!tip) return;
    if (!bar) { tip.hidden = true; return; }
    const plot = bar.closest('.wc-plot').getBoundingClientRect(), r = bar.getBoundingClientRect();
    tip.textContent = bar.dataset.tip;
    tip.hidden = false;
    const x = Math.min(Math.max(r.left + r.width / 2 - plot.left, 60), plot.width - 60);
    tip.style.left = x + 'px';
    tip.style.bottom = (plot.bottom - r.top + 6) + 'px';
  }

  // ---------- Timesheet view ----------
  let sheetWeek = startOfWeek(Date.now());
  function renderSheet() {
    const now = Date.now();
    const from = sheetWeek, to = addDays(sheetWeek, 7);
    const sum = summarize(from, to, now);
    $('weekTitle').textContent = `${fmtDate(from, { month: 'short', day: 'numeric' })} – ${fmtDate(addDays(to, -1), { month: 'short', day: 'numeric', year: 'numeric' })}`;
    $('weekToday').hidden = sheetWeek === startOfWeek(now);
    $('sheetTotal').textContent = fmtH(sum.total);
    $('sheetOT').textContent = fmtH(sum.ot);
    $('sheetPTO').textContent = fmtH(sum.pto);
    $('sheetGross').textContent = sum.pay != null ? fmtMoney(sum.pay) : '—';
    $('sheetDays2').textContent = String(sum.days);
    const ben = benefitWeeks(from, to, now);
    $('sheetBenWrap').hidden = !ben;
    if (ben) {
      const b = ben.rows[0];
      $('sheetBenBar').style.width = (b.pct * 100) + '%';
      $('sheetBenBar').classList.toggle('full', b.pct >= 1);
      // left = what you cover, right = what your employer covers
      // left = what you cover, right = what your employer covers (needs the benefits cost from Settings)
      $('sheetBenYou').textContent = ben.hasCost ? fmtMoney(b.you) : S().currency + '—';
      $('sheetBenEmp').textContent = ben.hasCost ? fmtMoney(b.employer) : S().currency + '—';
      $('sheetBenRow').classList.toggle('no-cost', !ben.hasCost);
      $('sheetBenRow').title = ben.hasCost ? '' : 'Add your benefits cost in Settings';
    }
    const retOn = S().retireOn !== false;
    $('sheetRetRow').hidden = !retOn;
    if (retOn) {
      const has = sum.retYou != null;
      $('sheetRetYou').textContent = has ? fmtMoney(sum.retYou) : S().currency + '—';
      $('sheetRetMatch').textContent = has ? fmtMoney(sum.retMatch) : S().currency + '—';
      $('sheetRetTotal').textContent = has ? fmtMoney(sum.retYou + sum.retMatch) : 'Add hourly rate';
      $('sheetRetRow').classList.toggle('no-cost', !has);
    }
    $('sheetPtoLine').textContent = [sum.ptoUsed ? `PTO used ${fmtH(sum.ptoUsed)}` : '', sum.miles ? `${fmtMiles(sum.miles)} mi (${fmtMoney(sum.mileAmt)})` : '', sum.expAmt ? `Expenses ${fmtMoney(sum.expAmt)}` : ''].filter(Boolean).join('  ·  ');

    const todayKey = dayKey(now);
    let html = '';
    for (let i = 0; i < 7; i++) {
      const d0 = addDays(from, i), d1 = addDays(from, i + 1);
      const rows = sum.rows.filter((r) => r.e.start >= d0 && r.e.start < d1);
      const dayTotal = rows.reduce((a, r) => a + r.dur, 0);
      const k = dayKey(d0);
      const ptoDay = sum.ptoList.filter((p) => p.day === k);
      const expDay = sum.expList.filter((x) => x.day === k);
      const holDay = sum.holList.filter((x) => x.day === k);
      const cls = ['day', k === todayKey ? 'today' : '', rows.length || ptoDay.length || expDay.length || holDay.length ? '' : 'empty-day'].join(' ');
      html += `<div class="${cls}"><div class="day-head"><span>${esc(fmtDowLong(d0))}<span class="dt">${esc(fmtDate(d0, { month: 'short', day: 'numeric' }))}</span>${holDay.map((x) => `<button type="button" class="hol-tag" data-hol="${x.id}">${esc(x.name)}</button>`).join('')}</span><span>${rows.length ? fmtH(dayTotal) : ''}<button class="add-day photo-day" data-photo-day="${dayKey(d0)}" aria-label="Add photo to this day"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/></svg></button><button class="add-day" data-day="${d0}" aria-label="Add entry for this day"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button></span></div>`;
      for (const r of rows) {
        const e = r.e;
        const meta = [];
        if (r.brk >= MIN) meta.push(`${Math.round(r.brk / MIN)} min break`);
        if (r.ot > 0) meta.push(`${fmtH(r.ot)} overtime`);
        if (e.end != null && startOfDay(e.end) !== startOfDay(e.start)) meta.push(`ends ${fmtDate(e.end, { weekday: 'short' })}`);
        if (e.note) meta.push(esc(e.note));
        const warnH = Number(S().warnHours) || 0;
        const tooLong = e.end == null && warnH > 0 && now - e.start > warnH * HOUR;
        if (tooLong) meta.unshift('<span class="warn-text">Still clocked in — forgot to clock out?</span>');
        const ub = undoBtn(e.id);
        html += `<div class="entry${tooLong ? ' too-long' : ''}" role="button" tabindex="0" data-id="${e.id}"><span class="times">${esc(fmtTime(e.start))} → ${e.end == null ? '<span class="live">on the clock</span>' : esc(fmtTime(e.end))}</span><span class="dur">${fmtH(r.dur)}</span>${meta.length || ub ? `<span class="meta">${meta.join(' · ')}${ub}</span>` : ''}</div>`;
      }
      html += deletedGhosts(d0, d1).map((u) => ghostRow(u, 'div')).join('');
      for (const x of expDay) {
        const amt = x.kind === 'miles' ? x.miles * (Number(S().mileRate) || 0) : x.amount;
        const meta = [x.vendor, x.note].filter(Boolean).map(esc);
        if (x.photoId && PH.list.some((p) => p.id === x.photoId)) meta.push('receipt attached');
        html += `<div class="entry exp-entry" role="button" tabindex="0" data-exp="${x.id}"><span class="times"><span class="tag">${x.kind === 'miles' ? 'MILES' : 'EXPENSE'}</span>${x.kind === 'miles' ? ` ${fmtMiles(x.miles)} mi` : ''}</span><span class="dur">${fmtMoney(amt)}</span>${meta.length ? `<span class="meta">${meta.join(' · ')}</span>` : ''}</div>`;
      }
      for (const p of ptoDay) {
        html += `<button class="entry pto-entry" data-pto="${p.id}"><span class="times"><span class="tag">PTO</span></span><span class="dur">${fmtH(p.ms)}</span>${p.note ? `<span class="meta">${esc(p.note)}</span>` : ''}</button>`;
      }
      html += photoStrip(dayKey(d0)) + '</div>';
    }
    $('sheetDays').innerHTML = html;
  }

  // ---------- Edit dialog ----------
  let editing = null; // entry id or 'new'
  let editDay = null; // default day for new entries
  const F = (n) => $('editForm').elements[n];
  function inputTime(t) {
    const d = new Date(t);
    if (S().clock24) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const h = d.getHours() % 12 || 12;
    return `${h}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
  }
  const inputDate = (t) => fmtDate(t, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

  function openEdit(id, day, quick) {
    const dlg = $('editDlg');
    $('editErr').textContent = '';
    $('kbdHint').hidden = !!SR;
    F('quick').value = '';
    if (id) {
      const e = state.entries.find((x) => x.id === id);
      if (!e) return;
      editing = id;
      $('editTitle').textContent = 'Edit entry';
      F('date').value = inputDate(e.start);
      F('start').value = inputTime(e.start);
      F('end').value = e.end != null ? inputTime(e.end) : '';
      const b = Math.round(breakOf(e, Date.now()) / MIN);
      F('breakMin').value = b ? String(b) : '';
      F('note').value = e.note || '';
      $('editDelete').hidden = false;
    } else {
      editing = 'new';
      editDay = day != null ? day : (currentView === 'sheet' && sheetWeek !== startOfWeek(Date.now()) ? sheetWeek : startOfDay(Date.now()));
      $('editTitle').textContent = 'Add entry';
      F('date').value = inputDate(editDay);
      F('start').value = ''; F('end').value = ''; F('breakMin').value = ''; F('note').value = '';
      $('editDelete').hidden = true;
      if (quick) { F('quick').value = quick; applyQuick(); }
    }
    updatePreview();
    dlg.showModal();
    if (editing === 'new' && !quick) setTimeout(() => F('quick').focus(), 50);
  }

  /** Fill the individual fields from the "all at once" box. */
  function applyQuick() {
    const P = window.TCParse;
    const p = P.parseEntry(F('quick').value);
    const day = p.day != null ? p.day : null;
    if (day != null) F('date').value = inputDate(day);
    const baseDay = day != null ? day : (P.parseDate(F('date').value) ?? startOfDay(Date.now()));
    if (p.inT) {
      const r = P.resolve(Object.assign({}, p, { day: baseDay }));
      F('start').value = inputTime(r.start);
      if (r.end != null) F('end').value = inputTime(r.end);
    }
    if (p.breakMin != null) F('breakMin').value = String(p.breakMin);
    if (p.note) F('note').value = p.note;
    updatePreview();
  }

  /** Read the form into { start, end, breakMs, note } or { error }. */
  function readForm() {
    const P = window.TCParse;
    const now = Date.now();
    const dTxt = F('date').value.trim();
    let day = dTxt ? P.parseDate(dTxt) : (editDay ?? startOfDay(now));
    if (day == null) return { error: `Couldn’t understand the date “${dTxt}”. Try “today”, “mon”, or “11/20”.` };
    const inTxt = F('start').value.trim(), outTxt = F('end').value.trim();
    if (!inTxt) return { error: 'Enter a clock-in time (like 7, 730 or 7:30am).' };
    let start;
    if (/^now$/i.test(inTxt)) start = Math.floor(now / MIN) * MIN;
    else {
      const t = P.parseTime(inTxt);
      if (!t) return { error: `Couldn’t understand the clock-in time “${inTxt}”.` };
      start = P.startTs(day, t);
    }
    let end = null;
    if (outTxt) {
      if (/^now$/i.test(outTxt)) end = Math.floor(now / MIN) * MIN;
      else {
        const t = P.parseTime(outTxt);
        if (!t) return { error: `Couldn’t understand the clock-out time “${outTxt}”.` };
        end = P.endTs(start, t);
      }
    }
    const bTxt = F('breakMin').value.trim();
    const bMin = bTxt ? P.parseMinutes(bTxt) : 0;
    if (bMin == null) return { error: `Couldn’t understand the break “${bTxt}”. Try 30, 1:00 or “half hour”.` };
    return { start, end, breakMs: bMin * MIN, note: F('note').value.trim() };
  }

  function updatePreview() {
    const el = $('editPreview');
    const r = readForm();
    if (r.error) {
      const empty = !F('start').value.trim();
      el.textContent = empty ? '' : r.error;
      el.classList.toggle('bad', !empty);
      return;
    }
    el.classList.remove('bad');
    const d = fmtDate(r.start, { weekday: 'short', month: 'short', day: 'numeric' });
    if (r.end == null) {
      el.textContent = `${d} · ${fmtTime(r.start)} → still on the clock`;
      return;
    }
    const worked = Math.max(0, roundTs(r.end) - roundTs(r.start) - r.breakMs);
    const nextDay = startOfDay(r.end) !== startOfDay(r.start) ? ` (${fmtDow(r.end)})` : '';
    el.textContent = `${d} · ${fmtTime(r.start)} → ${fmtTime(r.end)}${nextDay} · ${fmtH(worked)} worked${r.breakMs ? ` (${Math.round(r.breakMs / MIN)} min break)` : ''}`;
  }

  function saveEdit(ev) {
    ev.preventDefault();
    const err = (m) => { $('editErr').textContent = m; };
    const r = readForm();
    if (r.error) return err(r.error);
    const { start, end, breakMs, note } = r;
    if (end != null && end - start > 2 * 86400000) return err('That shift is longer than 2 days — check the times.');
    if (end != null && breakMs >= end - start) return err('The break is longer than the shift.');
    if (start > Date.now() + MIN && end == null) return err('An open shift can’t start in the future.');
    const others = state.entries.filter((x) => x.id !== editing);
    if (end == null && others.some((x) => x.end == null)) return err('You’re already clocked in on another entry. Add a clock-out time.');
    const overlap = others.find((x) => {
      const xe = x.end == null ? Date.now() : x.end;
      const me = end == null ? Date.now() : end;
      return start < xe && x.start < me;
    });
    if (overlap) return err(`Overlaps with ${fmtDate(overlap.start, { month: 'short', day: 'numeric' })} ${fmtTime(overlap.start)} – ${overlap.end ? fmtTime(overlap.end) : 'now'}.`);

    if (editing === 'new') {
      const id = uid();
      state.entries.push({ id, start, end, breakMs, breakStart: null, note, updated: Date.now() });
      pushUndo(id, 'add', null);
      toast('Entry added');
    } else {
      const e = state.entries.find((x) => x.id === editing);
      const wasOnBreak = e.end == null && e.breakStart;
      pushUndo(e.id, 'edit', e);
      stamp(e);
      e.start = start; e.end = end; e.note = note;
      if (wasOnBreak && end == null) e.breakMs = Math.max(0, breakMs - (Date.now() - e.breakStart));
      else { e.breakMs = breakMs; e.breakStart = null; }
      toast('Entry saved');
    }
    save();
    closeEdit();
    render();
  }
  function closeEdit() { stopListening(); $('editDlg').close(); }

  // ---------- PTO used dialog ----------
  let editingPto = null;
  const PF = (n) => $('ptoForm').elements[n];
  /** Hours from forgiving text: "8", "7.5", "7:30", "4 hours", "half day", "full day". Returns ms or null. */
  function parseHoursText(txt) {
    const t = String(txt || '').toLowerCase().trim();
    if (!t) return null;
    if (/half\s*(a\s*)?day/.test(t)) return 4 * HOUR;
    if (/\b(full|whole|all)\s*day\b|^an?\s*day$|^day$/.test(t)) return 8 * HOUR;
    if (/\d\s*:\s*\d/.test(t) || /\b(min|minutes?|mins?|hours?|hrs?|h)\b|\dh\b|\dm\b|half\s+(an\s+)?hour/.test(t)) {
      const m = window.TCParse.parseMinutes(t);
      return m != null ? m * MIN : null;
    }
    const n = /(\d+(?:\.\d+)?)/.exec(window.TCParse.normalize(t));
    return n ? parseFloat(n[1]) * HOUR : null;
  }
  function openPto(id, day, spoken) {
    $('ptoErr').textContent = '';
    if (id) {
      const p = state.pto.find((x) => x.id === id);
      if (!p) return;
      editingPto = id;
      $('ptoTitle').textContent = 'Edit PTO';
      PF('date').value = inputDate(fromLocalInput(p.day));
      PF('hours').value = (p.ms / HOUR % 1 ? (p.ms / HOUR).toFixed(2) : String(p.ms / HOUR));
      PF('note').value = p.note || '';
      $('ptoDelete').hidden = false;
    } else {
      editingPto = 'new';
      $('ptoTitle').textContent = 'Use PTO';
      PF('date').value = inputDate(day != null ? day : (currentView === 'sheet' && sheetWeek !== startOfWeek(Date.now()) ? sheetWeek : startOfDay(Date.now())));
      PF('hours').value = '8';
      PF('note').value = '';
      $('ptoDelete').hidden = true;
      if (spoken) {
        const d = window.TCParse.parseDate(spoken);
        if (d != null) PF('date').value = inputDate(d);
        const hm = /(\d+(?:\.\d+)?\s*(?:hours?|hrs?|h\b)|half\s*(?:a\s*)?day|(?:full|whole)\s*day)/i.exec(window.TCParse.normalize(spoken));
        if (hm) { const ms = parseHoursText(hm[1]); if (ms) PF('hours').value = String(+(ms / HOUR).toFixed(2)); }
        const nm = /\b(?:notes?|for)\b\s*:?\s*(.+)$/i.exec(spoken);
        if (nm) PF('note').value = nm[1].trim();
      }
    }
    updatePtoPreview();
    $('ptoDlg').showModal();
  }
  function readPto() {
    const dTxt = PF('date').value.trim();
    const day = dTxt ? window.TCParse.parseDate(dTxt) : startOfDay(Date.now());
    if (day == null) return { error: `Couldn’t understand the date “${dTxt}”.` };
    const ms = parseHoursText(PF('hours').value);
    if (!(ms > 0)) return { error: 'Enter how many hours (like 8, 4, 7.5 or “half day”).' };
    if (ms > 24 * HOUR) return { error: 'That’s more than 24 hours in one day.' };
    return { day: dayKey(day), ms, note: PF('note').value.trim() };
  }
  function updatePtoPreview() {
    const r = readPto(), el = $('ptoPreview');
    el.classList.toggle('bad', !!r.error);
    el.textContent = r.error || `${fmtDate(fromLocalInput(r.day), { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} · ${fmtH(r.ms)} PTO`;
  }
  function savePto(ev) {
    ev.preventDefault();
    const r = readPto();
    if (r.error) { $('ptoErr').textContent = r.error; return; }
    if (editingPto === 'new') state.pto.push({ id: uid(), day: r.day, ms: r.ms, note: r.note, updated: Date.now() });
    else stamp(Object.assign(state.pto.find((x) => x.id === editingPto), r));
    save();
    stopListening(); $('ptoDlg').close();
    toast(`PTO saved · balance ${fmtHs(ptoBalance(addDays(startOfDay(Date.now()), 1)).balance)}`);
    render();
  }
  function deletePto() {
    if (!editingPto || editingPto === 'new' || !confirm('Delete this PTO entry?')) return;
    state.pto = state.pto.filter((x) => x.id !== editingPto);
    tombstone(editingPto);
    save(); stopListening(); $('ptoDlg').close(); toast('PTO entry deleted'); render();
  }
  function deleteEdit() {
    if (!editing || editing === 'new') return;
    if (!confirm('Delete this entry?')) return;
    const gone = state.entries.find((x) => x.id === editing);
    if (gone) pushUndo(gone.id, 'del', gone);
    state.entries = state.entries.filter((x) => x.id !== editing);
    tombstone(editing);
    save();
    closeEdit();
    toast('Entry deleted');
    render();
  }

  // ---------- "Add" chooser ----------
  let chooserDay = null;
  function openChooser(day) {
    chooserDay = day != null ? day : (currentView === 'sheet' && sheetWeek !== startOfWeek(Date.now()) ? sheetWeek : startOfDay(Date.now()));
    $('addTitle').textContent = `Add to ${fmtDate(chooserDay, { weekday: 'long', month: 'short', day: 'numeric' })}`;
    $('addDlg').showModal();
  }
  function chooserPick(kind) {
    $('addDlg').close();
    const d = chooserDay;
    if (kind === 'time') openEdit(null, d);
    else if (kind === 'pto') openPto(null, d);
    else if (kind === 'miles' || kind === 'expense') openExp(null, d, kind);
    else if (kind === 'holiday') openHol(null, d);
    else if (kind === 'photo') pickPhotos(dayKey(d));
  }

  // ---------- Mileage & expenses ----------
  let editingExp = null, expKind = 'miles', expPhotoId = '';
  const XF = (n) => $('expForm').elements[n];
  function parseMoney(txt) {
    const t = window.TCParse.normalize(String(txt || '')).replace(/,/g, '');
    let m = /(\d+)\s*dollars?(?:\s*(?:and)?\s*(\d{1,2})\s*(?:cents?)?)?/.exec(t);
    if (m) return +m[1] + (m[2] ? +m[2] / 100 : 0);
    m = /(\d+(?:\.\d{1,2})?)/.exec(t);
    return m ? parseFloat(m[1]) : null;
  }
  function parseMiles(txt) {
    const m = /(\d+(?:\.\d+)?)/.exec(window.TCParse.normalize(String(txt || '')).replace(/,/g, ''));
    return m ? parseFloat(m[1]) : null;
  }
  function setExpKind(k) {
    expKind = k;
    document.querySelectorAll('#expSeg button').forEach((b) => b.classList.toggle('on', b.dataset.k === k));
    $('expMilesFld').hidden = k !== 'miles';
    $('expAmtFld').hidden = k !== 'expense';
    $('expVendorLbl').textContent = k === 'miles' ? 'Trip (from / to)' : 'Where / what';
    XF('vendor').placeholder = k === 'miles' ? 'Shop to Elm St job' : 'Home Depot, tile & grout';
    updateExpPreview();
  }
  function openExp(id, day, kind, spoken) {
    $('expErr').textContent = '';
    expPhotoId = '';
    if (id) {
      const x = state.expenses.find((e) => e.id === id);
      if (!x) return;
      editingExp = id;
      $('expTitle').textContent = x.kind === 'miles' ? 'Edit mileage' : 'Edit expense';
      XF('date').value = inputDate(fromLocalInput(x.day));
      XF('miles').value = x.miles ? String(x.miles) : '';
      XF('amount').value = x.amount ? x.amount.toFixed(2) : '';
      XF('vendor').value = x.vendor; XF('note').value = x.note;
      expPhotoId = x.photoId;
      setExpKind(x.kind);
      $('expDelete').hidden = false;
    } else {
      editingExp = 'new';
      $('expTitle').textContent = 'Add mileage or expense';
      XF('date').value = inputDate(day != null ? day : startOfDay(Date.now()));
      XF('miles').value = ''; XF('amount').value = ''; XF('vendor').value = ''; XF('note').value = '';
      setExpKind(kind || 'miles');
      $('expDelete').hidden = true;
      if (spoken) {
        const d = window.TCParse.parseDate(spoken);
        if (d != null) XF('date').value = inputDate(d);
        const norm = window.TCParse.normalize(spoken);
        if (kind === 'miles') { const mm = /(\d+(?:\.\d+)?)\s*(?:miles?|mi)\b/.exec(norm); if (mm) XF('miles').value = mm[1]; }
        else { const a = parseMoney(spoken); if (a != null) XF('amount').value = a.toFixed(2); }
        const w = /\b(?:at|to|from|for)\s+(.+)$/i.exec(spoken);
        if (w) XF('vendor').value = w[1].trim();
      }
    }
    renderExpPhoto();
    updateExpPreview();
    $('expDlg').showModal();
  }
  function renderExpPhoto() {
    const p = expPhotoId && PH.list.find((x) => x.id === expPhotoId);
    $('expPhoto').innerHTML = p ? `<button type="button" class="thumb" data-photo="${p.id}"><img src="${photoUrl(p)}" alt="Receipt"></button>` : '';
    $('expPhotoBtn').textContent = p ? 'Replace receipt photo' : 'Attach receipt photo';
  }
  function readExp() {
    const dTxt = XF('date').value.trim();
    const day = dTxt ? window.TCParse.parseDate(dTxt) : startOfDay(Date.now());
    if (day == null) return { error: `Couldn’t understand the date “${dTxt}”.` };
    const r = { day: dayKey(day), kind: expKind, vendor: XF('vendor').value.trim(), note: XF('note').value.trim(), miles: 0, amount: 0, photoId: expPhotoId };
    if (expKind === 'miles') {
      r.miles = parseMiles(XF('miles').value);
      if (!(r.miles > 0)) return { error: 'Enter the miles driven (like 42 or 12.5).' };
    } else {
      r.amount = parseMoney(XF('amount').value);
      if (!(r.amount > 0)) return { error: 'Enter the amount (like 85.20 or $85).' };
    }
    return r;
  }
  function updateExpPreview() {
    const r = readExp(), el = $('expPreview');
    const empty = expKind === 'miles' ? !XF('miles').value.trim() : !XF('amount').value.trim();
    el.classList.toggle('bad', !!r.error && !empty);
    if (r.error) { el.textContent = empty ? '' : r.error; return; }
    const d = fmtDate(fromLocalInput(r.day), { weekday: 'short', month: 'short', day: 'numeric' });
    const rate = Number(S().mileRate) || 0;
    el.textContent = r.kind === 'miles' ? `${d} · ${fmtMiles(r.miles)} mi × ${fmtMoney(rate)} = ${fmtMoney(r.miles * rate)}` : `${d} · ${fmtMoney(r.amount)}${r.vendor ? ' · ' + r.vendor : ''}`;
  }
  async function saveExp(ev) {
    ev.preventDefault();
    const r = readExp();
    if (r.error) { $('expErr').textContent = r.error; return; }
    if (editingExp === 'new') state.expenses.push(Object.assign({ id: uid(), updated: Date.now() }, r));
    else stamp(Object.assign(state.expenses.find((x) => x.id === editingExp), r));
    // keep the receipt photo on the same day with a helpful caption
    const p = r.photoId && PH.list.find((x) => x.id === r.photoId);
    if (p) {
      const cap = `Receipt${r.vendor ? ' · ' + r.vendor : ''} · ${fmtMoney(r.kind === 'miles' ? r.miles * (Number(S().mileRate) || 0) : r.amount)}`;
      if (!p.caption || /^Receipt/.test(p.caption) || p.day !== r.day) { p.caption = cap; p.day = r.day; p.updated = Date.now(); try { await idbReq('readwrite', (st) => st.put(p)); } catch (e) { /* ignore */ } }
    }
    save();
    stopListening(); $('expDlg').close();
    toast(r.kind === 'miles' ? `${fmtMiles(r.miles)} miles saved` : `Expense ${fmtMoney(r.amount)} saved`);
    render();
  }
  function deleteExp() {
    if (!editingExp || editingExp === 'new' || !confirm('Delete this item?')) return;
    state.expenses = state.expenses.filter((x) => x.id !== editingExp);
    tombstone(editingExp);
    save(); stopListening(); $('expDlg').close(); toast('Deleted'); render();
  }

  // ---------- Holidays (unpaid) ----------
  let editingHol = null;
  function nthWeekday(y, m, dow, n) { // n = 1..5, or -1 for last
    if (n > 0) { const d = new Date(y, m, 1); d.setDate(1 + ((dow - d.getDay() + 7) % 7) + (n - 1) * 7); return d; }
    const d = new Date(y, m + 1, 0); d.setDate(d.getDate() - ((d.getDay() - dow + 7) % 7)); return d;
  }
  function usHolidays(y) {
    return [
      [new Date(y, 0, 1), 'New Year’s Day'], [nthWeekday(y, 0, 1, 3), 'Martin Luther King Jr. Day'], [nthWeekday(y, 1, 1, 3), 'Presidents’ Day'],
      [nthWeekday(y, 4, 1, -1), 'Memorial Day'], [new Date(y, 5, 19), 'Juneteenth'], [new Date(y, 6, 4), 'Independence Day'],
      [nthWeekday(y, 8, 1, 1), 'Labor Day'], [nthWeekday(y, 9, 1, 2), 'Columbus Day'], [new Date(y, 10, 11), 'Veterans Day'],
      [nthWeekday(y, 10, 4, 4), 'Thanksgiving'], [new Date(y, 11, 24), 'Christmas Eve'], [new Date(y, 11, 25), 'Christmas Day'], [new Date(y, 11, 31), 'New Year’s Eve'],
    ].map(([d, name]) => ({ day: dayKey(d.getTime()), name }));
  }
  const usHolidayName = (k) => { const h = usHolidays(+k.slice(0, 4)).find((x) => x.day === k); return h ? h.name : ''; };
  function openHol(id, day) {
    $('holErr').textContent = '';
    const HF = (n) => $('holForm').elements[n];
    if (id) {
      const x = state.holidays.find((h) => h.id === id);
      if (!x) return;
      editingHol = id;
      HF('date').value = inputDate(fromLocalInput(x.day)); HF('name').value = x.name;
      $('holDelete').hidden = false; $('holTitle').textContent = 'Edit holiday';
    } else {
      editingHol = 'new';
      const d = day != null ? day : startOfDay(Date.now());
      HF('date').value = inputDate(d); HF('name').value = usHolidayName(dayKey(d));
      $('holDelete').hidden = true; $('holTitle').textContent = 'Mark a holiday';
    }
    const y = new Date(day != null ? day : Date.now()).getFullYear();
    $('holAddAll').textContent = `Add all ${y} US holidays`;
    $('holAddAll').dataset.year = y;
    $('holDlg').showModal();
  }
  function saveHol(ev) {
    ev.preventDefault();
    const HF = (n) => $('holForm').elements[n];
    const dTxt = HF('date').value.trim();
    const day = dTxt ? window.TCParse.parseDate(dTxt) : null;
    if (day == null) { $('holErr').textContent = 'Enter the date (like 12/25 or thursday).'; return; }
    const k = dayKey(day);
    const name = HF('name').value.trim() || usHolidayName(k) || 'Holiday';
    if (editingHol === 'new') {
      if (state.holidays.some((h) => h.day === k)) { $('holErr').textContent = 'That day is already marked as a holiday.'; return; }
      state.holidays.push({ id: uid(), day: k, name, updated: Date.now() });
    } else stamp(Object.assign(state.holidays.find((h) => h.id === editingHol), { day: k, name }));
    save(); $('holDlg').close(); toast(`${name} marked`); render();
  }
  function addAllHolidays() {
    const y = Number($('holAddAll').dataset.year) || new Date().getFullYear();
    let n = 0;
    for (const h of usHolidays(y)) if (!state.holidays.some((x) => x.day === h.day)) { state.holidays.push({ id: uid(), day: h.day, name: h.name, updated: Date.now() }); n++; }
    save(); $('holDlg').close(); toast(n ? `Added ${n} holidays for ${y}` : `${y} holidays are already added`); render();
  }
  function deleteHol() {
    if (!editingHol || editingHol === 'new' || !confirm('Remove this holiday?')) return;
    state.holidays = state.holidays.filter((x) => x.id !== editingHol);
    tombstone(editingHol);
    save(); $('holDlg').close(); toast('Holiday removed'); render();
  }

  // ---------- Reports ----------
  let repType = 'week';
  let repAnchor = Date.now();
  function repRange() {
    const a = repAnchor;
    switch (repType) {
      case 'week': { const f = startOfWeek(a); return [f, addDays(f, 7)]; }
      case 'biweek': { const f = startOfWeek(a); return [f, addDays(f, 14)]; }
      case 'month': { const f = startOfMonth(a); return [f, addMonths(f, 1)]; }
      case 'quarter': { const f = startOfQuarter(a); return [f, addMonths(f, 3)]; }
      case 'year': { const f = startOfYear(a); return [f, addMonths(f, 12)]; }
      default: {
        let f = fromLocalInput($('repFrom').value), t = fromLocalInput($('repTo').value);
        if (f == null) f = startOfMonth(Date.now());
        if (t == null) t = startOfDay(Date.now());
        if (t < f) [f, t] = [t, f];
        return [f, addDays(t, 1)];
      }
    }
  }
  function shiftRep(dir) {
    const a = repAnchor;
    repAnchor = {
      week: () => addDays(a, 7 * dir), biweek: () => addDays(a, 14 * dir), month: () => addMonths(a, dir),
      quarter: () => addMonths(a, 3 * dir), year: () => addMonths(a, 12 * dir),
    }[repType]();
    renderReports();
  }
  function rangeLabel(from, to) {
    const last = addDays(to, -1);
    if (repType === 'month') return new Date(from).toLocaleDateString([], { month: 'long', year: 'numeric' });
    if (repType === 'quarter') return `Q${Math.floor(new Date(from).getMonth() / 3) + 1} ${new Date(from).getFullYear()}`;
    if (repType === 'year') return String(new Date(from).getFullYear());
    if (from === last) return fmtDate(from, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    return `${fmtDate(from)} – ${fmtDate(last)}`;
  }
  function repLabel(from, to) {
    const typeName = { week: 'Weekly', biweek: 'Bi-weekly', month: 'Monthly', quarter: 'Quarterly', year: 'Yearly', custom: 'Custom' }[repType];
    return `${typeName} report · ${rangeLabel(from, to)}`;
  }
  function breakdownMode(from, to) {
    const days = Math.round((to - from) / DAY);
    if (repType === 'week' || repType === 'biweek') return 'day';
    if (repType === 'month' || repType === 'quarter') return 'week';
    if (repType === 'year') return 'month';
    return days <= 14 ? 'day' : days <= 120 ? 'week' : 'month';
  }
  /** Breakdown buckets [{label, sum}] for a range. */
  function buckets(from, to, now) {
    const mode = breakdownMode(from, to);
    const out = [];
    if (mode === 'day') {
      for (let d = from; d < to; d = addDays(d, 1)) {
        const hol = state.holidays.find((x) => x.day === dayKey(d));
        out.push({ label: `${fmtDow(d)} ${fmtDate(d, { month: 'short', day: 'numeric' })}${hol ? ` (${hol.name})` : ''}`, sum: summarize(d, addDays(d, 1), now) });
      }
    } else if (mode === 'week') {
      for (let w = startOfWeek(from); w < to; w = addDays(w, 7)) {
        const f = Math.max(w, from), t = Math.min(addDays(w, 7), to);
        out.push({ label: `Week of ${fmtDate(w, { month: 'short', day: 'numeric' })}`, sum: summarize(f, t, now) });
      }
    } else {
      for (let m = startOfMonth(from); m < to; m = addMonths(m, 1)) {
        const f = Math.max(m, from), t = Math.min(addMonths(m, 1), to);
        out.push({ label: new Date(m).toLocaleDateString([], { month: 'long', year: 'numeric' }), sum: summarize(f, t, now) });
      }
    }
    return { mode, out };
  }
  function renderReports() {
    const now = Date.now();
    $('customRange').hidden = repType !== 'custom';
    $('repNav').hidden = repType === 'custom';
    document.querySelectorAll('#periodSeg button').forEach((b) => b.classList.toggle('on', b.dataset.p === repType));
    const [from, to] = repRange();
    const sum = summarize(from, to, now);
    $('repTitle').textContent = rangeLabel(from, to);
    $('repToday').hidden = repType !== 'custom' && now >= from && now < to;
    $('repTotal').textContent = fmtH(sum.total);
    $('repDays').textContent = sum.days;
    $('repAvg').textContent = fmtH(sum.days ? sum.total / sum.days : 0);
    $('repOT').textContent = fmtH(sum.ot);
    $('repPTO').textContent = fmtH(sum.pto);
    $('repPay').textContent = sum.pay != null ? fmtMoney(sum.pay) : '—';
    $('repPtoUsed').textContent = fmtH(sum.ptoUsed);
    $('repPtoBal').textContent = fmtHs(ptoBalance(Math.min(to, addDays(startOfDay(now), 1)), now).balance);
    $('repPaid').textContent = fmtH(sum.paid);
    $('repExpRow').hidden = !(sum.miles || sum.expAmt);
    $('repRetRow').hidden = sum.retYou == null;
    if (sum.retYou != null) {
      $('repRetYou').textContent = fmtMoney(sum.retYou);
      $('repRetMatch').textContent = fmtMoney(sum.retMatch);
      $('repRetTotal').textContent = fmtMoney(sum.retYou + sum.retMatch);
    }
    $('repMiles').textContent = fmtMiles(sum.miles);
    $('repMileAmt').textContent = fmtMoney(sum.mileAmt);
    $('repExpAmt').textContent = fmtMoney(sum.expAmt);

    const { mode, out } = buckets(from, to, now);
    const showPay = sum.pay != null;
    const head = `<thead><tr><th>${mode === 'day' ? 'Day' : mode === 'week' ? 'Week' : 'Month'}</th>${mode !== 'day' ? '<th>Days</th>' : '<th>Shifts</th>'}<th>Hours</th><th>OT</th><th>PTO</th>${showPay ? '<th>Pay</th>' : ''}</tr></thead>`;
    const rows = out.filter((b) => mode === 'day' || b.sum.rows.length || repType !== 'custom').map((b) =>
      `<tr><td>${esc(b.label)}</td><td>${mode === 'day' ? b.sum.rows.length || '' : b.sum.days || ''}</td><td>${b.sum.total ? fmtH(b.sum.total) : '—'}</td><td>${b.sum.ot ? fmtH(b.sum.ot) : ''}</td><td>${b.sum.pto ? fmtH(b.sum.pto) : ''}</td>${showPay ? `<td>${b.sum.pay ? fmtMoney(b.sum.pay) : ''}</td>` : ''}</tr>`).join('');
    const foot = `<tfoot><tr><td>Total</td><td>${mode === 'day' ? sum.rows.length : sum.days}</td><td>${fmtH(sum.total)}</td><td>${fmtH(sum.ot)}</td><td>${fmtH(sum.pto)}</td>${showPay ? `<td>${fmtMoney(sum.pay)}</td>` : ''}</tr></tfoot>`;
    renderBenefitsCard(from, to, now);
    $('repTable').innerHTML = head + '<tbody>' + (rows || `<tr><td class="none" colspan="6">No entries</td></tr>`) + '</tbody>' + foot;
  }

  function renderBenefitsCard(from, to, now) {
    const ben = benefitWeeks(from, to, now);
    $('benCard').hidden = !ben;
    if (!ben) return;
    $('benAvg').textContent = ben.counted ? pctStr(ben.avg) : '—';
    $('benEmp').textContent = ben.hasCost ? fmtMoney(ben.employer) : '—';
    $('benYou').textContent = ben.hasCost ? fmtMoney(ben.you) : '—';
    const head = `<thead><tr><th>Week</th><th>Hours</th><th>Covered</th>${ben.hasCost ? '<th>Employer</th><th>You</th>' : ''}</tr></thead>`;
    const body = ben.rows.map((r) => `<tr><td>Week of ${esc(fmtDate(r.w, { month: 'short', day: 'numeric' }))}</td><td>${r.future ? '' : fmtH(r.hrs)}</td><td>${r.future ? 'upcoming' : pctStr(r.pct)}</td>${ben.hasCost ? `<td>${r.future ? '' : fmtMoney(r.employer)}</td><td>${r.future ? '' : fmtMoney(r.you)}</td>` : ''}</tr>`).join('');
    const foot = `<tfoot><tr><td>${ben.full} of ${ben.counted} weeks full</td><td></td><td>${ben.counted ? pctStr(ben.avg) + ' avg' : ''}</td>${ben.hasCost ? `<td>${fmtMoney(ben.employer)}</td><td>${fmtMoney(ben.you)}</td>` : ''}</tr></tfoot>`;
    $('benTable').innerHTML = head + '<tbody>' + body + '</tbody>' + foot;
  }

  // ---------- Photos (stored in IndexedDB on this device) ----------
  const PH = { db: null, list: [], urls: new Map() };
  function openPhotoDb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('timeclock-photos', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('photos', { keyPath: 'id' }).createIndex('day', 'day'); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  function idbReq(mode, fn) {
    return new Promise((res, rej) => {
      const t = PH.db.transaction('photos', mode);
      const out = fn(t.objectStore('photos'));
      t.oncomplete = () => res(out && out.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }
  async function loadPhotos() {
    try {
      PH.db = await openPhotoDb();
      PH.list = (await idbReq('readonly', (st) => st.getAll())) || [];
    } catch (e) { PH.list = []; }
    render();
  }
  const photosFor = (k) => PH.list.filter((p) => p.day === k).sort((a, b) => a.created - b.created);
  function photoUrl(p) {
    if (!PH.urls.has(p.id)) PH.urls.set(p.id, URL.createObjectURL(p.blob));
    return PH.urls.get(p.id);
  }
  function photoStrip(k) {
    const ps = photosFor(k);
    if (!ps.length) return '';
    return `<div class="photo-strip">${ps.map((p) => `<button class="thumb" data-photo="${p.id}" aria-label="Open photo"><img src="${photoUrl(p)}" alt="${esc(p.caption || 'Photo')}" loading="lazy"></button>`).join('')}</div>`;
  }
  function loadImageEl(file) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error('decode'));
      img.src = url;
    });
  }
  async function resizeImage(file) {
    let src;
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { src = await loadImageEl(file); }
    const w0 = src.width || src.naturalWidth, h0 = src.height || src.naturalHeight;
    const k = Math.min(1, 1600 / Math.max(w0, h0));
    const w = Math.round(w0 * k), h = Math.round(h0 * k);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(src, 0, 0, w, h);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
    if (!blob) throw new Error('encode');
    return { blob, w, h };
  }
  let photoTargetDay = null;
  let photoCallback = null;
  function pickPhotos(k, cb) {
    photoTargetDay = k;
    photoCallback = cb || null;
    $('photoInput').click();
  }
  async function addPhotos(files, k) {
    if (!PH.db) { toast('Photo storage is not available in this browser.'); return; }
    let n = 0;
    const added = [];
    for (const f of files) {
      try {
        const { blob, w, h } = await resizeImage(f);
        const rec = { id: uid(), day: k, blob, w, h, caption: '', created: Date.now(), updated: Date.now() };
        await idbReq('readwrite', (st) => st.put(rec));
        PH.list.push(rec); added.push(rec); n++;
        scheduleSync();
      } catch (e) { toast(`Couldn’t read ${f.name || 'that photo'}.`); }
    }
    if (n) toast(`${n} photo${n === 1 ? '' : 's'} added to ${fmtDate(fromLocalInput(k), { weekday: 'short', month: 'short', day: 'numeric' })}`);
    render();
    return added;
  }
  let viewingPhoto = null;
  function openPhoto(id) {
    const p = PH.list.find((x) => x.id === id);
    if (!p) return;
    viewingPhoto = p;
    $('photoBig').src = photoUrl(p);
    $('photoWhen').textContent = fmtDate(fromLocalInput(p.day), { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    $('photoCaption').value = p.caption || '';
    $('photoDlg').showModal();
  }
  async function closePhoto() {
    stopListening();
    const p = viewingPhoto;
    if (p) {
      const cap = $('photoCaption').value.trim();
      if (cap !== (p.caption || '')) { p.caption = cap; p.updated = Date.now(); scheduleSync(); try { await idbReq('readwrite', (st) => st.put(p)); } catch (e) { toast('Could not save caption.'); } }
    }
    viewingPhoto = null;
    $('photoDlg').close();
    render();
  }
  async function deletePhoto() {
    const p = viewingPhoto;
    if (!p || !confirm('Delete this photo?')) return;
    try { await idbReq('readwrite', (st) => st.delete(p.id)); } catch (e) { toast('Could not delete photo.'); return; }
    PH.list = PH.list.filter((x) => x.id !== p.id);
    tombstone(p.id); save();
    if (PH.urls.has(p.id)) { URL.revokeObjectURL(PH.urls.get(p.id)); PH.urls.delete(p.id); }
    viewingPhoto = null;
    $('photoDlg').close();
    toast('Photo deleted');
    render();
  }
  const blobToDataURL = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
  async function dataURLToBlob(u) { return (await fetch(u)).blob(); }

  // ---------- Google Drive sync ----------
  // Offline-first: everything saves on the device immediately. When signed in and online, the data
  // (settings, punches, PTO, mileage, holidays) is merged with "Watch Dog/watchdog-data.json" in the
  // user's Drive, and photos go to "Watch Dog/Photos". Scope is drive.file: the app only sees files it made.
  const DRIVE = 'https://www.googleapis.com/drive/v3';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const DATA_NAME = 'watchdog-data.json';
  const FOLDER = 'application/vnd.google-apps.folder';
  const G = { busy: false, again: false, timer: null, status: 'off', msg: '' };
  const clientId = () => ((window.WATCHDOG_CONFIG || {}).googleClientId || '').trim();
  const gMeta = () => state.meta.google || null;
  const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');
  function getToken() {
    try { const t = JSON.parse(localStorage.getItem('watchdog.gtoken') || 'null'); if (t && t.exp > Date.now() + 60000) return t.token; } catch (e) { /* ignore */ }
    return null;
  }
  function setToken(token, secs) { try { localStorage.setItem('watchdog.gtoken', JSON.stringify({ token, exp: Date.now() + (secs - 60) * 1000 })); } catch (e) { /* ignore */ } }
  function clearToken() { try { localStorage.removeItem('watchdog.gtoken'); } catch (e) { /* ignore */ } }

  /** Send the user to Google's sign-in page; Google sends them back here with a token. */
  function signIn() {
    if (!clientId()) { toast('Google sign-in isn’t set up yet (see README).'); return; }
    if (!navigator.onLine) { toast('Connect to the internet to sign in.'); return; }
    const nonce = uid();
    try { localStorage.setItem('watchdog.gstate', nonce); } catch (e) { /* ignore */ }
    const p = new URLSearchParams({ client_id: clientId(), redirect_uri: redirectUri(), response_type: 'token', scope: SCOPE, include_granted_scopes: 'true', state: nonce });
    const m = gMeta();
    if (m && m.email) p.set('login_hint', m.email); else p.set('prompt', 'consent select_account');
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + p.toString();
  }
  /** Pick up the token Google put in the URL after sign-in. Returns true if it handled one. */
  function handleAuthRedirect() {
    if (!/access_token=|error=/.test(location.hash)) return false;
    const p = new URLSearchParams(location.hash.slice(1));
    history.replaceState(null, '', location.pathname + location.search);
    let expected = null;
    try { expected = localStorage.getItem('watchdog.gstate'); localStorage.removeItem('watchdog.gstate'); } catch (e) { /* ignore */ }
    if (p.get('error')) { toast(p.get('error') === 'access_denied' ? 'Google sign-in was cancelled.' : 'Google sign-in failed.'); return true; }
    if (!expected || p.get('state') !== expected) { toast('Sign-in response didn’t match — please try again.'); return true; }
    setToken(p.get('access_token'), Number(p.get('expires_in')) || 3600);
    state.meta.google = Object.assign({}, gMeta() || {}, { on: true });
    save({ noSync: true });
    syncNow(true);
    return true;
  }
  function signOut() {
    if (!confirm('Stop syncing with Google Drive? Your data stays on this phone and in your Drive.')) return;
    const t = getToken();
    if (t) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(t), { method: 'POST' }).catch(() => {});
    clearToken();
    state.meta.google = null;
    save({ noSync: true });
    setSyncStatus('off');
    render();
  }

  async function gfetch(url, opts) {
    const token = getToken();
    if (!token) throw Object.assign(new Error('auth'), { auth: true });
    const res = await fetch(url, Object.assign({}, opts, { headers: Object.assign({ Authorization: 'Bearer ' + token }, (opts && opts.headers) || {}) }));
    if (res.status === 401 || res.status === 403 && /insufficient|auth/i.test(await res.clone().text())) { clearToken(); throw Object.assign(new Error('auth'), { auth: true }); }
    if (!res.ok) throw new Error(`Drive error ${res.status}`);
    return res;
  }
  const q = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  async function findFile(name, parent, mime) {
    let query = `name='${q(name)}' and trashed=false`;
    if (parent) query += ` and '${parent}' in parents`;
    if (mime) query += ` and mimeType='${mime}'`;
    const res = await gfetch(`${DRIVE}/files?q=${encodeURIComponent(query)}&fields=files(id,name)&spaces=drive&pageSize=10`);
    const j = await res.json();
    return j.files && j.files[0] ? j.files[0].id : null;
  }
  async function createFolder(name, parent) {
    const res = await gfetch(`${DRIVE}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER, parents: parent ? [parent] : undefined }) });
    return (await res.json()).id;
  }
  async function stillThere(id) {
    if (!id) return false;
    try { const r = await gfetch(`${DRIVE}/files/${id}?fields=id,trashed`); const j = await r.json(); return !j.trashed; } catch (e) { if (e.auth) throw e; return false; }
  }
  async function multipartUpload(meta, blob, fileId) {
    const boundary = 'wd' + uid();
    const body = new Blob([`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${blob.type || 'application/octet-stream'}\r\n\r\n`, blob, `\r\n--${boundary}--`]);
    const url = fileId ? `${UPLOAD}/files/${fileId}?uploadType=multipart&fields=id` : `${UPLOAD}/files?uploadType=multipart&fields=id`;
    const res = await gfetch(url, { method: fileId ? 'PATCH' : 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
    return (await res.json()).id;
  }

  /** Merge two lists of records by id: newer `updated` wins; deleted ids are dropped. */
  function mergeList(local, remote, deleted, norm) {
    const map = new Map(local.map((r) => [r.id, r]));
    for (const raw of remote || []) {
      const r = norm(raw);
      if (!r) continue;
      const mine = map.get(r.id);
      if (!mine || (r.updated || 0) > (mine.updated || 0)) map.set(r.id, r);
    }
    return [...map.values()].filter((r) => !(deleted[r.id] && deleted[r.id] >= (r.updated || 0)));
  }

  function setSyncStatus(status, msg) {
    G.status = status; G.msg = msg || '';
    const b = $('syncBtn');
    if (!b) return;
    b.hidden = !clientId() || !gMeta();
    b.className = 'sync-btn ' + status;
    const m = gMeta();
    const title = {
      ok: `Synced to Google Drive${m && m.lastSync ? ' · ' + new Date(m.lastSync).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}`,
      syncing: 'Syncing…', needs: 'Tap to sync with Google Drive', offline: 'Offline — will sync when you’re back online', error: 'Sync problem — tap to retry',
    }[status] || '';
    b.title = title; b.setAttribute('aria-label', title);
    if (currentView === 'settings') renderDriveCard();
  }
  function scheduleSync() {
    if (!clientId() || !gMeta()) return;
    clearTimeout(G.timer);
    G.timer = setTimeout(() => syncNow(false), 2500);
  }

  /** Sync with Drive. interactive=true means the user tapped, so we may send them to sign in. */
  async function syncNow(interactive) {
    if (!clientId() || !gMeta()) { setSyncStatus('off'); return; }
    if (!navigator.onLine) { setSyncStatus('offline'); if (interactive) toast('Offline — will sync later'); return; }
    if (!getToken()) { if (interactive) signIn(); else setSyncStatus('needs'); return; }
    if (G.busy) { G.again = true; return; }
    G.busy = true;
    setSyncStatus('syncing');
    try {
      const m = Object.assign({}, gMeta());
      if (!m.email) {
        try { const a = await (await gfetch(`${DRIVE}/about?fields=user(emailAddress,displayName)`)).json(); m.email = a.user && a.user.emailAddress; m.name = a.user && a.user.displayName; } catch (e) { if (e.auth) throw e; }
      }
      if (!(await stillThere(m.folderId))) m.folderId = (await findFile('Watch Dog', null, FOLDER)) || (await createFolder('Watch Dog'));
      if (!(await stillThere(m.photosId))) m.photosId = (await findFile('Photos', m.folderId, FOLDER)) || (await createFolder('Photos', m.folderId));
      if (!(await stillThere(m.fileId))) m.fileId = await findFile(DATA_NAME, m.folderId);

      // 1) pull and merge
      let remote = null;
      if (m.fileId) { try { remote = await (await gfetch(`${DRIVE}/files/${m.fileId}?alt=media`)).json(); } catch (e) { if (e.auth) throw e; remote = null; } }
      if (remote && typeof remote === 'object') {
        const del = Object.assign({}, remote.deleted || {});
        for (const [id, t] of Object.entries(state.deleted)) del[id] = Math.max(del[id] || 0, t);
        state.deleted = del;
        state.entries = mergeList(state.entries, remote.entries, del, (e) => (validEntry(e) ? normEntry(e) : null));
        state.pto = mergeList(state.pto, remote.pto, del, normPto);
        state.expenses = mergeList(state.expenses, remote.expenses, del, normExp);
        state.holidays = mergeList(state.holidays, remote.holidays, del, normHol);
        if ((remote.settingsUpdated || 0) > (state.meta.settingsUpdated || 0)) {
          state.settings = Object.assign({}, DEFAULT_SETTINGS, remote.settings || {});
          state.meta.settingsUpdated = remote.settingsUpdated;
        }
        // two devices both clocked in: keep the most recent open shift open
        const open = state.entries.filter((e) => e.end == null).sort((a, b) => b.start - a.start);
        for (const e of open.slice(1)) e.end = Math.min(Date.now(), open[0].start);
      }

      // 2) photos: download new ones, upload ours, drop deleted ones
      const remotePhotos = (remote && Array.isArray(remote.photos)) ? remote.photos : [];
      for (const rp of remotePhotos) {
        if (state.deleted[rp.id]) { if (rp.driveId) gfetch(`${DRIVE}/files/${rp.driveId}`, { method: 'DELETE' }).catch(() => {}); continue; }
        const mine = PH.list.find((p) => p.id === rp.id);
        if (!mine && rp.driveId && PH.db) {
          try {
            const blob = await (await gfetch(`${DRIVE}/files/${rp.driveId}?alt=media`)).blob();
            const rec = { id: rp.id, day: rp.day, w: rp.w, h: rp.h, caption: rp.caption || '', created: rp.created || Date.now(), updated: rp.updated || 0, driveId: rp.driveId, blob };
            await idbReq('readwrite', (st) => st.put(rec)); PH.list.push(rec);
          } catch (e) { if (e.auth) throw e; }
        } else if (mine && (rp.updated || 0) > (mine.updated || 0)) {
          Object.assign(mine, { caption: rp.caption || '', day: rp.day, updated: rp.updated, driveId: mine.driveId || rp.driveId });
          await idbReq('readwrite', (st) => st.put(mine)).catch(() => {});
        }
      }
      for (const p of PH.list) {
        if (p.driveId) continue;
        try {
          p.driveId = await multipartUpload({ name: `${p.day} ${p.caption ? p.caption.replace(/[\\/:*?"<>|]/g, '').slice(0, 60) : p.id}.jpg`, parents: [m.photosId], appProperties: { watchdogId: p.id } }, p.blob);
          await idbReq('readwrite', (st) => st.put(p)).catch(() => {});
        } catch (e) { if (e.auth) throw e; }
      }

      // 3) push the merged data back
      const yearAgo = Date.now() - 366 * DAY;
      for (const [id, t] of Object.entries(state.deleted)) if (t < yearAgo) delete state.deleted[id];
      const data = {
        app: 'watchdog', version: 1, savedAt: new Date().toISOString(),
        settings: state.settings, settingsUpdated: state.meta.settingsUpdated || 0,
        entries: state.entries, pto: state.pto, expenses: state.expenses, holidays: state.holidays, deleted: state.deleted,
        photos: PH.list.filter((p) => p.driveId).map((p) => ({ id: p.id, day: p.day, w: p.w, h: p.h, caption: p.caption, created: p.created, updated: p.updated || 0, driveId: p.driveId })),
      };
      const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
      m.fileId = await multipartUpload(m.fileId ? {} : { name: DATA_NAME, parents: [m.folderId] }, blob, m.fileId);
      m.lastSync = Date.now();
      state.meta.google = Object.assign({}, m, { on: true });
      save({ noSync: true });
      setSyncStatus('ok');
      if (interactive) toast('Synced with Google Drive');
      render();
    } catch (e) {
      if (e.auth) { setSyncStatus('needs'); if (interactive) toast('Sign-in expired — tap the cloud icon'); }
      else { setSyncStatus('error', e.message); if (interactive) toast('Couldn’t sync right now'); }
    } finally {
      G.busy = false;
      if (G.again) { G.again = false; scheduleSync(); }
    }
  }
  function renderDriveCard() {
    const el = $('driveCard');
    if (!el) return;
    if (!clientId()) { el.innerHTML = '<h2>Google Drive</h2><p class="hint">Not set up yet (see README).</p>'; return; }
    const m = gMeta();
    if (!m) {
      el.innerHTML = `<h2>Google Drive</h2><p class="hint">Saves to a <b>Watch Dog</b> folder in your Drive.</p>
        <button type="button" class="gbtn" data-gsignin>${GOOGLE_G}<span>Sign in with Google</span></button>`;
      return;
    }
    const when = m.lastSync ? new Date(m.lastSync).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'not yet';
    const st = { ok: 'Up to date', syncing: 'Syncing…', needs: 'Sign-in expired — tap Sync now', offline: 'Offline — will sync later', error: 'Last sync failed — tap Sync now' }[G.status] || '';
    el.innerHTML = `<h2>Google Drive</h2>
      <p class="kvline">${m.email ? `Signed in as <b>${esc(m.email)}</b>` : 'Signed in'}</p>
      <p class="hint">Last synced: ${esc(when)}${st ? ' · ' + esc(st) : ''}</p>
      <div class="row-actions">
        <button type="button" class="btn primary" data-gsync>Sync now</button>
        ${m.folderId ? `<a class="btn" href="https://drive.google.com/drive/folders/${esc(m.folderId)}" target="_blank" rel="noopener">Open folder</a>` : ''}
        <button type="button" class="btn" data-gsignout>Sign out</button>
      </div>`;
  }
  const GOOGLE_G = '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.6 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>';

  // ---------- PDF ----------
  let logoImg = null;
  function preloadLogo() { logoImg = new Image(); logoImg.src = 'img/logo-pdf.jpg'; }
  function fileStamp(from, to) { return from === addDays(to, -1) ? dayKey(from) : `${dayKey(from)}_to_${dayKey(addDays(to, -1))}`; }

  function buildPdf(from, to, label, opts) {
    if (!window.jspdf || !window.jspdf.jsPDF) { toast('PDF library failed to load.'); return null; }
    const now = Date.now();
    const s = S();
    const sum = summarize(from, to, now);
    const doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'letter' });
    const W = doc.internal.pageSize.getWidth();
    const M = 40;
    const accent = [43, 45, 48];      // charcoal
    const amber = [242, 169, 0];
    const showPay = sum.pay != null;

    // Header
    doc.setFillColor(...amber);
    doc.rect(0, 0, W, 6, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.setTextColor(20);
    doc.text('Timesheet', M, 44);
    doc.setFontSize(12); doc.setFont('helvetica', 'normal'); doc.setTextColor(80);
    doc.text(label, M, 62);
    if (logoImg && logoImg.complete && logoImg.naturalWidth) {
      try { doc.addImage(logoImg, 'JPEG', W - M - 86, 16, 86, 86 * logoImg.naturalHeight / logoImg.naturalWidth); } catch (e) { /* no logo */ }
    }
    doc.setFontSize(9); doc.setTextColor(120);
    doc.text(`Generated ${new Date(now).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`, M, 76);

    let y = 96;
    const info = [];
    if (s.name) info.push(['Name', s.name]);
    if (s.employer) info.push(['Employer', s.employer]);
    if (s.position) info.push(['Position', s.position]);
    info.push(['Period', `${fmtDate(from, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} – ${fmtDate(addDays(to, -1), { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}`]);
    doc.setFontSize(10);
    for (const [k, v] of info) {
      doc.setFont('helvetica', 'bold'); doc.setTextColor(90); doc.text(k + ':', M, y);
      doc.setFont('helvetica', 'normal'); doc.setTextColor(20); doc.text(String(v), M + 62, y);
      y += 15;
    }
    y += 6;

    // Summary
    const summaryBody = [
      ['Total hours', `${fmtHM(sum.total)}  (${fmtDec(sum.total)} h)`, 'Days worked', String(sum.days)],
      ['Regular hours', `${fmtHM(sum.reg)}  (${fmtDec(sum.reg)} h)`, 'Shifts', String(sum.rows.length)],
      ['Overtime hours', `${fmtHM(sum.ot)}  (${fmtDec(sum.ot)} h)`, 'PTO earned', `${fmtHM(sum.pto)}  (${fmtDec(sum.pto)} h)`],
      ['Paid hours', `${fmtHM(sum.paid)}  (${fmtDec(sum.paid)} h)${sum.ptoUsed ? ' incl. PTO' : ''}`, 'Avg per day worked', sum.days ? fmtHM(sum.total / sum.days) : '0:00'],
      ['Unpaid breaks', `${fmtHM(sum.brk)}  (${fmtDec(sum.brk)} h)`, showPay ? 'Gross pay' : 'Overtime rule', showPay ? fmtMoney(sum.pay) : otRuleText()],
    ];
    const bal = ptoBalance(Math.min(to, addDays(startOfDay(now), 1)), now);
    if (sum.retYou != null) summaryBody.push(['Retirement (you)', `${fmtMoney(sum.retYou)}  (${s.retirePct}% of pay)`, 'Employer match', `${fmtMoney(sum.retMatch)}  (${s.matchPct}% up to ${s.matchCap}%)`]);
    if (sum.expList.length) summaryBody.push(['Mileage', `${fmtMiles(sum.miles)} mi  (${fmtMoney(sum.mileAmt)} at ${fmtMoney(Number(s.mileRate) || 0)}/mi)`, 'Expenses', `${fmtMoney(sum.expAmt)}  · total ${fmtMoney(sum.reimb)}`]);
    summaryBody.push(['PTO used', `${fmtHM(sum.ptoUsed)}  (${fmtDec(sum.ptoUsed)} h)`, `PTO balance${to > now ? ' (today)' : ''}`, `${fmtHs(bal.balance)}  (${(bal.balance / HOUR).toFixed(2)} h)`]);
    const ben = benefitWeeks(from, to, now);
    if (ben) summaryBody.push(['Benefits covered', ben.counted ? `${pctStr(ben.avg)} avg (${ben.full} of ${ben.counted} wk full)` : '—', ben.hasCost ? 'Employer / you' : 'Full coverage at', ben.hasCost ? `${fmtMoney(ben.employer)} / ${fmtMoney(ben.you)}` : `${s.benefitsHours} h/week`]);
    if (showPay) summaryBody.push(['Hourly rate', fmtMoney(Number(s.rate)), 'Overtime rule', otRuleText()]);
    doc.autoTable({
      startY: y, margin: { left: M, right: M }, theme: 'plain', body: summaryBody,
      styles: { fontSize: 10, cellPadding: { top: 4, bottom: 4, left: 6, right: 6 } },
      columnStyles: { 0: { fontStyle: 'bold', textColor: 90, cellWidth: 100 }, 2: { fontStyle: 'bold', textColor: 90, cellWidth: 115 } },
      didDrawCell: (d) => { if (d.row.index === 0 && d.column.index === 0) { /* noop */ } },
      tableLineColor: [220, 225, 230], tableLineWidth: 0.5,
    });
    y = doc.lastAutoTable.finalY + 18;

    const headStyle = { fillColor: accent, textColor: 255, fontStyle: 'bold' };
    const sectionTitle = (t) => {
      if (y > doc.internal.pageSize.getHeight() - 90) { doc.addPage(); y = 50; }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(20); doc.text(t, M, y); y += 8;
    };

    // Breakdown
    const { mode, out } = buckets(from, to, now);
    const bHead = [mode === 'day' ? 'Day' : mode === 'week' ? 'Week' : 'Month', mode === 'day' ? 'Shifts' : 'Days', 'Hours', 'Decimal', 'Regular', 'Overtime', 'PTO earned'];
    if (showPay) bHead.push('Gross pay');
    const bBody = out.map((b) => {
      const r = [b.label, String(mode === 'day' ? b.sum.rows.length : b.sum.days), fmtHM(b.sum.total), fmtDec(b.sum.total), fmtHM(b.sum.reg), fmtHM(b.sum.ot), fmtHM(b.sum.pto)];
      if (showPay) r.push(b.sum.pay ? fmtMoney(b.sum.pay) : '');
      return r;
    });
    const bFoot = ['Total', String(mode === 'day' ? sum.rows.length : sum.days), fmtHM(sum.total), fmtDec(sum.total), fmtHM(sum.reg), fmtHM(sum.ot), fmtHM(sum.pto)];
    if (showPay) bFoot.push(fmtMoney(sum.pay));
    sectionTitle(mode === 'day' ? 'Daily totals' : mode === 'week' ? 'Weekly totals' : 'Monthly totals');
    doc.autoTable({
      startY: y, margin: { left: M, right: M }, head: [bHead], body: bBody, foot: [bFoot],
      headStyles: headStyle, footStyles: { fillColor: [253, 243, 215], textColor: 20, fontStyle: 'bold' },
      styles: { fontSize: 9, halign: 'right' },
      didParseCell: (d) => { d.cell.styles.halign = d.column.index === 0 ? 'left' : 'right'; },
      alternateRowStyles: { fillColor: [248, 250, 252] },
    });
    y = doc.lastAutoTable.finalY + 20;

    // Benefits
    if (ben) {
      sectionTitle('Benefits coverage');
      const h = ['Week of', 'Hours', 'Covered'];
      if (ben.hasCost) h.push('Employer pays', 'You pay');
      const body = ben.rows.map((r) => {
        const row = [fmtDate(r.w, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }), r.future ? '' : fmtHM(r.hrs), r.future ? 'upcoming' : pctStr(r.pct)];
        if (ben.hasCost) row.push(r.future ? '' : fmtMoney(r.employer), r.future ? '' : fmtMoney(r.you));
        return row;
      });
      const foot = [`${ben.full} of ${ben.counted} weeks fully covered`, '', ben.counted ? pctStr(ben.avg) + ' avg' : ''];
      if (ben.hasCost) foot.push(fmtMoney(ben.employer), fmtMoney(ben.you));
      doc.autoTable({
        startY: y, margin: { left: M, right: M }, head: [h], body, foot: [foot],
        headStyles: headStyle, footStyles: { fillColor: [253, 243, 215], textColor: 20, fontStyle: 'bold' },
        styles: { fontSize: 9 },
        didParseCell: (d) => { d.cell.styles.halign = d.column.index === 0 ? 'left' : 'right'; },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });
      y = doc.lastAutoTable.finalY + 12;
      doc.setFont('helvetica', 'italic'); doc.setFontSize(8); doc.setTextColor(110);
      const lines = doc.splitTextToSize(benefitRuleText(), W - 2 * M);
      doc.text(lines, M, y); y += lines.length * 10 + 14;
    }

    // Mileage & expenses
    if (sum.expList.length) {
      sectionTitle('Mileage & expenses');
      const rate = Number(s.mileRate) || 0;
      doc.autoTable({
        startY: y, margin: { left: M, right: M }, head: [['Date', 'Type', 'Details', 'Miles', 'Amount']],
        body: sum.expList.map((x) => {
          const t = fromLocalInput(x.day);
          return [fmtDate(t, { month: '2-digit', day: '2-digit', year: 'numeric' }) + ' ' + fmtDow(t), x.kind === 'miles' ? 'Mileage' : 'Expense',
            [x.vendor, x.note].filter(Boolean).join(' — '), x.kind === 'miles' ? fmtMiles(x.miles) : '', fmtMoney(x.kind === 'miles' ? x.miles * rate : x.amount)];
        }),
        foot: [['Total', '', `Mileage ${fmtMoney(sum.mileAmt)} + expenses ${fmtMoney(sum.expAmt)}`, fmtMiles(sum.miles), fmtMoney(sum.reimb)]],
        headStyles: headStyle, footStyles: { fillColor: [253, 243, 215], textColor: 20, fontStyle: 'bold' },
        styles: { fontSize: 8.5, cellPadding: 4 }, columnStyles: { 2: { cellWidth: 230 } },
        didParseCell: (d) => { if (d.column.index >= 3) d.cell.styles.halign = 'right'; },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });
      y = doc.lastAutoTable.finalY + 20;
    }

    // Holidays
    if (sum.holList.length) {
      sectionTitle('Holidays (unpaid)');
      doc.autoTable({
        startY: y, margin: { left: M, right: M }, head: [['Date', 'Day', 'Holiday']],
        body: sum.holList.map((x) => { const t = fromLocalInput(x.day); return [fmtDate(t, { month: '2-digit', day: '2-digit', year: 'numeric' }), fmtDow(t), x.name]; }),
        headStyles: headStyle, styles: { fontSize: 8.5, cellPadding: 4 }, alternateRowStyles: { fillColor: [248, 250, 252] },
      });
      y = doc.lastAutoTable.finalY + 20;
    }

    // PTO used
    if (sum.ptoList.length) {
      sectionTitle('PTO used');
      doc.autoTable({
        startY: y, margin: { left: M, right: M }, head: [['Date', 'Day', 'Hours', 'Note']],
        body: sum.ptoList.map((p) => { const t = fromLocalInput(p.day); return [fmtDate(t, { month: '2-digit', day: '2-digit', year: 'numeric' }), fmtDow(t), fmtHM(p.ms), p.note || '']; }),
        foot: [['Total', '', fmtHM(sum.ptoUsed), '']],
        headStyles: headStyle, footStyles: { fillColor: [253, 243, 215], textColor: 20, fontStyle: 'bold' },
        styles: { fontSize: 8.5, cellPadding: 4 }, columnStyles: { 3: { cellWidth: 260 } },
        didParseCell: (d) => { if (d.column.index === 2) d.cell.styles.halign = 'right'; },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });
      y = doc.lastAutoTable.finalY + 20;
    }

    // Detail
    if (opts.detail) {
      sectionTitle('Time entries');
      const dHead = ['Date', 'Day', 'In', 'Out', 'Break', 'Hours', 'OT', 'Note'];
      const dBody = sum.rows.map(({ e, dur, ot, brk }) => [
        fmtDate(e.start, { month: '2-digit', day: '2-digit', year: 'numeric' }),
        fmtDow(e.start),
        fmtTime(e.start),
        e.end == null ? 'In progress' : fmtTime(e.end) + (startOfDay(e.end) !== startOfDay(e.start) ? ` (${fmtDow(e.end)})` : ''),
        brk >= MIN ? `${Math.round(brk / MIN)} min` : '',
        fmtHM(dur),
        ot ? fmtHM(ot) : '',
        e.note || '',
      ]);
      doc.autoTable({
        startY: y, margin: { left: M, right: M }, head: [dHead],
        body: dBody.length ? dBody : [[{ content: 'No time entries in this period.', colSpan: 8, styles: { halign: 'center', textColor: 120 } }]],
        foot: dBody.length ? [['Total', '', '', '', sum.brk >= MIN ? fmtHM(sum.brk) : '', fmtHM(sum.total), fmtHM(sum.ot), '']] : undefined,
        headStyles: headStyle, footStyles: { fillColor: [253, 243, 215], textColor: 20, fontStyle: 'bold' },
        styles: { fontSize: 8.5, cellPadding: 4 },
        columnStyles: { 5: { fontStyle: 'bold' }, 7: { cellWidth: 150 } },
        didParseCell: (d) => { if ([4, 5, 6].includes(d.column.index)) d.cell.styles.halign = 'right'; },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });
      y = doc.lastAutoTable.finalY + 20;
    }

    // Photos
    if (opts.photoData && opts.photoData.length) {
      const H = doc.internal.pageSize.getHeight();
      doc.addPage(); y = 50;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.setTextColor(20); doc.text('Photos', M, y); y += 14;
      const colW = (W - 2 * M - 14) / 2;
      const byDay = new Map();
      for (const ph of opts.photoData) { if (!byDay.has(ph.p.day)) byDay.set(ph.p.day, []); byDay.get(ph.p.day).push(ph); }
      for (const [k, list] of [...byDay.entries()].sort()) {
        if (y > H - 120) { doc.addPage(); y = 50; }
        y += 12;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(20);
        doc.text(fmtDate(fromLocalInput(k), { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }), M, y); y += 8;
        for (let i = 0; i < list.length; i += 2) {
          const pair = list.slice(i, i + 2).map((ph) => {
            let w = colW, h = colW * (ph.p.h / ph.p.w);
            if (h > 250) { h = 250; w = h * (ph.p.w / ph.p.h); }
            const cap = ph.p.caption ? doc.splitTextToSize(ph.p.caption, colW) : [];
            return { ph, w, h, cap };
          });
          const rowH = Math.max(...pair.map((q) => q.h + q.cap.length * 10)) + 14;
          if (y + rowH > H - 40) { doc.addPage(); y = 50; }
          pair.forEach((q, j) => {
            const x = M + j * (colW + 14);
            try { doc.addImage(q.ph.data, 'JPEG', x, y, q.w, q.h, undefined, 'FAST'); } catch (e) { /* skip bad image */ }
            if (q.cap.length) { doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(70); doc.text(q.cap, x, y + q.h + 10); }
          });
          y += rowH;
        }
      }
    }

    // Signatures
    if (opts.sign) {
      if (y > doc.internal.pageSize.getHeight() - 110) { doc.addPage(); y = 60; }
      y += 30;
      doc.setDrawColor(120); doc.setLineWidth(0.6);
      const colW = (W - 2 * M - 40) / 2;
      doc.line(M, y, M + colW, y); doc.line(M + colW + 40, y, W - M, y);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(90);
      doc.text(`Employee signature${s.name ? ' — ' + s.name : ''}`, M, y + 13);
      doc.text('Date', M + colW - 60, y + 13);
      doc.text('Supervisor signature', M + colW + 40, y + 13);
      doc.text('Date', W - M - 60, y + 13);
    }

    // Footer page numbers
    const pages = doc.internal.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i);
      doc.setFontSize(8); doc.setTextColor(140); doc.setFont('helvetica', 'normal');
      const H = doc.internal.pageSize.getHeight();
      doc.text(`${s.name ? s.name + ' · ' : ''}Timesheet · ${label}`, M, H - 20);
      doc.text(`Page ${i} of ${pages}`, W - M, H - 20, { align: 'right' });
    }
    return doc;
  }

  /** Build the PDF for a period and return { blob, name } (null if it failed). */
  async function makePdf(from, to, label, opts) {
    if (opts.photos) {
      const a = dayKey(from), b = dayKey(addDays(to, -1));
      const ps = PH.list.filter((p) => p.day >= a && p.day <= b).sort((x, y) => (x.day === y.day ? x.created - y.created : x.day < y.day ? -1 : 1));
      if (ps.length) {
        toast('Adding photos to PDF…');
        opts.photoData = await Promise.all(ps.map(async (p) => ({ p, data: await blobToDataURL(p.blob) })));
      }
    }
    const doc = buildPdf(from, to, label, opts);
    if (!doc) return null;
    return { blob: doc.output('blob'), name: `Timesheet_${fileStamp(from, to)}.pdf` };
  }
  async function exportPdf(from, to, label, opts) {
    const r = await makePdf(from, to, label, opts);
    if (r) saveFile(r.blob, r.name, 'application/pdf');
  }
  /** Build the PDF and hand it to the phone's share sheet (Messages, Mail, etc.). */
  async function sharePdf(from, to, label, opts) {
    const r = await makePdf(from, to, label, opts);
    if (!r) return;
    const text = `${S().name ? S().name + '’s timesheet' : 'Timesheet'}: ${label}`;
    shareFile(r.blob, r.name, 'application/pdf', text);
  }
  async function shareFile(blob, name, type, text) {
    const file = new File([blob], name, { type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name, text }); return; }
      catch (e) {
        if (e && e.name === 'AbortError') return;
        // Building the PDF took long enough that the browser wants a fresh tap.
        if (e && e.name === 'NotAllowedError') { askAgain(() => shareFile(blob, name, type, text), name); return; }
      }
    }
    saveFile(blob, name, type);
    toast('PDF downloaded');
  }

  function exportCsv(from, to) {
    const sum = summarize(from, to, Date.now());
    const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const lines = [['Date', 'Day', 'Clock In', 'Clock Out', 'Break (min)', 'Hours (h:mm)', 'Hours (decimal)', 'Overtime (decimal)', 'PTO earned (decimal)', 'PTO used (decimal)', 'Note'].map(q).join(',')];
    for (const { e, dur, ot, brk } of sum.rows) {
      lines.push([dayKey(e.start), fmtDow(e.start), toLocalInput(e.start).replace('T', ' '), e.end == null ? '' : toLocalInput(e.end).replace('T', ' '),
        Math.round(brk / MIN), fmtHM(dur), fmtDec(dur), fmtDec(ot), fmtDec(ot * (Number(S().ptoRate) || 0)), '', e.note || ''].map(q).join(','));
    }
    for (const p of sum.ptoList) {
      lines.push([p.day, fmtDow(fromLocalInput(p.day)), 'PTO', '', '', '', '', '', '', fmtDec(p.ms), p.note || ''].map(q).join(','));
    }
    lines.push(['Total', '', '', '', Math.round(sum.brk / MIN), fmtHM(sum.total), fmtDec(sum.total), fmtDec(sum.ot), fmtDec(sum.pto), fmtDec(sum.ptoUsed), ''].map(q).join(','));
    if (sum.expList.length) {
      const rate = Number(S().mileRate) || 0;
      lines.push('', ['Date', 'Day', 'Type', 'Details', 'Miles', 'Amount'].map(q).join(','));
      for (const x of sum.expList) lines.push([x.day, fmtDow(fromLocalInput(x.day)), x.kind === 'miles' ? 'Mileage' : 'Expense', [x.vendor, x.note].filter(Boolean).join(' - '), x.kind === 'miles' ? x.miles : '', (x.kind === 'miles' ? x.miles * rate : x.amount).toFixed(2)].map(q).join(','));
      lines.push(['Total', '', '', '', sum.miles, sum.reimb.toFixed(2)].map(q).join(','));
    }
    if (sum.holList.length) {
      lines.push('', ['Date', 'Day', 'Holiday (unpaid)'].map(q).join(','));
      for (const x of sum.holList) lines.push([x.day, fmtDow(fromLocalInput(x.day)), x.name].map(q).join(','));
    }
    saveFile(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv' }), `Timesheet_${fileStamp(from, to)}.csv`, 'text/csv');
  }

  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  async function saveFile(blob, name, type) {
    // iOS home-screen apps can't do normal downloads; use the share sheet ("Save to Files").
    if (isIOS && navigator.canShare) {
      try {
        const file = new File([blob], name, { type });
        if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; }
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        if (e && e.name === 'NotAllowedError') { askAgain(() => saveFile(blob, name, type), name); return; }
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast(`Saved ${name}`);
  }

  let pendingAction = null;
  function askAgain(fn, name) {
    pendingAction = fn;
    $('readyName').textContent = name;
    $('readyDlg').showModal();
  }

  // ---------- Settings ----------
  function renderSettings() {
    renderDriveCard();
    const f = $('settingsForm');
    const s = S();
    for (const k of Object.keys(DEFAULT_SETTINGS)) {
      const el = f.elements[k];
      if (el && document.activeElement !== el) el.value = String(s[k]);
    }
    $('aboutVer').textContent = `Watch Dog version ${APP_VERSION} · updated ${APP_UPDATED}`;
    $('lastBackup').textContent = state.meta.lastBackup
      ? `Last backup: ${new Date(state.meta.lastBackup).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`
      : 'No backup downloaded yet.';
    const n = state.entries.length;
    const first = n ? sorted()[0].start : null;
    const np = PH.list.length;
    $('storageInfo').textContent = `${n} entr${n === 1 ? 'y' : 'ies'}${np ? ` and ${np} photo${np === 1 ? '' : 's'}` : ''} stored on this device${first ? ' since ' + fmtDate(first) : ''}.`;
  }
  function onSettingsInput(ev) {
    const el = ev.target;
    if (!el.name || !(el.name in DEFAULT_SETTINGS)) return;
    let v = el.value;
    const def = DEFAULT_SETTINGS[el.name];
    if (typeof def === 'number') { v = Number(v); if (!Number.isFinite(v) || v < 0) v = def; }
    if (typeof def === 'boolean') v = v === 'true';
    state.settings[el.name] = v;
    state.meta.settingsUpdated = Date.now();
    if (el.name === 'weekStart') sheetWeek = startOfWeek(sheetWeek + 3 * DAY);
    save();
    $('savedHint').textContent = 'Saved ✓';
    clearTimeout(onSettingsInput.t);
    onSettingsInput.t = setTimeout(() => { $('savedHint').textContent = ''; }, 1500);
  }

  async function backup() {
    let photos = [];
    try { photos = await Promise.all(PH.list.map(async (p) => ({ id: p.id, day: p.day, w: p.w, h: p.h, caption: p.caption, created: p.created, updated: p.updated || 0, data: await blobToDataURL(p.blob) }))); }
    catch (e) { toast('Some photos could not be added to the backup.'); }
    const data = { app: 'timeclock', version: 2, exportedAt: new Date().toISOString(), settings: state.settings, entries: state.entries, pto: state.pto, expenses: state.expenses, holidays: state.holidays, photos };
    state.meta.lastBackup = Date.now();
    save();
    saveFile(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `TimeClock_backup_${dayKey(Date.now())}.json`, 'application/json');
    renderSettings();
  }
  function restore(file) {
    const r = new FileReader();
    r.onload = async () => {
      let data;
      try { data = JSON.parse(r.result); } catch (e) { toast('That file is not a valid backup.'); return; }
      if (!data || !Array.isArray(data.entries)) { toast('That file is not a Time Clock backup.'); return; }
      const entries = data.entries.filter(validEntry).map(normEntry);
      const photos = Array.isArray(data.photos) ? data.photos.filter((p) => p && typeof p.data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.day)) : null;
      if (!confirm(`Restore ${entries.length} entries${photos ? ` and ${photos.length} photos` : ''} from this backup? This replaces the ${state.entries.length} entries${photos ? ` and ${PH.list.length} photos` : ''} currently on this device.`)) return;
      state.entries = entries;
      state.pto = (Array.isArray(data.pto) ? data.pto : []).map(normPto).filter(Boolean);
      state.expenses = (Array.isArray(data.expenses) ? data.expenses : []).map(normExp).filter(Boolean);
      state.holidays = (Array.isArray(data.holidays) ? data.holidays : []).map(normHol).filter(Boolean);
      state.settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
      save();
      if (photos && PH.db) {
        try {
          const recs = await Promise.all(photos.map(async (p) => ({ id: p.id || uid(), day: p.day, w: p.w || 1600, h: p.h || 1200, caption: p.caption || '', created: p.created || Date.now(), blob: await dataURLToBlob(p.data) })));
          await idbReq('readwrite', (st) => { st.clear(); recs.forEach((r) => st.put(r)); });
          PH.urls.forEach((u) => URL.revokeObjectURL(u)); PH.urls.clear();
          PH.list = recs;
        } catch (e) { toast('Entries restored, but photos could not be restored.'); }
      }
      toast(`Restored ${entries.length} entries${photos ? ` and ${photos.length} photos` : ''}`);
      render();
    };
    r.readAsText(file);
  }
  async function checkForUpdate() {
    if (!navigator.onLine) { toast('You’re offline'); return; }
    try {
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
      if (!reg) { toast('Updates are checked automatically when the app is opened.'); return; }
      await reg.update();
      if (reg.installing || reg.waiting) {
        toast('Update found — reloading…');
        navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
        setTimeout(() => location.reload(), 4000);
      } else toast(`You have the latest version (${APP_VERSION}).`);
    } catch (e) { toast('Couldn’t check for updates right now.'); }
  }
  function wipe() {
    if (!confirm('Erase ALL time entries and settings from this device? This cannot be undone.')) return;
    if (prompt('Type ERASE to confirm') !== 'ERASE') return;
    state = { entries: [], pto: [], expenses: [], holidays: [], deleted: {}, undo: [], settings: Object.assign({}, DEFAULT_SETTINGS), meta: {} };
    save();
    if (PH.db) idbReq('readwrite', (st) => st.clear()).catch(() => {});
    PH.list = [];
    toast('All data erased');
    render();
  }

  // ---------- Wire up ----------
  function init() {
    document.querySelectorAll('.tabbar button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
    $('punchBtn').addEventListener('click', punch);
    $('breakBtn').addEventListener('click', toggleBreak);
    const MIC_SVG = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
    document.querySelectorAll('.mic:empty').forEach((b) => { b.innerHTML = MIC_SVG; });
    document.querySelectorAll('.gbtn').forEach((b) => { if (!b.querySelector('svg')) b.insertAdjacentHTML('afterbegin', GOOGLE_G); });
    if (!SR) document.body.classList.add('no-sr');
    $('voiceCmdBtn').hidden = !SR;
    $('voiceCmdBtn').addEventListener('click', () => {
      const b = $('voiceCmdBtn');
      listen(b, (t) => voiceCommand(t), (t) => toast('“' + t + '”'));
      if (b.classList.contains('listening')) toast('Listening…');
    });
    document.addEventListener('click', (ev) => { const m = ev.target.closest('.mic'); if (m) { ev.preventDefault(); micForField(m); } });
    document.addEventListener('click', (ev) => {
      const u = ev.target.closest('.undo-btn');
      if (u) { ev.stopPropagation(); ev.preventDefault(); doUndo(u.dataset.undo); }
    }, true);
    $('todayList').addEventListener('click', (ev) => { const li = ev.target.closest('li[data-id]'); if (li) openEdit(li.dataset.id); });
    $('sheetDays').addEventListener('keydown', (ev) => {
      if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches('.entry[role=button]')) { ev.preventDefault(); ev.target.click(); }
    });
    $('warnOut').addEventListener('click', () => { if (clockOut()) { vibrate(); render(); } });
    $('warnFix').addEventListener('click', () => { const o = openEntry(); if (o) { openEdit(o.id); setTimeout(() => F('end').focus(), 60); } });
    let noteT;
    $('shiftNote').addEventListener('input', (ev) => {
      clearTimeout(noteT);
      noteT = setTimeout(() => { const o = openEntry(); if (o) { o.note = ev.target.value.trim(); stamp(o); save(); } }, 400);
    });

    $('weekPrev').addEventListener('click', () => { sheetWeek = startOfWeek(addDays(sheetWeek, -7) + 3 * DAY); renderSheet(); });
    $('weekNext').addEventListener('click', () => { sheetWeek = startOfWeek(addDays(sheetWeek, 7) + 3 * DAY); renderSheet(); });
    $('weekToday').addEventListener('click', () => { sheetWeek = startOfWeek(Date.now()); renderSheet(); });
    // photos
    document.addEventListener('click', (ev) => { const t = ev.target.closest('.thumb[data-photo]'); if (t) openPhoto(t.dataset.photo); });
    $('clockPhotoBtn').addEventListener('click', () => pickPhotos(dayKey(Date.now())));
    $('photoInput').addEventListener('change', (e) => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length && photoTargetDay) addPhotos(fs, photoTargetDay).then((recs) => { const cb = photoCallback; photoCallback = null; if (cb && recs && recs.length) cb(recs); }); });
    $('photoClose').addEventListener('click', closePhoto);
    $('photoDelete').addEventListener('click', deletePhoto);
    $('photoDlg').addEventListener('cancel', (e) => { e.preventDefault(); closePhoto(); });
    // sharing
    $('sheetShareBtn').addEventListener('click', () => {
      const from = sheetWeek, to = addDays(sheetWeek, 7);
      sharePdf(from, to, `Week of ${fmtDate(from, { month: 'long', day: 'numeric', year: 'numeric' })}`, { detail: true, sign: $('optSign').checked, photos: $('optPhotos').checked });
    });
    $('repShareBtn').addEventListener('click', () => {
      const [from, to] = repRange();
      sharePdf(from, to, repLabel(from, to), { detail: $('optDetail').checked, sign: $('optSign').checked, photos: $('optPhotos').checked });
    });
    $('readySave').addEventListener('click', () => { $('readyDlg').close(); const fn = pendingAction; pendingAction = null; if (fn) fn(); });
    $('readyCancel').addEventListener('click', () => { pendingAction = null; $('readyDlg').close(); });

    $('sheetDays').addEventListener('click', (ev) => {
      const ph = ev.target.closest('[data-photo-day]');
      if (ph) { pickPhotos(ph.dataset.photoDay); return; }
      const a = ev.target.closest('.add-day');
      if (a) { openChooser(Number(a.dataset.day)); return; }
      const hl = ev.target.closest('[data-hol]'); if (hl) { openHol(hl.dataset.hol); return; }
      const ex = ev.target.closest('[data-exp]'); if (ex) { openExp(ex.dataset.exp); return; }
      const pt = ev.target.closest('[data-pto]'); if (pt) { openPto(pt.dataset.pto); return; }
      const b = ev.target.closest('.entry'); if (b) openEdit(b.dataset.id);
    });
    $('addEntryBtn').addEventListener('click', () => openChooser(null));
    document.querySelectorAll('#addDlg [data-add]').forEach((b) => b.addEventListener('click', () => chooserPick(b.dataset.add)));
    $('addCancel').addEventListener('click', () => $('addDlg').close());
    document.querySelectorAll('#expSeg button').forEach((b) => b.addEventListener('click', () => setExpKind(b.dataset.k)));
    $('expForm').addEventListener('submit', saveExp);
    $('expForm').addEventListener('input', () => { $('expErr').textContent = ''; updateExpPreview(); });
    $('expCancel').addEventListener('click', () => { stopListening(); $('expDlg').close(); });
    $('expDelete').addEventListener('click', deleteExp);
    $('expPhotoBtn').addEventListener('click', () => {
      const r = readExp();
      pickPhotos(r.day || dayKey(Date.now()), (recs) => { expPhotoId = recs[0].id; renderExpPhoto(); });
    });
    $('holForm').addEventListener('submit', saveHol);
    $('holCancel').addEventListener('click', () => $('holDlg').close());
    $('holDelete').addEventListener('click', deleteHol);
    $('holAddAll').addEventListener('click', addAllHolidays);
    $('ptoForm').addEventListener('submit', savePto);
    $('ptoForm').addEventListener('input', () => { $('ptoErr').textContent = ''; updatePtoPreview(); });
    $('ptoCancel').addEventListener('click', () => { stopListening(); $('ptoDlg').close(); });
    $('ptoDelete').addEventListener('click', deletePto);
    $('sheetPdfBtn').addEventListener('click', () => {
      const from = sheetWeek, to = addDays(sheetWeek, 7);
      exportPdf(from, to, `Week of ${fmtDate(from, { month: 'long', day: 'numeric', year: 'numeric' })}`, { detail: true, sign: $('optSign').checked, photos: $('optPhotos').checked });
    });

    $('editForm').addEventListener('submit', saveEdit);
    $('editCancel').addEventListener('click', closeEdit);
    $('editDlg').addEventListener('close', stopListening);
    $('editForm').addEventListener('input', (ev) => { if (ev.target.name === 'quick') applyQuick(); else updatePreview(); $('editErr').textContent = ''; });
    $('editDelete').addEventListener('click', deleteEdit);

    document.querySelectorAll('#periodSeg button').forEach((b) => b.addEventListener('click', () => {
      repType = b.dataset.p;
      if (repType === 'custom' && !$('repFrom').value) {
        const [f, t] = [startOfMonth(repAnchor), addMonths(startOfMonth(repAnchor), 1)];
        $('repFrom').value = dayKey(f); $('repTo').value = dayKey(addDays(t, -1));
      }
      renderReports();
    }));
    $('repPrev').addEventListener('click', () => shiftRep(-1));
    $('repNext').addEventListener('click', () => shiftRep(1));
    $('repToday').addEventListener('click', () => { repAnchor = Date.now(); renderReports(); });
    $('repFrom').addEventListener('change', renderReports);
    $('repTo').addEventListener('change', renderReports);
    $('repPdfBtn').addEventListener('click', () => {
      const [from, to] = repRange();
      exportPdf(from, to, repLabel(from, to), { detail: $('optDetail').checked, sign: $('optSign').checked, photos: $('optPhotos').checked });
    });
    $('repCsvBtn').addEventListener('click', () => { const [from, to] = repRange(); exportCsv(from, to); });

    $('settingsForm').addEventListener('input', onSettingsInput);
    $('settingsForm').addEventListener('change', onSettingsInput);
    $('settingsForm').addEventListener('submit', (e) => e.preventDefault());
    $('backupBtn').addEventListener('click', backup);
    $('restoreInput').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) restore(f); e.target.value = ''; });
    $('wipeBtn').addEventListener('click', wipe);
    $('updateBtn').addEventListener('click', checkForUpdate);
    $('sheetRetRow').addEventListener('click', () => {
      if (!$('sheetRetRow').classList.contains('no-cost')) return;
      showView('settings');
      const f = $('settingsForm').elements.rate;
      f.scrollIntoView({ block: 'center' }); f.focus();
    });
    $('sheetBenRow').addEventListener('click', () => {
      if (!$('sheetBenRow').classList.contains('no-cost')) return;
      showView('settings');
      const f = $('settingsForm').elements.benefitsCost;
      f.scrollIntoView({ block: 'center' }); f.focus();
    });
    document.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-gsignin]')) signIn();
      else if (ev.target.closest('[data-gsync]')) syncNow(true);
      else if (ev.target.closest('[data-gsignout]')) signOut();
    });
    $('syncBtn').addEventListener('click', () => syncNow(true));
    $('drivePromptNo').addEventListener('click', () => { state.meta.drivePromptDismissed = true; save({ noSync: true }); render(); });
    window.addEventListener('online', () => syncNow(false));
    window.addEventListener('offline', () => { if (gMeta()) setSyncStatus('offline'); });
    setSyncStatus(gMeta() ? (getToken() ? 'ok' : 'needs') : 'off');
    $('statsPrev').addEventListener('click', () => { statsYear--; renderStats(); });
    $('statsNext').addEventListener('click', () => { if (statsYear < new Date().getFullYear()) { statsYear++; renderStats(); } });
    $('weekChart').addEventListener('pointerover', (ev) => showChartTip(ev.target.closest('.wc-bar')));
    $('weekChart').addEventListener('pointerleave', () => showChartTip(null));
    $('weekChart').addEventListener('click', (ev) => showChartTip(ev.target.closest('.wc-bar')));
    $('weekChart').addEventListener('focusin', (ev) => showChartTip(ev.target.closest('.wc-bar')));
    $('sumDismiss').addEventListener('click', () => { state.meta.summarySeen = addDays(startOfWeek(Date.now()), -7); save(); renderClock(); });
    $('sumShare').addEventListener('click', () => {
      const last = addDays(startOfWeek(Date.now()), -7);
      sharePdf(last, addDays(last, 7), `Week of ${fmtDate(last, { month: 'long', day: 'numeric', year: 'numeric' })}`, { detail: true, sign: false, photos: true });
    });
    preloadLogo();

    // Keep everything live
    setInterval(() => {
      if (document.hidden) return;
      if (currentView === 'clock') renderClock();
    }, 1000);
    setInterval(() => {
      if (document.hidden) return;
      const hadUndo = state.undo.length;
      pruneUndo();
      if (hadUndo !== state.undo.length) save();
      if (!openEntry() && !hadUndo) return;
      if (currentView === 'sheet' && !$('editDlg').open) renderSheet();
      if (currentView === 'reports') renderReports();
    }, 30000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { state = load(); render(); syncNow(false); } });
    window.addEventListener('storage', (e) => { if (e.key === KEY) { state = load(); render(); } });

    // Install prompt (Android / desktop Chrome)
    let deferred = null;
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; $('installBtn').hidden = false; });
    $('installBtn').addEventListener('click', async () => {
      if (!deferred) return;
      deferred.prompt();
      await deferred.userChoice.catch(() => null);
      deferred = null; $('installBtn').hidden = true;
    });
    window.addEventListener('appinstalled', () => { $('installBtn').hidden = true; });

    // Ask the browser to never evict our data
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

    // Offline support
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }

    loadPhotos().then(() => {
      if (handleAuthRedirect()) return;
      syncNow(false);
    });
    let v = 'clock';
    try { v = sessionStorage.getItem('tc.view') || 'clock'; } catch (e) { /* ignore */ }
    showView(['clock', 'sheet', 'stats', 'reports', 'settings'].includes(v) ? v : 'clock');
  }

  // Expose a tiny hook for tests/debugging
  window.TimeClock = { get state() { return state; }, summarize, buildPdf, benefitWeeks, sharePdf, get photos() { return PH.list; } };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
