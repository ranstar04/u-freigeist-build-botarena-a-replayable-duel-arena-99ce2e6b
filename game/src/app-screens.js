// BotArena screens: live arena, seed replay, round-robin leaderboard,
// version comparison, and the developer page (bot interface + JSON duel-log
// export / import). Every screen is driven by the real duel engine in
// duel-engine-replay-log.js — there is no canned result anywhere.

import {
  BOT_INTERFACE_EXAMPLE,
  BOT_VERSIONS,
  REFERENCE_BOTS,
  referenceBotById,
} from './bot-interface-and-reference-bots.js';
import {
  DUEL_RULES,
  compareBotVersions,
  exportDuelLogJson,
  flattenDuelEvents,
  importDuelLogJson,
  runDuel,
  runRoundRobinLeaderboard,
} from './duel-engine-replay-log.js';

const params = new URLSearchParams(location.search);
const clampCursor = (value) => Math.max(0, Math.min(60, Number(value) || 0));

function botOptions(selectedId) {
  return REFERENCE_BOTS.map((bot) => (
    `<option value="${bot.id}"${bot.id === selectedId ? ' selected' : ''}>${bot.name} — ${bot.tagline}</option>`
  )).join('');
}

function makeDuel(botAId, botBId, seed) {
  return runDuel({ seed, botA: referenceBotById(botAId), botB: referenceBotById(botBId) });
}

const state = {
  screen: ['arena', 'replay', 'leaderboard', 'compare', 'developer'].includes(params.get('screen'))
    ? params.get('screen')
    : 'arena',
  arena: {
    botAId: params.get('a') || 'marge',
    botBId: params.get('b') || 'taktik',
    seed: params.get('seed') || 'arena-42',
    cursor: clampCursor(params.get('step') ?? 0),
    playing: false,
    speed: 650,
    log: null,
  },
  replay: {
    botAId: params.get('a') || 'marge',
    botBId: params.get('b') || 'taktik',
    seed: params.get('seed') || 'arena-42',
    cursor: clampCursor(params.get('step') ?? 40),
    log: null,
    imported: false,
  },
  leaderboard: {
    seed: params.get('leagueSeed') || 'league-7',
    result: null,
  },
  compare: {
    baseBotId: params.get('base') || 'sprint',
    seed: params.get('compareSeed') || 'compare-9',
    result: null,
  },
  developer: {
    message: '',
    importText: '',
  },
};

state.arena.log = makeDuel(state.arena.botAId, state.arena.botBId, state.arena.seed);
state.replay.log = makeDuel(state.replay.botAId, state.replay.botBId, state.replay.seed);
state.leaderboard.result = runRoundRobinLeaderboard(state.leaderboard.seed);
state.compare.result = compareBotVersions({ baseBotId: state.compare.baseBotId, seed: state.compare.seed });

let playTimer = null;

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function botMeta(log, botId) {
  const reference = REFERENCE_BOTS.find((bot) => bot.id === botId);
  if (reference) return reference;
  for (const versions of Object.values(BOT_VERSIONS)) {
    const version = versions.find((bot) => bot.id === botId);
    if (version) return { ...version, color: '#e2e8f0', tagline: version.note };
  }
  const named = [log?.botA, log?.botB].find((bot) => bot && bot.id === botId);
  return { id: botId, name: named?.name || botId, tagline: 'Imported log', color: '#e2e8f0' };
}

function snapshotAt(log, cursor) {
  const events = flattenDuelEvents(log);
  const revealed = events.slice(0, cursor);
  const currentLeg = cursor >= 30 ? 1 : 0;
  const legEvents = revealed.filter((event) => event.leg === currentLeg);
  const last = legEvents[legEvents.length - 1] || null;
  const totals = { [log.botA.id]: 0, [log.botB.id]: 0 };
  for (const event of revealed) {
    if (event.winnerBotId) totals[event.winnerBotId] += event.profit;
  }
  const seats = log.legs[currentLeg].seats;
  const capacityByBot = {
    [seats.A]: last ? last.capacityAfter.A : DUEL_RULES.startCapacity,
    [seats.B]: last ? last.capacityAfter.B : DUEL_RULES.startCapacity,
  };
  return {
    events,
    currentLeg,
    seats,
    lastEvent: revealed[revealed.length - 1] || null,
    nextEvent: events[cursor] || null,
    totals,
    capacityByBot,
    finished: cursor >= 60,
  };
}

