import * as L from './league.js';
import draftHistory, { HISTORY_WINS, HISTORY_EXTRA_PICKS, HISTORY_DRAFTS, SEASON_RECORDS } from './draft-history.js';
import { COUNTRIES, GOLFER_COUNTRY, HISTORY_DEFAULT_COUNTRY, countryCode, flagUrl } from './golfer-countries.js';
import { SKILL_AREAS, SKILL_FACTS, skillIndex, findSkill, lsgPlayerUrl } from './skills.js';
import * as T from './tgl.js';

// ───────────────────────── State ─────────────────────────
const S = {
  config: L.DEFAULT_CONFIG,
  tournaments: [],
  weeks: {},
  ver: -1,
  storage: 'redis',
  lb: {},
  lbLoading: {},
  route: { tab: 'week', week: null },
  me: localStorage.getItem('gd.me') || null,
  pin: localStorage.getItem('gd.pin') || '',
  adminPin: localStorage.getItem('gd.adminPin') || '',
  lbFilter: 'all',
  draftSearch: '',
  showTaken: false,
  armed: null, // golfer key awaiting confirm tap
  adminWeek: null,
};

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => `${n < 0 ? '−' : ''}$${Math.abs(Math.round(n)).toLocaleString()}`;
const todayISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, data });
  return data;
}

function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast show${err ? ' err' : ''}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.className = 'toast'), 2600);
}

// ───────────────────────── Draft alerts (web push) ─────────────────────────
// iPhone only allows them in the app added to the Home Screen (iOS 16.4+).
const PUSH = {
  supported: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
  standalone: window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
  ios: /iPhone|iPad|iPod/.test(navigator.userAgent),
  on: false,
  busy: false,
};
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').then(async (reg) => {
    if (!PUSH.supported) return;
    const sub = await reg.pushManager.getSubscription();
    PUSH.on = !!sub && Notification.permission === 'granted';
    if (PUSH.on && S.me) api('/api/push', { action: 'subscribe', degen: S.me, sub: sub.toJSON(), pin: S.pin }).catch(() => {});
    if ($('#pushRow')) $('#pushRow').outerHTML = pushRowHtml();
  }).catch(() => {});
}
function pushRowHtml() {
  if (!S.me) return '';
  let inner;
  if (PUSH.ios && !PUSH.standalone) inner = '<span>🔔 To get an alert when you’re on the clock, add Golf Degens to your Home Screen (Share › Add to Home Screen) and open it from there.</span>';
  else if (!PUSH.supported) inner = '<span>🔔 This browser can’t show draft alerts.</span>';
  else if (Notification.permission === 'denied') inner = '<span>🔔 Alerts are blocked for this app. Turn them on in your phone’s Settings › Notifications.</span>';
  else if (PUSH.on) inner = `<span>🔔 Draft alerts on for <b>${esc(S.me)}</b></span><button type="button" class="btn sm" id="pushTest">Test</button><button type="button" class="btn sm" id="pushOff">Turn off</button>`;
  else inner = `<span>🔔 Get an alert when you’re on the clock</span><button type="button" class="btn sm primary" id="pushOn"${PUSH.busy ? ' disabled' : ''}>Turn on</button>`;
  return `<div class="push-row" id="pushRow">${inner}</div>`;
}
const b64ToBytes = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };
async function pushTurnOn() {
  PUSH.busy = true;
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Alerts weren’t allowed');
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await api('/api/push');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
    await api('/api/push', { action: 'subscribe', degen: S.me, sub: sub.toJSON(), pin: S.pin });
    PUSH.on = true;
    toast('Draft alerts on');
  } catch (e) { toast(e.message || 'Couldn’t turn on alerts', true); }
  PUSH.busy = false;
  if ($('#pushRow')) $('#pushRow').outerHTML = pushRowHtml();
}
async function pushTurnOff() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await api('/api/push', { action: 'unsubscribe', endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
  } catch {}
  PUSH.on = false;
  toast('Draft alerts off');
  if ($('#pushRow')) $('#pushRow').outerHTML = pushRowHtml();
}

// ───────────────────────── Data loading ─────────────────────────
async function loadAll() {
  const d = await api('/api/state?all=1');
  S.config = d.config;
  S.tournaments = L.parseSchedule(d.schedule.rows, d.schedule.year);
  S.weeks = d.weeks || {};
  S.tgl = T.tglState(d.tgl);
  S.tglStats = d.tglStats || null;
  S.ver = d.ver;
  S.storage = d.storage;
  S._season = null;
}

async function loadLb(week, force) {
  if (S.lbLoading[week]) return;
  S.lbLoading[week] = true;
  try {
    const d = await api(`/api/leaderboard?week=${week}${force ? '&force=1' : ''}`);
    S.lb[week] = d;
    // The server saves results as it learns them; use them right away rather than waiting for the next poll.
    const res = d.results;
    if (res && (res.frlFinal || res.final)) {
      S.weeks[week] = { ...rec(week), result: { final: res.final, frlFinal: res.frlFinal, winner: res.winner, frlLeaders: res.frlLeaders, dfl: res.dfl } };
      S._season = null;
    }
  } catch (e) {
    if (!S.lb[week]) S.lb[week] = { error: e.message, players: [] };
  } finally {
    S.lbLoading[week] = false;
  }
}

const rec = (w) => S.weeks[w] || { picks: [] };
// Leaderboard for a week with the commissioner's manual WDs applied.
function lbFor(w) {
  const lb = S.lb[w];
  const wd = (rec(w).override || {}).wd;
  if (!lb || !Array.isArray(wd) || !wd.length || !lb.players) return lb;
  return { ...lb, players: L.applyManualWd(lb.players, wd) };
}
const tourn = (w) => S.tournaments.find((t) => t.week === w);
const seasonMoney = () => season();
function season() {
  if (!S._season) S._season = L.computeSeason(S.tournaments, S.weeks, S.config);
  return S._season;
}

function draftState(w) {
  const t = tourn(w), r = rec(w), fmt = L.weekFormat(t, r);
  const total = (fmt.rounds + (fmt.dfl ? 1 : 0)) * S.config.degens.length;
  const picks = r.picks || [];
  const clock = r.order ? L.onTheClock(r.order, fmt, picks) : null;
  return { t, r, fmt, picks, total, clock, hasOrder: !!(r.order && r.order.length), complete: picks.length >= total };
}

// ───────────────────────── Polling ─────────────────────────
// Fast (3s) while a draft is live on screen, slow otherwise; paused when the app is hidden.
let pollTimer = null;
function schedulePoll() {
  clearTimeout(pollTimer);
  if (document.hidden) return;
  const w = S.route.week;
  const ds = S.route.tab === 'week' && w ? draftState(w) : null;
  const drafting = ds && ds.hasOrder && !ds.complete;
  pollTimer = setTimeout(poll, drafting ? 3000 : 45000);
}
// On TGL match days, any open app nudges the server to check ESPN (the server throttles to every 10 minutes).
function nudgeTgl() {
  if (!S.tgl || !T.tglSyncDue(S.tgl) || Date.now() - (S.tglNudged || 0) < 5 * 60e3) return;
  S.tglNudged = Date.now();
  api('/api/tgl?sync=1').then((x) => { S.tgl = T.tglState(x.tgl); if (S.route.tab === 'tgl') render(); }).catch(() => {});
}
async function poll() {
  nudgeTgl();
  try {
    const { ver } = await api('/api/state?only=ver');
    if (ver !== S.ver) { await loadAll(); render(); }
    const w = S.route.week;
    if (S.route.tab === 'week' && w) {
      const lb = S.lb[w];
      const live = lb && lb.event && lb.event.state === 'in';
      const age = lb ? Date.now() - (lb._fetchedAt || 0) : Infinity;
      if (!lb || (live && age > 55_000) || (!lb.final && age > 5 * 60_000)) {
        await loadLb(w);
        if (S.card && S.card.week === w) loadScorecard();
        if (S.lb[w]) S.lb[w]._fetchedAt = Date.now();
        render();
      }
    }
  } catch {}
  schedulePoll();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

// ───────────────────────── Routing ─────────────────────────
const TABS = [
  { id: 'week', label: 'This Week', icon: '<path d="M6 21V3l11 4-11 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><ellipse cx="12" cy="21" rx="7" ry="1.6" fill="currentColor" opacity=".35"/>' },
  { id: 'money', label: 'Money', icon: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15 9.2c-.6-1-1.7-1.5-3-1.5-1.8 0-3 .9-3 2.2 0 3 6 1.6 6 4.4 0 1.3-1.3 2.2-3.1 2.2-1.4 0-2.6-.6-3.1-1.6M12 6v12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' },
  { id: 'schedule', label: 'Schedule', icon: '<rect x="3.5" y="5" width="17" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3.5 10h17M8 3v4M16 3v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' },
  { id: 'tgl', label: 'TGL', icon: '<rect x="3" y="4" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="10" r="2.2" fill="currentColor"/><path d="M8 20h8M12 16v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' },
  { id: 'stats', label: 'Stats', icon: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' },
  { id: 'admin', label: 'Commish', icon: '<circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' },
];

function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '').split('/');
  const tab = TABS.some((t) => t.id === h[0]) ? h[0] : 'week';
  let week = Number(h[1]) || null;
  if (tab === 'week' && !week && S.tournaments.length) week = L.currentWeek(S.tournaments, todayISO());
  S.route = { tab, week };
}
const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };
window.addEventListener('hashchange', () => { parseRoute(); S.armed = null; S.lbHoldH = 0; S.teamsExpanded = false; S.card = null; S.watch = false; S.skipDirty = true; render(); window.scrollTo(0, 0); });

function renderTabs() {
  // Commish isn't a tab any more — it's the gear button next to your initials.
  const tabs = TABS.filter((t) => t.id !== 'admin');
  const html = tabs.map((t) => `<button type="button" data-tab="${t.id}" ${S.route.tab === t.id ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${t.icon}</svg><span>${t.label}</span></button>`).join('');
  $('.tabs-bottom').innerHTML = html;
  $('.tabs-top').innerHTML = tabs.map((t) => `<button type="button" data-tab="${t.id}" ${S.route.tab === t.id ? 'aria-current="page"' : ''}>${t.label}</button>`).join('');
  $('#meChip').textContent = S.me || 'Who?';
  $('#commishBtn').toggleAttribute('aria-current', S.route.tab === 'admin');
  $('#commishBtn').classList.toggle('unlocked', !!S.adminPin);
}
document.addEventListener('click', (e) => {
  const tb = e.target.closest('[data-tab]');
  if (tb) go(tb.dataset.tab === 'week' ? '#/week' : `#/${tb.dataset.tab}`);
});
$('#meChip').addEventListener('click', () => whoAmI());
$('#commishBtn').addEventListener('click', () => go(S.route.tab === 'admin' ? '#/week' : '#/admin'));

// ───────────────────────── Score colors ─────────────────────────
// Green scale under par, yellow at even, red scale over par.
function mix(a, b, t) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * t)).join(',')})`;
}
function scoreStyle(n) {
  if (n == null) return '';
  if (n === 0) return 'background:#FFF0B8;color:#5C4500';
  if (n < 0) { const t = Math.min(1, -n / 18); return `background:${mix('#EAF6EE', '#5DB37E', t)};color:${t > .65 ? '#fff' : '#0B4A27'}`; }
  const t = Math.min(1, n / 10);
  return `background:${mix('#FDECEC', '#E57373', t)};color:${t > .7 ? '#fff' : '#8A1C1C'}`;
}
const scoreCell = (n, extra = '') => `<span class="score num" style="${scoreStyle(n)}">${n == null ? '–' : L.fmtToPar(n)}${extra}</span>`;
const MOON = '<svg class="moon" viewBox="0 0 24 24" aria-label="Moonshot" role="img"><title>Moonshot</title><path d="M20.5 14.6A8.6 8.6 0 0 1 9.4 3.5a8.6 8.6 0 1 0 11.1 11.1z" fill="#F5C451" stroke="#B8860B" stroke-width="1.3" stroke-linejoin="round"/><circle cx="9.5" cy="13" r="1.2" fill="#D9A520"/><circle cx="13.5" cy="17" r="0.9" fill="#D9A520"/></svg>';
// Country flag (from ESPN's player data). Disappears quietly if the image can't load.
const flagImg = (src, country, cls = '') => (src ? `<img class="flag ${cls}" src="${esc(src)}" alt="" title="${esc(country || '')}" loading="lazy" onerror="this.remove()">` : '');
const pFlag = (p, cls) => (p ? flagImg(p.flag, p.country, cls) : '');
const FRL_BADGE = '<span class="frl-badge" title="First Round Leader">FRL</span>';
// Same badge pinned to a cell's top-right corner, so it never changes a table's widths.
const FRL_CORNER = '<span class="frl-badge frl-corner" title="First Round Leader">FRL</span>';
const moonKeys = (w) => new Set((rec(w).moonshots || []).map(L.nameKey));
const degenTag = (d) => `<span class="degen-tag${d === S.me ? ' me' : ''}">${esc(d)}</span>`;

// ───────────────────────── WEEK VIEW ─────────────────────────
function renderWeek() {
  const w = S.route.week;
  const ds = draftState(w);
  const { t, r, fmt, picks } = ds;
  if (!S.lb[w] && !S.lbLoading[w]) loadLb(w).then(() => { if (S.lb[w]) S.lb[w]._fetchedAt = Date.now(); render(); });
  const lb = lbFor(w);
  const players = (lb && lb.players) || [];
  const ev = lb && lb.event;
  const sw = season().weeks.find((x) => x.week === w) || {};
  const res = L.effectiveResults(r);
  const own = L.ownership(picks);
  const live = ev && ev.state === 'in' && !/complete|suspend|delay/i.test(ev.detail || '');

  const { prev, next } = L.neighbors(S.tournaments, w);
  const isCurrent = L.currentWeek(S.tournaments, todayISO()) === w;

  let html = '';
  if (S.storage === 'memory') html += `<div class="warn"><b>Database not connected.</b> Data is only kept in this server's memory. Add Upstash Redis in Vercel (see README) before the league uses the app.</div>`;

  html += `
  <section class="week-head">
    <div class="week-nav">
      <button class="arrow" type="button" data-week="${prev ? prev.week : ''}" ${prev ? '' : 'disabled'} aria-label="Previous tournament">‹</button>
      <div class="week-title-wrap">
        <div class="week-title">
          <div class="wk">${t.label ? esc(t.label) : `Week ${t.week}`}${isCurrent ? ' · This week' : ''}</div>
          <h1>${esc(t.name)}</h1>
          <div class="sub">${esc(t.dateLabel)} · ${esc(t.course)}</div>
        </div>
        <select id="weekSelect" aria-label="Choose tournament">${S.tournaments.map((x) => `<option value="${x.week}" ${x.week === w ? 'selected' : ''}>${x.label ? esc(x.label) : `Wk ${x.week}`} · ${esc(x.name)}</option>`).join('')}</select>
      </div>
      <button class="arrow" type="button" data-week="${next ? next.week : ''}" ${next ? '' : 'disabled'} aria-label="Next tournament">›</button>
    </div>
    <div class="chips">
      <span class="chip ${t.tier === 1 ? 'gold' : ''}">Tier ${t.tier}</span>
      ${t.tag ? `<span class="chip">${esc(t.tag)}</span>` : ''}
      <span class="chip">${esc(fmt.label)}</span>
      <span class="chip">${esc(t.location)}</span>
      ${ev ? `<span class="chip ${live ? 'live' : ''}">${esc(ev.state === 'post' ? 'Final' : ev.detail || (ev.state === 'pre' ? 'Upcoming' : 'Live'))}</span>` : ''}
    </div>
    <div class="watch-row"><button type="button" class="watch-btn" id="howToWatch">${TV_ICON}<span>How to Watch</span>${watchLiveNow(t, r) ? '<span class="watch-live">LIVE</span>' : ''}</button></div>
  </section>`;

  html += renderPots(ds, sw, res, players, own, ev);

  if (!ds.complete) html += renderDraft(ds, players);

  html += renderTeams(ds, players);

  // Once Round 2 starts, the round-leader boards (R1, then R2, then R3) move below the Degen Leaderboard.
  const roundStarted = (n) => players.some((p) => p.rounds && p.rounds[n - 1] && p.rounds[n - 1].toPar != null);
  if (!roundStarted(2)) {
    html += `<div class="grid-2" style="margin-bottom:14px">${renderMMGW(ds, lb)}${renderFrlCard(ds, sw, res, players, own)}</div>`;
    html += renderLeaderboard(ds, lb, own);
  } else {
    html += `<div style="margin-bottom:14px">${renderMMGW(ds, lb)}</div>`;
    html += renderLeaderboard(ds, lb, own);
    html += `<div class="grid-2 round-leaders${roundStarted(3) ? ' three' : ''}">${renderFrlCard(ds, sw, res, players, own)}${renderRoundLeaderCard(2, players, own)}${roundStarted(3) ? renderRoundLeaderCard(3, players, own) : ''}</div>`;
  }

  html += renderTeamsFull(ds, players);
  html += renderScorecard(ds, own);
  html += renderSkillSheet();
  html += renderWatch(ds);
  return html;
}

const ownerLabel = (map, key) => map.get(key) || 'Undrafted';

function renderPots(ds, sw, res, players, own, ev) {
  const { t, r, fmt } = ds;
  const N = S.config.degens.length;
  const stake = L.stakeFor(t, r, S.config);
  const frl = sw.frlStake ?? S.config.frlBase;
  // Cards show just the pot; green when a Degen has won it, amber when the FRL rolled over.
  const mainCls = res.final && res.winner && own.reg.get(res.winner.key) ? 'won' : '';
  let frlCls = '';
  if (!sw.noFrl && res.frlFinal) {
    const owners = res.frlLeaders.map((p) => own.reg.get(p.key));
    frlCls = owners.length && owners.every(Boolean) ? 'won' : 'rolled';
  }
  const frlAmt = sw.noFrl
    ? '<div class="amt"><small>No FRL</small></div>'
    : `<div class="amt num">$${frl * (N - 1)} <small>$${frl}/Degen</small></div>`;
  let html = `<div class="pots">
    <div class="pot ${mainCls}"><div class="lbl">Winner pot</div><div class="amt num">$${stake * (N - 1)} <small>$${stake}/Degen</small></div></div>
    <div class="pot ${frlCls}"><div class="lbl">FRL pot</div>${frlAmt}</div>`;
  const swk = season().weeks.find((x) => x.week === t.week) || {};
  if (swk.mmgwStake) {
    html += `<div class="pot ${(swk.mmgwDegens || []).length ? 'won' : ''}"><div class="lbl">MMGW pot</div><div class="amt num">$${swk.mmgwStake * (N - 1)} <small>$${swk.mmgwStake}/Degen</small></div></div>`;
  }
  if (fmt.dfl) {
    html += `<div class="pot"><div class="lbl">DFL pot</div><div class="amt num">$${S.config.dflStake * (N - 1)} <small>$${S.config.dflStake}/Degen</small></div></div>`;
  }
  return html + '</div>';
}

// ── Draft board ──
function draftPool(ds, players) {
  const odds = new Map((ds.r.odds || []).map((o) => [L.nameKey(o.name), o.odds]));
  const pool = players.filter((p) => p.status !== 'wd').map((p) => ({ name: p.name, id: p.id, key: p.key, flag: p.flag, country: p.country, odds: odds.get(p.key) ?? null, order: p.order }));
  const have = new Set(pool.map((p) => p.key));
  (ds.r.odds || []).forEach((o, i) => { const k = L.nameKey(o.name); if (!have.has(k)) pool.push({ name: o.name, id: null, key: k, odds: o.odds, order: 1000 + i }); });
  pool.sort((a, b) => (L.impliedProb(b.odds) - L.impliedProb(a.odds)) || a.order - b.order || a.name.localeCompare(b.name));
  return pool;
}

