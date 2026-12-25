// BotArena duel engine: sealed-bid delivery orders, replay log, hashing,
// round-robin leaderboard, version comparison, JSON export / import.
//
// Rules implemented here, exactly as briefed:
//   - A duel is one sequence of exactly 30 delivery orders, played twice
//     with the seats swapped. Each order needs 1-5 capacity and pays at
//     most 8-28 points (its price ceiling).
//   - Each bot starts each leg with 24 capacity. Cost is 3 points per
//     capacity unit.
//   - Both bots bid hidden integers (or pass). A bid is valid only if it is
//     above cost, not above the ceiling, and capacity suffices.
//   - The lowest valid bid wins; equal bids go to the fixed seat priority
//     (Seat A). No valid bid -> the order goes to nobody.
//   - The winner spends the capacity and earns bid - cost.
//   - The higher total over both legs wins the duel; equal totals draw.

import { BOT_VERSIONS, REFERENCE_BOTS, referenceBotById } from './bot-interface-and-reference-bots.js';

export const DUEL_RULES = Object.freeze({
  ordersPerLeg: 30,
  legs: 2,
  startCapacity: 24,
  costPerUnit: 3,
  minOrderSize: 1,
  maxOrderSize: 5,
  minCeiling: 8,
  maxCeiling: 28,
  tiePrioritySeat: 'A',
});

export function hashSeedToUint32(seed) {
  const text = String(seed ?? '');
  let h = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i += 1) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