function seedHashStrip(log, big = false) {
  return `
    <div class="seed-hash ${big ? 'seed-hash-big' : ''}">
      <div><span>SEED</span><strong>${esc(log.seed)}</strong></div>
      <div><span>LOG HASH</span><strong>${esc(log.hash)}</strong></div>
      <div class="seed-note">same seed + same bots = same log</div>
    </div>`;
}

function rulesStrip() {
  return `
    <div class="rules-strip" aria-label="Duel rules">
      <span><b>30</b> orders × <b>2</b> legs, seats swapped</span>
      <span><b>24</b> capacity each leg</span>
      <span>cost <b>3</b>/unit</span>
      <span>valid bid: <b>cost &lt; bid ≤ ceiling</b></span>
      <span>lowest valid bid wins</span>
      <span>tie → <b>Seat A</b> priority</span>
      <span>no valid bid → nobody</span>
    </div>`;
}

function timeline(log, cursor) {
  const events = flattenDuelEvents(log);
  const cells = events.map((event, i) => {
    const winner = event.winnerBotId ? botMeta(log, event.winnerBotId) : null;
    const classes = [
      'tick',
      i < cursor ? 'revealed' : 'sealed',
      i === cursor - 1 ? 'current' : '',
      i === 30 ? 'leg-break' : '',
    ].join(' ');
    const style = winner && i < cursor ? ` style="--tick:${winner.color}"` : '';
    const label = `Leg ${event.leg + 1} order ${event.orderIndex + 1}`;
    return `<button type="button" class="${classes}"${style} data-jump="${i + 1}" title="${label}" aria-label="Jump to ${label}"></button>`;
  }).join('');
  return `<div class="timeline" aria-label="Duel timeline, 60 orders">${cells}</div>`;
}

function bidText(event, seat) {
  if (!event) return 'sealed';
  if (event.bids[seat] == null) return 'PASS';
  return event.valid[seat] ? String(event.bids[seat]) : `${event.bids[seat]} ✕`;
}

function botCard(log, botId, seat, snap, event) {
  const bot = botMeta(log, botId);
  const isWinner = event && event.winnerBotId === botId;
  const bid = event ? bidText(event, seat) : 'sealed';
  return `
    <section class="bot-card ${isWinner ? 'winner' : ''}" style="--bot:${bot.color}">
      <div class="seat-label">SEAT ${seat}${seat === DUEL_RULES.tiePrioritySeat ? ' · TIE PRIORITY' : ''}</div>
      <h2>${esc(bot.name)}</h2>
      <p>${esc(bot.tagline || '')}</p>
      <div class="bid-box"><span>${event ? 'BID' : 'NEXT BID'}</span><strong>${esc(bid)}</strong></div>
      <div class="bot-numbers">
        <div><span>SCORE</span><strong>${snap.totals[botId]}</strong></div>
        <div><span>CAPACITY</span><strong>${snap.capacityByBot[botId]}<small>/24</small></strong></div>
      </div>
      <div class="capacity-bar"><i style="width:${(snap.capacityByBot[botId] / 24) * 100}%"></i></div>
      ${isWinner ? `<div class="win-badge">WINS ORDER · +${event.profit} PTS</div>` : '<div class="win-badge ghost">—</div>'}
    </section>`;
}

function orderCard(log, snap, cursor) {
  const event = snap.lastEvent;
  const shown = event || snap.nextEvent;
  if (!shown) return '';
  const order = shown.order;
  const heading = event
    ? `LEG ${event.leg + 1} · ORDER ${event.orderIndex + 1}/30`
    : 'LEG 1 · ORDER 1/30 · SEALED';
  const verdict = snap.finished
    ? `${esc(log.result)} · ${log.totals[log.botA.id]}–${log.totals[log.botB.id]}`
    : event
      ? esc(event.reason)
      : 'Both bids are hidden until you step or press play.';
  return `
    <section class="order-card">
      <div class="order-kicker">${heading}</div>
      <div class="order-size">${order.size}<small>capacity</small></div>
      <div class="order-facts">
        <div><span>CEILING</span><strong>${order.ceiling}</strong></div>
        <div><span>COST</span><strong>${order.cost}</strong></div>
        <div><span>MAX PROFIT</span><strong>${Math.max(0, order.ceiling - order.cost)}</strong></div>
      </div>
      <p class="verdict">${verdict}</p>
      <div class="progress-label">${cursor}/60 orders revealed</div>
    </section>`;
}