function renderDraft(ds, players) {
  const { r, fmt, picks, clock } = ds;
  if (!ds.hasOrder) {
    return `<section class="card"><div class="card-h"><h2>Draft</h2></div><div class="empty">The draft order for this week hasn't been set yet.<br><span class="faint">The commissioner can set it or upload the season's draft orders on the Commish tab.</span></div></section>`;
  }
  const admin = !!S.adminPin;
  const mine = clock && clock.degen === S.me;
  const canPick = clock && (mine || admin) && !r.draftLocked;
  const taken = new Map(picks.map((p) => [L.nameKey(p.golfer.name), p.degen]));
  const pool = draftPool(ds, players);
  const q = L.nameKey(S.draftSearch);
  const list = pool.filter((p) => (!q || p.key.includes(q)) && (S.showTaken || !taken.has(p.key)));
  const totalRounds = fmt.rounds + (fmt.dfl ? 1 : 0);

  // Upcoming order strip: next 12 slots of the snake
  const seq = L.snakeSequence(r.order, fmt);
  const upcoming = seq.slice(picks.length, picks.length + 12);

  let html = `<section class="card" id="draft">
    <div class="card-h"><h2>Draft</h2><span class="right faint num">Pick ${picks.length + 1} of ${ds.total}</span></div>
    <div class="draft-banner ${mine ? 'mine' : ''}">
      <div class="clock">${clock ? esc(clock.degen) : '—'}</div>
      <div class="meta">${mine ? '<b>You\'re on the clock.</b> ' : 'On the clock · '}Round ${clock.round} of ${totalRounds}${clock.dfl ? ' · <b>DFL round</b> — pick who finishes dead last' : ''}${r.draftLocked ? ' · <b>Draft locked</b>' : ''}</div>
    </div>
    ${pushRowHtml()}
    <div class="order-strip">${upcoming.map((s, i) => `<span class="slot ${i === 0 ? 'now' : ''} ${s.degen === S.me ? 'me' : ''}">${i === 0 ? '▶ ' : ''}${esc(s.degen)}<span class="faint" style="font-weight:500"> ${s.pick}</span></span>`).join('')}</div>
    <div class="search">
      <span class="search-box"><input id="draftSearch" type="search" placeholder="Search ${pool.length} golfers" value="${esc(S.draftSearch)}" autocomplete="off"><button type="button" class="search-x" data-clear="draftSearch" aria-label="Clear search">×</button></span>
      <label><input type="checkbox" id="showTaken" ${S.showTaken ? 'checked' : ''}> Taken</label>
    </div>`;
  if (!pool.length) {
    html += `<div class="empty">ESPN hasn't posted this week's field yet.<br><span class="faint">It usually appears early in tournament week. The commissioner can also paste DraftKings odds to load the field.</span></div>`;
  } else {
    html += `<div class="players">${list.slice(0, 250).map((p) => {
      const by = taken.get(p.key);
      const armed = S.armed === p.key;
      return `<div class="player-row ${by ? 'taken' : ''}">
        <span class="nm tappable" data-skill="${esc(p.name)}" data-odds="${p.odds != null ? p.odds : ''}" data-by="${by || ''}">${pFlag(p)}${esc(p.name)} <span class="sk-i" aria-hidden="true">ⓘ</span></span>
        <span class="od">${p.odds != null ? L.fmtOdds(p.odds) : ''}</span>
        ${by ? degenTag(by) : `<button class="btn sm ${armed ? 'green' : 'primary'}" type="button" data-pick="${esc(p.key)}" data-name="${esc(p.name)}" data-id="${esc(p.id || '')}" ${canPick ? '' : 'disabled'}>${armed ? 'Confirm' : 'Draft'}</button>`}
      </div>`;
    }).join('') || '<div class="empty">No golfers match.</div>'}</div>`;
  }
  const notes = [];
  if (r.oddsAt) notes.push(`Odds pasted ${new Date(r.oddsAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}`);
  if (!S.me) notes.push('Tap <b>Who?</b> at the top to say which Degen you are.');
  else if (!mine && !admin) notes.push(`You can draft when it's your turn. You're <b>${esc(S.me)}</b>.`);
  if (admin && !mine) notes.push('Commissioner mode: you can make this pick for them.');
  if (notes.length) html += `<div class="note">${notes.join(' · ')}</div>`;
  return html + '</section>';
}

// "Updated 12:19 PM · Refresh" — lives in the header of the first scores card.
function refreshCtl(w, withExpand) {
  const lb = S.lb[w];
  const expand = withExpand ? '<button type="button" id="teamsExpand" class="icon-btn" aria-label="Expand to all rounds" title="Show all rounds"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' : '';
  if (!lb || !lb.ts) return expand ? `<span class="right refresh-ctl">${expand}</span>` : '';
  const t = new Date(lb.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `<span class="right refresh-ctl">${lb.stale ? '<span class="neg-amt">ESPN unreachable · </span>' : ''}<span class="faint"><span class="upd-word">Updated </span>${t}</span><button type="button" id="refreshLb" ${S.lbLoading[w] ? 'disabled' : ''}>${S.lbLoading[w] ? 'Refreshing…' : 'Refresh'}</button>${expand}</span>`;
}

// ── Tournament scoring (team table) ──
const shortName = (n) => { const p = String(n).trim().split(/\s+/); return p.length < 2 ? n : `${p[0][0]}. ${p.slice(1).join(' ')}`; };
const lastName = (n) => { const p = String(n).trim().split(/\s+/); return p.length < 2 ? n : p.slice(1).join(' '); };

// Everything both views need: which golfer each Degen has in each round, and how he's doing.
function teamData(ds, players) {
  const { r, fmt, picks, clock } = ds;
  const order = r.order || [];
  const lb = lbFor(ds.t.week);
  const degens = order.length ? order : [...new Set(picks.map((p) => p.degen))];
  const totalRounds = fmt.rounds + (fmt.dfl ? 1 : 0);
  const counted = {};
  for (const d of degens) counted[d] = new Set(L.mmgwFor(picks.filter((p) => p.degen === d), lb, fmt).counted);
  // FRL winner(s), once round 1 is complete (not on multi-course weeks with no FRL).
  const sw = season().weeks.find((x) => x.week === ds.t.week) || {};
  const res = L.effectiveResults(r);
  const frlKeys = new Set(!sw.noFrl && res.frlFinal ? res.frlLeaders.map((x) => x.key) : []);
  // Tournament winner: once final, the Degen who drafted the winner (regular pick) gets a gold row.
  const winKey = res.final && res.winner ? res.winner.key : null;
  const winDegen = winKey ? (picks.find((p) => !p.dfl && L.nameKey(p.golfer.name) === winKey) || {}).degen || null : null;
  const roundLabel = (i, short) => (fmt.dfl && i === totalRounds ? (short ? 'DFL' : 'DFL pick') : short ? `R${i}` : `Round ${i}`);
  const cell = (d, i) => {
    const pk = picks.find((p) => p.degen === d && p.round === i);
    if (!pk) return { empty: true, isNext: !!(clock && clock.degen === d && clock.round === i) };
    const pl = L.findPlayer(players, pk.golfer);
    const out = !!pl && pl.status !== 'active';
    return { pk, pl, out, isCounted: !!pl && counted[d].has(pl.key), frl: !pk.dfl && frlKeys.has(L.nameKey(pk.golfer.name)) };
  };
  const scoreHtml = (c) => (!c.pl ? '<span class="faint">–</span>' : c.out ? `<span class="score num out-score">${c.pl.toPar == null ? c.pl.status.toUpperCase() : L.fmtToPar(c.pl.toPar)}</span>` : scoreCell(c.pl.toPar));
  return { degens, totalRounds, roundLabel, cell, scoreHtml, fmt, winDegen, winKey };
}

function teamTable(td, { compact } = {}) {
  const { degens, totalRounds, roundLabel, cell, scoreHtml, winDegen, winKey } = td;
  let cols = '<col class="c-degen">', head = '<th class="sticky-col">Degen</th>';
  for (let i = 1; i <= totalRounds; i++) {
    cols += '<col class="c-golfer"><col class="c-score">';
    head += `<th class="round">${roundLabel(i, compact)}</th><th class="c">Score</th>`;
  }
  const rows = degens.map((d) => {
    let cells = `<td class="sticky-col">${degenTag(d)}</td>`;
    for (let i = 1; i <= totalRounds; i++) {
      const c = cell(d, i);
      if (c.empty) { cells += `<td class="${c.isNext ? 'pick-next' : 'pick-empty'}">${c.isNext ? 'On the clock' : '—'}</td><td></td>`; continue; }
      const name = esc(c.pk.golfer.name);
      cells += `<td class="gcell tappable${c.frl ? ' has-frl' : ''}${winKey && !c.pk.dfl && L.nameKey(c.pk.golfer.name) === winKey ? ' win-g' : ''}" title="${name}" data-card="${name}">${c.frl ? FRL_CORNER : ''}${pFlag(c.pl)}<span class="golfer ${c.out ? 'cut' : ''} ${c.isCounted ? 'counted' : ''}"><span class="nm-full">${name}</span><span class="nm-short">${esc(shortName(c.pk.golfer.name))}</span></span>${c.out ? `<span class="tag-cut">${c.pl.status.toUpperCase()}</span>` : ''}</td>
        <td class="c sc tappable${winKey && !c.pk.dfl && L.nameKey(c.pk.golfer.name) === winKey ? ' win-sc' : ''}" data-card="${name}" ${winKey && !c.pk.dfl && L.nameKey(c.pk.golfer.name) === winKey ? 'title="Tournament winner"' : ''}>${scoreHtml(c)}</td>`;
    }
    return `<tr class="${d === S.me ? 'me' : ''}${d === winDegen ? ' winner-row' : ''}">${cells}</tr>`;
  }).join('');
  return `<table class="team-table ${compact ? 'compact' : ''}" style="--rounds:${totalRounds}"><colgroup>${cols}</colgroup><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

// Upright phone: Degens as rows, rounds as columns; each cell stacks last name over score so
// every round fits across the screen.
function teamGrid(td) {
  const { degens, totalRounds, roundLabel, cell, scoreHtml, winDegen, winKey } = td;
  let head = '<th class="dg"></th>';
  for (let i = 1; i <= totalRounds; i++) head += `<th class="c">${roundLabel(i, true)}</th>`;
  const rows = degens.map((d) => {
    let cells = `<th class="dg">${degenTag(d)}</th>`;
    for (let i = 1; i <= totalRounds; i++) {
      const c = cell(d, i);
      if (c.empty) { cells += `<td class="${c.isNext ? 'pick-next' : 'pick-empty'}">${c.isNext ? 'Up' : '—'}</td>`; continue; }
      cells += `<td class="tappable${c.frl ? ' has-frl' : ''}${winKey && !c.pk.dfl && L.nameKey(c.pk.golfer.name) === winKey ? ' win-g' : ''}" title="${esc(c.pk.golfer.name)}" data-card="${esc(c.pk.golfer.name)}">${c.frl ? FRL_CORNER : ''}<div class="g-nm golfer ${c.out ? 'cut' : ''} ${c.isCounted ? 'counted' : ''}">${pFlag(c.pl, 'sm')}${esc(lastName(c.pk.golfer.name))}</div><div class="g-sc${winKey && !c.pk.dfl && L.nameKey(c.pk.golfer.name) === winKey ? ' win-sc' : ''}">${c.out ? `<span class="score num out-score">${c.pl.status.toUpperCase()}</span>` : scoreHtml(c)}</div></td>`;
    }
    return `<tr class="${d === S.me ? 'me' : ''}${d === winDegen ? ' winner-row' : ''}">${cells}</tr>`;
  }).join('');
  return `<table class="team-grid"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

function renderTeams(ds, players) {
  if (!(ds.r.order || []).length && !ds.picks.length) return '';
  const td = teamData(ds, players);
  return `<section class="card">
    <div class="card-h"><h2>Tournament Scoring</h2>${refreshCtl(ds.t.week, true)}</div>
    <div class="scroll"><div class="team-wrap">${teamTable(td)}</div></div>
    <div class="note">Bold golfers are the ${td.fmt.mmgwCount} counting toward each Degen's MMGW score.</div>
  </section>`;
}

// Full-screen view of every round.
function renderTeamsFull(ds, players) {
  if (!S.teamsExpanded || (!(ds.r.order || []).length && !ds.picks.length)) return '';
  const td = teamData(ds, players);
  const upright = window.innerWidth < 600;
  return `<div class="full-overlay" role="dialog" aria-modal="true" aria-label="Tournament Scoring, all rounds">
    <div class="fo-head">
      <div><h2>Tournament Scoring</h2><div class="faint fo-sub">${esc(ds.t.name)} · all ${td.totalRounds} rounds</div></div>
      <button class="btn sm" type="button" id="teamsClose">Close</button>
    </div>
    <div class="fo-body">${upright ? teamGrid(td) : `<div class="scroll">${teamTable(td, { compact: true })}</div>`}</div>
    <div class="note">Bold = counting toward MMGW.${upright ? ' Turn your phone sideways for the full table.' : ''}</div>
  </div>`;
}

// ── Scorecard pop-up ──
function openScorecard(name, round) {
  const w = S.route.week;
  const pl = L.findPlayer(((lbFor(w) || {}).players) || [], { name });
  // Default: the round being played (the latest one he's started), or the one asked for (FRL → 1).
  const started = pl ? pl.rounds.map((r, i) => (r && r.started ? i + 1 : 0)).filter(Boolean) : [];
  S.card = { week: w, name, round: round || (started.length ? started[started.length - 1] : 1), data: null, error: null };
  render();
  loadScorecard();
}

async function loadScorecard() {
  const c = S.card;
  if (!c) return;
  try {
    const d = await api(`/api/scorecard?week=${c.week}&golfer=${encodeURIComponent(c.name)}`);
    if (S.card === c) { c.data = d; c.error = null; render(); }
  } catch (err) {
    if (S.card === c) { c.error = err.message; render(); }
  }
}

function scNum(h) {
  if (h.strokes == null) return '';
  return `<span class="sc-num ${h.type || ''}">${h.strokes}</span>`;
}

function nineTable(r, from, label) {
  const holes = r.holes.slice(from, from + 9);
  const tot = from === 0 ? r.out : r.in;
  const cell = (v) => (v == null ? '' : v);
  return `<table class="sc-table">
    <tr class="sc-hole"><th>Hole</th>${holes.map((h) => `<th>${h.hole}</th>`).join('')}<th class="sc-tot">${label}</th></tr>
    <tr class="sc-par"><th>Par</th>${holes.map((h) => `<td>${cell(h.par)}</td>`).join('')}<td class="sc-tot">${cell(tot.par)}</td></tr>
    <tr class="sc-score"><th>Score</th>${holes.map((h) => `<td>${scNum(h)}</td>`).join('')}<td class="sc-tot"><b>${cell(tot.strokes)}</b></td></tr>
  </table>`;
}

// ── Golfer skill card (Losing Strokes Gained ratings, refreshed daily) ──
const SKILLS = { data: null, index: null, loading: null, error: null };
function loadSkills() {
  if (SKILLS.data || SKILLS.loading) return SKILLS.loading;
  try {
    const c = JSON.parse(localStorage.getItem('gd.skills') || 'null');
    if (c && c.players && c.players.length && Date.now() - c.savedAt < 12 * 3600e3) { SKILLS.data = c; SKILLS.index = skillIndex(c.players); return null; }
  } catch {}
  SKILLS.loading = api('/api/skills').then((d) => {
    SKILLS.data = d; SKILLS.index = skillIndex(d.players || []); SKILLS.error = d.players && d.players.length ? null : d.error || 'No skill data yet';
    try { if (d.players && d.players.length) localStorage.setItem('gd.skills', JSON.stringify({ ...d, savedAt: Date.now() })); } catch {}
  }).catch((e) => { SKILLS.error = e.message; }).finally(() => { SKILLS.loading = null; render(); });
  return SKILLS.loading;
}
const ordinal = (n) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
const pctTier = (p) => (p >= 80 ? 'elite' : p >= 55 ? 'good' : p >= 30 ? 'avg' : 'weak');
function skillCardHtml(name) {
  if (!SKILLS.data && !SKILLS.error) { loadSkills(); return '<div class="skill-card"><div class="faint">Loading skill ratings…</div></div>'; }
  const p = findSkill(SKILLS.index, name);
  if (!p) return `<div class="skill-card"><div class="faint">${SKILLS.error && !SKILLS.data?.players?.length ? 'Skill ratings are unavailable right now.' : 'No skill ratings for this golfer yet (not enough recent PGA TOUR shots).'}</div></div>`;
  const bars = SKILL_AREAS.map(([k, label]) => {
    const v = p[k], pc = p.pct && p.pct[k];
    if (v == null) return `<div class="sk-row"><span class="sk-l">${label}</span><span class="sk-bar"><i style="width:0"></i></span><span class="sk-v faint">–</span></div>`;
    return `<div class="sk-row"><span class="sk-l">${label}</span><span class="sk-bar"><i class="${pctTier(pc)}" style="width:${Math.max(4, pc)}%"></i></span><span class="sk-v"><b class="num">${v.toFixed(1)}</b> <span class="faint">${ordinal(pc)}</span></span></div>`;
  }).join('');
  const facts = SKILL_FACTS.filter(([k]) => p[k] != null).map(([k, label, f]) => `<div class="sk-fact"><span class="faint">${label}</span><span><b class="num">${f(p[k])}</b>${p.rk && p.rk[k] ? ` <span class="sk-rk num">${p.rk[k].rank}/${p.rk[k].of}</span>` : ''}</span></div>`).join('');
  const total = SKILLS.data.ranked || SKILLS.data.count;
  const updated = SKILLS.data.ts ? new Date(SKILLS.data.ts).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';
  return `<div class="skill-card">
    <div class="sk-head"><div><span class="sk-big num">${p.lsg != null ? p.lsg.toFixed(1) : '–'}</span><span class="sk-unit">LSG+</span></div>
      ${p.lsgRank ? `<div class="sk-rank"><b>#${p.lsgRank}</b> <span class="faint">of ${total}</span></div>` : ''}</div>
    <div class="sk-bars">${bars}</div>
    ${facts ? `<div class="sk-facts">${facts}</div>` : ''}
    <div class="sk-foot">100 = Tour average · percentiles vs. ${total} ranked golfers · last 300 shots${updated ? ` · ${updated}` : ''}<br>Data: <a href="${esc(lsgPlayerUrl(p))}" target="_blank" rel="noopener">Losing Strokes Gained</a></div>
  </div>`;
}
// Draft board: tap a golfer for his skill card.
function renderSkillSheet() {
  const k = S.skillSheet;
  if (!k) return '';
  return `<div class="sheet-backdrop" data-close-skill></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(k.name)} skills">
    <div class="sheet-grab" data-close-skill></div>
    <div class="sheet-head">
      <div class="sheet-title"><div class="sheet-name">${pFlag(k.pl, 'lg')}${esc(k.name)}</div>
        <div class="sheet-sub">${k.pl && k.pl.country ? `<span class="muted">${esc(k.pl.country)}</span>` : ''}${k.odds != null ? ` <span class="muted">${esc(L.fmtOdds(k.odds))}</span>` : ''}${k.by ? ` ${degenTag(k.by)}` : ''}</div></div>
      <button class="btn sm" type="button" data-close-skill>Close</button>
    </div>
    <div class="sheet-body">${skillCardHtml(k.name)}</div>
  </div>`;
}

function renderScorecard(ds, own) {
  const c = S.card;
  if (!c || c.week !== ds.t.week) return '';
  const pl = L.findPlayer(((lbFor(c.week) || {}).players) || [], { name: c.name });
  const key = L.nameKey(c.name);
  const owner = own.reg.get(key) || own.dfl.get(key);
  const moon = moonKeys(c.week).has(key) ? MOON : '';
  const swk = season().weeks.find((x) => x.week === c.week) || {};
  const effRes = L.effectiveResults(rec(c.week));
  const frlBadge = !swk.noFrl && effRes.frlFinal && effRes.frlLeaders.some((x) => x.key === key) ? FRL_BADGE : '';
  const d = c.data;
  // Black HIO badge when the golfer made a hole-in-one in the round being shown.
  const cr = d && d.rounds && d.rounds[c.round - 1];
  const aces = cr ? cr.holes.filter((h) => h.strokes === 1).map((h) => h.hole) : [];
  const hioBadge = aces.length ? `<span class="hio-badge" title="Hole-in-one on ${aces.map((h) => `#${h}`).join(', ')}">HIO</span>` : '';
  let body;
  if (c.error) body = `<div class="empty">${esc(c.error)}</div>`;
  else if (!d) body = '<div class="empty">Loading scorecard…</div>';
  else {
    const r = d.rounds[c.round - 1];
    const tabs = d.rounds.map((x) => `<button type="button" class="sc-tab" data-card-round="${x.round}" aria-pressed="${x.round === c.round}" ${x.played ? '' : 'disabled'}>R${x.round}</button>`).join('');
    const summary = r.played
      ? `<b>${r.total.strokes}</b>${r.toPar != null ? ` (${L.fmtToPar(r.toPar)})` : ''}${r.played < 18 ? ` · thru ${r.played}` : ''}`
      : 'Not started';
    body = `<div class="sc-tabs" role="tablist">${tabs}</div>
      <div class="sc-summary">Round ${r.round}: ${summary}</div>
      ${r.played || r.holes.some((h) => h.par != null) ? `${nineTable(r, 0, 'OUT')}${nineTable(r, 9, 'IN')}` : '<div class="empty">This round hasn\'t started.</div>'}`;
  }
  return `<div class="sheet-backdrop" data-close-card></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(c.name)} scorecard">
    <div class="sheet-grab" data-close-card></div>
    <div class="sheet-head">
      <div class="sheet-title"><div class="sheet-name">${pFlag(pl, 'lg')}${esc(c.name)}${moon}${frlBadge}${hioBadge}</div>
        <div class="sheet-sub">${pl && pl.country ? `<span class="muted">${esc(pl.country)}</span>` : ''}${owner ? degenTag(owner) : '<span class="undrafted">Undrafted</span>'}${pl && pl.pos && pl.pos !== '–' ? ` <span class="muted">${esc(pl.pos)}</span>` : ''}${pl && pl.toPar != null ? ` ${scoreCell(pl.toPar)}` : ''}</div></div>
      <button class="btn sm" type="button" data-close-card>Close</button>
    </div>
    <div class="sheet-body">${body}
      <details class="sk-details" ${S.skillsOpen ? 'open' : ''}><summary>Skill ratings</summary>${skillCardHtml(c.name)}</details></div>
  </div>`;
}

// ── How to Watch ──
const TV_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 21h6M8 3l4 3 4-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// Where each network opens. TV networks open the YouTube TV app; Peacock, ESPN+ and Paramount+ open their own apps.
// Each app is tried by its own link code first (the only thing that opens an app from a home-screen
// web app — plain website links stay in the browser), then falls back to its website.
const APPS = {
  youtubetv: { label: 'YouTube TV', scheme: 'youtubetv://', web: 'https://tv.youtube.com/' },
  peacock: { label: 'Peacock', scheme: 'peacock://', web: 'https://www.peacocktv.com/' },
  espn: { label: 'ESPN', scheme: 'sportscenter://', web: 'https://www.espn.com/watch/' },
  paramount: { label: 'Paramount+', scheme: 'paramountplus://', web: 'https://www.paramountplus.com/' },
};
const NETWORKS = [
  [/golf\s*(channel|chnl)|^gc\b|^golf$/i, 'Golf Channel', 'youtubetv'],
  [/peacock/i, 'Peacock', 'peacock'],
  [/^nbc/i, 'NBC', 'youtubetv'],
  [/espn\s*\+|espn plus|pga tour live/i, 'ESPN+', 'espn'],
  [/^espn/i, 'ESPN', 'youtubetv'],
  [/paramount/i, 'Paramount+', 'paramount'],
  [/^cbs/i, 'CBS', 'youtubetv'],
];
const networkInfo = (n) => {
  const hit = NETWORKS.find(([re]) => re.test(String(n).trim()));
  if (!hit) return { name: String(n).trim(), app: null, url: null };
  return { name: hit[1], app: hit[2] || null, url: hit[2] ? APPS[hit[2]].web : hit[3] };
};
function openApp(key) {
  const a = APPS[key];
  if (!a) return;
  let left = false;
  const gone = () => { left = true; };
  document.addEventListener('visibilitychange', gone, { once: true });
  window.addEventListener('pagehide', gone, { once: true });
  window.location.href = a.scheme; // opens the app if installed
  setTimeout(() => { if (!left && !document.hidden) window.location.href = a.web; }, 1500); // else its website
}
function etNow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}
const dayLabel = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const watchLiveNow = (t, r) => { const n = etNow(); return L.tvWindows(t, r).some((w) => L.windowLive(w, n.date, n.minutes)); };

function renderWatch(ds) {
  if (!S.watch) return '';
  const { t, r } = ds;
  const lb = S.lb[t.week];
  const windows = L.tvWindows(t, r);
  const now = etNow();
  const espnNets = (lb && lb.event && lb.event.broadcasts) || [];
  // App buttons: every network in the schedule plus any ESPN lists, de-duplicated.
  const nets = [];
  for (const n of [...windows.flatMap((w) => w.networks), ...espnNets]) { const i = networkInfo(n); if (!nets.some((x) => x.name === i.name)) nets.push(i); }
  let body = '';
  if (windows.length) {
    const byDay = new Map();
    for (const w of windows) { if (!byDay.has(w.date)) byDay.set(w.date, []); byDay.get(w.date).push(w); }
    body += [...byDay].map(([date, list]) => `<div class="tv-day ${date === now.date ? 'today' : ''}">
      <div class="tv-day-h">${esc(dayLabel(date))}${date === now.date ? '<span class="tv-today">Today</span>' : ''}</div>
      ${list.map((w) => { const on = L.windowLive(w, now.date, now.minutes); return `<div class="tv-row ${on ? 'on' : ''}">
        <div class="tv-time">${esc(w.start)}${w.end ? ` – ${esc(w.end)}` : ''}</div>
        <div class="tv-nets">${w.networks.map((n) => `<span class="tv-net">${esc(networkInfo(n).name)}</span>`).join('')}${on ? '<span class="watch-live">LIVE NOW</span>' : ''}</div>
      </div>`; }).join('')}
    </div>`).join('');
  } else {
    body += `<div class="empty" style="padding:16px 8px">TV times for this tournament haven't been posted yet.${espnNets.length ? '' : '<br><span class="faint">Check back during tournament week.</span>'}</div>`;
  }
  if (nets.length) {
    body += `<div class="tv-apps-h">Watch on</div><div class="tv-apps">${nets.map((n) => n.app
      ? `<button type="button" class="tv-app" data-app="${n.app}"><span class="tv-app-n">${esc(n.name)}<small>${esc(APPS[n.app].label)} app</small></span><span aria-hidden="true">↗</span></button>`
      : n.url
        ? `<a class="tv-app" href="${n.url}" target="_blank" rel="noopener"><span class="tv-app-n">${esc(n.name)}<small>website</small></span><span aria-hidden="true">↗</span></a>`
        : `<span class="tv-app plain">${esc(n.name)}</span>`).join('')}</div>`;
  }
  return `<div class="sheet-backdrop" data-close-watch></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="How to watch ${esc(t.name)}">
    <div class="sheet-grab" data-close-watch></div>
    <div class="sheet-head">
      <div class="sheet-title"><div class="sheet-name">How to Watch</div><div class="sheet-sub muted">${esc(t.name)} · all times ET</div></div>
      <button class="btn sm" type="button" data-close-watch>Close</button>
    </div>
    <div class="sheet-body">${body}</div>
  </div>`;
}

