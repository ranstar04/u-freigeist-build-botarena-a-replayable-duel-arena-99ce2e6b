// BotArena bot interface and deterministic reference bots.
//
// A bot is a plain JavaScript function. On every delivery order the engine
// calls it once with the state that bot is allowed to see:
//
//   bot(visibleState) -> integer bid | null (pass)
//
// visibleState = {
//   seed, leg, orderIndex, ordersLeft, seat, tiePrioritySeat,
//   order: { size, ceiling }, cost, costPerUnit,
//   capacityLeft, score, opponentScore, history
// }
//
// `history` contains only orders that have already been revealed in this
// leg. A bid is valid only when it is an integer, strictly above `cost`,
// not above `order.ceiling`, and the bot still has `order.size` capacity.
// Returning null, "pass", or an invalid value means the bot does not win
// that order. Bots must be deterministic: derive any pseudo-random choice
// from visibleState.seed instead of Math.random() or the clock.

export const BOT_INTERFACE_EXAMPLE = `function myBot(state) {
  const { order, cost, capacityLeft, ordersLeft } = state;
  if (capacityLeft < order.size) return null;      // pass
  if (order.ceiling <= cost) return null;          // no profitable bid
  const margin = ordersLeft <= 5 ? 1 : 3;
  return Math.min(order.ceiling, cost + margin);   // integer bid
}`;

function clampBid(state, bid) {
  const { order, cost, capacityLeft } = state;
  if (capacityLeft < order.size) return null;
  if (!Number.isFinite(bid)) return null;
  const rounded = Math.round(bid);
  if (rounded <= cost || rounded > order.ceiling) return null;
  return rounded;
}