function recentLog(log, cursor, count = 6) {
  const events = flattenDuelEvents(log).slice(0, cursor).slice(-count).reverse();
  if (!events.length) return '<div class="log-empty">No orders revealed yet. Step forward or press play.</div>';
  return events.map((event) => {
    const winner = event.winnerBotId ? botMeta(log, event.winnerBotId).name : 'Nobody';
    return `
      <div class="log-row">
        <b>L${event.leg + 1} #${event.orderIndex + 1}</b>
        <span>${event.order.size} cap · ceil ${event.order.ceiling}</span>
        <span>A ${bidText(event, 'A')} · B ${bidText(event, 'B')}</span>
        <strong>${esc(winner)}${event.winnerBotId ? ` +${event.profit}` : ''}</strong>
      </div>`;
  }).join('');
}

function arenaScreen() {
  const arena = state.arena;
  const log = arena.log;
  const snap = snapshotAt(log, arena.cursor);
  const event = snap.lastEvent;
  return `
    <main class="screen arena-screen">
      ${seedHashStrip(log)}
      <div class="control-bar">
        <label>Bot A <select id="arena-a">${botOptions(arena.botAId)}</select></label>
        <label>Bot B <select id="arena-b">${botOptions(arena.botBId)}</select></label>
        <label>Seed <input id="arena-seed" value="${esc(arena.seed)}" autocomplete="off"></label>
        <button type="button" class="primary" data-action="arena-new">New duel</button>
        <div class="transport">
          <button type="button" data-action="arena-restart" aria-label="Restart">↺</button>
          <button type="button" data-action="arena-back" aria-label="Step back">◀</button>
          <button type="button" class="play" data-action="arena-play">${arena.playing ? '❚❚ Pause' : '▶ Play'}</button>
          <button type="button" data-action="arena-forward" aria-label="Step forward">▶</button>
          <label class="speed">Speed
            <select id="arena-speed">
              <option value="1100"${arena.speed === 1100 ? ' selected' : ''}>Slow</option>
              <option value="650"${arena.speed === 650 ? ' selected' : ''}>Normal</option>
              <option value="260"${arena.speed === 260 ? ' selected' : ''}>Fast</option>
            </select>
          </label>
        </div>
      </div>
      ${rulesStrip()}
      <div class="duel-grid">
        ${botCard(log, snap.seats.A, 'A', snap, event)}
        ${orderCard(log, snap, arena.cursor)}
        ${botCard(log, snap.seats.B, 'B', snap, event)}
      </div>
      ${timeline(log, arena.cursor)}
      <div class="arena-bottom">
        <div class="leg-note">Leg ${snap.currentLeg + 1} of 2 — ${snap.currentLeg === 0
          ? 'leg 2 replays the same 30 orders with seats swapped and capacity reset to 24.'
          : 'seats are swapped; capacity was reset to 24 at the start of this leg.'}</div>
        <div class="recent-log">${recentLog(log, arena.cursor, 4)}</div>
      </div>
    </main>`;
}