// Commissioner: TV windows (ET) for How to Watch.
function readTvRows() {
  return [...document.querySelectorAll('.tv-edit-row')].map((row) => ({
    date: row.querySelector('[data-tv="date"]').value,
    start: row.querySelector('[data-tv="start"]').value,
    end: row.querySelector('[data-tv="end"]').value,
    networks: row.querySelector('[data-tv="networks"]').value,
  }));
}
function renderTvEditor(ds) {
  const { t, r } = ds;
  const w = t.week;
  S.tvDraft = S.tvDraft || {};
  const days = L.tournamentDays(t);
  const saved = (r.tv && r.tv.length ? r.tv : t.tv || []).map((x) => ({ ...x, networks: (x.networks || []).join(', ') }));
  const rows = S.tvDraft[w] || (saved.length ? saved : [{ date: days[0], start: '', end: '', networks: '' }]);
  const source = r.tv && r.tv.length ? 'Your times' : t.tv ? 'Default times (built in)' : 'None yet';
  const lines = rows.map((x, i) => `<div class="tv-edit-row">
      <select data-tv="date" aria-label="Day">${days.map((d) => `<option value="${d}" ${x.date === d ? 'selected' : ''}>${esc(dayLabel(d))}</option>`).join('')}</select>
      <input data-tv="start" value="${esc(x.start)}" placeholder="2:30 PM" aria-label="Start time ET" autocomplete="off">
      <input data-tv="end" value="${esc(x.end)}" placeholder="5:00 PM" aria-label="End time ET" autocomplete="off">
      <input data-tv="networks" value="${esc(x.networks)}" placeholder="NBC, Peacock" aria-label="Networks" autocomplete="off">
      <button class="btn sm" type="button" data-tvdel="${i}" aria-label="Remove TV window ${i + 1}">✕</button>
    </div>`).join('');
  return `<section class="card"><div class="card-h"><h2>TV schedule</h2><span class="right faint" style="font-size:12px">${source}</span></div>
    <div class="card-b form">
      <div class="help">Shown in <b>How to Watch</b>. One line per TV window, in Eastern time. Networks are comma-separated (Golf Channel, NBC, Peacock, CBS, Paramount+, ESPN+).</div>
      <div class="tv-edit">${lines}</div>
      <div class="row"><button class="btn" type="button" id="tvAdd">+ Add TV window</button><button class="btn primary" type="button" id="tvSave">Save TV schedule</button>${r.tv && r.tv.length ? '<button class="btn" type="button" id="tvReset">Reset</button>' : ''}</div>
    </div>
  </section>`;
}

// ── MMGW index ──
const cutLabel = (rule) => (!rule || !rule.n ? 'no cut' : `top ${rule.n} & ties${rule.within ? ` + within ${rule.within}` : ''}`);

function renderMMGW(ds, lb) {
  const { r, fmt, picks } = ds;
  const degens = (r.order && r.order.length ? r.order : [...new Set(picks.map((p) => p.degen))]);
  if (!degens.length) return `<section class="card"><div class="card-h"><h2>MMGW Index</h2></div><div class="empty faint">No teams yet.</div></section>`;
  const rows = degens.map((d) => ({ d, m: L.mmgwFor(picks.filter((p) => p.degen === d), lb, fmt) }));
  const sw = season().weeks.find((x) => x.week === ds.t.week) || {};
  const won = new Set(sw.mmgwDegens || []);
  rows.sort((a, b) => (a.m.cut - b.m.cut) || ((a.m.score ?? 999) - (b.m.score ?? 999)));
  let rank = 0, last = null;
  const body = rows.map((x, i) => {
    if (!x.m.cut && x.m.score !== last) { rank = i + 1; last = x.m.score; }
    const counting = x.m.counted.map((k) => ((lb && lb.players) || []).find((p) => p.key === k)).filter(Boolean);
    const flags = counting.map((p) => (p.flag ? `<img class="flag sm" src="${esc(p.flag)}" alt="" title="${esc(`${p.name} ${L.fmtToPar(p.toPar)}`)}" loading="lazy" onerror="this.remove()">` : '')).join('');
    return `<tr class="${x.d === S.me ? 'me' : ''}"><td class="rank num">${x.m.cut || x.m.score == null ? '' : rank}</td><td class="mm-degen">${degenTag(x.d)}${won.has(x.d) ? '<span class="mmgw-badge" title="MMGW winner">MMGW</span>' : ''}${flags ? `<span class="mm-flags">${flags}</span>` : ''}</td><td class="r">${x.m.cut ? '<span class="cut-badge">CUT</span>' : scoreCell(x.m.score)}</td></tr>`;
  }).join('');
  return `<section class="card">
    <div class="card-h"><h2>MMGW Index</h2></div>
    <table class="mmgw"><tbody>${body}</tbody></table>
    <div class="note">${fmt.dfl ? 'No cut at the TOUR Championship. DFL pick not included.' : `Fewer than ${fmt.mmgwCount} golfers making the cut = CUT.`} ${sw.mmgwStake ? `$${sw.mmgwStake}/Degen side pot this week; ties split.` : 'Bragging rights only this week.'}</div>
  </section>`;
}

// ── FRL card: round-1 board ──
function renderFrlCard(ds, sw, res, players, own) {
  // No-FRL weeks still show the round-1 leaderboard, just without a winner or any money.
  const r1 = players.filter((p) => p.rounds && p.rounds[0] && p.rounds[0].toPar != null);
  if (!r1.length && sw.noFrl) {
    return `<section class="card"><div class="card-h"><h2>First Round Leader</h2></div><div class="card-b">
      <div class="muted">No FRL this week</div>
    </div></section>`;
  }
  if (!r1.length) {
    return `<section class="card"><div class="card-h"><h2>First Round Leader</h2></div><div class="card-b">
      <div class="muted">$${sw.frlStake ?? S.config.frlBase} per Degen to whoever drafts the <b>solo</b> leader after Round 1. A tie between drafted golfers splits the pot; if any tied leader is Undrafted, nobody wins and it rolls over +$${S.config.frlStep}.</div>
    </div></section>`;
  }
  // Only golfers at 3rd place or better after round 1 (ties at 3rd included).
  const r1Score = (p) => p.rounds[0].toPar;
  const posOf = (p) => r1.filter((q) => r1Score(q) < r1Score(p)).length + 1;
  const tied = (p) => r1.filter((q) => r1Score(q) === r1Score(p)).length > 1;
  const sorted = r1.filter((p) => posOf(p) <= 3).sort((a, b) => r1Score(a) - r1Score(b) || (b.rounds[0].holes - a.rounds[0].holes) || a.order - b.order);
  const winners = new Set(!sw.noFrl && res.frlFinal ? res.frlLeaders.map((x) => x.key) : []);
  const rows = sorted.map((p) => {
    const d = own.reg.get(p.key);
    const r0 = p.rounds[0];
    const done = r0.holes >= 18;
    return `<tr class="tappable ${d && d === S.me ? 'me' : ''}" data-card="${esc(p.name)}" data-round="1"><td class="pos num">${tied(p) ? 'T' : ''}${posOf(p)}</td><td class="golfer-cell" title="${esc(p.name)}">${pFlag(p)}<span class="nm-full">${esc(p.name)}</span><span class="nm-short">${esc(shortName(p.name))}</span>${winners.has(p.key) ? FRL_BADGE : ''}</td><td class="c">${scoreCell(r0.toPar)}</td><td>${d ? degenTag(d) : '<span class="undrafted">Undrafted</span>'}</td><td class="c faint num">${done ? 'F' : r0.holes}</td></tr>`;
  }).join('');
  return `<section class="card"><div class="card-h"><h2>First Round Leader</h2></div>
    <table class="frl-table"><colgroup><col class="c-pos"><col class="c-golfer"><col class="c-par"><col class="c-degen"><col class="c-thru"></colgroup>
      <thead><tr><th>Pos</th><th>Golfer</th><th class="c">Score</th><th>Degen</th><th class="c">Thru</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="note">Top 3 and ties after Round 1.${sw.noFrl ? ' No FRL this week, so this doesn’t count toward winnings.' : ''}</div></section>`;
}

// ── Second / third round leader boards: top 3 and ties on the total through that round (no bets) ──
const ROUND_TITLES = { 2: 'Second Round Leader', 3: 'Third Round Leader' };
function renderRoundLeaderCard(n, players, own) {
  const thruN = players.filter((p) => p.rounds && p.rounds.length >= n && p.rounds.slice(0, n).every((r) => r && r.toPar != null));
  const tot = (p) => p.rounds.slice(0, n).reduce((a, r) => a + r.toPar, 0);
  const title = ROUND_TITLES[n];
  if (!thruN.length) return `<section class="card"><div class="card-h"><h2>${title}</h2></div><div class="card-b"><div class="muted">Shows once Round ${n} scores come in.</div></div></section>`;
  const posOf = (p) => thruN.filter((q) => tot(q) < tot(p)).length + 1;
  const tied = (p) => thruN.filter((q) => tot(q) === tot(p)).length > 1;
  const sorted = thruN.filter((p) => posOf(p) <= 3).sort((a, b) => tot(a) - tot(b) || (b.rounds[n - 1].holes - a.rounds[n - 1].holes) || a.order - b.order);
  const rows = sorted.map((p) => {
    const d = own.reg.get(p.key) || own.dfl.get(p.key);
    const rn = p.rounds[n - 1];
    return `<tr class="tappable ${d && d === S.me ? 'me' : ''}" data-card="${esc(p.name)}" data-round="${n}"><td class="pos num">${tied(p) ? 'T' : ''}${posOf(p)}</td><td class="golfer-cell" title="${esc(p.name)}">${pFlag(p)}<span class="nm-full">${esc(p.name)}</span><span class="nm-short">${esc(shortName(p.name))}</span></td><td class="c">${scoreCell(tot(p))}</td><td>${d ? degenTag(d) : '<span class="undrafted">Undrafted</span>'}</td><td class="c faint num">${rn.holes >= 18 ? 'F' : rn.holes}</td></tr>`;
  }).join('');
  return `<section class="card"><div class="card-h"><h2>${title}</h2></div>
    <table class="frl-table"><colgroup><col class="c-pos"><col class="c-golfer"><col class="c-par"><col class="c-degen"><col class="c-thru"></colgroup>
      <thead><tr><th>Pos</th><th>Golfer</th><th class="c">Score</th><th>Degen</th><th class="c">Thru</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="note">Top 3 and ties on the total after Round ${n} (${n * 18} holes). Tracking only, no bets.</div></section>`;
}

// ── Degen leaderboard ──
// Leaderboard rows only — typing in the search box refreshes just these, so the page doesn't jump.
function lbRowsHtml(ds, lb, own) {
  const players = (lb && lb.players) || [];
  const moons = moonKeys(ds.t.week);
  const swk = season().weeks.find((x) => x.week === ds.t.week) || {};
  const frlKeys = new Set((!swk.noFrl && L.effectiveResults(ds.r).frlFinal ? L.effectiveResults(ds.r).frlLeaders : []).map((p) => p.key));
  let rows = players;
  if (S.lbFilter === 'drafted') rows = rows.filter((p) => own.reg.has(p.key) || own.dfl.has(p.key));
  else if (S.lbFilter === 'moon') rows = rows.filter((p) => moons.has(p.key));
  else if (S.lbFilter !== 'all') rows = rows.filter((p) => own.reg.get(p.key) === S.lbFilter || own.dfl.get(p.key) === S.lbFilter);
  // Search by golfer name (accents and punctuation ignored, so "aberg" finds Åberg).
  const q = L.nameKey(S.lbSearch || '');
  if (q) rows = rows.filter((p) => p.key.includes(q));
  // Cut line: projected during the cut rounds, then the real line once ESPN marks players CUT.
  const rule = L.cutRuleFor(ds.t, ds.r);
  const cut = L.cutLine({ state: lb && lb.event && lb.event.state, period: lb && lb.event && lb.event.period, players }, rule);
  let cutDrawn = false;
  const cutRow = () => {
    cutDrawn = true;
    const txt = cut.kind === 'final' ? 'Missed the cut' : `Projected cut ${L.fmtToPar(cut.score)} · ${cutLabel(rule)}`;
    return `<tr class="cut-line"><td colspan="6"><span>${txt}</span></td></tr>`;
  };
  const body = rows.map((p) => {
    const before = cut && !cutDrawn && ((cut.kind === 'final' && p.status === 'cut') || (cut.kind === 'projected' && p.status === 'active' && p.toPar != null && p.toPar > cut.score)) ? cutRow() : '';
    const d = own.reg.get(p.key);
    const dd = own.dfl.get(p.key);
    const out = p.status !== 'active';
    // Before a golfer tees off, show the tee time in the Today column (also covers snapshots cached before teeTimeStr existed).
    const tee = p.teeTimeStr || (/^\d{1,2}:\d{2}(AM|PM)$/.test(p.thru || '') ? p.thru : null);
    const degenCell = d ? degenTag(d) : dd ? `${degenTag(dd)} <span class="faint" style="font-size:11px">DFL</span>` : '<span class="undrafted">Undrafted</span>';
    return `${before}<tr class="tappable ${d || dd ? 'drafted' : ''} ${out ? 'cut-row' : ''} ${(d || dd) === S.me && S.me ? 'me' : ''}" data-card="${esc(p.name)}">
      <td class="pos num sticky-col">${esc(p.pos)}</td>
      <td class="golfer-cell" title="${esc(p.name)}">${pFlag(p)}<span class="nm-full">${esc(p.name)}</span><span class="nm-short">${esc(shortName(p.name))}</span>${moons.has(p.key) ? MOON : ''}${frlKeys.has(p.key) ? FRL_BADGE : ''}</td>
      <td class="c">${out ? `<span class="score num out-score">${p.toPar == null ? p.status.toUpperCase() : L.fmtToPar(p.toPar)}</span>` : scoreCell(p.toPar)}</td>
      <td>${degenCell}</td>
      ${tee && !out
        ? `<td class="c num lb-tee" title="Tee time (ET)">${esc(tee)}</td><td class="c num faint">–</td>`
        : `<td class="c num">${esc(p.todayStr)}</td><td class="c num faint">${esc(p.thru)}</td>`}
    </tr>`;
  }).join('');
  return body || `<tr><td colspan="6" class="empty">${q ? `No golfer matches "${esc(S.lbSearch)}".` : 'Nobody here.'}</td></tr>`;
}

function renderLeaderboard(ds, lb, own) {
  const players = (lb && lb.players) || [];
  if (!lb) return `<section class="card"><div class="card-h"><h2>Degen Leaderboard</h2></div><div class="empty">Loading ESPN leaderboard…</div></section>`;
  if (!players.length || !lb.event || lb.event.state === 'pre') {
    const msg = lb.error ? `Couldn't reach the leaderboard: ${esc(lb.error)}` : lb.available === false ? 'ESPN doesn\'t have this tournament yet.' : 'Scores start when the first round tees off.';
    return `<section class="card"><div class="card-h"><h2>Degen Leaderboard</h2></div><div class="empty">${msg}</div></section>`;
  }
  const degens = S.config.degens;
  const moons = moonKeys(ds.t.week);
  const filters = [['all', 'All'], ['drafted', 'Drafted'], ...(moons.size ? [['moon', 'Moonshots']] : []), ...degens.map((d) => [d, d])];
  if (S.lbFilter === 'moon' && !moons.size) S.lbFilter = 'all';
  return `<section class="card" id="lbCard" style="${S.lbHoldH ? `min-height:${S.lbHoldH}px` : ''}">
    <div class="card-h"><h2>Degen Leaderboard</h2>${(ds.r.order && ds.r.order.length) || ds.picks.length ? '' : refreshCtl(ds.t.week)}</div>
    <div class="filters">${filters.map(([k, l]) => `<button type="button" data-lbf="${k}" aria-pressed="${S.lbFilter === k}">${esc(l)}</button>`).join('')}</div>
    <div class="search lb-search"><span class="search-box"><input id="lbSearch" type="search" placeholder="Search golfers" value="${esc(S.lbSearch || '')}" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search" aria-label="Search golfers"><button type="button" class="search-x" data-clear="lbSearch" aria-label="Clear search">×</button></span></div>
    <div class="scroll"><table class="lb-table">
      <colgroup><col class="c-pos"><col class="c-golfer"><col class="c-score"><col class="c-degen"><col class="c-today"><col class="c-thru"></colgroup>
      <thead><tr><th class="sticky-col">Pos</th><th>Golfer</th><th class="c">Score</th><th>Degen</th><th class="c">Today</th><th class="c">Thru</th></tr></thead>
      <tbody id="lbRows">${lbRowsHtml(ds, lb, own)}</tbody>
    </table></div>
  </section>`;
}