export function seededRandom(seed) {
  // mulberry32: tiny, fast, and identical in every JS engine.
  let state = hashSeedToUint32(seed) || 1;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createOrderSequence(seed) {
  const random = seededRandom(`botarena-orders|${seed}`);
  const orders = [];
  for (let i = 0; i < DUEL_RULES.ordersPerLeg; i += 1) {
    const size = DUEL_RULES.minOrderSize
      + Math.floor(random() * (DUEL_RULES.maxOrderSize - DUEL_RULES.minOrderSize + 1));
    const ceiling = DUEL_RULES.minCeiling
      + Math.floor(random() * (DUEL_RULES.maxCeiling - DUEL_RULES.minCeiling + 1));
    orders.push({ index: i, size, ceiling, cost: size * DUEL_RULES.costPerUnit });
  }
  return orders;
}

export function validateBid(rawBid, order, capacityLeft) {
  if (rawBid === null || rawBid === undefined || rawBid === 'pass') {
    return { bid: null, valid: false, reason: 'pass' };
  }
  if (!Number.isInteger(rawBid)) {
    return { bid: null, valid: false, reason: 'not an integer bid' };
  }
  if (capacityLeft < order.size) {
    return { bid: rawBid, valid: false, reason: `only ${capacityLeft} capacity left` };
  }
  if (rawBid <= order.cost) {
    return { bid: rawBid, valid: false, reason: `bid ${rawBid} is not above cost ${order.cost}` };
  }
  if (rawBid > order.ceiling) {
    return { bid: rawBid, valid: false, reason: `bid ${rawBid} exceeds ceiling ${order.ceiling}` };
  }
  return { bid: rawBid, valid: true, reason: 'valid' };
}

function visibleStateFor({ seed, leg, order, seat, capacityLeft, score, opponentScore, history }) {
  return Object.freeze({
    seed: String(seed),
    leg,
    orderIndex: order.index,
    ordersLeft: DUEL_RULES.ordersPerLeg - order.index,
    seat,
    tiePrioritySeat: DUEL_RULES.tiePrioritySeat,
    order: Object.freeze({ size: order.size, ceiling: order.ceiling }),
    cost: order.cost,
    costPerUnit: DUEL_RULES.costPerUnit,
    capacityLeft,
    score,
    opponentScore,
    history: history.slice(),
  });
}

function explainEvent(event, nameOfSeat) {
  const a = event.bids.A;
  const b = event.bids.B;
  if (!event.winnerSeat) {
    if (a == null && b == null) return 'Both bots passed or bid invalidly — nobody wins this order.';
    return 'No valid bid — the order goes to nobody.';
  }
  const winnerName = nameOfSeat(event.winnerSeat);
  const loserSeat = event.winnerSeat === 'A' ? 'B' : 'A';
  const loserName = nameOfSeat(loserSeat);
  if (event.bids[loserSeat] == null || !event.valid[loserSeat]) {
    return `${winnerName} wins unopposed: ${loserName} ${event.valid[loserSeat] ? 'passed' : `had no valid bid (${event.invalidReasons[loserSeat]})`}.`;
  }
  if (a === b) {
    return `Equal bids at ${a} — fixed Seat ${DUEL_RULES.tiePrioritySeat} priority gives the order to ${winnerName}.`;
  }
  return `${winnerName} wins with the lower valid bid (${event.bids[event.winnerSeat]} vs ${event.bids[loserSeat]}).`;
}

export function runDuel({ seed, botA, botB }) {
  const cleanSeed = String(seed ?? 'botarena').trim() || 'botarena';
  const orders = createOrderSequence(cleanSeed);
  const legs = [];
  const totals = { [botA.id]: 0, [botB.id]: 0 };
  const capacitySpent = { [botA.id]: 0, [botB.id]: 0 };
  const ordersWon = { [botA.id]: 0, [botB.id]: 0 };

  for (let leg = 0; leg < DUEL_RULES.legs; leg += 1) {
    // Leg 1: botA sits in Seat A. Leg 2: seats swap, so botB holds the
    // fixed Seat A tie priority. Capacity resets to 24 for both bots.
    const seatBot = leg === 0 ? { A: botA, B: botB } : { A: botB, B: botA };
    const capacity = { A: DUEL_RULES.startCapacity, B: DUEL_RULES.startCapacity };
    const legScore = { A: 0, B: 0 };
    const events = [];

    for (const order of orders) {
      const raw = {};
      const checked = {};
      for (const seat of ['A', 'B']) {
        const other = seat === 'A' ? 'B' : 'A';
        const state = visibleStateFor({
          seed: cleanSeed,
          leg,
          order,
          seat,
          capacityLeft: capacity[seat],
          score: totals[seatBot[seat].id] + legScore[seat],
          opponentScore: totals[seatBot[other].id] + legScore[other],
          history: events,
        });
        let answer = null;
        try {
          answer = seatBot[seat].bid(state);
        } catch {
          answer = null;
        }
        raw[seat] = answer;
        checked[seat] = validateBid(answer, order, capacity[seat]);
      }

      let winnerSeat = null;
      if (checked.A.valid && checked.B.valid) {
        if (checked.A.bid < checked.B.bid) winnerSeat = 'A';
        else if (checked.B.bid < checked.A.bid) winnerSeat = 'B';
        else winnerSeat = DUEL_RULES.tiePrioritySeat;
      } else if (checked.A.valid) winnerSeat = 'A';
      else if (checked.B.valid) winnerSeat = 'B';

      let profit = 0;
      if (winnerSeat) {
        profit = checked[winnerSeat].bid - order.cost;
        capacity[winnerSeat] -= order.size;
        legScore[winnerSeat] += profit;
        totals[seatBot[winnerSeat].id] += profit;
        capacitySpent[seatBot[winnerSeat].id] += order.size;
        ordersWon[seatBot[winnerSeat].id] += 1;
      }

      const event = {
        leg,
        orderIndex: order.index,
        order: { size: order.size, ceiling: order.ceiling, cost: order.cost },
        seats: { A: seatBot.A.id, B: seatBot.B.id },
        bids: { A: checked.A.bid, B: checked.B.bid },
        valid: { A: checked.A.valid, B: checked.B.valid },
        invalidReasons: { A: checked.A.reason, B: checked.B.reason },
        winnerSeat,
        winnerBotId: winnerSeat ? seatBot[winnerSeat].id : null,
        profit,
        capacityAfter: { A: capacity.A, B: capacity.B },
        legScoreAfter: { A: legScore.A, B: legScore.B },
        totalAfter: { ...totals },
        reason: '',
      };
      event.reason = explainEvent(event, (seat) => seatBot[seat].name);
      events.push(event);
    }

    legs.push({
      leg,
      seats: { A: seatBot.A.id, B: seatBot.B.id },
      seatNames: { A: seatBot.A.name, B: seatBot.B.name },
      events,
      legScore: {
        [seatBot.A.id]: legScore.A,
        [seatBot.B.id]: legScore.B,
      },
      capacityLeft: {
        [seatBot.A.id]: capacity.A,
        [seatBot.B.id]: capacity.B,
      },
    });
  }

  const scoreA = totals[botA.id];
  const scoreB = totals[botB.id];
  const log = {
    format: 'botarena-duel-log',
    version: 1,
    seed: cleanSeed,
    tiePrioritySeat: DUEL_RULES.tiePrioritySeat,
    rules: { ...DUEL_RULES },
    botA: { id: botA.id, name: botA.name },
    botB: { id: botB.id, name: botB.name },
    orders,
    legs,
    totals,
    capacitySpent,
    ordersWon,
    winnerBotId: scoreA === scoreB ? null : (scoreA > scoreB ? botA.id : botB.id),
    result: scoreA === scoreB ? 'draw' : (scoreA > scoreB ? `${botA.name} wins` : `${botB.name} wins`),
    hash: '',
  };
  log.hash = hashDuelLog(log);
  return log;
}

export function canonicalLogText(log) {
  const { hash, ...rest } = log;
  return JSON.stringify(rest);
}

export function hashDuelLog(log) {
  // FNV-1a over the canonical log text, 64-bit via BigInt. Short enough to
  // read in a screenshot, stable across browsers and runs.
  const text = canonicalLogText(log);
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i += 1) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0').slice(0, 12);
}

