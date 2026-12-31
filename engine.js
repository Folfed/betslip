"use strict";

// The slip search for the phone page, where no Python runs. It gives the same
// answers as optimizer.py, sets.py, app.py, tracker.py and odds_log.py. The tests in
// tests/test_phone.py compare the two on random cases.

(() => {
  const EPS = 1e-12;

  // ---------- the most likely slip that reaches the total ----------

  // Keeps the partial slips that no other one beats on both odds and chance.
  function prune(front) {
    front.sort((a, b) => b.lo - a.lo || b.lp - a.lp);
    let best = -Infinity;
    return front.filter((s) => s.lp > best && ((best = s.lp), true));
  }

  const product = (legs, key) => legs.reduce((total, l) => total * l[key], 1);

  // What 1 unit pays back when it wins. The bonus is paid on the winnings, not the stake.
  const payout = (odds, bonus) => odds + (odds - 1) * bonus;

  const total = (legs, key) => legs.reduce((sum, l) => sum + l[key], 0);

  // The best leg of every match at this price, best first. A leg's score is its
  // log chance plus the price for the log-odds it adds.
  function leaders(matches, price) {
    return matches.map((m) => {
      let top = null;
      for (const l of m) {
        l.score = l.lp + price * l.lo;
        if (!top || l.score > top.score) top = l;
      }
      return top;
    }).sort((x, y) => y.score - x.score);
  }

  // For any price, the best `size` scores give an upper limit for slips of that
  // size. This finds the lowest limit, and a good slip on the way.
  function limitOf(matches, target, size) {
    if (matches.length < size) return null;
    const longest = matches.map((m) => Math.max(...m.map((l) => l.lo))).sort((x, y) => y - x);
    if (longest.slice(0, size).reduce((x, y) => x + y, 0) < target - EPS) return null;
    let low = 0;
    let high = 1;
    let answer;
    for (;;) { // a price high enough to reach the target
      answer = leaders(matches, high).slice(0, size);
      if (total(answer, "lo") >= target - EPS) break;
      if (high > 1e9) return null;
      [low, high] = [high, high * 2];
    }
    let bestLp = total(answer, "lp");
    let limit = Infinity;
    let price = high;
    for (let i = 0; i < 40; i++) {
      const middle = (low + high) / 2;
      const chosen = leaders(matches, middle).slice(0, size);
      const bound = total(chosen, "score") - middle * target;
      if (bound < limit) [limit, price] = [bound, middle];
      if (total(chosen, "lo") >= target - EPS) {
        high = middle;
        const lp = total(chosen, "lp");
        if (lp > bestLp) [bestLp, answer] = [lp, chosen];
      } else {
        low = middle;
      }
    }
    return { size, target, limit, price, bestLp, answer };
  }

  // The best slip of that size, or null if none beats the log chance `bestLp`.
  function beat(matches, { size, target, limit, price }, bestLp) {
    let answer = null;
    // Drop legs that can't be in a better slip, then add match by match.
    const order = leaders(matches, price);
    const last = order[size - 1].score;
    const place = new Map(order.map((l, i) => [l.leg.id, i]));
    const groups = [];
    for (const m of matches) {
      const i = place.get(m[0].leg.id);
      const gone = i < size ? order[i].score : last;
      const kept = m.filter((l) => limit - gone + l.score > bestLp + EPS);
      if (kept.length) groups.push({ i, kept });
    }
    groups.sort((x, y) => x.i - y.i);
    if (groups.length >= size) {
      const tops = [0];
      for (const g of groups) tops.push(tops.at(-1) + Math.max(...g.kept.map((l) => l.score)));
      const fronts = Array.from({ length: size }, () => []);
      fronts[0] = [{ lo: 0, lp: 0, prev: null, step: null }];
      for (let i = 0; i < groups.length; i++) {
        for (let k = Math.min(i, size - 1); k >= 0; k--) { // downwards, so a match is used only once
          for (const s of fronts[k]) {
            for (const l of groups[i].kept) {
              const lo = Math.min(s.lo + l.lo, target);
              const lp = s.lp + l.lp;
              if (k + 1 < size) {
                fronts[k + 1].push({ lo, lp, prev: s, step: l });
              } else if (lo >= target - EPS && lp > bestLp) {
                bestLp = lp;
                answer = [l];
                for (let b = s; b.step; b = b.prev) answer.push(b.step);
              }
            }
          }
        }
        for (let k = 0; k < size; k++) {
          const end = i + 1 + size - k;
          fronts[k] = end > groups.length ? [] : prune(fronts[k].filter((s) =>
            s.lp + price * (s.lo - target) + tops[end] - tops[i + 1] > bestLp + EPS));
        }
      }
    }
    return answer && { bestLp, answer };
  }

  // The legs of every match, with their logs.
  function byMatch(legs) {
    const matches = new Map();
    for (const leg of legs) {
      if (!(leg.odds > 1 && leg.prob > 0 && leg.prob < 1)) continue;
      if (!matches.has(leg.id)) matches.set(leg.id, []);
      matches.get(leg.id).push({ leg, lo: Math.log(leg.odds), lp: Math.log(leg.prob), score: 0 });
    }
    return [...matches.values()];
  }

  // The log-odds a slip of `size` needs to pay the total, win bonus included.
  function needed(minOdds, bonus, size) {
    const more = bonus[size] ?? 0;
    return Math.log((minOdds + more) / (1 + more));
  }

  // The likeliest slip among those that pay the total, win bonus included. The
  // sizes with the highest limit come first, so most others need no search.
  function bestWithBonus(allLegs, minOdds, bonus, maxLegs, minLegs = 1) {
    const matches = byMatch(allLegs);
    const sizes = [];
    for (let n = minLegs; n <= maxLegs; n++) {
      const found = limitOf(matches, needed(minOdds, bonus, n), n);
      if (found) sizes.push(found);
    }
    if (!sizes.length) return null;
    let best = sizes.reduce((x, y) => (y.bestLp > x.bestLp ? y : x));
    for (const size of sizes.sort((x, y) => y.limit - x.limit)) {
      if (size.limit <= best.bestLp + EPS) break;
      best = beat(matches, size, best.bestLp) ?? best;
    }
    return best.answer.map((l) => l.leg);
  }

  // ---------- several slips at once (sets.py) ----------

  const TRIES = 60;
  const MATCHES = 40;
  const SPREAD = 2;
  const STARTS = 4;
  const PRICES = 20;

  const keyOf = (l) => `${l.id}#${l.outcome}`;
  const slipKey = (slip) => slip.map(keyOf).sort().join();

  // The chance that at least one slip wins, when no match has two different
  // picks: which slips are still alive, and how likely that is, match by match.
  function chanceOfAny(slips) {
    if (!slips.length) return 0;
    const on = new Map();
    slips.forEach((slip, i) => slip.forEach((l) =>
      on.set(l.id, { p: l.prob, mine: (on.get(l.id)?.mine ?? 0) | (1 << i) })));
    let alive = new Map([[(1 << slips.length) - 1, 1]]);
    for (const { p, mine } of on.values()) {
      const after = new Map();
      for (const [state, q] of alive) {
        after.set(state, (after.get(state) ?? 0) + q * p);
        const left = state & ~mine;
        if (left) after.set(left, (after.get(left) ?? 0) + q * (1 - p));
      }
      alive = after;
    }
    return [...alive.values()].reduce((a, b) => a + b, 0);
  }

  // About how likely it is that this slip wins and none of the chosen ones does.
  function adds(slip, chosen) {
    const have = new Set(slip.map((l) => l.id));
    return product(slip, "prob") * chosen.reduce((n, other) =>
      n * (1 - other.reduce((q, l) => (have.has(l.id) ? q : q * l.prob), 1)), 1);
  }

  // Finds slips close to the likeliest one when some matches are left out. For
  // each of many prices the best matches are lined up once, so leaving matches
  // out only means skipping them in the line.
  function variations(legs, price, need) {
    const matches = byMatch(legs);
    const lines = [];
    for (let i = -PRICES; i <= PRICES; i++) {
      const step = i / PRICES;
      lines.push(leaders(matches, price * (1 + 0.6 * Math.sign(step) * step ** 2)));
    }
    return (out) => {
      let best = -Infinity;
      let found = null;
      for (const line of lines) {
        let size = 0;
        let lo = 0;
        let lp = 0;
        for (let i = 0; i < line.length && size < need.length - 1; i++) {
          if (out.has(line[i].leg.id)) continue;
          size++;
          lo += line[i].lo;
          lp += line[i].lp;
          if (lo >= need[size] && lp > best) {
            best = lp;
            found = { line, end: i };
          }
        }
      }
      return found && found.line.slice(0, found.end + 1).map((l) => l.leg).filter((l) => !out.has(l.id));
    };
  }

  // `first` and up to `count - 1` more slips. Each new one is the slip that adds
  // most to the chance that any of them wins. A match keeps the same pick.
  // The first slip decides which picks the others can have, so a set is also begun
  // with the best slip without each of its least likely matches.
  function bestSet(first, pools, minOdds, bonus, most, count, fits) {
    if (count < 2) return [first];
    const begin = new Map([[slipKey(first), first]]);
    const risky = [...first].sort((a, b) => a.prob - b.prob || (a.id < b.id ? -1 : 1)).slice(0, STARTS);
    for (const { id } of risky) {
      for (const pool of pools) {
        const slip = bestWithBonus(pool.filter((l) => l.id !== id), minOdds, bonus, most);
        if (!slip || !fits(slip)) continue;
        if (!begin.has(slipKey(slip))) begin.set(slipKey(slip), slip);
        break;
      }
    }
    const probOf = (slip) => slip.reduce((p, l) => p * l.prob, 1);
    let best = [first];
    let top = probOf(first);
    for (const slip of begin.values()) {
      const slips = grow(slip, pools, minOdds, bonus, most, count, fits);
      const chance = chanceOfAny(slips);
      if (chance > top * (1 + 1e-9)) [best, top] = [slips, chance];
    }
    return [...best].sort((a, b) => probOf(b) - probOf(a)); // the likeliest slip comes first
  }

  function grow(first, pools, minOdds, bonus, most, count, fits) {
    const size = first.length;
    const need = Array.from({ length: Math.min(most, size + SPREAD) + 2 }, (_, n) =>
      (n >= Math.max(1, size - SPREAD) ? needed(minOdds, bonus, n) - EPS : Infinity));
    need[need.length - 1] = Infinity;
    const whole = byMatch(pools[0]);
    const limit = limitOf(whole, need[size], size);
    if (!limit) return [first];
    const useful = new Set(leaders(whole, limit.price).slice(0, MATCHES).map((l) => l.leg.id));
    for (const l of first) useful.add(l.id);
    const matches = [...useful].sort();
    const chosen = [first];
    let found = new Map();
    let x = 1;
    while (chosen.length < count) {
      const picked = new Map(chosen.flat().map((l) => [l.id, l.outcome]));
      const same = (l) => (picked.get(l.id) ?? l.outcome) === l.outcome;
      found = new Map([...found].filter(([, slip]) => slip.every(same)));
      const have = new Set(chosen.map(slipKey));
      const search = pools.map((pool) =>
        variations(pool.filter((l) => useful.has(l.id) && same(l)), limit.price, need));
      for (let n = 0; n < TRIES; n++) {
        const share = ((n % 6) + 1) / 10;
        const out = new Set();
        for (const match of matches) {
          x = (x * 16807) % 2147483647;
          if (x / 2147483647 < share) out.add(match);
        }
        for (const without of search) {
          const slip = without(out);
          if (!slip || !fits(slip)) continue;
          const key = slipKey(slip);
          if (!have.has(key) && !found.has(key)) found.set(key, slip);
          break;
        }
      }
      let best = null;
      let most = -Infinity;
      for (const [key, slip] of found) {
        const more = adds(slip, chosen);
        if (more > most) [best, most] = [key, more];
      }
      if (!best) break;
      chosen.push(found.get(best));
      found.delete(best);
    }
    return chosen;
  }

  // ---------- from the board and the typed odds to an answer ----------

  function number(value, name, low, high) {
    const n = Number(value ?? NaN);
    if (!(n >= low && n <= high)) throw new Error(`${name} must be between ${low} and ${high}.`);
    return n;
  }

  const notStarted = (board, now) => board.matches.filter((m) => Date.parse(m.kickoff) > now);

  function mark(board, match, outcome, odds, bonus = false) {
    const chance = match.outcomes[outcome]?.chance;
    if (!chance) return "unknown";
    const edge = chance * odds - 1;
    if (edge > board.rules.tooGood) return "check";
    if (edge < board.selections[outcome].good) {
      return bonus && edge >= -board.rules.justBelow && odds >= board.rules.minOdds ? "near" : "low";
    }
    return odds >= board.rules.minOdds ? "good" : "small";
  }

  // Picks at the given odds. With `valueOnly`, just the ones worth betting, or
  // those that pay up to `below` less than fair.
  function buildLegs(board, matches, oddsOf, valueOnly, below = 0) {
    const legs = [];
    for (const outcome of board.order) {
      for (const match of matches) {
        const odds = oddsOf(match, outcome);
        const prob = match.outcomes[outcome]?.chance;
        if (!odds || !prob || odds < board.rules.minOdds) continue;
        const edge = prob * odds - 1;
        if (edge > board.rules.tooGood || (valueOnly && edge < (below ? -below : board.selections[outcome].good))) continue;
        legs.push({ id: match.id, outcome, odds, prob, match });
      }
    }
    return legs;
  }

  function pick(board, { match, outcome, odds, prob }) {
    const s = board.selections[outcome];
    return {
      id: match.id, outcome, home: match.home, away: match.away, league: match.league,
      kickoff: match.kickoff, market: s.market, tap: s.tap,
      meaning: s.meaning.replace("{home}", match.home).replace("{away}", match.away),
      odds, chance: prob, from: (1 + s.good) / prob,
    };
  }

  const inOrder = (a, b) => Date.parse(a.match.kickoff) - Date.parse(b.match.kickoff)
    || (a.match.home < b.match.home ? -1 : a.match.home > b.match.home ? 1 : 0);

  const stake = ({ kelly, maxStake }, prob, odds) =>
    Math.min(Math.max((kelly * (prob * odds - 1)) / (odds - 1), 0), maxStake);

  function describeSlip(board, legs, bonus) {
    const more = bonus[legs.length] ?? 0;
    const odds = product(legs, "odds");
    const chance = product(legs, "prob");
    const pays = payout(odds, more);
    return {
      picks: legs.slice().sort(inOrder).map((l) => pick(board, l)),
      odds, chance, bonus: more, pays, average: 100 * (chance * pays - 1),
      stake: stake(board.rules, chance, pays),
    };
  }

  // Whether the slip pays at least as much above fair as good picks alone would.
  function worthIt(board, slip, bonus) {
    const back = product(slip, "prob") * payout(product(slip, "odds"), bonus[slip.length] ?? 0);
    return back >= slip.reduce((n, l) => n * (1 + board.selections[l.outcome].good), 1) - EPS;
  }

  // The likeliest slip worth betting that pays the target. With a win bonus it may
  // use picks a little below fair, as long as the whole slip still pays enough.
  function choose(board, good, near, target, bonus, most) {
    const slip = Object.keys(bonus).length ? bestWithBonus(near, target, bonus, most) : null;
    if (slip && worthIt(board, slip, bonus)) return slip;
    return bestWithBonus(good, target, bonus, most);
  }

  function findSlip(board, ask, now) {
    const { rules } = board;
    const target = number(ask.target, "Total odds", 1.01, 100000);
    const most = Math.trunc(number(ask.most ?? 15, "Most picks", 1, 20));
    const count = Math.trunc(number(ask.count ?? 1, "Slips", 1, 10));
    const bonus = {};
    for (const [n, v] of Object.entries(ask.bonus ?? {})) {
      bonus[number(n, "Picks", 3, 20)] = number(v, "Win bonus", 0, 1000) / 100;
    }
    const matches = notStarted(board, now);
    // For a different slip, the matches of the ones already shown are left out.
    const allowed = matches.filter((m) => (ask.big || !m.big) && !ask.without?.includes(m.id));
    const long = Object.keys(bonus).length > 0;
    const typed = ask.prices ?? {};
    const marks = {};
    for (const match of matches) {
      if (!typed[match.id]) continue;
      marks[match.id] = {};
      for (const [outcome, odds] of Object.entries(typed[match.id])) {
        marks[match.id][outcome] = mark(board, match, outcome, number(odds, "Odds", 1.001, 5000), long);
      }
    }
    const good = buildLegs(board, allowed, (m, o) => typed[m.id]?.[o], true);
    const near = long ? buildLegs(board, allowed, (m, o) => typed[m.id]?.[o], true, rules.justBelow) : good;
    let first = choose(board, good, near, target, bonus, most);
    if (first && count === 1) return { marks, ...describeSlips(board, [first], bonus) };
    // Not there yet: fill up with average odds for whatever wasn't typed.
    const toCheck = buildLegs(board, allowed,
      (m, o) => (typed[m.id]?.[o] === undefined ? m.outcomes[o]?.average : undefined), false);
    // A small handicap keeps the confirmed picks when it is close.
    const rest = toCheck.map((l) => ({ ...l, prob: l.prob * rules.closeCall, unchecked: l }));
    const pools = (long ? [near, good] : [good]).map((picks) => [...picks, ...rest]);
    // With every pick checked, the whole slip has to pay enough.
    const fits = (slip) => slip.some((l) => l.unchecked) || worthIt(board, slip, bonus);
    if (!first) {
      for (const pool of pools) {
        first = bestWithBonus(pool, target, bonus, most);
        if (!first || fits(first)) break;
      }
    }
    const answer = {
      marks, good: good.map((l) => pick(board, l)),
      low: Object.values(marks).flatMap(Object.values).filter((m) => m === "low").length,
    };
    if (!first) {
      const any = Object.values(marks).some((m) => Object.keys(m).length);
      return { ...answer, state: any ? "skip" : "none", slip: null, slips: [], any: 0 };
    }
    return { ...answer, ...describeSlips(board, bestSet(first, pools, target, bonus, most, count, fits), bonus) };
  }

  // The slips for the page. Each one can be bet, or has picks left to check.
  function describeSlips(board, slips, bonus) {
    const real = slips.map((slip) => slip.map((l) => l.unchecked ?? l));
    const shown = slips.map((slip, i) => {
      const unready = new Set(slip.filter((l) => l.unchecked).map(keyOf));
      const out = { ...describeSlip(board, real[i], bonus), state: unready.size ? "idea" : "bet" };
      for (const p of out.picks) p.ready = !unready.has(keyOf(p));
      return out;
    });
    // Together they never risk more than one slip may.
    const whole = shown.reduce((n, s) => n + s.stake, 0);
    if (whole > board.rules.maxStake) for (const s of shown) s.stake *= board.rules.maxStake / whole;
    return { state: shown[0].state, slip: shown[0], slips: shown, any: chanceOfAny(real) };
  }

  // The slips to keep. `only` names the picks of one slip. Without it, every slip
  // worth betting is kept, or just the first one if there is a code. A slip that
  // isn't fully checked is only kept with its code.
  function toSave(board, ask, now, code) {
    const { slips } = findSlip(board, ask, now);
    const wanted = ask.only && [...ask.only].sort().join();
    const found = slips.filter((slip, n) => {
      if (!ask.only) return code ? n === 0 : slip.state === "bet";
      return (slip.state === "bet" || code) && slip.picks.map(keyOf).sort().join() === wanted;
    });
    if (ask.only && !found.length && slips.length) {
      throw new Error("That slip has changed since. Look at it again first.");
    }
    return found;
  }

  // Every pick worth betting on its own, at the bookmaker that pays most.
  function findSingles(board, ask, now) {
    const matches = notStarted(board, now).filter((m) => ask.big || !m.big);
    const best = new Map();
    for (const [book, typed] of Object.entries(ask.books ?? {})) {
      for (const leg of buildLegs(board, matches, (m, o) => typed[m.id]?.[o], true)) {
        const key = `${leg.id}#${leg.outcome}`;
        if (!best.has(key) || leg.odds > best.get(key).odds) best.set(key, { ...leg, book });
      }
    }
    return [...best.values()].sort(inOrder).map((l) => ({
      ...pick(board, l), book: l.book, stake: stake(board.rules, l.prob, l.odds),
    }));
  }

  // ---------- results ----------

  const WINS = {
    h: (h, a) => h > a, d: (h, a) => h === a, a: (h, a) => h < a,
    o25: (h, a) => h + a > 2.5, u25: (h, a) => h + a < 2.5,
    "1x": (h, a) => h >= a, x2: (h, a) => h <= a, 12: (h, a) => h !== a,
    o15: (h, a) => h + a > 1.5, u15: (h, a) => h + a < 1.5,
    o35: (h, a) => h + a > 3.5, u35: (h, a) => h + a < 3.5,
    yes: (h, a) => h > 0 && a > 0, no: (h, a) => h === 0 || a === 0,
  };
  const FINAL = { h: 6, d: 7, a: 8, o25: 9, u25: 10 }; // where a result row keeps the final chances
  const DAY = 86400000;

  // A result row: league code, day, home, away, goals home, goals away, then the
  // chances by the average odds at kick-off (home, draw, away, over, under 2.5).
  // The same fixture within `days` counts, so a rearranged match still settles.
  function resultOf(rows, p, days = 3) {
    const start = Date.parse(p.kickoff.slice(0, 10));
    return rows.find((r) => r[0] === p.div && r[2] === p.home && r[3] === p.away
      && Math.abs(Date.parse(r[1]) - start) <= days * DAY);
  }

  function settle(picks, rows, bonus = 0) {
    const results = picks.map((p) => {
      const r = resultOf(rows, p);
      return !r ? "pending" : WINS[p.outcome](r[4], r[5]) ? "won" : "lost";
    });
    const status = results.includes("lost") ? "lost" : results.includes("pending") ? "pending" : "won";
    return { status, profit: { won: payout(product(picks, "odds"), bonus) - 1, lost: -1, pending: null }[status] };
  }

  // The final chance of a typed pick, or null while it isn't known.
  function finalChance(rows, match, outcome) {
    return (FINAL[outcome] && resultOf(rows, match, 0)?.[FINAL[outcome]]) || null;
  }

  // Each bookmaker's odds against the average bookmaker's in percent, best first.
  function compare(typed) {
    const gaps = new Map();
    for (const t of typed) {
      if (t.average) gaps.set(t.book, [...(gaps.get(t.book) ?? []), 100 * (t.odds / t.average - 1)]);
    }
    return [...gaps].map(([book, g]) => ({
      book, prices: g.length, gap: g.reduce((a, b) => a + b, 0) / g.length, enough: g.length >= 50,
    })).sort((a, b) => b.gap - a.gap);
  }

  // Value of the good picks by the odds at kick-off, per 100 staked.
  function judge(typed) {
    const value = typed.filter((t) => t.good && t.final).map((t) => 100 * (t.final * t.odds - 1));
    const n = value.length;
    const mean = n ? value.reduce((a, b) => a + b, 0) / n : null;
    const spread = n > 1 ? Math.sqrt(value.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
    return { picks: n, value: mean, margin: n > 1 ? (1.96 * spread) / Math.sqrt(n) : null, enough: n >= 100 };
  }

  const engine = { bestWithBonus, chanceOfAny, payout, findSlip, toSave, findSingles, notStarted, mark, settle, finalChance, compare, judge };
  if (typeof module === "object") module.exports = engine;
  else window.betslipEngine = engine;
})();