// ───────────────────────── MONEY VIEW ─────────────────────────
function renderMoney() {
  const s = season();
  const anyDfl = s.standings.some((r) => r.dfls);
  const leader = s.standings[0];
  // Sortable: tap a header (tap again to flip). Default is most winnings.
  const msort = S.moneySort || 'winnings';
  const mval = { degen: null, wins: (r) => r.wins, frls: (r) => r.frls, mmgws: (r) => r.mmgws || 0, hios: (r) => r.hios || 0, dfls: (r) => r.dfls, winnings: (r) => r.winnings, net: (r) => r.net };
  const sorted = [...s.standings].sort((a, b) => {
    const f = S.moneyFlip ? -1 : 1;
    if (msort === 'degen') return f * a.degen.localeCompare(b.degen);
    return f * (mval[msort](b) - mval[msort](a)) || b.winnings - a.winnings || a.degen.localeCompare(b.degen);
  });
  const mth = (key, label, cls, title = '') => {
    const on = msort === key;
    const arrow = on ? `<span class="st-arrow">${(key === 'degen') !== !!S.moneyFlip ? '▲' : '▼'}</span>` : '';
    return `<th class="${cls} st-sort ${on ? 'on' : ''}" data-msort="${key}"${title ? ` title="${title}"` : ''}>${label}${arrow}</th>`;
  };
  // Even widths: Degen, then equal count columns, then two equal money columns.
  const nCounts = anyDfl ? 5 : 4;
  // MMGW's header is the longest word, so it gets a touch more room than the other count columns.
  const shares = [1, 1, 1.3, 1, ...(anyDfl ? [1] : [])];
  const tot = shares.reduce((x, y) => x + y, 0);
  const colgroup = `<colgroup><col style="width:16%">${shares.map((w) => `<col style="width:${((52 * w) / tot).toFixed(2)}%">`).join('')}<col style="width:16%"><col style="width:16%"></colgroup>`;
  const rows = sorted.map((r) => `<tr class="${r.degen === S.me ? 'me' : ''} ${r === leader && r.winnings > 0 ? 'leader' : ''}">
    <td class="sticky-col">${degenTag(r.degen)}</td>
    <td class="c num">${r.wins}</td>
    <td class="c num">${r.frls}</td>
    <td class="c num">${r.mmgws || 0}</td>
    <td class="c num">${r.hios || 0}</td>
    ${anyDfl ? `<td class="c num">${r.dfls}</td>` : ''}
    <td class="r num amt">${money(r.winnings)}</td>
    <td class="r num ${r.net > 0 ? 'pos-amt' : r.net < 0 ? 'neg-amt' : ''}">${r.net > 0 ? '+' : ''}${money(r.net)}</td>
  </tr>`).join('');
  const played = s.weeks.filter((w) => w.final && w.drafted).length;
  const cur = L.currentWeek(S.tournaments, todayISO());
  const curW = s.weeks.find((w) => w.week === cur);
  const frlNow = curW ? curW.frlStake : s.nextFrlStake;
  const N = S.config.degens.length;
  return `
  <div class="pots">
    <div class="pot"><div class="lbl">Season leader</div><div class="amt">${leader && leader.winnings > 0 ? esc(leader.degen) : '—'}</div><div class="who">${leader && leader.winnings > 0 ? `${money(leader.winnings)} won` : 'No money won yet'}</div></div>
    <div class="pot"><div class="lbl">Tournaments settled</div><div class="amt num">${played} <small>of ${S.tournaments.length}</small></div></div>
    <div class="pot"><div class="lbl">HIO fund</div><div class="amt num">${s.hioFund.count} <small>${s.hioFund.count === 1 ? 'ace' : 'aces'} · ${money(s.hioFund.paid)} paid</small></div></div>
    <div class="pot ${curW && curW.noFrl ? '' : frlNow > S.config.frlBase ? 'rolled' : ''}"><div class="lbl">FRL pot</div>${curW && curW.noFrl ? '<div class="amt"><small>No FRL</small></div>' : `<div class="amt num">$${frlNow * (N - 1)} <small>$${frlNow}/Degen</small></div>`}</div>
  </div>
  <section class="card">
    <div class="card-h"><h2>Season Money Leaderboard</h2></div>
    <div class="scroll"><table class="money">
      ${colgroup}<thead><tr>${mth('degen', 'Degen', 'sticky-col m-degen')}${mth('wins', 'Wins', 'c m-n')}${mth('frls', 'FRLs', 'c m-n')}${mth('mmgws', 'MMGW', 'c m-n m-mm', 'MMGW wins')}${mth('hios', 'HIO', 'c m-n', 'Holes-in-one')}${anyDfl ? mth('dfls', 'DFL', 'c m-n') : ''}${mth('winnings', '<span class="lbl-full">Winnings</span><span class="lbl-short">Won</span>', 'r m-amt')}${mth('net', 'Net', 'r m-amt')}</tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <div class="note"><b>Winnings</b> (Won) = money collected from the other Degens. <b>HIO</b> = holes-in-one by a Degen’s drafted golfer (not DFL picks): $1 from each Degen in round 1, $2 in round 2, $3 in round 3, $4 in round 4. <b>Net</b> = winnings minus stakes paid out on pots you didn't win (all six nets add up to $0).</div>
  </section>`;
}

// ───────────────────────── SCHEDULE VIEW ─────────────────────────
function renderSchedule() {
  const s = season();
  const cur = L.currentWeek(S.tournaments, todayISO());
  const list = (arr) => (arr && arr.length ? arr.map(esc).join(', ') : '');
  const lastName = (n) => esc(String(n).split(' ').slice(-1)[0]);
  // Phones: each week as two lines (name/date/tier, then stakes and winners) — no sideways scroll.
  const items = S.tournaments.map((t) => {
    const w = s.weeks.find((x) => x.week === t.week) || {};
    const who = (d) => (d === 'Undrafted' ? '<span class="undrafted">Undrafted</span>' : degenTag(d));
    const win = w.winnerDegen ? `<span class="si-res"><span class="si-k">Win</span>${who(w.winnerDegen)}${w.golfWinner ? `<span class="si-g">${flagImg(w.golfWinnerFlag)}${lastName(w.golfWinner)}</span>` : ''}</span>` : '';
    const frl = w.noFrl ? '' : w.frlDegens && w.frlDegens.length
      ? `<span class="si-res"><span class="si-k">FRL</span>${w.frlDegens[0] === 'Undrafted' ? who('Undrafted') : w.frlDegens.map(degenTag).join(' ')}${w.golfFrl && w.golfFrl.length ? `<span class="si-g">${flagImg((w.golfFrlFlags || [])[0])}${lastName(w.golfFrl[0])}${w.golfFrl.length > 1 ? ` +${w.golfFrl.length - 1}` : ''}</span>` : ''}</span>` : '';
    return `<div class="si clickable ${t.week === cur ? 'current' : ''}" data-week="${t.week}" role="link" tabindex="0">
      <div class="si-1"><span class="si-n">${t.label ? '–' : t.week}</span><span class="si-name">${esc(t.name)}${t.tag ? `<span class="badge ${t.tag}">${t.tag === 'Co-sanctioned' ? 'Co-sanc.' : t.tag}</span>` : ''}</span><span class="si-date">${esc(t.dateLabel)}</span><span class="tier tier-${t.tier}">${t.tier}</span></div>
      <div class="si-2"><span class="si-money">$${w.stake}<span class="faint"> · </span>${w.noFrl ? '<span class="faint">No FRL</span>' : `FRL $${w.frlStake}`}</span>${win}${frl}</div>
    </div>`;
  }).join('');
  const rows = S.tournaments.map((t) => {
    const w = s.weeks.find((x) => x.week === t.week) || {};
    const winner = w.winnerDegen ? (w.winnerDegen === 'Undrafted' ? '<span class="undrafted">Undrafted</span>' : degenTag(w.winnerDegen)) : '';
    const frlD = w.noFrl ? '<span class="faint">No FRL</span>' : w.frlDegens && w.frlDegens.length ? (w.frlDegens[0] === 'Undrafted' ? '<span class="undrafted">Undrafted</span>' : w.frlDegens.map(degenTag).join(' ')) : '';
    return `<tr class="clickable ${t.week === cur ? 'current' : ''}" data-week="${t.week}">
      <td class="num faint">${t.label ? '–' : t.week}</td>
      <td class="tname sticky-col">${esc(t.name)}${t.tag ? `<span class="badge ${t.tag}">${t.tag === 'Co-sanctioned' ? 'Co-sanc.' : t.tag}</span>` : ''}</td>
      <td>${esc(t.dateLabel)}</td>
      <td class="c"><span class="tier tier-${t.tier}">${t.tier}</span></td>
      <td class="muted loc">${esc(t.location)}</td>
      <td class="r num">$${w.stake}</td>
      <td class="r num ${w.noFrl ? 'faint' : ''}">${w.noFrl ? '—' : `$${w.frlStake}`}</td>
      <td class="c">${winner}</td>
      <td class="c">${frlD}</td>
      <td>${w.golfWinner ? `${flagImg(w.golfWinnerFlag)}${lastName(w.golfWinner)}` : ''}</td>
      <td>${w.golfFrl && w.golfFrl.length ? w.golfFrl.map((n, i) => `${flagImg((w.golfFrlFlags || [])[i])}${lastName(n)}`).join(', ') : ''}</td>
    </tr>`;
  }).join('');
  return `<section class="card">
    <div class="card-h"><h2>${S.config.season || ''} PGA Tour Schedule</h2><span class="right faint" style="font-size:12px">Tap a row to open it</span></div>
    <div class="sched-list">${items}</div>
    <div class="scroll sched-wide"><table class="sched">
      <thead><tr><th>#</th><th class="sticky-col">Tournament</th><th>Date</th><th class="c">Tier</th><th class="loc">Location</th><th class="r">Stakes</th><th class="r">FRL Stakes</th><th class="c">Winner</th><th class="c">FRL</th><th>Golf Winner</th><th>Golf FRL</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <div class="note">Stakes are per Degen; the winner collects the stake from each of the other ${S.config.degens.length - 1} Degens. Rolled-over FRL stakes show on the week they apply.</div>
  </section>`;
}

// ───────────────────────── STATS VIEW ─────────────────────────
function draftStats() {
  return L.buildDraftStats(draftHistory, S.tournaments, S.weeks, S.config.degens, Number(S.config.season) || 2027, HISTORY_WINS, HISTORY_EXTRA_PICKS);
}
// Each app year's wins/FRLs/winnings, merged with the sheet seasons.
function seasonRecordStats() {
  const years = [...new Set(S.tournaments.map((t) => Number(String(t.start).slice(0, 4))))];
  const live = {};
  for (const y of years) {
    const s = L.computeSeason(S.tournaments, S.weeks, S.config, { onlyYear: y });
    live[y] = Object.fromEntries(s.standings.map((r) => [r.degen, { wins: r.wins, frls: r.frls, winnings: r.winnings }]));
  }
  return L.seasonRecords(SEASON_RECORDS, live, S.config.degens);
}
// Tournament winners by year: sheet history + app results.
const STATS_PAGE = 40;

// ── Past Winners: every tournament's winning golfer and Degen, filterable and sortable ──
function pastWinnerRows(st) {
  const rows = [];
  HISTORY_WINS.forEach((w, i) => rows.push({ year: Number(w.season), order: i, tournament: w.tournament, degen: w.degen, golfer: w.golfers.join(' / ') || null, note: w.note || (w.golfers.length ? null : 'Team event') }));
  (st.season.winningAll || []).forEach((w, i) => rows.push({ year: Number(w.year), order: 10000 + (w.week || i), tournament: w.tournament, degen: w.degen, golfer: w.golfer, note: null }));
  return rows;
}
function pastWinnersBody(st) {
  const ds = S.pwDegens || [], ys = (S.pwYears || []).map(Number), q = (S.pwQuery || '').trim().toLowerCase();
  const rows = pastWinnerRows(st).filter((r) => (!ds.length || ds.includes(r.degen)) && (!ys.length || ys.includes(r.year))
    && (!q || (r.golfer || r.note || '').toLowerCase().includes(q)));
  const k = S.pwSort || 'year', f = S.pwFlip ? -1 : 1;
  const recent = (a, b) => b.year - a.year || b.order - a.order;
  // Golfers sort by last name, the way golf lists them.
  const last = (n) => { const w = n.split(' / ')[0].split(' '); return `${w.slice(1).join(' ')} ${w[0]}`; };
  const txt = (r) => (k === 'golfer' ? (r.golfer ? last(r.golfer) : `zzz${r.note || ''}`) : r[k]) || '';
  rows.sort((a, b) => (k === 'year' ? f * recent(a, b) : f * String(txt(a)).localeCompare(String(txt(b))) || recent(a, b)));
  const html = rows.length ? rows.map((r) => `<tr class="${r.degen === S.me ? 'me' : ''}"><td class="num">${r.year}</td><td class="pw-t">${esc(r.tournament)}</td><td class="pw-g">${r.golfer ? esc(r.golfer) : `<span class="faint">${esc(r.note)}</span>`}</td><td>${degenTag(r.degen)}</td></tr>`).join('')
    : `<tr><td colspan="4" class="empty">No winners match.</td></tr>`;
  return { html, n: rows.length };
}
function pastWinnersHead() {
  const k = S.pwSort || 'year';
  const th = (key, label) => {
    const on = k === key;
    // Year sorts newest first; text columns A→Z first.
    const arrow = on ? `<span class="st-arrow">${(key === 'year') === !!S.pwFlip ? '▲' : '▼'}</span>` : '';
    return `<th class="st-sort ${on ? 'on' : ''}" data-pwsort="${key}">${label}${arrow}</th>`;
  };
  return `<tr>${th('year', 'Year')}${th('tournament', 'Tournament')}${th('golfer', 'Golfer')}${th('degen', 'Degen')}</tr>`;
}
function redrawPastWinners() {
  const st = draftStats(), out = pastWinnersBody(st);
  const tb = $('#pwRows'); if (tb) tb.innerHTML = out.html;
  const hd = $('#pwHead'); if (hd) hd.innerHTML = pastWinnersHead();
  const n = $('#pwCount'); if (n) n.textContent = `${out.n} wins`;
}

// Filters are multi-select: empty list = all. With Degens picked, counts, wins and Avg Rd cover only
// those Degens' picks; with years picked, only those years. Totals across all Degens show only under "All".
function statsSel() {
  const ds = (S.statsDegens || []).filter((d) => S.config.degens.includes(d));
  const ys = (S.statsYears || []).map(String);
  return { ds: ds.length ? ds : null, ys: ys.length ? ys : null, cs: (S.statsCountries || []).length ? S.statsCountries : null };
}
// A golfer's country code: our checked list first, then ESPN's country from app picks.
function golferCountry(r) {
  return GOLFER_COUNTRY[r.golfer] || countryCode(r.espnCountry) || (r.inHistory ? HISTORY_DEFAULT_COUNTRY : null);
}
function countryFlag(code) { return code ? flagImg(flagUrl(code), COUNTRIES[code] ? COUNTRIES[code][0] : code) : ''; }
function statsAvg(r) { const { ds, ys } = statsSel(); return ds ? L.degenAvgRound(r, ds, ys) : r.avgRound; }
function statsPicks(r) { const { ds } = statsSel(); return ds ? ds.reduce((a, d) => a + (r.by[d] || 0), 0) : r.total; }
function statsYearVal(r, y) {
  const { ds } = statsSel();
  return ds ? ds.reduce((a, d) => a + ((r.yb && r.yb[y] && r.yb[y].by[d]) || 0), 0) : (r.years[y] || 0);
}
// Tournament wins a Degen had with this golfer, in the selected years.
function degenWins(r, d) {
  const { ys } = statsSel();
  return Object.entries(r.winsYD || {}).reduce((a, [yy, m]) => a + (!ys || ys.includes(String(yy)) ? m[d] || 0 : 0), 0);
}
// One small gold dot per win at the foot of the Degen's square (5+ shows the count).
function winDots(n) {
  if (!n) return '';
  const label = `${n} win${n === 1 ? '' : 's'}`;
  return `<span class="st-dots" title="${label}" aria-label="${label}">${n > 4 ? `<i class="st-dot"></i><em>${n}</em>` : '<i class="st-dot"></i>'.repeat(n)}</span>`;
}
function statsWins(r) {
  const { ds, ys } = statsSel();
  if (!ds) return r.wins;
  return Object.entries(r.winsYD || {}).reduce((a, [yy, m]) => a + (!ys || ys.includes(String(yy)) ? ds.reduce((x, d) => x + (m[d] || 0), 0) : 0), 0);
}

function statsRowsFiltered(st) {
  const q = L.nameKey(S.statsQuery || '');
  const { cs } = statsSel();
  let rows = statsYearRows(st).filter((r) => statsPicks(r) > 0 && (!cs || cs.includes(golferCountry(r))) && (!q || r.key.includes(q)));
  const sort = S.statsSort || 'total';
  const byName = (a, b) => a.golfer.localeCompare(b.golfer);
  // Natural direction: most-first for counts, A–Z for names, earliest-first for avg round. Tapping a header again flips it.
  const flip = S.statsFlip ? -1 : 1;
  if (sort === 'name') { rows.sort((a, b) => flip * byName(a, b)); return rows; }
  if (sort === 'avg') {
    rows.sort((a, b) => (statsAvg(a) == null) - (statsAvg(b) == null) || flip * (statsAvg(a) - statsAvg(b)) || statsPicks(b) - statsPicks(a));
    return rows;
  }
  const val = sort === 'wins' ? statsWins
    : sort.startsWith('y') ? ((y) => (r) => statsYearVal(r, y))(sort.slice(1))
    : sort.startsWith('d') ? ((k) => (r) => r.by[k] || 0)(sort.slice(1))
    : statsPicks;
  rows.sort((a, b) => flip * (val(b) - val(a)) || statsPicks(b) - statsPicks(a) || byName(a, b));
  return rows;
}

function redrawStatsRows() {
  const st = draftStats(), out = statsRowsHtml(st), tb = $('#statsRows'), more = $('#statsMoreWrap'), tiles = $('#statsTiles');
  if (!tb) return render();
  tb.innerHTML = out.html;
  if (more) more.innerHTML = out.more;
  if (tiles) tiles.innerHTML = out.tiles;
  const head = $('#statsHead');
  if (head) head.innerHTML = statsHeadHtml(st);
}
// Sortable column headers; the active one shows an arrow.
function statsHeadHtml(st, opts = { country: true }) {
  const sort = S.statsSort || 'total';
  // In the expanded view, long headers get a short form for narrow phones.
  const SHORT = { Total: 'Tot', 'Avg Rd': 'Avg', Wins: 'W' };
  const th = (key, label0, cls = 'c', title = '') => {
    const label = opts.country && SHORT[label0] ? `<span class="lbl-full">${label0}</span><span class="lbl-short">${SHORT[label0]}</span>` : label0;
    const on = sort === key;
    const arrow = on ? `<span class="st-arrow">${(key === 'name' || key === 'avg') !== !!S.statsFlip ? '▲' : '▼'}</span>` : '';
    return `<th class="${cls} st-sort ${on ? 'on' : ''}" data-ssort="${key}" ${title ? `title="${title}"` : ''} aria-sort="${on ? 'ascending' : 'none'}">${label}${arrow}</th>`;
  };
  const { ds } = statsSel();
  const who = ds ? ds.join(' + ') : '';
  return `<tr><th class="st-rank">#</th>${th('name', 'Golfer', 'sticky-col')}${opts.country ? '<th class="st-ctry">Ctry</th>' : ''}${th('total', ds && ds.length === 1 ? ds[0] : 'Total', 'c', ds ? `Times drafted by ${who}` : 'Times drafted')}${th('avg', 'Avg Rd', 'c', ds ? `Average draft round (${who})` : 'Average draft round')}
    ${statsDegenCols().map((d) => th(`d${d}`, d)).join('')}
    ${statsYearCols(st).map((y) => th(`y${y}`, y)).join('')}</tr>`;
}
// Country chips, most-drafted countries first (by golfers in the table for the current Degen/year).
function statsCountryChips(st) {
  const n = {};
  for (const r of statsYearRows(st)) if (statsPicks(r) > 0) { const c = golferCountry(r); if (c) n[c] = (n[c] || 0) + 1; }
  const cur = S.statsCountries || [];
  const list = Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b));
  for (const c of cur) if (!list.includes(c)) list.unshift(c);
  return `<div class="filters st-countries"><button type="button" data-scountry="all" aria-pressed="${!cur.length}">All countries</button>${list.map((c) => `<button type="button" data-scountry="${c}" aria-pressed="${cur.includes(c)}" title="${esc((COUNTRIES[c] || [c])[0])}">${countryFlag(c)}${esc(c)}</button>`).join('')}</div>`;
}
// Header tiles follow the table's filters: Degen chip, search, and a year picked in the sort menu.
// Columns shown: only the selected Degen / year when a chip is picked.
// A picked Degen/year folds into the first count column, so its own column is hidden.
// One picked Degen folds into the Total column; several picked show just those Degens' columns.
function statsDegenCols() { const { ds } = statsSel(); return !ds ? S.config.degens : ds.length > 1 ? S.config.degens.filter((d) => ds.includes(d)) : []; }
// Years aren't table columns; the year chips filter the counts instead.
function statsYearCols() { return []; }
function statsSpan(st) {
  const { ys } = statsSel(), yrs = st.years;
  return ys ? [...ys].sort().join(', ') : `${yrs[yrs.length - 1]}–${yrs[0]}`;
}
// Every golfer row as seen for the selected year chip.
function statsYearRows(st) {
  const { ys } = statsSel();
  return !ys ? st.rows : st.rows.map((r) => L.draftRowForYears(r, ys));
}
function statsTilesHtml(st, rows) {
  const { ds, cs } = statsSel();
  const picks = rows.reduce((a, row) => a + statsPicks(row), 0);
  const golfers = rows.filter((row) => statsPicks(row) > 0).length;
  const ctry = !cs ? '' : cs.length > 2 ? `${cs.length} countries` : cs.map((c) => (COUNTRIES[c] || [c])[0]).join(', ');
  const who = [ds ? ds.join(' + ') : '', statsSpan(st), ctry, S.statsQuery ? `“${esc(S.statsQuery)}”` : ''].filter(Boolean).join(' · ');
  return `<div class="pot"><div class="lbl">Picks tracked</div><div class="amt num">${picks.toLocaleString()}</div><div class="who">${who}</div></div>
    <div class="pot"><div class="lbl">Golfers drafted</div><div class="amt num">${golfers}</div><div class="who">${who}</div></div>`;
}