function replayScreen() {
  const replay = state.replay;
  const log = replay.log;
  const snap = snapshotAt(log, replay.cursor);
  const event = snap.lastEvent;
  const shown = event || snap.nextEvent;
  return `
    <main class="screen replay-screen">
      ${seedHashStrip(log, true)}
      <div class="control-bar">
        <label>Bot A <select id="replay-a">${botOptions(replay.botAId)}</select></label>
        <label>Bot B <select id="replay-b">${botOptions(replay.botBId)}</select></label>
        <label>Seed <input id="replay-seed" value="${esc(replay.seed)}" autocomplete="off"></label>
        <button type="button" class="primary" data-action="replay-open">Open replay</button>
        <span class="imported-note">${replay.imported ? 'Showing imported JSON log' : 'Rebuilt from seed — deterministic'}</span>
      </div>
      <div class="replay-grid">
        <section class="replay-focus">
          <div class="order-kicker">${shown ? `LEG ${shown.leg + 1} · ORDER ${shown.orderIndex + 1} OF 30` : 'DUEL COMPLETE'}</div>
          <h2>${event ? esc(event.reason) : 'Step forward to reveal the first order.'}</h2>
          ${shown ? `
            <div class="replay-facts">
              <div><span>ORDER</span><strong>${shown.order.size} capacity</strong></div>
              <div><span>CEILING</span><strong>${shown.order.ceiling}</strong></div>
              <div><span>COST</span><strong>${shown.order.cost}</strong></div>
              <div><span>SEAT A BID</span><strong>${event ? bidText(event, 'A') : 'sealed'}</strong></div>
              <div><span>SEAT B BID</span><strong>${event ? bidText(event, 'B') : 'sealed'}</strong></div>
              <div><span>PROFIT</span><strong>${event ? `+${event.profit}` : '—'}</strong></div>
            </div>` : ''}
          <div class="replay-score">
            <span>${esc(log.botA.name)} <b>${snap.totals[log.botA.id]}</b></span>
            <span>${esc(log.botB.name)} <b>${snap.totals[log.botB.id]}</b></span>
            <span>capacity ${snap.capacityByBot[log.botA.id]} · ${snap.capacityByBot[log.botB.id]}</span>
          </div>
          <div class="transport replay-transport">
            <button type="button" data-action="replay-start">⏮ Start</button>
            <button type="button" data-action="replay-back">◀ Prev order</button>
            <input id="replay-slider" type="range" min="0" max="60" value="${replay.cursor}" aria-label="Replay position">
            <button type="button" data-action="replay-forward">Next order ▶</button>
            <button type="button" data-action="replay-end">End ⏭</button>
          </div>
          <div class="progress-label">${replay.cursor}/60 orders · final: ${esc(log.result)} ${log.totals[log.botA.id]}–${log.totals[log.botB.id]}</div>
        </section>
        <aside class="replay-log">
          <h3>Revealed orders</h3>
          ${recentLog(log, replay.cursor, 9)}
        </aside>
      </div>
      ${timeline(log, replay.cursor)}
    </main>`;
}

function leaderboardScreen() {
  const { seed, result } = state.leaderboard;
  const rows = result.table.map((row, i) => `
    <tr class="${i === 0 ? 'champion' : ''}">
      <td class="rank">${i + 1}</td>
      <td><span class="dot" style="--bot:${row.bot.color}"></span><b>${esc(row.bot.name)}</b><small>${esc(row.bot.tagline)}</small></td>
      <td>${row.played}</td><td>${row.wins}</td><td>${row.draws}</td><td>${row.losses}</td>
      <td class="points">${row.leaguePoints}</td>
      <td>${row.averageScore.toFixed(1)}</td>
      <td>${row.scoreDiff > 0 ? '+' : ''}${row.scoreDiff}</td>
      <td>${row.ordersWon}</td>
    </tr>`).join('');
  const matchCards = result.matches.map((match) => `
    <div class="match-card">
      <span>${esc(referenceBotById(match.botAId).name)} vs ${esc(referenceBotById(match.botBId).name)}</span>
      <b>${match.scoreA}–${match.scoreB}</b>
      <small>${esc(match.seed)} · #${esc(match.hash)}</small>
    </div>`).join('');
  return `
    <main class="screen leaderboard-screen">
      <div class="screen-head">
        <div>
          <h2>Round-robin leaderboard</h2>
          <p>Every pair meets in both seat orders. Each duel is 30 orders × 2 legs. Win = 3 league points, draw = 1.</p>
        </div>
        <div class="control-bar compact">
          <label>League seed <input id="league-seed" value="${esc(seed)}" autocomplete="off"></label>
          <button type="button" class="primary" data-action="league-run">Run league</button>
        </div>
      </div>
      <table class="league-table">
        <thead><tr><th>#</th><th>Bot</th><th>P</th><th>W</th><th>D</th><th>L</th><th>League pts</th><th>Avg score</th><th>Diff</th><th>Orders won</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="match-grid">${matchCards}</div>
    </main>`;
}