export function flattenDuelEvents(log) {
  return log.legs.flatMap((leg) => leg.events);
}

export function exportDuelLogJson(log) {
  return JSON.stringify(log, null, 2);
}

export function importDuelLogJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('That is not valid JSON.');
  }
  if (!parsed || parsed.format !== 'botarena-duel-log') {
    throw new Error('JSON is not a BotArena duel log (missing format: "botarena-duel-log").');
  }
  if (!Array.isArray(parsed.legs) || parsed.legs.length !== DUEL_RULES.legs) {
    throw new Error('Duel log must contain exactly two legs.');
  }
  for (const leg of parsed.legs) {
    if (!leg || !Array.isArray(leg.events) || leg.events.length !== DUEL_RULES.ordersPerLeg) {
      throw new Error('Each leg must contain exactly 30 order events.');
    }
  }
  const botShape = (bot) => bot && typeof bot.id === 'string' && typeof bot.name === 'string';
  if (typeof parsed.seed !== 'string' || !botShape(parsed.botA) || !botShape(parsed.botB)
    || !parsed.totals || typeof parsed.totals !== 'object') {
    throw new Error('Duel log is missing seed, bots, or totals.');
  }
  // Every event must carry the fields the replay screen reads, and the
  // totals must be the sum of the event profits, so a hand-edited or
  // truncated log is refused here instead of crashing the replay.
  const profitByBot = { [parsed.botA.id]: 0, [parsed.botB.id]: 0 };
  for (const leg of parsed.legs) {
    for (const event of leg.events) {
      const order = event && event.order;
      const shapeOk = order
        && Number.isInteger(order.size) && order.size >= DUEL_RULES.minOrderSize
        && order.size <= DUEL_RULES.maxOrderSize
        && Number.isInteger(order.ceiling) && order.ceiling >= DUEL_RULES.minCeiling
        && order.ceiling <= DUEL_RULES.maxCeiling
        && order.cost === DUEL_RULES.costPerUnit * order.size
        && event.bids && event.valid && event.capacityAfter
        && (event.winnerSeat === null || event.winnerSeat === 'A' || event.winnerSeat === 'B')
        && Number.isInteger(event.profit) && event.profit >= 0
        && typeof event.reason === 'string';
      if (!shapeOk) {
        throw new Error('Duel log has an order event with missing or invalid fields.');
      }
      if (event.winnerBotId != null) {
        if (!(event.winnerBotId in profitByBot)) {
          throw new Error('Duel log names a winner who is not one of the two bots.');
        }
        profitByBot[event.winnerBotId] += event.profit;
      } else if (event.profit !== 0) {
        throw new Error('Duel log gives profit to an order nobody won.');
      }
    }
  }
  for (const bot of [parsed.botA, parsed.botB]) {
    if (parsed.totals[bot.id] !== profitByBot[bot.id]) {
      throw new Error('Duel log totals do not match its order events.');
    }
  }
  const recomputed = hashDuelLog(parsed);
  if (parsed.hash && parsed.hash !== recomputed) {
    throw new Error(`Log hash mismatch: file says ${parsed.hash}, contents hash to ${recomputed}.`);
  }
  parsed.hash = recomputed;
  return parsed;
}

export function runRoundRobinLeaderboard(seed, bots = REFERENCE_BOTS) {
  const cleanSeed = String(seed ?? 'league').trim() || 'league';
  const rows = new Map(bots.map((bot) => [bot.id, {
    bot,
    played: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    leaguePoints: 0,
    totalScore: 0,
    totalAgainst: 0,
    ordersWon: 0,
  }]));
  const matches = [];

  for (let i = 0; i < bots.length; i += 1) {
    for (let j = i + 1; j < bots.length; j += 1) {
      // Each pair meets in both seat orders. Every duel itself already
      // swaps seats between legs; the return fixture swaps who is bot A.
      for (const [botA, botB] of [[bots[i], bots[j]], [bots[j], bots[i]]]) {
        const matchSeed = `${cleanSeed}-${botA.id}-vs-${botB.id}`;
        const log = runDuel({ seed: matchSeed, botA, botB });
        const scoreA = log.totals[botA.id];
        const scoreB = log.totals[botB.id];
        matches.push({
          seed: matchSeed,
          botAId: botA.id,
          botBId: botB.id,
          scoreA,
          scoreB,
          winnerBotId: log.winnerBotId,
          hash: log.hash,
        });
        const rowA = rows.get(botA.id);
        const rowB = rows.get(botB.id);
        rowA.played += 1;
        rowB.played += 1;
        rowA.totalScore += scoreA;
        rowB.totalScore += scoreB;
        rowA.totalAgainst += scoreB;
        rowB.totalAgainst += scoreA;
        rowA.ordersWon += log.ordersWon[botA.id];
        rowB.ordersWon += log.ordersWon[botB.id];
        if (scoreA > scoreB) {
          rowA.wins += 1; rowB.losses += 1; rowA.leaguePoints += 3;
        } else if (scoreB > scoreA) {
          rowB.wins += 1; rowA.losses += 1; rowB.leaguePoints += 3;
        } else {
          rowA.draws += 1; rowB.draws += 1;
          rowA.leaguePoints += 1; rowB.leaguePoints += 1;
        }
      }
    }
  }

  const table = [...rows.values()]
    .map((row) => ({
      ...row,
      averageScore: row.played ? row.totalScore / row.played : 0,
      scoreDiff: row.totalScore - row.totalAgainst,
    }))
    .sort((a, b) => b.leaguePoints - a.leaguePoints
      || b.scoreDiff - a.scoreDiff
      || b.averageScore - a.averageScore
      || a.bot.name.localeCompare(b.bot.name));

  return { seed: cleanSeed, table, matches };
}