function seededUnit(seedText) {
  // Small deterministic string hash -> [0, 1). The same seed, leg, order,
  // seat and bot always produce the same value, in every browser.
  let h = 2166136261 >>> 0;
  const text = String(seedText);
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
    h ^= h >>> 13;
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

function sprintV1(state) {
  // Volume first: always the cheapest profitable bid.
  return clampBid(state, state.cost + 1);
}

function sprintV2(state) {
  // Still fast, but refuses to burn a big block of capacity for 1 point
  // while plenty of orders remain.
  const { order, cost, ordersLeft } = state;
  if (order.size >= 4 && order.ceiling - cost < 3 && ordersLeft > 8) return null;
  return clampBid(state, cost + (order.size >= 4 ? 2 : 1));
}

function margeV1(state) {
  // Margin first: only plays when at least 4 points of profit are possible,
  // and asks for most of the ceiling.
  const { order, cost } = state;
  if (order.ceiling - cost < 4) return null;
  return clampBid(state, Math.max(cost + 4, Math.ceil(order.ceiling * 0.82)));
}

function margeV2(state) {
  // A softer Marge: accepts 3 points, shades the ask down late in a leg so
  // unused capacity is not wasted.
  const { order, cost, ordersLeft, capacityLeft } = state;
  if (order.ceiling - cost < 3) return null;
  const late = ordersLeft <= 6 || capacityLeft >= ordersLeft * 2;
  const ask = late
    ? Math.max(cost + 2, Math.ceil(order.ceiling * 0.68))
    : Math.max(cost + 3, Math.ceil(order.ceiling * 0.76));
  return clampBid(state, ask);
}

function taktikV1(state) {
  // Adaptive: prices capacity by scarcity. When capacity is plentiful
  // relative to the orders left it bids low; when capacity is the bottleneck
  // it demands more margin and skips bulky low-ceiling orders.
  const { order, cost, capacityLeft, ordersLeft } = state;
  const headroom = order.ceiling - cost;
  if (headroom < 1) return null;
  const capacityPerOrder = capacityLeft / Math.max(1, ordersLeft);
  if (capacityPerOrder < 0.9 && order.size >= 4 && headroom < 5 && ordersLeft > 5) return null;
  let margin = 2;
  if (capacityPerOrder < 0.8) margin = 5;
  else if (capacityPerOrder < 1.2) margin = 3;
  if (ordersLeft <= 4) margin = 1;
  return clampBid(state, Math.min(order.ceiling, cost + margin));
}

function taktikV2(state) {
  // Taktik v2 adds two ideas: it values points per capacity unit (a small
  // order with a high ceiling is worth fighting for), and it reacts to the
  // revealed history — if the opponent keeps winning cheaply, it undercuts
  // harder; if the opponent passes often, it raises its ask.
  const { order, cost, capacityLeft, ordersLeft, history, seat } = state;
  const headroom = order.ceiling - cost;
  if (headroom < 1) return null;
  const density = headroom / order.size;
  const capacityPerOrder = capacityLeft / Math.max(1, ordersLeft);
  if (density < 0.7 && ordersLeft > 6 && capacityPerOrder < 1.4) return null;

  const recent = history.slice(-8);
  const opponentSeat = seat === 'A' ? 'B' : 'A';
  const opponentWins = recent.filter((e) => e.winnerSeat === opponentSeat).length;
  const opponentPasses = recent.filter((e) => e.bids[opponentSeat] == null).length;

  let margin = 3;
  if (density >= 2.4) margin = 1;                    // rich order: win it
  else if (density >= 1.5) margin = 2;
  if (capacityPerOrder < 0.75 && density < 1.5) margin += 2;
  if (opponentWins >= 5) margin -= 1;                // being outbid: sharpen
  if (opponentPasses >= 4) margin += 2;              // opponent asleep: charge
  if (ordersLeft <= 3) margin = 1;                   // spend it or lose it
  return clampBid(state, Math.min(order.ceiling, cost + Math.max(1, margin)));
}

function zufallV1(state) {
  // Seeded pseudo-random: same seed -> same bids, forever.
  const { order, cost, seed, leg, orderIndex, seat } = state;
  const roll = seededUnit(`${seed}|zufall-v1|${leg}|${orderIndex}|${seat}`);
  if (roll < 0.18) return null;
  const span = order.ceiling - cost;
  if (span < 1) return null;
  const pick = seededUnit(`${seed}|zufall-v1-bid|${leg}|${orderIndex}|${seat}`);
  return clampBid(state, cost + 1 + Math.floor(pick * span));
}

function zufallV2(state) {
  // Zufall-fix v2: passes less and concentrates bids in the lower half of
  // the profitable range, so it wins more often at a thinner margin.
  const { order, cost, seed, leg, orderIndex, seat } = state;
  const roll = seededUnit(`${seed}|zufall-v2|${leg}|${orderIndex}|${seat}`);
  if (roll < 0.08) return null;
  const span = order.ceiling - cost;
  if (span < 1) return null;
  const pick = seededUnit(`${seed}|zufall-v2-bid|${leg}|${orderIndex}|${seat}`);
  const lowSpan = Math.max(1, Math.ceil(span * 0.55));
  return clampBid(state, cost + 1 + Math.floor(pick * lowSpan));
}

function reserveBot(state) {
  // Hoards capacity for rich orders; only opens the vault late.
  const { order, cost, ordersLeft, capacityLeft } = state;
  const headroom = order.ceiling - cost;
  if (headroom < 2) return null;
  const rich = headroom / order.size >= 1.8;
  if (!rich && ordersLeft > 7) return null;
  if (capacityLeft <= order.size && ordersLeft > 3 && !rich) return null;
  return clampBid(state, Math.min(order.ceiling, cost + (rich ? 2 : 1)));
}

function kontraBot(state) {
  // Reads the revealed history and bids just under the opponent's recent
  // winning level, with a floor of cost + 1.
  const { order, cost, history, seat } = state;
  const opponentSeat = seat === 'A' ? 'B' : 'A';
  const opponentBids = history
    .map((e) => e.bids[opponentSeat])
    .filter((b) => Number.isInteger(b));
  if (order.ceiling - cost < 1) return null;
  if (opponentBids.length === 0) return clampBid(state, cost + 2);
  const recent = opponentBids.slice(-6).sort((a, b) => a - b);
  const typical = recent[Math.floor(recent.length / 2)];
  const target = Math.max(cost + 1, Math.min(order.ceiling, typical - 1));
  return clampBid(state, target);
}

export const REFERENCE_BOTS = [
  {
    id: 'sprint',
    name: 'Sprint',
    tagline: 'Bids low, wins volume',
    color: '#22d3ee',
    bid: sprintV1,
  },
  {
    id: 'marge',
    name: 'Marge',
    tagline: 'Margin over volume',
    color: '#f59e0b',
    bid: margeV1,
  },
  {
    id: 'taktik',
    name: 'Taktik',
    tagline: 'Adapts to capacity & time',
    color: '#a78bfa',
    bid: taktikV1,
  },
  {
    id: 'zufall-fix',
    name: 'Zufall-fix',
    tagline: 'Seeded pseudo-random',
    color: '#34d399',
    bid: zufallV1,
  },
  {
    id: 'reserve',
    name: 'Reserve',
    tagline: 'Hoards capacity for rich orders',
    color: '#f472b6',
    bid: reserveBot,
  },
  {
    id: 'kontra',
    name: 'Kontra',
    tagline: 'Undercuts your recent bids',
    color: '#facc15',
    bid: kontraBot,
  },
];

// Two shipped versions of four strategies, for the version comparison screen.
// Version X and version Y face the same opponents on the same seeds, so any
// difference in the result is the version change, not luck.
export const BOT_VERSIONS = {
  sprint: [
    { id: 'sprint-v1', name: 'Sprint v1', note: 'Always cost + 1', bid: sprintV1 },
    { id: 'sprint-v2', name: 'Sprint v2', note: 'Protects big capacity blocks', bid: sprintV2 },
  ],
  marge: [
    { id: 'marge-v1', name: 'Marge v1', note: 'Needs 4+ profit, asks 82%', bid: margeV1 },
    { id: 'marge-v2', name: 'Marge v2', note: 'Needs 3+, shades late', bid: margeV2 },
  ],
  taktik: [
    { id: 'taktik-v1', name: 'Taktik v1', note: 'Scarcity pricing only', bid: taktikV1 },
    { id: 'taktik-v2', name: 'Taktik v2', note: 'Density + opponent history', bid: taktikV2 },
  ],
  'zufall-fix': [
    { id: 'zufall-v1', name: 'Zufall-fix v1', note: 'Passes 18%, full range', bid: zufallV1 },
    { id: 'zufall-v2', name: 'Zufall-fix v2', note: 'Passes 8%, low range', bid: zufallV2 },
  ],
};

export function referenceBotById(id) {
  return REFERENCE_BOTS.find((bot) => bot.id === id) || REFERENCE_BOTS[0];
}