function compareScreen() {
  const compare = state.compare;
  const result = compare.result;
  const baseOptions = Object.keys(BOT_VERSIONS).map((id) => (
    `<option value="${id}"${id === compare.baseBotId ? ' selected' : ''}>${referenceBotById(id).name}</option>`
  )).join('');
  const fixtures = result.fixtures.map((fixture) => `
    <tr>
      <td><b>${esc(fixture.opponent.name)}</b><small>${esc(fixture.seed)}</small></td>
      <td>${fixture.scoreX}–${fixture.opponentScoreX}</td>
      <td>${fixture.scoreY}–${fixture.opponentScoreY}</td>
      <td class="${fixture.diff >= 0 ? 'good' : 'bad'}">${fixture.diff > 0 ? '+' : ''}${fixture.diff}</td>
      <td>${fixture.changedOrders}</td>
    </tr>`).join('');
  const changed = result.changedOrders.slice(0, 36).map((change) => `
    <div class="change-row">
      <b>${esc(change.opponentName)} L${change.leg + 1} #${change.orderIndex + 1}</b>
      <span>${change.order.size} cap · ceil ${change.order.ceiling}</span>
      <span>X bid ${change.bidX ?? 'pass'} → ${change.winnerX}</span>
      <span>Y bid ${change.bidY ?? 'pass'} → ${change.winnerY}</span>
      <strong>${change.profitY - change.profitX > 0 ? '+' : ''}${change.profitY - change.profitX} pts</strong>
    </div>`).join('');
  return `
    <main class="screen compare-screen">
      <div class="screen-head">
        <div>
          <h2>Version comparison</h2>
          <p>X and Y face the same three opponents on the same seeds. Only the version changes.</p>
        </div>
        <div class="control-bar compact">
          <label>Strategy <select id="compare-base">${baseOptions}</select></label>
          <label>Seed <input id="compare-seed" value="${esc(compare.seed)}" autocomplete="off"></label>
          <button type="button" class="primary" data-action="compare-run">Compare</button>
        </div>
      </div>
      <div class="version-cards">
        <section class="version-card x">
          <span>VERSION X</span><h3>${esc(result.versionX.name)}</h3><p>${esc(result.versionX.note)}</p>
          <strong>${result.totalX}</strong><small>total pts · ${result.recordX.wins}W ${result.recordX.draws}D ${result.recordX.losses}L</small>
        </section>
        <div class="diff-badge">${result.totalDiff > 0 ? '+' : ''}${result.totalDiff}<small>Y − X total</small></div>
        <section class="version-card y">
          <span>VERSION Y</span><h3>${esc(result.versionY.name)}</h3><p>${esc(result.versionY.note)}</p>
          <strong>${result.totalY}</strong><small>total pts · ${result.recordY.wins}W ${result.recordY.draws}D ${result.recordY.losses}L</small>
        </section>
      </div>
      <div class="compare-grid">
        <table class="fixture-table">
          <thead><tr><th>Opponent (same seed)</th><th>X score</th><th>Y score</th><th>Diff</th><th>Changed orders</th></tr></thead>
          <tbody>${fixtures}</tbody>
        </table>
        <section class="changed-list">
          <h3>Orders where the result changed (${result.changedOrders.length})</h3>
          <div class="changed-scroll">${changed || '<p>No changed orders.</p>'}</div>
        </section>
      </div>
      <section class="developer-strip">
        <div>
          <h3>Developer page</h3>
          <p>Bot interface: <code>bot(visibleState) → integer bid | null</code>. Full duel logs export and import as JSON.</p>
        </div>
        <pre>function myBot(state) {
  if (state.capacityLeft &lt; state.order.size) return null;
  return Math.min(state.order.ceiling, state.cost + 3);
}</pre>
        <div class="strip-actions">
          <button type="button" data-action="goto-developer">Open developer page</button>
          <button type="button" data-action="export-current">Export duel JSON</button>
          <button type="button" data-action="goto-developer">Import JSON</button>
        </div>
      </section>
    </main>`;
}