export function compareBotVersions({ baseBotId, seed }) {
  const versions = BOT_VERSIONS[baseBotId];
  if (!versions) throw new Error(`No shipped versions for ${baseBotId}.`);
  const [versionX, versionY] = versions;
  const cleanSeed = String(seed ?? 'compare').trim() || 'compare';
  // Same three opponents, same seed per opponent, same seat orientation:
  // only the version under test changes.
  const opponents = REFERENCE_BOTS.filter((bot) => bot.id !== baseBotId).slice(0, 3);
  const fixtures = [];
  const changedOrders = [];
  let totalX = 0;
  let totalY = 0;
  let winsX = 0;
  let winsY = 0;
  let drawsX = 0;
  let drawsY = 0;

  for (const opponent of opponents) {
    const fixtureSeed = `${cleanSeed}-vs-${opponent.id}`;
    const logX = runDuel({ seed: fixtureSeed, botA: versionX, botB: opponent });
    const logY = runDuel({ seed: fixtureSeed, botA: versionY, botB: opponent });
    const scoreX = logX.totals[versionX.id];
    const scoreY = logY.totals[versionY.id];
    totalX += scoreX;
    totalY += scoreY;
    if (scoreX > logX.totals[opponent.id]) winsX += 1;
    else if (scoreX === logX.totals[opponent.id]) drawsX += 1;
    if (scoreY > logY.totals[opponent.id]) winsY += 1;
    else if (scoreY === logY.totals[opponent.id]) drawsY += 1;

    const eventsX = flattenDuelEvents(logX);
    const eventsY = flattenDuelEvents(logY);
    let changedHere = 0;
    for (let k = 0; k < eventsX.length; k += 1) {
      const ex = eventsX[k];
      const ey = eventsY[k];
      // Normalise the winner to "version" / "opponent" / "nobody" so the two
      // logs can be compared order by order.
      const sideOf = (event, versionId) => {
        if (!event.winnerBotId) return 'nobody';
        return event.winnerBotId === versionId ? 'version' : 'opponent';
      };
      const sideX = sideOf(ex, versionX.id);
      const sideY = sideOf(ey, versionY.id);
      const versionBidX = ex.seats.A === versionX.id ? ex.bids.A : ex.bids.B;
      const versionBidY = ey.seats.A === versionY.id ? ey.bids.A : ey.bids.B;
      if (sideX !== sideY || versionBidX !== versionBidY || ex.profit !== ey.profit) {
        changedHere += 1;
        changedOrders.push({
          opponentName: opponent.name,
          leg: ex.leg,
          orderIndex: ex.orderIndex,
          order: ex.order,
          bidX: versionBidX,
          bidY: versionBidY,
          winnerX: sideX,
          winnerY: sideY,
          profitX: sideX === 'version' ? ex.profit : 0,
          profitY: sideY === 'version' ? ey.profit : 0,
        });
      }
    }

    fixtures.push({
      opponent,
      seed: fixtureSeed,
      scoreX,
      opponentScoreX: logX.totals[opponent.id],
      scoreY,
      opponentScoreY: logY.totals[opponent.id],
      diff: scoreY - scoreX,
      changedOrders: changedHere,
      hashX: logX.hash,
      hashY: logY.hash,
    });
  }

  return {
    baseBotId,
    baseName: referenceBotById(baseBotId).name,
    versionX,
    versionY,
    seed: cleanSeed,
    fixtures,
    changedOrders,
    totalX,
    totalY,
    totalDiff: totalY - totalX,
    recordX: { wins: winsX, draws: drawsX, losses: opponents.length - winsX - drawsX },
    recordY: { wins: winsY, draws: drawsY, losses: opponents.length - winsY - drawsY },
  };
}