function statsRowsHtml(st, opts = { country: true }) {
  const rows = statsRowsFiltered(st);
  const degens = S.config.degens;
  const all = statsYearRows(st);
  const max = Object.fromEntries(degens.map((d) => [d, Math.max(1, ...all.map((r) => r.by[d]))]));
  const show = opts.all || S.statsAll || S.statsQuery ? rows : rows.slice(0, STATS_PAGE);
  const ctryCell = (r) => (opts.country ? `<td class="faint st-ctry">${esc(golferCountry(r) || '')}</td>` : '');
  const heat = (n, m) => (n ? `background:rgba(11,79,156,${(0.08 + 0.55 * (n / m)).toFixed(2)});${n / m > 0.55 ? 'color:#fff;' : ''}` : '');
  const dsel = statsSel().ds, dSel = dsel && dsel.length === 1 ? dsel[0] : null;
  const html = show.map((r, i) => `<tr>
      <td class="num faint">${i + 1}</td>
      <td class="sticky-col st-golfer" title="${esc(r.golfer)}">${countryFlag(golferCountry(r))}${opts.country ? `<span class="nm-full">${esc(r.golfer)}</span><span class="nm-short">${esc(shortName(r.golfer))}</span>` : esc(r.golfer)}</td>${ctryCell(r)}
      <td class="c num ${dSel ? 'st-heat' : ''}" style="${dSel ? heat(r.by[dSel], max[dSel]) : ''}"><b>${statsPicks(r)}</b>${dSel ? winDots(degenWins(r, dSel)) : ''}</td>
      <td class="c num">${statsAvg(r) ?? '–'}</td>
      ${statsDegenCols().map((d) => `<td class="c num st-heat" style="${heat(r.by[d], max[d])}">${r.by[d] || ''}${winDots(degenWins(r, d))}</td>`).join('')}
      ${statsYearCols(st).map((y) => `<td class="c num">${statsYearVal(r, y) || ''}</td>`).join('')}
    </tr>`).join('') || `<tr><td colspan="${4 + statsDegenCols().length + statsYearCols(st).length}" class="empty">No golfers match.</td></tr>`;
  const more = show.length < rows.length ? `<button class="btn" type="button" id="statsMore">Show all ${rows.length} golfers</button>` : '';
  return { html, more, count: rows.length, tiles: statsTilesHtml(st, rows) };
}

// Degen, year and country chips plus the golfer search (main card and expanded view share them).
function statsFiltersHtml(st, searchId) {
  const degens = S.config.degens, yrs = st.years;
  return `<div class="filters">${[['all', 'All'], ...degens.map((d) => [d, d])].map(([k, l]) => `<button type="button" data-sdeg="${k}" aria-pressed="${k === 'all' ? !(S.statsDegens || []).length : (S.statsDegens || []).includes(k)}">${esc(l)}</button>`).join('')}</div>
    <div class="filters st-years">${[['all', 'All years'], ...[...yrs].sort((a, b) => a - b).map((y) => [String(y), String(y)])].map(([k, l]) => `<button type="button" data-syear="${k}" aria-pressed="${k === 'all' ? !(S.statsYears || []).length : (S.statsYears || []).includes(k)}">${l}</button>`).join('')}</div>
    ${statsCountryChips(st)}
    <div class="search st-controls">
      <span class="search-box"><input id="${searchId}" type="search" placeholder="Search golfers" value="${esc(S.statsQuery || '')}" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Search golfers"><button type="button" class="search-x" data-clear="${searchId}" aria-label="Clear search">×</button></span>
      <button type="button" class="wins-sort" id="statsSortWins" aria-pressed="${S.statsSort === 'wins'}" title="Sort by tournament wins"><span class="st-dot"></span> Most wins</button>
    </div>`;
}

// ── Degen Profiles: one career card per Degen (filter with the chips) ──
const DEGEN_NAMES = { CC: 'Carlton', GW: 'Garrett', JR: 'Joey', JS: 'Justin', MK: 'Matt', MM: 'Mason' };
function degenCareer(st, rec, d) {
  const mine = st.rows.filter((r) => r.by[d] > 0).sort((a, b) => b.by[d] - a.by[d] || a.golfer.localeCompare(b.golfer));
  const picks = mine.reduce((s, r) => s + r.by[d], 0);
  let rsum = 0, rn = 0, wins = 0;
  for (const r of st.rows) {
    for (const b of Object.values(r.yb || {})) { rsum += (b.rs && b.rs[d]) || 0; rn += (b.rn && b.rn[d]) || 0; }
    wins += (r.winsBy && Object.values(r.winsYD || {}).reduce((a, m) => a + (m[d] || 0), 0)) || 0;
  }
  const rr = rec.rows.find((x) => x.degen === d) || { wins: 0, frls: 0, winnings: 0, by: {} };
  // Drafts the Degen was in: the spreadsheet's tabs, the 3M-style weeks with no tab, and every app draft he picked in.
  const drafts = Object.values(HISTORY_DRAFTS).reduce((x, y) => x + y, 0)
    + HISTORY_EXTRA_PICKS.filter((x) => x.noTab).length
    + Object.values(S.weeks || {}).filter((w) => (w.picks || []).some((pk) => pk.degen === d)).length;
  const seasons = Object.entries(rr.by).filter(([, v]) => v);
  const best = seasons.sort((a, b) => b[1].wins - a[1].wins || b[1].winnings - a[1].winnings)[0];
  return {
    degen: d, picks, unique: mine.length, avgRound: rn ? Math.round((rsum / rn) * 10) / 10 : null,
    wins: rr.wins, frls: rr.frls, winnings: rr.winnings, seasons: seasons.length,
    golferWins: wins,
    best: best && best[1].wins ? { year: best[0], wins: best[1].wins } : null,
    mmgws: ((season().standings.find((x) => x.degen === d) || {}).mmgws) || 0,
    drafts, hitRate: drafts ? rr.wins / drafts : 0, loyal: mine[0] ? { golfer: mine[0].golfer, n: mine[0].by[d], share: drafts ? mine[0].by[d] / drafts : 0 } : null,
    favorites: mine.slice(0, 5).map((r) => ({ golfer: r.golfer, n: r.by[d], won: Object.values(r.winsYD || {}).reduce((a, m) => a + (m[d] || 0), 0) })),
  };
}
// Draft DNA: the average skill percentiles of the golfers a Degen drafts (each pick counts once),
// compared with the whole league's picks. Uses current ratings (last 300 shots), so it's a lens, not history.
const DNA_AREAS = [['ott', 'Off the Tee', 'driving'], ['app', 'Approach', 'approach play'], ['arg', 'Short game', 'short game'], ['putt', 'Putting', 'putting']];
function degenDna(st, degens) {
  if (!SKILLS.index) return null;
  const acc = () => ({ picks: 0, rated: 0, pct: { ott: [0, 0], app: [0, 0], arg: [0, 0], putt: [0, 0] }, lsg: [0, 0], dist: [0, 0] });
  const per = Object.fromEntries(degens.map((d) => [d, acc()])), all = acc();
  const add = (a, sk, n) => {
    a.picks += n;
    if (!sk) return;
    a.rated += n;
    for (const [k] of DNA_AREAS) if (sk.pct && sk.pct[k] != null) { a.pct[k][0] += sk.pct[k] * n; a.pct[k][1] += n; }
    if (sk.lsg != null) { a.lsg[0] += sk.lsg * n; a.lsg[1] += n; }
    if (sk.dist != null) { a.dist[0] += sk.dist * n; a.dist[1] += n; }
  };
  for (const r of st.rows) {
    const sk = findSkill(SKILLS.index, r.golfer);
    for (const d of degens) { const n = r.by[d] || 0; if (n) { add(per[d], sk, n); add(all, sk, n); } }
  }
  const avg = ([t, n]) => (n ? t / n : null);
  const fin = (a) => ({ picks: a.picks, rated: a.rated, pct: Object.fromEntries(DNA_AREAS.map(([k]) => [k, avg(a.pct[k])])), lsg: avg(a.lsg), dist: avg(a.dist) });
  const league = fin(all);
  const out = { league };
  for (const d of degens) {
    const x = fin(per[d]);
    x.delta = Object.fromEntries(DNA_AREAS.map(([k]) => [k, x.pct[k] != null && league.pct[k] != null ? x.pct[k] - league.pct[k] : null]));
    out[d] = x;
  }
  return out;
}
function dnaHtml(dna, d) {
  const x = dna && dna[d];
  if (!x || !x.rated) return '';
  const L_ = dna.league;
  const ranked = DNA_AREAS.filter(([k]) => x.delta[k] != null).sort((a, b) => x.delta[b[0]] - x.delta[a[0]]);
  const fav = ranked[0], avoid = ranked[ranked.length - 1];
  const big = (k) => Math.abs(x.delta[k]) >= 2;
  const say = [];
  if (fav && x.delta[fav[0]] > 0 && big(fav[0])) say.push(`Favors <b>${fav[2]}</b>`);
  if (avoid && avoid !== fav && x.delta[avoid[0]] < 0 && big(avoid[0])) say.push(`passes on <b>${avoid[2]}</b>`);
  const joined = say.join(', ');
  const insight = say.length ? `${joined[0].toUpperCase()}${joined.slice(1)}.` : 'Balanced — drafts close to the league on every skill.';
  const rows = DNA_AREAS.map(([k, label]) => {
    const dv = x.delta[k];
    if (dv == null) return '';
    const w = Math.min(50, (Math.abs(dv) / 10) * 50);
    return `<div class="dna-row"><span class="sk-l">${label}</span><span class="dna-bar"><i class="${dv >= 0 ? 'up' : 'down'}" style="${dv >= 0 ? 'left:50%' : `right:50%`};width:${w}%"></i></span><span class="dna-v num ${dv >= 0.5 ? 'up' : dv <= -0.5 ? 'down' : ''}">${dv >= 0 ? '+' : '−'}${Math.abs(dv).toFixed(1)}</span></div>`;
  }).join('');
  const fmt = (v, f) => (v == null ? '–' : f(v));
  return `<div class="pf-sub">Draft DNA</div>
    <div class="dna-insight">${insight}</div>
    <div class="dna-rows">${rows}</div>
    <div class="dna-facts"><div><span class="faint">Avg pick LSG+</span> <b class="num">${fmt(x.lsg, (v) => v.toFixed(1))}</b> <span class="faint">(lg ${fmt(L_.lsg, (v) => v.toFixed(1))})</span></div>
      <div><span class="faint">Avg pick distance</span> <b class="num">${fmt(x.dist, (v) => `${Math.round(v)} yds`)}</b> <span class="faint">(lg ${fmt(L_.dist, (v) => Math.round(v))})</span></div></div>
    <div class="dna-note faint">Percentile points vs. the league's picks · ${Math.round((100 * x.rated) / x.picks)}% of picks rated</div>`;
}

function degenProfilesCard(st) {
  const degens = S.config.degens, sel = (S.pfDegens || []).filter((d) => degens.includes(d));
  const rec = seasonRecordStats();
  const show = sel.length ? sel : degens;
  if (!SKILLS.data && !SKILLS.error) loadSkills();
  const dna = degenDna(st, degens);
  const stat = (v, l) => `<div class="pf-stat"><b class="num">${v}</b><span>${l}</span></div>`;
  const cards = show.map((d) => {
    const c = degenCareer(st, rec, d);
    return `<div class="profile ${d === S.me ? 'mine' : ''}">
      <div class="pf-h">${degenTag(d)}<span class="pf-name">${esc(DEGEN_NAMES[d] || d)}</span><span class="pf-n faint">${c.seasons} season${c.seasons === 1 ? '' : 's'}</span></div>
      <div class="pf-stats">${stat(c.wins, 'Wins')}${stat(c.frls, 'FRLs')}${stat(c.mmgws, 'MMGW')}${stat(money(c.winnings), 'Won')}${stat(c.drafts, 'Drafts')}${stat(c.unique, 'Golfers')}</div>
      <div class="pf-lines">
        ${c.best ? `<div><span class="faint">Best season</span> <b>${c.best.year}</b> · ${c.best.wins} win${c.best.wins === 1 ? '' : 's'}</div>` : ''}
        <div><span class="faint">Win rate</span> <b>${(c.hitRate * 100).toFixed(1)}%</b></div>
        ${c.loyal ? `<div><span class="faint">Most drafted</span> <b>${esc(c.loyal.golfer)}</b> · ×${c.loyal.n} (${Math.round(c.loyal.share * 100)}% of drafts)</div>` : ''}
      </div>
      ${dnaHtml(dna, d)}
      <div class="pf-sub">Favorites</div>
      <ol class="pf-fav">${c.favorites.map((f, i) => `<li><span class="pf-i">${i + 1}.</span><span class="pf-g">${esc(f.golfer)}${f.won ? ` <span class="st-dots">${'<span class="st-dot"></span>'.repeat(Math.min(f.won, 3))}</span>` : ''}</span><b class="num">×${f.n}</b></li>`).join('')}</ol>
    </div>`;
  }).join('');
  return `<section class="card"><div class="card-h"><h2>Degen Profiles</h2><span class="right faint" style="font-size:12px">Career</span></div>
    <div class="filters">${[['all', 'All'], ...degens.map((d) => [d, d])].map(([k, l]) => `<button type="button" data-pfdeg="${k}" aria-pressed="${k === 'all' ? !sel.length : sel.includes(k)}">${esc(l)}</button>`).join('')}</div>
    <div class="profiles">${cards}</div>
    <div class="note">Career = 2024 on. Wins, FRLs and Won (gross winnings) come from the season leaderboards plus the app; MMGW wins are tracked in the app; drafts and golfers from the draft history. Win rate = wins ÷ drafts. <span class="st-dot st-dot-key"></span> = a tournament won with that golfer. Draft DNA uses each golfer's current Losing Strokes Gained ratings (last 300 shots), so older picks are judged on today's form.</div>
  </section>`;
}

// ───────────────────────── TGL mode ─────────────────────────
const tglTeam = (id, cls = '') => { const t = T.teamById(id); return t ? `<span class="tgl-team ${cls}" data-team="${id}">${esc(t.short)}</span>` : ''; };
const fmtTglDate = (m) => (m.tbc ? m.tbc : m.date ? new Date(`${m.date}T12:00:00`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) : 'TBD');
// Pull TGL results from ESPN when the tab opens (the server throttles to every 10 minutes).
function syncTgl(force) {
  if (S.tglSyncing || (!force && Date.now() - (S.tglSyncedLocal || 0) < 5 * 60e3)) return;
  S.tglSyncing = true; S.tglSyncedLocal = Date.now();
  api(`/api/tgl?sync=1${force ? `&force=1&pin=${encodeURIComponent(S.adminPin || '')}` : ''}`)
    .then((d) => { S.tgl = T.tglState(d.tgl); if (d.changes && d.changes.length) toast(d.changes.slice(0, 3).join(' · ')); else if (force) toast(d.error ? `ESPN sync failed: ${d.error}` : 'Up to date with ESPN', !!d.error); })
    .catch((e) => { if (force) toast(e.message, true); })
    .finally(() => { S.tglSyncing = false; if (S.route.tab === 'tgl') render(); });
}