function developerScreen() {
  const log = state.arena.log;
  const exportText = exportDuelLogJson(log);
  return `
    <main class="screen developer-screen">
      <div class="screen-head">
        <div>
          <h2>Developer page</h2>
          <p>A bot is a JavaScript function that receives the visible state and returns an integer bid or <code>null</code> to pass.</p>
        </div>
        ${seedHashStrip(log)}
      </div>
      <div class="developer-grid">
        <section class="panel">
          <h3>Bot interface</h3>
          <pre class="code">${esc(BOT_INTERFACE_EXAMPLE)}</pre>
          <table class="state-table">
            <tbody>
              <tr><td><code>state.order</code></td><td>{ size: 1–5, ceiling: 8–28 }</td></tr>
              <tr><td><code>state.cost</code></td><td>3 × size; bid must be above this</td></tr>
              <tr><td><code>state.capacityLeft</code></td><td>your capacity this leg (starts 24)</td></tr>
              <tr><td><code>state.ordersLeft</code></td><td>orders remaining incl. this one</td></tr>
              <tr><td><code>state.seat</code></td><td>'A' or 'B'; Seat A wins equal bids</td></tr>
              <tr><td><code>state.leg</code> / <code>state.orderIndex</code></td><td>leg 0–1 (seats swap in leg 1), order 0–29</td></tr>
              <tr><td><code>state.score</code> / <code>state.opponentScore</code></td><td>running duel totals before this order</td></tr>
              <tr><td><code>state.costPerUnit</code> / <code>state.tiePrioritySeat</code></td><td>3 points per unit; tie seat is 'A'</td></tr>
              <tr><td><code>state.history</code></td><td>revealed orders this leg only</td></tr>
              <tr><td><code>state.seed</code></td><td>derive pseudo-randomness from this</td></tr>
            </tbody>
          </table>
          <h3>Add your bot</h3>
          <ol class="steps">
            <li>Write <code>function myBot(state) { … }</code> in <code>game/src/bot-interface-and-reference-bots.js</code>.</li>
            <li>Add <code>{ id, name, tagline, color, bid: myBot }</code> to <code>REFERENCE_BOTS</code>.</li>
            <li>Reload: it appears in Arena, Replay and the Leaderboard automatically.</li>
          </ol>
        </section>
        <section class="panel">
          <h3>Export duel log JSON</h3>
          <p>Full log for ${esc(log.botA.name)} vs ${esc(log.botB.name)} · seed ${esc(log.seed)} · hash ${esc(log.hash)}.</p>
          <textarea id="export-text" readonly rows="10">${esc(exportText)}</textarea>
          <div class="button-row">
            <button type="button" class="primary" data-action="download-export">Download JSON</button>
            <button type="button" data-action="copy-export">Copy JSON</button>
          </div>
          <h3>Import duel log JSON</h3>
          <p>Paste an exported log or choose the file. Structure, event fields, totals and hash are verified before the replay opens; a damaged or hand-edited log is refused with the reason.</p>
          <textarea id="import-text" rows="7" placeholder='{"format":"botarena-duel-log", …}'>${esc(state.developer.importText)}</textarea>
          <div class="button-row">
            <button type="button" class="primary" data-action="import-log">Import &amp; open replay</button>
            <label class="file-button">Choose file <input id="import-file" type="file" accept="application/json,.json"></label>
          </div>
          ${state.developer.message ? `<p class="dev-message">${esc(state.developer.message)}</p>` : ''}
        </section>
      </div>
    </main>`;
}

function header() {
  const tabs = [
    ['arena', 'Arena'],
    ['replay', 'Replay'],
    ['leaderboard', 'Leaderboard'],
    ['compare', 'Version compare'],
    ['developer', 'Developer'],
  ];
  return `
    <header class="app-header">
      <div class="brand">
        <div class="brand-mark" aria-hidden="true">⚔</div>
        <div>
          <h1>BotArena</h1>
          <p>Sealed-bid delivery duels · deterministic replay</p>
        </div>
      </div>
      <nav class="tabs" aria-label="BotArena screens">
        ${tabs.map(([id, label]) => `<button type="button" class="${state.screen === id ? 'active' : ''}" data-screen="${id}">${label}</button>`).join('')}
      </nav>
    </header>`;
}

function render() {
  const screens = {
    arena: arenaScreen,
    replay: replayScreen,
    leaderboard: leaderboardScreen,
    compare: compareScreen,
    developer: developerScreen,
  };
  document.querySelector('#app').innerHTML = `${header()}${screens[state.screen]()}`;
  bindEvents();
}

function stopPlaying() {
  state.arena.playing = false;
  if (playTimer) window.clearInterval(playTimer);
  playTimer = null;
}

function startPlaying() {
  stopPlaying();
  if (state.arena.cursor >= 60) state.arena.cursor = 0;
  state.arena.playing = true;
  playTimer = window.setInterval(() => {
    state.arena.cursor = clampCursor(state.arena.cursor + 1);
    if (state.arena.cursor >= 60) stopPlaying();
    render();
  }, state.arena.speed);
  render();
}

