// SignalScope dashboard: renders window.RADAR (written by main.ts as data.js) fully offline.
// Board table with sortable columns, text/category/chain/TVL filters, a watchlist toggle,
// a per-protocol detail view with the model's working and the full farm plan, and a live
// strip of already-traded protocols that the radar deliberately never ranks.
'use strict';
const R = window.RADAR;
const $ = (id) => document.getElementById(id);
const money = (n) => (n === null || n === undefined ? '—' : '$' + Math.round(n).toLocaleString('en-US'));
const pct = (n) => (n === null || n === undefined ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%');
const state = { sortKey: 'rank', sortDir: 1, selected: null };

function ageText(days) {
  if (days === null || days === undefined) return 'unknown';
  if (days < 365) return days + 'd';
  return (days / 365).toFixed(1) + 'y';
}

function fillFilters() {
  const cats = [...new Set(R.rows.map((r) => r.category).filter(Boolean))].sort();
  for (const c of cats) { const o = document.createElement('option'); o.value = c; o.textContent = c; $('cat').appendChild(o); }
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  for (const c of chains) { const o = document.createElement('option'); o.value = c; o.textContent = c; $('chain').appendChild(o); }
}

function visibleRows() {
  const q = $('q').value.trim().toLowerCase();
  const cat = $('cat').value, chain = $('chain').value;
  const minTvl = Number($('minTvl').value), watchOnly = $('watchOnly').checked;
  let rows = R.rows.filter((r) =>
    (q === '' || r.name.toLowerCase().includes(q) || r.slug.includes(q)) &&
    (cat === '' || r.category === cat) &&
    (chain === '' || r.chains.includes(chain)) &&
    r.tvl_usd >= minTvl && (!watchOnly || r.watchlist));
  const k = state.sortKey, d = state.sortDir;
  rows.sort((a, b) => {
    let x = a[k], y = b[k];
    if (k === 'chains') { x = a.chains.length; y = b.chains.length; }
    if (x === null || x === undefined) return 1;
    if (y === null || y === undefined) return -1;
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * d;
  });
  return rows;
}

function renderBoard() {
  const rows = visibleRows();
  $('count').textContent = rows.length + ' of ' + R.rows.length + ' protocols shown';
  const tb = $('rows');
  tb.textContent = '';
  for (const r of rows) {
    const tr = document.createElement('tr');
    if (state.selected === r.slug) tr.className = 'sel';
    tr.addEventListener('click', () => showDetail(r.slug));
    const cells = [
      ['#' + r.rank, 'rank'], [r.name, 'pname'], [r.category || '—', ''], [r.chains.join(', '), 'chains'],
      [money(r.tvl_usd), 'num'], [pct(r.change_7d), 'num ' + (r.change_7d > 0 ? 'pos' : r.change_7d < 0 ? 'neg' : '')],
      [ageText(r.age_days), 'num'], ['x' + r.peer_multiple.toFixed(3), 'num'], [money(r.implied_value_usd), 'num'],
    ];
    cells.forEach(([text, cls], i) => {
      const td = document.createElement('td');
      td.className = cls; td.textContent = text;
      if (i === 1 && r.watchlist) { const s = document.createElement('span'); s.className = 'wl'; s.textContent = 'watchlist'; td.appendChild(s); }
      tr.appendChild(td);
    });
    tb.appendChild(tr);
  }
}

function bar(label, mult, max) {
  const pctW = Math.max(2, Math.min(100, (mult / max) * 100));
  return '<div>' + label + ': <b>x' + mult.toFixed(3) + '</b></div><div class="bar"><i style="width:' + pctW + '%"></i></div>';
}

function showDetail(slug) {
  state.selected = slug;
  const r = R.rows.find((x) => x.slug === slug);
  if (!r) return;
  const d = $('detail');
  d.hidden = false;
  const steps = r.farm_steps.map((s) => '<li>' + s.replace(/</g, '&lt;') + '</li>').join('');
  d.innerHTML =
    '<button class="close" id="closeDetail">Close</button>' +
    '<h2>' + r.name + (r.watchlist ? ' <span class="wl">watchlist</span>' : '') + '</h2>' +
    '<div class="sub">Rank #' + r.rank + ' · ' + (r.category || 'Uncategorised') + ' · tracked since ' + (r.listed_at || 'unknown date') + '</div>' +
    '<div class="dgrid">' +
    '<div class="dcell"><b>' + money(r.implied_value_usd) + '</b><span>Implied value</span></div>' +
    '<div class="dcell"><b>' + money(r.tvl_usd) + '</b><span>TVL</span></div>' +
    '<div class="dcell"><b>' + pct(r.change_7d) + '</b><span>TVL change 7d</span></div>' +
    '<div class="dcell"><b>' + ageText(r.age_days) + '</b><span>Age with no token</span></div>' +
    '<div class="dcell"><b>' + r.chains.length + '</b><span>Chains: ' + r.chains.join(', ') + '</span></div>' +
    '<div class="dcell"><b>pre-token</b><span>Token status</span></div></div>' +
    '<h3>Model breakdown</h3>' +
    '<p class="sub">Peer multiple x' + r.peer_multiple.toFixed(3) + ' — ' + r.peer_source + '. ' +
    'Base = TVL x peer multiple = ' + money(r.tvl_usd * r.peer_multiple) + ', then the three adjustments below.</p>' +
    bar('Momentum (7d TVL, dampened)', r.momentum_multiplier, 1.3) +
    bar('Maturity (log age, no token yet)', r.maturity_multiplier, 1.2) +
    bar('Chain reach', r.chain_multiplier, 1.3) +
    '<h3>Farm plan — ' + r.farm_steps.length + ' steps</h3><ol class="steps">' + steps + '</ol>';
  $('closeDetail').addEventListener('click', () => { d.hidden = true; state.selected = null; renderBoard(); });
  d.scrollIntoView({ block: 'nearest' });
  renderBoard();
}

function renderLive() {
  const box = $('liveRows');
  for (const p of R.live) {
    const div = document.createElement('div');
    div.className = 'liveCard';
    div.innerHTML = '<b></b><div></div><div></div>';
    div.children[0].textContent = p.name + (p.symbol ? ' (' + p.symbol + ')' : '');
    div.children[1].textContent = 'mcap ' + money(p.mcap_usd) + ' · TVL ' + money(p.tvl_usd);
    div.children[2].textContent = (p.category || '—') + ' · 7d ' + pct(p.change_7d);
    box.appendChild(div);
  }
}

function init() {
  if (!R) { $('sub').textContent = 'No data: run main.ts first so data.js sits beside this page.'; return; }
  $('sub').textContent = 'Snapshot as of ' + R.as_of + ' · model ' + R.model_version + ' · every watchlist protocol covered, plus early protocols the same rule admits beyond it.';
  $('formula').textContent = 'implied = TVL x peerMultiple(category) x momentum x maturity x chainReach · global fallback multiple x' + R.global_multiple.toFixed(3);
  $('stats').innerHTML = '';
  const stats = [[R.board_size, 'ranked pre-token'], [R.watchlist_size, 'watchlist covered'], [R.early_size, 'early beyond watchlist'], [R.live_size, 'traded set aside']];
  for (const [v, label] of stats) {
    const div = document.createElement('div'); div.className = 'stat';
    div.innerHTML = '<b>' + v + '</b><span>' + label + '</span>';
    $('stats').appendChild(div);
  }
  fillFilters();
  for (const id of ['q', 'cat', 'chain', 'minTvl', 'watchOnly']) $(id).addEventListener('input', renderBoard);
  document.querySelectorAll('#board th').forEach((th) => th.addEventListener('click', () => {
    const k = th.dataset.k;
    if (state.sortKey === k) state.sortDir *= -1; else { state.sortKey = k; state.sortDir = k === 'name' || k === 'category' ? 1 : -1; }
    if (k === 'rank') state.sortDir = 1;
    renderBoard();
  }));
  renderBoard();
  renderLive();
}
init();