// ── TGL Stats (tglgolf.com season totals, refreshed after each match) ──
const TGL_TEAM_COLS = [
  ['pointsWon', 'Pts', 'Points won'], ['holesWon', 'HW', 'Holes won'], ['hammersUsedCount', 'Thr', 'Hammers thrown'],
  ['hammerWinCount', 'H-W', 'Hammers won'], ['hammerLossCount', 'H-L', 'Hammers lost'], ['hammerPointsDifferential', 'H±', 'Hammer points differential'],
];
const TGL_PLAYER_COLS = [
  ['holePointsWon', 'Pts', 'Total points won'], ['holesWon', 'HW', 'Holes won'], ['triplesHolePointsWon', 'Tri', 'Points won in Triples (holes 1–9)'],
  ['singlesHolePointsWon', 'Sgl', 'Points won in Singles (holes 10–15)'], ['avgDriverTotalYards', 'Drive', 'Average driver distance (yards)'],
  ['avgDriverClubSpeedMph', 'Swing', 'Average driver swing (club head) speed, mph'], ['avgDriverBallSpeedMph', 'Ball', 'Average driver ball speed, mph'],
  ['firConsistency', 'Fwy%', 'Fairways hit'], ['girConsistency', 'GIR%', 'Greens in regulation'], ['scramblingCapability', 'Scr%', 'Scrambling: par or better after missing the green'],
  ['shortPuttEfficiency', '0–10′%', 'Putts made from 0–10 feet (%)'], ['midPuttEfficiency', '10–30′%', 'Putts made from 10–30 feet (%)'], ['longPuttEfficiency', '30′+%', 'Putts made from 30+ feet (%)'],
];
const isPctCol = (k) => /Consistency|Capability|Efficiency/.test(k);
// Percent stats: use the site's own display ("80.0 %") when there is one; otherwise format the number.
function tglPct(p, k) {
  const d = p.d && p.d[k];
  if (d) return d.replace(/\s*%$/, '').replace(/\.0$/, '');
  const v = p.v[k];
  if (v == null) return '–';
  return String(Math.round(v <= 1 ? v * 100 : v));
}
// Small "About this table" chip that opens the column notes.
const aboutChip = (key, html) => `<details class="about-chip" ${S.aboutOpen && S.aboutOpen[key] ? 'open' : ''} data-about="${key}"><summary>ⓘ About this table</summary><div class="about-body">${html}</div></details>`;
const tglNum = (v, k) => (v == null ? '–' : /Mph$/.test(k) ? v.toFixed(1) : /avg/i.test(k) ? Math.round(v) : (k === 'hammerPointsDifferential' && v > 0 ? `+${v}` : v));
function tglTopLine(m) {
  const ms = S.tglStats && S.tglStats.matches && S.tglStats.matches[m.id];
  if (!ms) return '';
  const ps = Object.values(ms.players || {}).map((p) => ({ name: p.name, pts: p.holePointsWon || 0 })).filter((p) => p.pts > 0);
  const best = Math.max(0, ...ps.map((p) => p.pts));
  if (!best) return '';
  return `<div class="tgl-top faint">Top: ${ps.filter((p) => p.pts === best).map((p) => `<b>${esc(shortName(p.name))}</b>`).join(', ')} · ${best} pt${best === 1 ? '' : 's'}</div>`;
}
function tglStatsCard(s, own) {
  const st = S.tglStats;
  const view = S.tglStView || 'teams';
  let body = '';
  if (!st || (!st.teams && !st.players)) {
    body = `<div class="empty">Stats load from tglgolf.com after each final match.${st && st.error ? `<br><span class="faint">Last try: ${esc(st.error)}</span>` : ''}</div>`;
  } else if (view === 'teams') {
    const k = S.tglStSortT || 'pointsWon';
    const rows = T.TGL_TEAMS.map((t) => ({ t, v: (st.teams || {})[t.id] || {}, d: own.get(t.id) })).sort((a, b) => (b.v[k] ?? -1e9) - (a.v[k] ?? -1e9) || a.t.short.localeCompare(b.t.short));
    body = `<table class="tgl-st"><thead><tr><th class="l">Team</th>${TGL_TEAM_COLS.map(([c, l, title]) => `<th data-tglsort="${c}" title="${title}" class="${k === c ? 'on' : ''}">${l}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr class="${r.d && r.d === S.me ? 'me' : ''}"><td class="l tgl-st-tcell" title="${esc(r.t.name)}"><span class="tgl-st-team">${esc(r.t.short)}</span>${r.d ? `<span class="tgl-st-dg">${esc(r.d)}</span>` : ''}</td>${TGL_TEAM_COLS.map(([c]) => `<td class="num ${k === c ? 'on' : ''}">${tglNum(r.v[c], c)}</td>`).join('')}</tr>`).join('')}</tbody></table>
      ${aboutChip('tgl-st-teams', `<p><b>Season totals for each TGL team</b>, sorted by points. Tap a column to sort by it.</p><ul>${TGL_TEAM_COLS.map(([, l, t]) => `<li><b>${l}</b>: ${t}</li>`).join('')}</ul><p>Badges show which Degen drafted each team.</p>`)}`;
  } else {
    const k = S.tglStSortP || 'holePointsWon';
    const ds = S.tglStDegens || [];
    const rows = Object.values(st.players || {}).map((p) => ({ p, d: own.get(p.team) })).filter((r) => !ds.length || ds.includes(r.d))
      .sort((a, b) => (b.p.v[k] ?? -1e9) - (a.p.v[k] ?? -1e9) || a.p.name.localeCompare(b.p.name));
    body = `<div class="filters">${[['all', 'All'], ...S.config.degens.map((d) => [d, d])].map(([x, l]) => `<button type="button" data-tglstdeg="${x}" aria-pressed="${x === 'all' ? !ds.length : ds.includes(x)}">${l}</button>`).join('')}</div>
      <div class="tgl-st-scroll"><table class="tgl-st tgl-st-players"><thead><tr><th class="l sticky">Player</th>${TGL_PLAYER_COLS.map(([c, l, title]) => `<th data-tglsort="${c}" title="${title}" class="${k === c ? 'on' : ''}">${l}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr class="${r.d && r.d === S.me ? 'me' : ''}"><td class="l sticky" title="${esc(r.p.name)}">${esc(shortName(r.p.name))} <span class="faint tgl-st-abbr">${esc(r.p.team)}</span></td>${TGL_PLAYER_COLS.map(([c]) => `<td class="num ${k === c ? 'on' : ''}">${isPctCol(c) ? tglPct(r.p, c) : tglNum(r.p.v[c], c)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${TGL_PLAYER_COLS.length + 1}" class="empty">No players yet.</td></tr>`}</tbody></table></div>
      <div class="tgl-st-slider"><span class="faint">◀</span><input type="range" min="0" max="100" value="${S.tglStScroll || 0}" id="tglStSlide" aria-label="Scroll the player stats sideways"><span class="faint">▶</span></div>
      ${aboutChip('tgl-st-players', `<p><b>Season stats for every TGL player.</b> Swipe the table sideways for more columns; the player column stays put. Tap a column to sort, or use the Degen chips to show one Degen's team.</p><ul>${TGL_PLAYER_COLS.map(([, l, t]) => `<li><b>${l}</b>: ${t}${isPctCol(l) ? '' : ''}</li>`).join('')}</ul><p>Percent columns are % of attempts; dashes mean no attempts yet.</p>`)}`;
  }
  return `<section class="card"><div class="card-h"><h2>TGL Stats</h2><span class="right faint" style="font-size:12px">${st && st.ts ? `Updated ${new Date(st.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ''}</span></div>
    <div class="filters tgl-st-view">${[['teams', 'Teams'], ['players', 'Players']].map(([v, l]) => `<button type="button" data-tglstview="${v}" aria-pressed="${view === v}">${l}</button>`).join('')}</div>
    ${body}
    <div class="note">Source: tglgolf.com, 2027 regular season. Updated after each final match.</div></section>`;
}

function renderTgl() {
  syncTgl(false);
  const s = S.tgl || T.tglState();
  const own = T.tglOwners(s);
  const clock = T.tglClock(s);
  const admin = !!S.adminPin;
  const degens = S.config.degens;
  let html = '';

  // Draft (until every Degen has a team)
  if (!s.order.length || clock) {
    const mine = clock && clock.degen === S.me;
    const canPick = clock && (mine || admin);
    html += `<section class="card" id="tglDraft"><div class="card-h"><h2>TGL Draft</h2><span class="right faint num">${clock ? `Pick ${clock.pick} of ${clock.of}` : ''}</span></div>`;
    if (!s.order.length) {
      html += `<div class="empty" style="padding-bottom:8px">The Commish hasn’t set the TGL draft order yet.</div>
        <div class="tgl-teams">${T.teamsByOdds().map((t) => `<div class="tgl-pick"><div><b>${esc(t.name)}</b>${t.odds != null ? ` <span class="tgl-odds num">${L.fmtOdds(t.odds)}</span>` : ''}<div class="faint tgl-roster">${t.roster.map(esc).join(' · ')}</div></div></div>`).join('')}</div>`;
    } else {
      html += `<div class="draft-banner ${mine ? 'mine' : ''}"><div class="clock">${esc(clock.degen)}</div><div class="meta">${mine ? '<b>You’re on the clock.</b> Pick your TGL team.' : 'On the clock'}</div></div>
        ${pushRowHtml()}
        <div class="order-strip">${s.order.map((d, i) => `<span class="slot ${i === s.picks.length ? 'now' : ''} ${d === S.me ? 'me' : ''}">${i === s.picks.length ? '▶ ' : ''}${esc(d)}${own.size && s.picks[i] ? ` <span class="faint" style="font-weight:500">${esc(T.teamById(s.picks[i].team).short)}</span>` : ''}</span>`).join('')}</div>
        <div class="tgl-teams">${T.teamsByOdds().map((t) => {
          const by = own.get(t.id);
          const armed = S.tglArmed === t.id;
          return `<div class="tgl-pick ${by ? 'taken' : ''}"><div><b>${esc(t.name)}</b>${t.odds != null ? ` <span class="tgl-odds num">${L.fmtOdds(t.odds)}</span>` : ''}<div class="faint tgl-roster">${t.roster.map(esc).join(' · ')}</div></div>
            ${by ? degenTag(by) : `<button class="btn sm ${armed ? 'green' : 'primary'}" type="button" data-tglpick="${t.id}" ${canPick ? '' : 'disabled'}>${armed ? 'Confirm' : 'Draft'}</button>`}</div>`;
        }).join('')}</div>`;
    }
    if (admin) html += tglAdminDraftHtml(s, degens);
    html += `<div class="note">Sorted by ${T.TGL_ODDS_NOTE} (best first). One round. The team left over goes undrafted: its matches still count in the standings, with no bet.</div></section>`;
  } else {
    // Teams (after the draft)
    html += `<section class="card"><div class="card-h"><h2>TGL Teams</h2></div><div class="tgl-teams">${T.teamsByOdds().map((t) => `<div class="tgl-pick ${own.get(t.id) ? '' : 'undrafted-team'}"><div><b>${esc(t.name)}</b>${t.odds != null ? ` <span class="tgl-odds num">${L.fmtOdds(t.odds)}</span>` : ''}<div class="faint tgl-roster">${t.roster.map(esc).join(' · ')}</div></div>${own.get(t.id) ? degenTag(own.get(t.id)) : '<span class="undrafted">Undrafted</span>'}</div>`).join('')}</div>
      ${admin ? tglAdminDraftHtml(s, degens) : ''}</section>`;
  }

  // Standings
  const st = T.tglStandings(s, S.config);
  const anyPo = st.rows.some((r) => r.pw || r.pl);
  html += `<section class="card"><div class="card-h"><h2>TGL Standings</h2></div>
    ${st.champion ? `<div class="tgl-champ">🏆 SoFi Cup: <b>${esc(T.teamById(st.champion).name)}</b> ${st.champDegen ? `${degenTag(st.champDegen)} <span class="faint">+${money(st.champStake * (degens.length - 1))}</span>` : '<span class="faint">(undrafted, no payout)</span>'}</div>` : ''}
    <table class="tgl-table"><colgroup><col style="width:15%"><col style="width:25%"><col style="width:9%"><col style="width:9%"><col style="width:11%"><col style="width:15%"><col style="width:16%"></colgroup>
      <thead><tr><th>Degen</th><th>Team</th><th>W</th><th>L</th><th>Pts</th><th>Bets</th><th>Net</th></tr></thead>
      <tbody>${st.rows.map((r) => `<tr class="${r.degen === S.me ? 'me' : ''} ${r.degen ? '' : 'undrafted-row'} ${st.champion === r.team ? 'champ-row' : ''}">
        <td>${r.degen ? degenTag(r.degen) : '<span class="undrafted">—</span>'}</td><td>${esc(T.teamById(r.team).short)}${anyPo && (r.pw || r.pl) ? ` <span class="faint num">(${r.pw}-${r.pl})</span>` : ''}</td>
        <td class="num">${r.w}</td><td class="num">${r.l}</td><td class="num"><b>${r.pts}</b></td>
        <td class="num">${r.degen ? money(r.matchNet) : '–'}</td><td class="num"><b>${r.degen ? money(r.net) : '–'}</b></td></tr>`).join('')}</tbody></table>
    ${aboutChip('tgl-standings', `<p><b>Each Degen's TGL team</b>, ranked by points, then wins.</p><ul>
      <li><b>W / L</b>: regular-season wins and losses${anyPo ? ' (playoff record in brackets next to the team)' : ''}</li>
      <li><b>Pts</b>: 3 points per regular-season win</li>
      <li><b>Bets</b>: ${money(s.stake)} from the loser to the winner in every match between two Degens' teams, playoffs included</li>
      <li><b>Net</b>: Bets plus the SoFi Cup payout. The champion's Degen collects the Tier 1 stake (${money(st.champStake)}) from each other Degen</li></ul>
      <p>The undrafted team is listed in grey: its matches count for W/L, with no bet. TGL money is separate from the season money.</p>`)}
  </section>`;

  html += tglStatsCard(s, own);

  // Schedule
  const ms = T.tglMatches(s);
  const matchRow = (m) => {
    const side = (id, d) => {
      const won = m.winner === id, lost = m.winner && m.winner !== id;
      const inner = `${esc(T.teamById(id).short)}${d ? ` ${degenTag(d)}` : ''}`;
      return admin ? `<button type="button" class="tgl-side ${won ? 'won' : ''} ${lost ? 'lost' : ''}" data-tglwin="${m.id}" data-team="${id}" title="Tap to set the winner">${inner}</button>`
        : `<span class="tgl-side ${won ? 'won' : ''} ${lost ? 'lost' : ''}">${inner}</span>`;
    };
    const src = m.winner && s.manual[m.id] ? '<span class="faint tgl-src" title="Set by the Commish">✎</span>' : '';
    const betTxt = m.bet ? (m.winner ? `<span class="tgl-bet done">${esc(m.winner === m.a ? m.da : m.db)} +${money(m.stake)}</span>` : `<span class="tgl-bet">${money(m.stake)} bet</span>`) : '';
    return `<div class="tgl-match ${m.winner ? 'final' : ''}">
      <div class="tgl-m1"><span>${m.playoff ? `<b>${esc(m.stage)}</b>` : `#${m.n}`} · ${esc(fmtTglDate(m))}${m.time ? ` · ${esc(m.time)}` : ''}${m.tv ? ` · ${esc(m.tv)}` : ''}</span>${betTxt}${admin && m.playoff ? ` <button type="button" class="linkish" data-tglrmpo="${m.id}">Remove</button>` : ''}</div>
      <div class="tgl-m2">${side(m.a, m.da)}<span class="vs ${m.score ? 'tgl-score num' : ''}">${m.score ? `${m.score[0]}–${m.score[1]}` : 'vs'}</span>${side(m.b, m.db)}${src}</div>${tglTopLine(m)}</div>`;
  };
  const reg = ms.filter((m) => !m.playoff), po = ms.filter((m) => m.playoff);
  html += `<section class="card"><div class="card-h"><h2>TGL Schedule</h2><span class="right faint" style="font-size:12px">${reg.filter((m) => m.winner).length}/${reg.length} played</span></div>
    <div class="tgl-matches">${reg.map(matchRow).join('')}</div>
    <div class="note">Results sync from ESPN automatically${s.syncedAt ? ` · last checked ${new Date(s.syncedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ''}${s.syncNote ? ` · ${esc(s.syncNote)}` : ''}.${admin ? ' Commish: tap the winning team to set or correct a result (your result always beats ESPN); tap it again to clear.' : ''}</div>
    ${admin ? `<div class="card-b"><button class="btn sm" type="button" id="tglSync" ${S.tglSyncing ? 'disabled' : ''}>${S.tglSyncing ? 'Syncing…' : 'Sync with ESPN now'}</button></div>` : ''}</section>`;

  html += `<section class="card"><div class="card-h"><h2>TGL Playoffs</h2></div>
    ${po.length ? `<div class="tgl-matches">${po.map(matchRow).join('')}</div>` : '<div class="empty">Play-in, Semifinals and the best-of-3 Finals (Mar. 22–23) show up here once they’re set.</div>'}
    ${admin ? tglAdminPlayoffHtml(s) : ''}</section>`;
  return html;
}
function tglAdminDraftHtml(s, degens) {
  const order = s.order.length ? s.order : degens;
  return `<div class="card-b form tgl-admin"><div class="help"><b>Commish:</b> draft order${s.picks.length ? ' (reset the draft to change it)' : ''}.</div>
    <div class="row">${order.map((d, i) => `<select class="tglOrd" data-i="${i}" ${s.picks.length ? 'disabled' : ''}>${degens.map((x) => `<option ${x === d ? 'selected' : ''}>${x}</option>`).join('')}</select>`).join('')}</div>
    <div class="row"><button class="btn sm primary" type="button" id="tglSaveOrder" ${s.picks.length ? 'disabled' : ''}>Save order</button>
      <button class="btn sm" type="button" id="tglUndo" ${s.picks.length ? '' : 'disabled'}>Undo last pick</button>
      <button class="btn sm" type="button" id="tglReset" ${s.picks.length ? '' : 'disabled'}>Reset draft</button>
      <label class="tgl-stake">Bet $<input id="tglStake" type="number" min="0" max="100" value="${s.stake}"></label></div></div>`;
}
function tglAdminPlayoffHtml(s) {
  const teamOpts = (sel) => T.TGL_TEAMS.map((t) => `<option value="${t.id}" ${t.id === sel ? 'selected' : ''}>${esc(t.short)}</option>`).join('');
  return `<div class="card-b form tgl-admin"><div class="help"><b>Commish:</b> add a playoff match.</div>
    <div class="row"><select id="tglPoStage">${T.PLAYOFF_STAGES.map((x) => `<option>${x}</option>`).join('')}</select><input id="tglPoDate" type="date"><input id="tglPoTime" placeholder="7:00 PM" style="width:90px"><input id="tglPoTv" placeholder="ESPN" style="width:70px"></div>
    <div class="row"><select id="tglPoA">${teamOpts('')}</select><span class="faint">vs</span><select id="tglPoB">${teamOpts(T.TGL_TEAMS[1].id)}</select><button class="btn sm primary" type="button" id="tglPoAdd">Add</button></div>
    <div class="row"><label for="tglChamp" style="font-weight:700">SoFi Cup champion</label><select id="tglChamp"><option value="">— not decided —</option>${teamOpts(s.champion)}</select></div></div>`;
}

function renderStats() {
  const st = draftStats();
  const degens = S.config.degens;
  const season = st.season;
  const out = statsRowsHtml(st);
  const sort = S.statsSort || 'total';
  const yrs = st.years;
  const firstYear = yrs[yrs.length - 1], lastYear = yrs[0];

  let html = `<div class="pots" id="statsTiles">${out.tiles}</div>`;

  // Golfer table
  html += `<section class="card" id="statsCard" style="${S.statsHoldH ? `min-height:${S.statsHoldH}px` : ''}">
    <div class="card-h"><h2>Golfer Draft History</h2><span class="right faint" style="font-size:12px">${statsSpan(st)}</span></div>
    ${statsFiltersHtml(st, 'statsSearch')}
    <div class="scroll"><table class="stats-table st-full-table">
      <thead id="statsHead">${statsHeadHtml(st)}</thead>
      <tbody id="statsRows">${out.html}</tbody>
    </table></div>
    <div class="st-more" id="statsMoreWrap">${out.more}</div>
    <div class="note">${firstYear}–2026 counts come from the league's draft spreadsheet; picks made in the app are added automatically, by tournament year. <span class="st-dot st-dot-key"></span> = a tournament the Degen won with that golfer (2024–2026 from the season leaderboards, then tracked in the app).</div>
  </section>`;



  // Hole-in-ones (app-tracked, current season)
  const aces = [...seasonMoney().hioFund.list].sort((x, y) => y.week - x.week || y.round - x.round || y.hole - x.hole);
  html += `<section class="card"><div class="card-h"><h2>Hole In Ones</h2><span class="right faint" style="font-size:12px">${S.config.season || ''} season</span></div>
    ${aces.length ? `<div class="scroll"><table class="pairs hio-table"><thead><tr><th>Degen</th><th>Golfer</th><th class="c">Hole</th><th>Tournament</th></tr></thead><tbody>${aces.map((a) => {
      const t = tourn(a.week);
      return `<tr class="${a.degen === S.me ? 'me' : ''}"><td>${degenTag(a.degen)}</td><td>${esc(a.name)}</td><td class="c num">#${a.hole}<span class="faint"> · R${a.round}</span></td><td>${esc(t ? t.name : `Week ${a.week}`)}</td></tr>`;
    }).join('')}</tbody></table></div>`
    : `<div class="empty">No aces yet. Holes-in-one by drafted golfers show up here as they happen.</div>`}
  </section>`;

  // Season tracker
  const anyPicks = season.degens.some((d) => d.picks);
  html += `<section class="card"><div class="card-h"><h2>${season.year} Season Draft Tracker</h2></div>
    ${anyPicks ? `<div class="scroll"><table class="season-table">
      <thead><tr><th class="sticky-col">Degen</th><th class="c">Picks</th><th class="c" title="First-round picks">Rd 1</th><th class="c">Wins</th><th class="c">FRLs</th><th class="c" title="Average draft round of winning picks">Avg win rd</th></tr></thead>
      <tbody>${[...season.degens].sort((a, b) => b.wins - a.wins || b.frls - a.frls || a.degen.localeCompare(b.degen)).map((d) => `<tr class="${d.degen === S.me ? 'me' : ''}"><td class="sticky-col">${degenTag(d.degen)}</td><td class="c num">${d.picks}</td><td class="c num">${d.firstRound}</td><td class="c num"><b>${d.wins}</b></td><td class="c num">${d.frls}</td><td class="c num">${d.avgWinRound ?? '–'}</td></tr>`).join('')}</tbody>
    </table></div>
    ${season.winning.length ? `<div class="card-b"><div class="tv-apps-h" style="margin-top:0">Winning picks</div>${season.winning.map((w) => `<div class="win-row"><span class="win-t">${esc(w.tournament)}</span><span>${esc(w.golfer)}</span>${degenTag(w.degen)}<span class="faint num">Rd ${w.round} · pick ${w.pick}</span></div>`).join('')}</div>` : ''}`
    : `<div class="empty">Fills in automatically as the ${season.year} season is drafted and played.</div>`}
  </section>`;

  // All-time season records
  const rec = seasonRecordStats();
  const curY = Number(S.config.season);
  const cell = (r) => (r ? `<b>${r.wins}</b>` : '<span class="faint">–</span>');
  html += `<section class="card"><div class="card-h"><h2>Season Records</h2><span class="right faint" style="font-size:12px">Wins by season</span></div>
    <div class="scroll"><table class="season-table rec-table">
      <thead><tr><th class="sticky-col">Degen</th>${rec.years.map((y) => `<th class="c ${y === curY ? 'st-cur' : ''}">${y}</th>`).join('')}<th class="c">Wins</th><th class="c">FRLs</th><th class="c">Won</th></tr></thead>
      <tbody>${rec.rows.map((r) => `<tr class="${r.degen === S.me ? 'me' : ''}"><td class="sticky-col">${degenTag(r.degen)}</td>${rec.years.map((y) => `<td class="c num ${y === curY ? 'st-cur' : ''}">${cell(r.by[y])}</td>`).join('')}<td class="c num"><b>${r.wins}</b></td><td class="c num">${r.frls}</td><td class="c num">${money(r.winnings)}</td></tr>`).join('')}
      <tr class="undrafted"><td class="sticky-col faint">Undrafted</td>${rec.years.map((y) => `<td class="c num faint">${rec.undrafted.by[y] ? rec.undrafted.by[y].wins : '–'}</td>`).join('')}<td class="c num faint">${rec.undrafted.wins}</td><td></td><td></td></tr></tbody>
    </table></div>
    <div class="note">2024–2026 from the S3/S4/S5 Leaderboard tabs (incl. team events like the Ryder Cup and TGL); "Won" is gross winnings. Later seasons come from the app.</div>
  </section>`;

  // Past winners
  const pw = pastWinnersBody(st);
  const pwYears = [...new Set(pastWinnerRows(st).map((r) => r.year))].sort((a, b) => a - b);
  html += `<section class="card" id="pwCard"><div class="card-h"><h2>Past Winners</h2><span class="right faint" style="font-size:12px" id="pwCount">${pw.n} wins</span></div>
    <div class="filters">${[['all', 'All'], ...degens.map((d) => [d, d])].map(([k, l]) => `<button type="button" data-pwdeg="${k}" aria-pressed="${k === 'all' ? !(S.pwDegens || []).length : (S.pwDegens || []).includes(k)}">${esc(l)}</button>`).join('')}</div>
    <div class="filters st-years">${[['all', 'All years'], ...pwYears.map((y) => [String(y), String(y)])].map(([k, l]) => `<button type="button" data-pwyear="${k}" aria-pressed="${k === 'all' ? !(S.pwYears || []).length : (S.pwYears || []).includes(k)}">${l}</button>`).join('')}</div>
    <div class="search st-controls"><span class="search-box"><input id="pwSearch" type="search" placeholder="Search golfers" value="${esc(S.pwQuery || '')}" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Search winning golfers"><button type="button" class="search-x" data-clear="pwSearch" aria-label="Clear search">×</button></span></div>
    <table class="pw-table"><colgroup><col style="width:15%"><col style="width:37%"><col style="width:31%"><col style="width:17%"></colgroup>
      <thead id="pwHead">${pastWinnersHead()}</thead><tbody id="pwRows">${pw.html}</tbody></table>
  </section>`;

  // Degen profiles: career numbers, favorites and most-drafted golfer for each Degen
  html += degenProfilesCard(st);
  return html;
}

// ───────────────────────── ADMIN VIEW ─────────────────────────
function renderAdmin() {
  if (!S.adminPin) {
    return `<section class="card"><div class="card-h"><h2>Commissioner</h2></div><div class="card-b form">
      <div class="help">Enter the commissioner PIN to set draft orders, paste odds, fix picks, and override results.</div>
      <div class="row"><div class="field"><label for="adminPinIn">Commissioner PIN</label><input id="adminPinIn" type="password" inputmode="numeric" autocomplete="off"></div><button class="btn primary" type="button" id="adminLogin" style="height:38px">Unlock</button></div>
    </div></section>`;
  }
  const w = S.adminWeek || S.route.week || L.currentWeek(S.tournaments, todayISO());
  S.adminWeek = w;
  const ds = draftState(w);
  const { t, r, fmt } = ds;
  const degens = S.config.degens;
  const order = r.order || [];
  const ovr = r.override || {};
  const auto = r.result || {};
  const N = degens.length;
  const lastPick = ds.picks[ds.picks.length - 1];

  if (!S.lb[w] && !S.lbLoading[w]) loadLb(w).then(render);
  const fieldNames = draftPool(ds, (S.lb[w] && S.lb[w].players) || []).map((p) => p.name);
  return `
  <datalist id="fieldList">${fieldNames.map((n) => `<option value="${esc(n)}"></option>`).join('')}</datalist>
  ${S.storage === 'memory' ? '<div class="warn"><b>Database not connected</b> — see README step 3.</div>' : ''}
  <section class="card"><div class="card-h"><h2>Week</h2><span class="right"><button class="btn sm" type="button" id="adminLogout">Lock</button></span></div>
    <div class="card-b form">
      <div class="field"><label for="adminWeek">Tournament</label><select id="adminWeek">${S.tournaments.map((x) => `<option value="${x.week}" ${x.week === w ? 'selected' : ''}>${x.label ? esc(x.label) : `Wk ${x.week}`} · ${esc(x.name)} (${esc(x.dateLabel)})</option>`).join('')}</select></div>
      <div class="field"><label>Draft order (1st → 6th)</label>
        <div class="order-picker">${degens.map((_, i) => `<select data-order="${i}" aria-label="Pick ${i + 1}"><option value="">${i + 1}</option>${degens.map((d) => `<option ${order[i] === d ? 'selected' : ''}>${d}</option>`).join('')}</select>`).join('')}</div>
      </div>
      <div class="row">
        <div class="field"><label for="wkRounds">Rounds</label><input id="wkRounds" type="number" min="1" max="12" placeholder="${fmt.rounds}" value="${esc(r.rounds ?? '')}"></div>
        <div class="field"><label for="wkStake">Stake / Degen</label><input id="wkStake" type="number" min="0" placeholder="${S.config.tierStakes[t.tier]} (Tier ${t.tier})" value="${esc(r.stake ?? '')}"></div>
        <div class="field"><label for="wkFrl">FRL stake / Degen</label><input id="wkFrl" type="number" min="0" placeholder="auto (${season().weeks.find((x) => x.week === w)?.frlStake ?? S.config.frlBase})" value="${esc(r.frlStake ?? '')}"></div>
        <div class="field"><label for="wkFrlMode">FRL this week</label><select id="wkFrlMode">
          <option value="" ${!r.frl ? 'selected' : ''}>Auto (${t.multiCourse ? 'off — multi-course' : 'on'})</option>
          <option value="on" ${r.frl === 'on' ? 'selected' : ''}>On</option>
          <option value="off" ${r.frl === 'off' ? 'selected' : ''}>Off (no FRL, pot carries)</option></select></div>
        <div class="field"><label for="wkMmgw">MMGW side pot</label><select id="wkMmgw">
          ${[['', 'Off ($0, bragging rights)'], ['5', '$5 / Degen'], ['10', '$10 / Degen']].map(([v, l]) => `<option value="${v}" ${String(r.mmgwStake || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="field"><label for="wkCut">Cut line</label><select id="wkCut">
          ${L.CUT_OPTIONS.map(([v, l]) => `<option value="${v === 'auto' ? '' : v}" ${(r.cut || '') === (v === 'auto' ? '' : v) ? 'selected' : ''}>${v === 'auto' ? `Auto (${cutLabel(L.cutRuleFor(t, {}))})` : l}</option>`).join('')}</select></div>
        <div class="field"><label for="wkEspn">ESPN event ID</label><input id="wkEspn" inputmode="numeric" placeholder="auto" value="${esc(r.espnEventId ?? '')}"></div>
      </div>
      <div class="help">Leave a box blank to use the default. Payout = stake × ${N - 1}. Changing a stake updates the season leaderboard right away.</div>
      <div class="row"><button class="btn primary" type="button" id="saveWeek">Save week</button>
        <button class="btn" type="button" id="resetEspn" ${r.espnEventId || r.result ? '' : 'disabled'}>Reset ESPN data</button>
        <label class="help" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="wkLock" ${r.draftLocked ? 'checked' : ''}> Lock draft</label></div>
    </div>
  </section>

  <section class="card"><div class="card-h"><h2>Draft tools</h2><span class="right faint num">${ds.picks.length}/${ds.total} picks</span></div>
    <div class="card-b form">
      <div class="row">
        <button class="btn" type="button" id="undoPick" ${lastPick ? '' : 'disabled'}>Undo last pick${lastPick ? ` (${esc(lastPick.degen)}: ${esc(lastPick.golfer.name)})` : ''}</button>
        <button class="btn danger" type="button" id="resetDraft" ${ds.picks.length ? '' : 'disabled'}>Reset draft</button>
      </div>
      <div class="help">While unlocked, you can make picks for whoever is on the clock from the This Week tab.</div>
    </div>
  </section>

  ${renderPickEditor(ds)}

  ${renderMoonshots(ds)}

  ${renderTvEditor(ds)}

  <section class="card"><div class="card-h"><h2>DraftKings odds</h2></div>
    <div class="card-b form">
      <div class="help">Copy the outright winner list from DraftKings (or any sheet) and paste it here. One golfer per line, like <code>Scottie Scheffler +450</code>. A name line followed by an odds line also works. Golfers that aren't on ESPN yet get added to the draft list.</div>
      <div class="field"><textarea id="oddsText" placeholder="Scottie Scheffler +450&#10;Rory McIlroy +800">${esc((r.odds || []).map((o) => `${o.name} ${L.fmtOdds(o.odds)}`).join('\n'))}</textarea></div>
      <div class="row"><button class="btn primary" type="button" id="saveOdds">Save odds</button><span class="help">${r.odds ? `${r.odds.length} golfers saved` : 'None saved'}</span></div>
    </div>
  </section>

  <section class="card"><div class="card-h"><h2>Results</h2></div>
    <div class="card-b form">
      <div class="help">ESPN fills these automatically. Only set an override if something's wrong. Use golfer names exactly as drafted, separate ties with commas, or type <code>none</code> for no result.</div>
      <div class="field"><label for="ovWinner">Tournament winner</label><input id="ovWinner" placeholder="${esc(auto.winner ? auto.winner.name : 'auto')}" value="${esc(ovr.winner ?? '')}"></div>
      <div class="field"><label for="ovFrl">First-round leader(s)</label><input id="ovFrl" placeholder="${esc(auto.frlLeaders && auto.frlLeaders.length ? auto.frlLeaders.map((p) => p.name).join(', ') : 'auto')}" value="${esc(Array.isArray(ovr.frl) ? ovr.frl.join(', ') : ovr.frl ?? '')}"></div>
      <div class="field"><label for="ovWd">Withdrawn (WD) golfers</label><input id="ovWd" placeholder="Only if ESPN misses one, e.g. Cameron Champ, Camilo Villegas" value="${esc(Array.isArray(ovr.wd) ? ovr.wd.join(', ') : '')}"></div>
      ${fmt.dfl ? `<div class="field"><label for="ovDfl">Dead last (DFL)</label><input id="ovDfl" placeholder="${esc(auto.dfl && auto.dfl.length ? auto.dfl.map((p) => p.name).join(', ') : 'auto')}" value="${esc(Array.isArray(ovr.dfl) ? ovr.dfl.join(', ') : ovr.dfl ?? '')}"></div>` : ''}
      <div class="row"><button class="btn primary" type="button" id="saveOverride">Save overrides</button><button class="btn" type="button" id="refreshEspn">Re-pull from ESPN</button></div>
    </div>
  </section>

  <section class="card"><div class="card-h"><h2>Upload draft orders</h2></div>
    <div class="card-b form">
      <div class="help">Upload a .json file with the draft order for any number of tournaments. Keys can be week numbers or tournament names:</div>
      <pre>{
  "The American Express": ["MK","CC","GW","JR","JS","MM"],
  "2": ["CC","GW","JR","JS","MM","MK"]
}</pre>
      <div class="row"><input type="file" id="ordersFile" accept=".json,application/json"></div>
    </div>
  </section>

  <section class="card"><div class="card-h"><h2>League settings</h2></div>
    <div class="card-b form">
      <div class="field"><label for="cfgDegens">Degens (comma-separated)</label><input id="cfgDegens" value="${esc(degens.join(', '))}"></div>
      <div class="row">
        <div class="field"><label for="cfgT1">Tier 1 stake</label><input id="cfgT1" type="number" value="${S.config.tierStakes[1]}"></div>
        <div class="field"><label for="cfgT2">Tier 2 stake</label><input id="cfgT2" type="number" value="${S.config.tierStakes[2]}"></div>
        <div class="field"><label for="cfgT3">Tier 3 stake</label><input id="cfgT3" type="number" value="${S.config.tierStakes[3]}"></div>
      </div>
      <div class="row">
        <div class="field"><label for="cfgFrlBase">FRL base</label><input id="cfgFrlBase" type="number" value="${S.config.frlBase}"></div>
        <div class="field"><label for="cfgFrlStep">FRL rollover +</label><input id="cfgFrlStep" type="number" value="${S.config.frlStep}"></div>
        <div class="field"><label for="cfgDfl">DFL stake</label><input id="cfgDfl" type="number" value="${S.config.dflStake}"></div>
      </div>
      <div class="row"><button class="btn primary" type="button" id="saveConfig">Save settings</button></div>
      <div class="help">Changing the Degens list mid-season will break past draft orders. It's meant for setting up a new league or season.</div>
    </div>
  </section>

  <section class="card"><div class="card-h"><h2>Schedule</h2></div>
    <div class="card-b form">
      <div class="help">Upload a new pga_tour_schedule.json (same format) for a new season.</div>
      <div class="row"><div class="field"><label for="schedYear">Season year</label><input id="schedYear" type="number" value="${S.config.season || 2027}"></div><input type="file" id="schedFile" accept=".json,application/json"></div>
    </div>
  </section>`;
}

// Commissioner: Moonshot golfers for this tournament (side wager, display only).
function renderMoonshots(ds) {
  const w = ds.t.week;
  S.msDraft = S.msDraft || {};
  const saved = ds.r.moonshots || [];
  const rows = S.msDraft[w] || (saved.length ? [...saved] : ['']);
  const field = new Set(draftPool(ds, (S.lb[w] && S.lb[w].players) || []).map((p) => p.key));
  const inputs = rows.map((n, i) => {
    const off = n.trim() && field.size && !field.has(L.nameKey(n));
    return `<div class="ms-row">${MOON}<input class="pick-input" id="ms-${w}-${i}" data-ms="${i}" list="fieldList" value="${esc(n)}" placeholder="Golfer name" aria-label="Moonshot ${i + 1}" autocomplete="off">
      <button class="btn sm" type="button" data-msdel="${i}" aria-label="Remove moonshot ${i + 1}">✕</button></div>${off ? '<div class="help neg-amt" style="margin:-4px 0 4px 30px">Not in this week\'s field — check the spelling.</div>' : ''}`;
  }).join('');
  return `<section class="card"><div class="card-h"><h2>Moonshots</h2><span class="right faint num">${saved.length} saved</span></div>
    <div class="card-b form">
      <div class="help">Golfers the group has a separate Moonshot bet on this week. They get a moon next to their name on the Degen Leaderboard.</div>
      <div class="ms-list">${inputs}</div>
      <div class="row"><button class="btn" type="button" id="msAdd">+ Add another moonshot</button><button class="btn primary" type="button" id="msSave">Save moonshots</button></div>
    </div>
  </section>`;
}

// Commissioner: every slot of the draft, with the golfer editable on picks already made.
function renderPickEditor(ds) {
  const { t, r, fmt, picks } = ds;
  if (!ds.hasOrder && !picks.length) return `<section class="card"><div class="card-h"><h2>Draft picks</h2></div><div class="empty">Set this week's draft order first.</div></section>`;
  const w = t.week;
  const seq = ds.hasOrder ? L.snakeSequence(r.order, fmt) : picks.map((p) => ({ pick: p.pick, round: p.round, degen: p.degen, dfl: p.dfl }));
  const rows = seq.map((slot, i) => {
    const pk = picks[i];
    const roundLbl = slot.dfl ? 'DFL' : slot.round;
    if (!pk) return `<tr><td class="num faint">${slot.pick}</td><td class="c num faint">${roundLbl}</td><td>${degenTag(slot.degen)}</td><td class="faint" colspan="2">${i === picks.length ? 'On the clock' : 'Not picked yet'}</td></tr>`;
    return `<tr><td class="num faint">${pk.pick}</td><td class="c num faint">${roundLbl}</td><td>${degenTag(pk.degen)}</td>
      <td style="width:100%"><input class="pick-input" id="pk-${i}" list="fieldList" value="${esc(pk.golfer.name)}" aria-label="Pick ${pk.pick} golfer" autocomplete="off"></td>
      <td><button class="btn sm" type="button" data-editpick="${i}">Save</button></td></tr>`;
  }).join('');
  return `<section class="card"><div class="card-h"><h2>Draft picks</h2><span class="right faint num">${picks.length}/${ds.total}</span></div>
    <div class="scroll" style="max-height:520px;overflow-y:auto"><table class="pick-edit">
      <thead><tr><th>#</th><th class="c">Rd</th><th>Degen</th><th>Golfer</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <div class="note">Change a golfer and tap <b>Save</b> on that row. Start typing to pick from this week's field. A golfer can only be on one team.</div>
  </section>`;
}

// ───────────────────────── Render & events ─────────────────────────
// Collapsible tables on This Week and Stats: tap the title row to fold a table down to just its title.
// Remembered on this phone.
const COLLAPSIBLE = {
  'Tournament Scoring': 'scoring', 'MMGW Index': 'mmgw', 'First Round Leader': 'frl', 'Second Round Leader': 'r2l', 'Third Round Leader': 'r3l', 'Degen Leaderboard': 'lb',
  'Golfer Draft History': 'st-history', 'Degen Profiles': 'st-profiles', 'Season Records': 'st-records', 'Past Winners': 'st-winners', 'Hole In Ones': 'st-hio', 'TGL Standings': 'tgl-standings', 'TGL Schedule': 'tgl-schedule', 'TGL Playoffs': 'tgl-playoffs', 'TGL Teams': 'tgl-teams', 'TGL Stats': 'tgl-stats',
};
// Titles that change with the season ("2027 Season Draft Tracker").
const collapseKeyFor = (title) => COLLAPSIBLE[title] || (/Season Draft Tracker$/.test(title) ? 'st-tracker' : null);
let collapsed = {};
try { collapsed = JSON.parse(localStorage.getItem('gd.collapsed') || '{}') || {}; } catch { collapsed = {}; }
const CHEV = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function decorateCollapsibles(root) {
  for (const sec of root.querySelectorAll('section.card')) {
    const head = sec.querySelector(':scope > .card-h'), h2 = head && head.querySelector('h2');
    const key = h2 && collapseKeyFor(h2.textContent.trim());
    if (!key || head.querySelector('.collapse-btn')) continue;
    const shut = !!collapsed[key];
    sec.dataset.collapse = key;
    sec.classList.toggle('collapsed', shut);
    head.classList.add('collapsible');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'collapse-btn'; b.dataset.collapseKey = key;
    b.setAttribute('aria-expanded', String(!shut));
    b.setAttribute('aria-label', `${shut ? 'Show' : 'Hide'} ${h2.textContent.trim()}`);
    b.innerHTML = CHEV;
    head.appendChild(b);
  }
}
function toggleCollapse(key) {
  collapsed[key] = !collapsed[key];
  if (!collapsed[key]) delete collapsed[key];
  try { localStorage.setItem('gd.collapsed', JSON.stringify(collapsed)); } catch {}
  const sec = document.querySelector(`section.card[data-collapse="${key}"]`);
  if (!sec) return;
  const shut = !!collapsed[key];
  sec.classList.toggle('collapsed', shut);
  const b = sec.querySelector('.collapse-btn'), name = sec.querySelector('.card-h h2').textContent.trim();
  b.setAttribute('aria-expanded', String(!shut));
  b.setAttribute('aria-label', `${shut ? 'Show' : 'Hide'} ${name}`);
  if (key === 'lb') { S.lbHoldH = 0; sec.style.minHeight = ''; }
}

function render() {
  if (!S.tournaments.length) return;
  if (S.route.tab === 'week' && !S.route.week) parseRoute();
  renderTabs();
  const view = $('#view');
  const focusId = document.activeElement && document.activeElement.id;
  const caret = ['draftSearch', 'lbSearch', 'statsSearch', 'pwSearch'].includes(focusId) ? document.activeElement.selectionStart : null;
  const scrollPlayers = $('.players') ? $('.players').scrollTop : 0;
  const pageY = window.scrollY;
  S._season = null;
  // Keep anything typed but not yet saved (e.g. a pick edit) across background refreshes.
  const dirty = S.skipDirty ? [] : [...view.querySelectorAll('input[id], textarea[id], select[id]')]
    .filter((el) => el.type !== 'file' && (el.type === 'checkbox' ? el.checked !== el.defaultChecked : el.tagName === 'SELECT' ? [...el.options].some((o) => o.selected !== o.defaultSelected) : el.value !== el.defaultValue))
    .map((el) => [el.id, el.type === 'checkbox' ? el.checked : el.value]);
  S.skipDirty = false;
  document.documentElement.classList.toggle('overlay-open', !!(S.teamsExpanded || S.card || S.watch || S.skillSheet) && S.route.tab === 'week');
  view.innerHTML = S.route.tab === 'money' ? renderMoney() : S.route.tab === 'schedule' ? renderSchedule() : S.route.tab === 'stats' ? renderStats() : S.route.tab === 'tgl' ? renderTgl() : S.route.tab === 'admin' ? renderAdmin() : renderWeek();
  if (S.route.tab === 'week' || S.route.tab === 'stats' || S.route.tab === 'tgl') decorateCollapsibles(view);
  // TGL player stats: restore the sideways position and keep the slider in step with swipes.
  const tbox = view.querySelector('.tgl-st-scroll'), tsl = view.querySelector('#tglStSlide');
  if (tbox && tsl) {
    tbox.scrollLeft = ((tbox.scrollWidth - tbox.clientWidth) * (S.tglStScroll || 0)) / 100;
    tbox.addEventListener('scroll', () => { const max = tbox.scrollWidth - tbox.clientWidth; S.tglStScroll = max > 0 ? Math.round((100 * tbox.scrollLeft) / max) : 0; tsl.value = S.tglStScroll; }, { passive: true });
  }
  for (const [id, v] of dirty) {
    const el = document.getElementById(id);
    if (!el || ['draftSearch', 'lbSearch', 'statsSearch', 'pwSearch'].includes(id)) continue;
    if (el.type === 'checkbox') el.checked = v; else el.value = v;
  }
  // Never re-focus a dropdown: on iOS that pops its picker back open.
  if (focusId && $(`#${focusId}`) && $(`#${focusId}`).tagName !== 'SELECT') { const el = $(`#${focusId}`); el.focus({ preventScroll: true }); if (caret != null) el.setSelectionRange(caret, caret); }
  if ($('.players')) $('.players').scrollTop = scrollPlayers;
  if (Math.abs(window.scrollY - pageY) > 1) window.scrollTo(0, pageY); // background refreshes never move the page
  schedulePoll();
}

// Remember whether the scorecard's Skill ratings section is open across refreshes.
document.addEventListener('toggle', (e) => {
  if (e.target.classList && e.target.classList.contains('sk-details')) S.skillsOpen = e.target.open;
  if (e.target.dataset && e.target.dataset.about) { S.aboutOpen = { ...(S.aboutOpen || {}), [e.target.dataset.about]: e.target.open }; }
}, true);

document.addEventListener('click', async (e) => {
  const tap = e.target.closest('[data-card]');
  if (tap && !e.target.closest('button')) { openScorecard(tap.dataset.card, tap.dataset.round ? Number(tap.dataset.round) : null); return; }
  if (e.target.closest('[data-close-card]')) { S.card = null; return render(); }
  if (e.target.closest('[data-close-skill]')) { S.skillSheet = null; return render(); }
  const skT = e.target.closest('[data-skill]');
  if (skT) {
    const name = skT.dataset.skill;
    const pl = L.findPlayer(((lbFor(S.route.week) || {}).players) || [], { name });
    S.skillSheet = { name, pl, odds: skT.dataset.odds !== '' ? Number(skT.dataset.odds) : null, by: skT.dataset.by || null };
    loadSkills();
    return render();
  }
  if (e.target.closest('#howToWatch')) { S.watch = true; return render(); }
  const appBtn = e.target.closest('[data-app]');
  if (appBtn) { openApp(appBtn.dataset.app); return; }
  if (e.target.closest('[data-close-watch]')) { S.watch = false; return render(); }
  const rt = e.target.closest('[data-card-round]');
  if (rt) { if (S.card) { S.card.round = Number(rt.dataset.cardRound); render(); } return; }
  const el = e.target.closest('button, tr[data-week], .si[data-week], th[data-ssort], th[data-msort], th[data-pwsort], th[data-tglsort]');
  // Tapping a collapsible table's title row (not one of its buttons) folds it too.
  const ch = !el && e.target.closest('.card-h.collapsible');
  if (ch) { const k = ch.closest('section.card').dataset.collapse; if (k) toggleCollapse(k); return; }
  // Tap a golfer's name in Golfer Draft History: filter the table to that golfer.
  const gTap = !el && e.target.closest('#statsRows td.st-golfer');
  if (gTap) {
    const name = gTap.getAttribute('title');
    const inp = $('#statsSearch');
    if (inp && name) { inp.value = name; inp.dispatchEvent(new Event('input', { bubbles: true })); }
    return;
  }
  if (!el) return;

  if (el.dataset.week && el.matches('.arrow')) return go(`#/week/${el.dataset.week}`);
  if (el.matches('tr[data-week], .si[data-week]')) return go(`#/week/${el.dataset.week}`);
  if (el.dataset.lbf) { S.lbFilter = el.dataset.lbf; return render(); }
  // Multi-select chips: tap to add/remove; "All" clears.
  const toggle = (list, k) => (k === 'all' ? [] : (list || []).includes(k) ? list.filter((x) => x !== k) : [...(list || []), k]);
  const keepSort = () => {
    // Don't keep sorting by a column that's now hidden.
    const s0 = S.statsSort || 'total', st = draftStats();
    if ((s0.startsWith('d') && !statsDegenCols().includes(s0.slice(1))) || (s0.startsWith('y') && !statsYearCols(st).map(String).includes(s0.slice(1)))) { S.statsSort = 'total'; S.statsFlip = false; }
  };
  if (el.dataset.sdeg) { S.statsDegens = toggle(S.statsDegens, el.dataset.sdeg); S.statsAll = false; keepSort(); return render(); }
  if (el.dataset.syear) { S.statsYears = toggle(S.statsYears, el.dataset.syear); S.statsAll = false; keepSort(); return render(); }
  if (el.dataset.tglpick) {
    const team = el.dataset.tglpick;
    if (S.tglArmed !== team) { S.tglArmed = team; return render(); }
    S.tglArmed = null;
    const clock = T.tglClock(S.tgl);
    try {
      const d = await api('/api/tgl', { action: 'pick', degen: clock && clock.degen, team, by: S.me, pin: S.pin, adminPin: S.adminPin || undefined });
      S.tgl = T.tglState(d.tgl); toast(`${clock.degen} drafted ${T.teamById(team).short}`);
    } catch (err) {
      if (err.data && err.data.tgl) S.tgl = T.tglState(err.data.tgl);
      toast(err.message, true);
      if (err.status === 401) { const p = prompt('League PIN'); if (p) { S.pin = p; localStorage.setItem('gd.pin', p); } }
    }
    return render();
  }
  if (el.id === 'tglSync') { syncTgl(true); return render(); }
  if (el.dataset.tglstview) { S.tglStView = el.dataset.tglstview; return render(); }
  if (el.dataset.tglstdeg) { S.tglStDegens = toggle(S.tglStDegens, el.dataset.tglstdeg); return render(); }
  if (el.dataset.tglsort) { if ((S.tglStView || 'teams') === 'teams') S.tglStSortT = el.dataset.tglsort; else S.tglStSortP = el.dataset.tglsort; return render(); }
  if (el.dataset.tglwin || el.dataset.tglrmpo || ['tglSaveOrder', 'tglUndo', 'tglReset', 'tglPoAdd'].includes(el.id)) {
    const call = (body) => api('/api/tgl', { adminPin: S.adminPin, ...body }).then((d) => { S.tgl = T.tglState(d.tgl); if (d.msg) toast(d.msg); render(); }).catch((err) => toast(err.message, true));
    if (el.dataset.tglwin) { const m = T.tglMatches(S.tgl).find((x) => x.id === el.dataset.tglwin); return call({ action: 'setResult', id: m.id, winner: m.winner === el.dataset.team ? null : el.dataset.team }); }
    if (el.dataset.tglrmpo) return confirm('Remove this playoff match?') && call({ action: 'removePlayoff', id: el.dataset.tglrmpo });
    if (el.id === 'tglSaveOrder') return call({ action: 'setOrder', order: [...document.querySelectorAll('.tglOrd')].map((x) => x.value) });
    if (el.id === 'tglUndo') return call({ action: 'undoPick' });
    if (el.id === 'tglReset') return confirm('Reset the whole TGL draft?') && call({ action: 'resetDraft' });
    if (el.id === 'tglPoAdd') return call({ action: 'addPlayoff', stage: $('#tglPoStage').value, date: $('#tglPoDate').value, time: $('#tglPoTime').value, tv: $('#tglPoTv').value, a: $('#tglPoA').value, b: $('#tglPoB').value });
  }
  if (el.dataset.pfdeg) { S.pfDegens = toggle(S.pfDegens, el.dataset.pfdeg); return render(); }
  if (el.dataset.pwdeg) { S.pwDegens = toggle(S.pwDegens, el.dataset.pwdeg); return render(); }
  if (el.dataset.pwyear) { S.pwYears = toggle(S.pwYears, el.dataset.pwyear); return render(); }
  if (el.dataset.pwsort) { const k = el.dataset.pwsort; S.pwFlip = (S.pwSort || 'year') === k ? !S.pwFlip : false; S.pwSort = k; return redrawPastWinners(); }
  if (el.dataset.scountry) { S.statsCountries = toggle(S.statsCountries, el.dataset.scountry); S.statsAll = false; return render(); }
  if (el.dataset.ssort) {
    const k = el.dataset.ssort;
    S.statsFlip = (S.statsSort || 'total') === k ? !S.statsFlip : false;
    S.statsSort = k;
    return redrawStatsRows();
  }
  if (el.id === 'statsMore') { S.statsAll = true; const tb = $('#statsRows'); if (tb) { const st = draftStats(); tb.innerHTML = statsRowsHtml(st).html; el.remove(); } return; }
  if (el.dataset.collapseKey) { toggleCollapse(el.dataset.collapseKey); return; }
  if (el.dataset.msort) { const k = el.dataset.msort; S.moneyFlip = (S.moneySort || 'winnings') === k ? !S.moneyFlip : false; S.moneySort = k; return render(); }
  if (el.id === 'statsSortWins') {
    // Toggle: sort by wins (for the Degens/years picked), or back to most drafted.
    S.statsSort = S.statsSort === 'wins' ? 'total' : 'wins';
    S.statsFlip = false;
    el.setAttribute('aria-pressed', String(S.statsSort === 'wins'));
    return redrawStatsRows();
  }
  if (el.id === 'pushOn') return pushTurnOn();
  if (el.id === 'pushOff') return pushTurnOff();
  if (el.id === 'pushTest') { api('/api/push', { action: 'test', degen: S.me, pin: S.pin }).then((r) => toast(r.sent ? 'Test alert sent' : 'No phones signed up for alerts', !r.sent)).catch((e) => toast(e.message, true)); return; }
  if (el.dataset.clear) {
    // The small × in a search box: empty it, run the same update as typing, keep the keyboard up.
    const inp = document.getElementById(el.dataset.clear);
    if (inp) { inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true })); const again = document.getElementById(el.dataset.clear); if (again) again.focus({ preventScroll: true }); }
    return;
  }
  if (el.id === 'teamsExpand') { S.teamsExpanded = true; return render(); }
  if (el.id === 'teamsClose') { S.teamsExpanded = false; return render(); }
  if (el.id === 'refreshLb') { const w0 = S.route.week; S.lbLoading[w0] = false; const p = loadLb(w0, true); render(); await p; if (S.lb[w0]) S.lb[w0]._fetchedAt = Date.now(); toast('Leaderboard refreshed'); return render(); }

  if (el.dataset.pick) {
    const key = el.dataset.pick;
    if (S.armed !== key) { S.armed = key; render(); setTimeout(() => { if (S.armed === key) { S.armed = null; render(); } }, 4000); return; }
    S.armed = null;
    const ds = draftState(S.route.week);
    if (!ds.clock) return;
    el.disabled = true;
    try {
      await api('/api/pick', { week: S.route.week, degen: ds.clock.degen, by: S.me, pin: S.pin, adminPin: S.adminPin || undefined, golfer: { name: el.dataset.name, id: el.dataset.id || null } });
      toast(`${ds.clock.degen} drafts ${el.dataset.name}`);
      S.draftSearch = '';
    } catch (err) {
      if (err.status === 401) { const p = prompt('League PIN'); if (p) { S.pin = p; localStorage.setItem('gd.pin', p); } }
      else toast(err.message, true);
    }
    await loadAll();
    return render();
  }

  if (el.id === 'tvAdd' || el.dataset.tvdel != null || el.id === 'tvSave' || el.id === 'tvReset') {
    const w = S.adminWeek;
    S.tvDraft = S.tvDraft || {};
    const cur = readTvRows();
    if (el.id === 'tvAdd') { const last = cur[cur.length - 1]; S.tvDraft[w] = [...cur, { date: last ? last.date : L.tournamentDays(tourn(w))[0], start: '', end: '', networks: '' }]; S.skipDirty = true; return render(); }
    if (el.dataset.tvdel != null) { cur.splice(Number(el.dataset.tvdel), 1); S.tvDraft[w] = cur; S.skipDirty = true; return render(); }
    if (el.id === 'tvReset' && !confirm('Remove your TV times for this week and go back to the default (if any)?')) return;
    const tv = el.id === 'tvReset' ? [] : cur.filter((x) => x.start.trim());
    try {
      await api('/api/admin', { pin: S.adminPin, action: 'setWeek', week: w, patch: { tv } });
      delete S.tvDraft[w];
      toast(el.id === 'tvReset' ? 'TV times reset' : `TV schedule saved (${tv.length} window${tv.length === 1 ? '' : 's'})`);
      S.skipDirty = true; await loadAll(); render();
    } catch (err) { toast(err.message, true); }
    return;
  }

  if (el.id === 'msAdd' || el.dataset.msdel != null || el.id === 'msSave') {
    const w = S.adminWeek;
    S.msDraft = S.msDraft || {};
    const cur = [...document.querySelectorAll('[data-ms]')].map((i) => i.value);
    if (el.id === 'msAdd') { S.msDraft[w] = [...cur, '']; S.skipDirty = true; render(); const last = document.querySelector(`#ms-${w}-${cur.length}`); if (last) last.focus(); return; }
    if (el.dataset.msdel != null) { cur.splice(Number(el.dataset.msdel), 1); S.msDraft[w] = cur.length ? cur : ['']; S.skipDirty = true; return render(); }
    const names = cur.map((n) => n.trim()).filter(Boolean);
    try {
      const d = await api('/api/admin', { pin: S.adminPin, action: 'setMoonshots', week: w, names });
      delete S.msDraft[w];
      toast(d.count ? `${d.count} moonshot${d.count === 1 ? '' : 's'} saved` : 'Moonshots cleared');
      S.skipDirty = true; await loadAll(); render();
    } catch (err) { toast(err.message, true); }
    return;
  }

  if (el.dataset.editpick != null) {
    const i = Number(el.dataset.editpick);
    const name = $(`#pk-${i}`).value.trim();
    const ds = draftState(S.adminWeek);
    const match = draftPool(ds, (S.lb[S.adminWeek] && S.lb[S.adminWeek].players) || []).find((p) => p.key === L.nameKey(name));
    if (!match && !confirm(`"${name}" isn't in this week's field. Save it anyway?`)) return;
    try {
      await api('/api/admin', { pin: S.adminPin, action: 'editPick', week: S.adminWeek, index: i, golfer: { name: match ? match.name : name, id: match ? match.id : null } });
      toast(`Pick ${ds.picks[i].pick} → ${match ? match.name : name}`);
      await loadAll(); render();
    } catch (err) { toast(err.message, true); }
    return;
  }

  // ── admin ──
  const adm = (body, okMsg) => api('/api/admin', { pin: S.adminPin, ...body }).then(async (d) => { if (okMsg) toast(typeof okMsg === 'function' ? okMsg(d) : okMsg); await loadAll(); render(); return d; }).catch((err) => { toast(err.message, true); if (err.status === 401) { S.adminPin = ''; localStorage.removeItem('gd.adminPin'); render(); } });
  const w = S.adminWeek;
  switch (el.id) {
    case 'adminLogin': {
      const pin = $('#adminPinIn').value.trim();
      try { await api('/api/admin', { pin, action: 'checkPin' }); S.adminPin = pin; localStorage.setItem('gd.adminPin', pin); render(); toast('Commissioner mode on'); } catch (err) { toast(err.message, true); }
      return;
    }
    case 'adminLogout': S.adminPin = ''; localStorage.removeItem('gd.adminPin'); return render();
    case 'saveWeek': {
      const order = [...document.querySelectorAll('[data-order]')].map((s) => s.value);
      const patch = { rounds: num($('#wkRounds').value), stake: num($('#wkStake').value), frlStake: num($('#wkFrl').value), espnEventId: $('#wkEspn').value.trim() || null, draftLocked: $('#wkLock').checked || null, frl: $('#wkFrlMode').value || null, mmgwStake: num($('#wkMmgw').value), cut: $('#wkCut').value || null };
      if (order.every(Boolean)) patch.order = order;
      else if (order.some(Boolean)) return toast('Fill all six draft slots (or none)', true);
      if (String(patch.espnEventId ?? '') !== String(rec(w).espnEventId ?? '')) delete S.lb[w];
      return adm({ action: 'setWeek', week: w, patch }, (d) => (d.resetResults ? 'Week saved · ESPN data reset' : 'Week saved'));
    }
    case 'resetEspn':
      if (!confirm('Clear the ESPN event ID and any saved leaderboard/results for this week? It will go back to finding the tournament automatically.')) return;
      delete S.lb[w];
      return adm({ action: 'resetEspn', week: w }, 'ESPN data reset — back to automatic');
    case 'undoPick': return adm({ action: 'undoPick', week: w }, 'Last pick removed');
    case 'resetDraft': if (confirm('Delete every pick for this tournament?')) return adm({ action: 'resetDraft', week: w }, 'Draft reset'); return;
    case 'saveOdds': return adm({ action: 'setOdds', week: w, text: $('#oddsText').value }, (d) => `${d.count} golfers saved`);
    case 'saveOverride': {
      const list = (v) => { v = v.trim(); if (!v) return null; if (/^none$/i.test(v)) return 'none'; return v.split(',').map((x) => x.trim()).filter(Boolean); };
      const winner = $('#ovWinner').value.trim();
      const body = { action: 'setOverride', week: w, winner: winner ? (/^none$/i.test(winner) ? 'none' : winner) : null, frl: list($('#ovFrl').value) };
      if ($('#ovDfl')) body.dfl = list($('#ovDfl').value);
      body.wd = list($('#ovWd').value) || 'none';
      return adm(body, 'Overrides saved');
    }
    case 'refreshEspn': await adm({ action: 'refreshResults', week: w }); await loadLb(w, true); await loadAll(); render(); return toast('Pulled fresh from ESPN');
    case 'saveConfig': return adm({ action: 'setConfig', patch: {
      degens: $('#cfgDegens').value.split(',').map((x) => x.trim()).filter(Boolean),
      tierStakes: { 1: $('#cfgT1').value, 2: $('#cfgT2').value, 3: $('#cfgT3').value },
      frlBase: $('#cfgFrlBase').value, frlStep: $('#cfgFrlStep').value, dflStake: $('#cfgDfl').value,
    } }, 'Settings saved');
  }
});
const num = (v) => (String(v).trim() === '' ? null : Number(v));

document.addEventListener('input', (e) => {
  if (e.target.id === 'tglStSlide') {
    const box = $('.tgl-st-scroll');
    S.tglStScroll = Number(e.target.value);
    if (box) box.scrollLeft = ((box.scrollWidth - box.clientWidth) * S.tglStScroll) / 100;
    return;
  }
  if (e.target.dataset && e.target.dataset.tv != null) { S.tvDraft = S.tvDraft || {}; S.tvDraft[S.adminWeek] = readTvRows(); }
  if (e.target.dataset && e.target.dataset.ms != null) {
    S.msDraft = S.msDraft || {};
    S.msDraft[S.adminWeek] = [...document.querySelectorAll('[data-ms]')].map((i) => i.value);
  }
  if (e.target.id === 'draftSearch') { S.draftSearch = e.target.value; render(); }
  if (e.target.id === 'pwSearch') {
    // Hold the card's height while typing so the page doesn't jump.
    S.pwQuery = e.target.value;
    const card = $('#pwCard');
    if (card) card.style.minHeight = e.target.value ? `${Math.max(card.offsetHeight, parseInt(card.style.minHeight) || 0)}px` : '';
    redrawPastWinners();
    return;
  }
  if (e.target.id === 'statsSearch') {
    // Redraw only the table rows so the page doesn't jump while typing.
    S.statsQuery = e.target.value;
    const card = $('#statsCard');
    if (e.target.value && !S.statsHoldH && card) S.statsHoldH = card.offsetHeight;
    if (!e.target.value) S.statsHoldH = 0;
    if (card) card.style.minHeight = S.statsHoldH ? `${S.statsHoldH}px` : '';
    redrawStatsRows();
    return;
  }
  if (e.target.id === 'lbSearch') {
    // Hold the leaderboard at its full height while searching so the page never jumps up,
    // and redraw only the rows (not the whole page) on each letter.
    const card = $('#lbCard');
    if (e.target.value && !S.lbHoldH && card) S.lbHoldH = card.offsetHeight;
    if (!e.target.value) S.lbHoldH = 0;
    S.lbSearch = e.target.value;
    const w = S.route.week, ds = draftState(w), tb = $('#lbRows');
    if (card) card.style.minHeight = S.lbHoldH ? `${S.lbHoldH}px` : '';
    if (tb) tb.innerHTML = lbRowsHtml(ds, lbFor(w), L.ownership(ds.picks)); else render();
  }
});
document.addEventListener('change', async (e) => {
  if (e.target.id === 'tglStake' || e.target.id === 'tglChamp') {
    const body = e.target.id === 'tglStake' ? { action: 'setStake', stake: Number(e.target.value) } : { action: 'setChampion', team: e.target.value || null };
    api('/api/tgl', { adminPin: S.adminPin, ...body }).then((d) => { S.tgl = T.tglState(d.tgl); if (d.msg) toast(d.msg); render(); }).catch((err) => toast(err.message, true));
    return;
  }
  const el = e.target;
  if (el.id === 'weekSelect') return go(`#/week/${el.value}`);
  if (el.id === 'showTaken') { S.showTaken = el.checked; return render(); }
  if (el.id === 'adminWeek') { S.adminWeek = Number(el.value); S.skipDirty = true; return render(); }
  if (el.id === 'ordersFile' || el.id === 'schedFile') {
    const f = el.files[0];
    if (!f) return;
    let json;
    try { json = JSON.parse(await f.text()); } catch { return toast('That file isn\'t valid JSON', true); }
    try {
      const d = el.id === 'ordersFile'
        ? await api('/api/admin', { pin: S.adminPin, action: 'uploadOrders', json })
        : await api('/api/admin', { pin: S.adminPin, action: 'uploadSchedule', json, year: $('#schedYear').value });
      toast(el.id === 'ordersFile' ? `Saved ${d.saved} draft order${d.saved === 1 ? '' : 's'}${d.errors.length ? ` · ${d.errors.length} skipped` : ''}` : `Schedule loaded (${d.count} events)`, d.errors && d.errors.length);
      if (d.errors && d.errors.length) alert(d.errors.join('\n'));
      await loadAll(); render();
    } catch (err) { toast(err.message, true); }
    el.value = '';
  }
});

// ───────────────────────── Who am I ─────────────────────────
function whoAmI() {
  // Each phone is locked to the initials picked the first time. Switching needs the commissioner PIN
  // (or commissioner mode already unlocked on this phone).
  const m = $('#modal');
  const firstTime = !S.me;
  const needPin = !firstTime && !S.adminPin;
  let pick = S.me;
  let err = '';
  const draw = () => {
    const intro = firstTime
      ? 'This phone will draft as these initials. <b>Pick carefully</b>: only the commissioner can change it later.'
      : S.adminPin ? 'Commissioner mode: choose who this phone drafts as.' : 'This phone is locked to your initials. Only the commissioner can switch it.';
    m.innerHTML = `<div class="modal-b">
      <h3>${firstTime ? 'Which Degen are you?' : `You're drafting as ${esc(S.me)}`}</h3>
      <div class="muted" style="font-size:14px">${intro}</div>
      <div class="who-grid">${S.config.degens.map((d) => `<button type="button" data-me="${d}" aria-pressed="${pick === d}">${d}</button>`).join('')}</div>
      ${needPin && pick !== S.me ? '<div class="field"><label for="whoPin">Commissioner PIN</label><input id="whoPin" type="password" inputmode="numeric" autocomplete="off"></div>' : ''}
      ${err ? `<div class="help" style="margin-top:8px;color:var(--red);font-weight:600">${esc(err)}</div>` : ''}
      <div class="modal-actions">
        ${firstTime ? '' : '<button class="btn" type="button" id="whoClose">Close</button>'}
        <button class="btn primary" type="button" id="whoDone" ${pick && (firstTime || pick !== S.me) ? '' : 'disabled'}>${firstTime ? 'Done' : 'Switch'}</button>
      </div>
    </div>`;
    const pinEl = $('#whoPin', m);
    if (pinEl) pinEl.focus();
  };
  draw();
  m.oncancel = (e) => { if (!S.me) e.preventDefault(); }; // can't skip choosing the first time
  m.onclick = async (e) => {
    const b = e.target.closest('[data-me]');
    if (b) { pick = b.dataset.me; err = ''; return draw(); }
    if (e.target.closest('#whoClose')) return m.close();
    if (!e.target.closest('#whoDone') || !pick) return;
    if (needPin && pick !== S.me) {
      const pin = ($('#whoPin', m) || {}).value || '';
      try { await api('/api/admin', { pin: pin.trim(), action: 'checkPin' }); }
      catch { err = 'Wrong commissioner PIN'; return draw(); }
    }
    S.me = pick;
    localStorage.setItem('gd.me', pick);
    m.close();
    render();
    toast(`This phone drafts as ${pick}`);
  };
  m.showModal();
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'lbSearch') { e.target.blur(); return; } // close the phone keyboard
  if (e.key !== 'Escape') return;
  if (S.watch) { S.watch = false; render(); } else if (S.card) { S.card = null; render(); } else if (S.teamsExpanded) { S.teamsExpanded = false; render(); }
});
let resizeT;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (S.teamsExpanded) render(); }, 150); });

// ───────────────────────── No zoom ─────────────────────────
// iPhone Safari ignores "user-scalable=no", so block its pinch gesture events directly.
for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', (e) => { if (e.touches && e.touches.length > 1) e.preventDefault(); }, { passive: false });

// ───────────────────────── Boot ─────────────────────────
(async function boot() {
  $('#view').innerHTML = '<div class="empty">Loading…</div>';
  try {
    await loadAll();
  } catch (e) {
    $('#view').innerHTML = `<div class="empty">Couldn't load the league: ${esc(e.message)}</div>`;
    return;
  }
  parseRoute();
  render();
  if (!S.me) whoAmI();
})();

// Schedule rows on phones are links: open with Enter or Space too.
document.addEventListener('keydown', (e) => {
  const si = (e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('.si[data-week]');
  if (si) { e.preventDefault(); go(`#/week/${si.dataset.week}`); }
});