function downloadExport() {
  const log = state.arena.log;
  const blob = new Blob([exportDuelLogJson(log)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `botarena-${log.seed}-${log.hash}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function importFromText(text) {
  try {
    const log = importDuelLogJson(text);
    state.replay.log = log;
    state.replay.seed = log.seed;
    state.replay.cursor = 60;
    state.replay.imported = true;
    state.developer.message = `Imported ${log.botA.name} vs ${log.botB.name}; hash ${log.hash} verified.`;
    state.screen = 'replay';
  } catch (error) {
    state.developer.message = error.message;
    state.screen = 'developer';
  }
  render();
}

function bindEvents() {
  document.querySelectorAll('[data-screen]').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.screen !== 'arena') stopPlaying();
      state.screen = button.dataset.screen;
      render();
    });
  });

  document.querySelectorAll('[data-jump]').forEach((button) => {
    button.addEventListener('click', () => {
      const target = clampCursor(button.dataset.jump);
      if (state.screen === 'arena') state.arena.cursor = target;
      if (state.screen === 'replay') state.replay.cursor = target;
      render();
    });
  });

  const slider = document.querySelector('#replay-slider');
  if (slider) {
    slider.addEventListener('input', () => {
      state.replay.cursor = clampCursor(slider.value);
      render();
      document.querySelector('#replay-slider')?.focus();
    });
  }

  const importFile = document.querySelector('#import-file');
  if (importFile) {
    importFile.addEventListener('change', async () => {
      const file = importFile.files?.[0];
      if (file) importFromText(await file.text());
    });
  }

  document.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', async () => {
      const action = button.dataset.action;
      if (action === 'arena-new') {
        stopPlaying();
        state.arena.botAId = document.querySelector('#arena-a').value;
        state.arena.botBId = document.querySelector('#arena-b').value;
        state.arena.seed = document.querySelector('#arena-seed').value.trim() || 'arena-42';
        state.arena.log = makeDuel(state.arena.botAId, state.arena.botBId, state.arena.seed);
        state.arena.cursor = 0;
      } else if (action === 'arena-restart') {
        stopPlaying();
        state.arena.cursor = 0;
      } else if (action === 'arena-back') {
        stopPlaying();
        state.arena.cursor = clampCursor(state.arena.cursor - 1);
      } else if (action === 'arena-forward') {
        stopPlaying();
        state.arena.cursor = clampCursor(state.arena.cursor + 1);
      } else if (action === 'arena-play') {
        state.arena.speed = Number(document.querySelector('#arena-speed').value) || 650;
        if (state.arena.playing) {
          stopPlaying();
          render();
        } else {
          startPlaying();
        }
        return;
      } else if (action === 'replay-open') {
        state.replay.botAId = document.querySelector('#replay-a').value;
        state.replay.botBId = document.querySelector('#replay-b').value;
        state.replay.seed = document.querySelector('#replay-seed').value.trim() || 'arena-42';
        state.replay.log = makeDuel(state.replay.botAId, state.replay.botBId, state.replay.seed);
        state.replay.cursor = 0;
        state.replay.imported = false;
      } else if (action === 'replay-start') state.replay.cursor = 0;
      else if (action === 'replay-back') state.replay.cursor = clampCursor(state.replay.cursor - 1);
      else if (action === 'replay-forward') state.replay.cursor = clampCursor(state.replay.cursor + 1);
      else if (action === 'replay-end') state.replay.cursor = 60;
      else if (action === 'league-run') {
        state.leaderboard.seed = document.querySelector('#league-seed').value.trim() || 'league-7';
        state.leaderboard.result = runRoundRobinLeaderboard(state.leaderboard.seed);
      } else if (action === 'compare-run') {
        state.compare.baseBotId = document.querySelector('#compare-base').value;
        state.compare.seed = document.querySelector('#compare-seed').value.trim() || 'compare-9';
        state.compare.result = compareBotVersions({
          baseBotId: state.compare.baseBotId,
          seed: state.compare.seed,
        });
      } else if (action === 'goto-developer') {
        state.screen = 'developer';
      } else if (action === 'export-current' || action === 'download-export') {
        downloadExport();
        return;
      } else if (action === 'copy-export') {
        const text = document.querySelector('#export-text').value;
        try {
          await navigator.clipboard.writeText(text);
          state.developer.message = 'Duel log JSON copied.';
        } catch {
          state.developer.message = 'Copy was blocked by the browser; select the JSON and copy it manually.';
        }
      } else if (action === 'import-log') {
        state.developer.importText = document.querySelector('#import-text').value;
        importFromText(state.developer.importText);
        return;
      }
      render();
    });
  });
}

render();
