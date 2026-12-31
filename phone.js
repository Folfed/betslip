"use strict";

// Away from the computer the page has no server. This file answers the same
// requests, from a small database: store.js on the website, or the page's own
// one on claude.ai.
//
//   board/matches              the upcoming matches with their chances
//   board/results              recent results
//   mine/settings              the total, the bookmakers, the slip in progress
//   mine/odds/matches/<match>  the odds typed in for one match
//   mine/saved/slips/<slip>    one saved bet

window.betslip = (() => {
  const engine = window.betslipEngine;
  const SETTINGS = "mine/settings";
  const ODDS = "mine/odds/matches";
  const SLIPS = "mine/saved/slips";
  const WAIT = 700; // ms after the last change before it is written

  let db = null;
  let memory = null; // shared with app.js
  let board = null;
  let results = [];
  let changed = () => {};
  let trouble = () => {};
  let certain = false; // the database has answered, so writing is safe
  let timer = 0;
  let writing = Promise.resolve();
  const slips = new Map(); // id -> saved bet
  const odds = new Map(); // path -> typed odds of one match
  const stored = new Map(); // path -> what the database holds, as text
  let running = false; // everything was read once, app.js is using the memory
  let base = null; // the settings when they last agreed with the database, as text

  // The same text for the same content, whatever the order of the keys.
  function text(x) {
    if (Array.isArray(x)) return `[${x.map(text).join()}]`;
    if (x && typeof x === "object") {
      return `{${Object.keys(x).sort().filter((k) => x[k] !== undefined).map((k) => `${JSON.stringify(k)}:${text(x[k])}`).join()}}`;
    }
    return JSON.stringify(x ?? null);
  }

  const copyOf = (x) => JSON.parse(JSON.stringify(x));
  const pathOf = (match) => `${ODDS}/${match.replace(/[^A-Za-z0-9_-]/g, (c) => `~${c.codePointAt(0).toString(16)}~`)}`;
  const toOdds = (typed) => {
    const n = Number(String(typed).trim().replace(",", "."));
    return n > 1 && n <= 5000 ? n : null;
  };

  // ---------- memory to database ----------

  function settings() {
    const { books, bonuses, guide, ...rest } = memory;
    return copyOf({
      ...rest,
      names: Object.keys(books),
      bonuses: Object.fromEntries(Object.entries(bonuses).filter(([, b]) => Object.keys(b).length)),
      guide: guide?.open ? guide : null, // until you ask for a code there is nothing to keep
    });
  }

  function typedFor(id) {
    const books = {};
    for (const [book, matches] of Object.entries(memory.books)) {
      if (Object.keys(matches[id] ?? {}).length) books[book] = { ...matches[id] };
    }
    return books;
  }

  function matchDocument(match, books) {
    const seen = {}; // for comparing bookmakers later, when this match is off the list
    for (const typed of Object.values(books)) {
      for (const outcome of Object.keys(typed)) {
        const known = match.outcomes[outcome];
        if (known) seen[outcome] = { chance: known.chance, average: known.average ?? null, good: board.selections[outcome].good };
      }
    }
    const { id, div, home, away, kickoff } = match;
    return { id, div, home, away, kickoff, books, seen };
  }

  function write(path, content, data) {
    const before = stored.get(path);
    stored.set(path, content);
    writing = writing.then(async () => {
      try {
        await (data ? db.doc(path).set(data) : db.doc(path).delete());
        trouble("");
      } catch (e) {
        // So that the next change tries again.
        if (stored.get(path) === content) stored.set(path, before);
        if (path === SETTINGS) base = null;
        trouble(e.code === "invalid_argument" ? "Only the owner of this page can save here."
          : "Your last change isn't saved yet. It is tried again when you change something.");
      }
    });
  }

  function flush() {
    clearTimeout(timer);
    if (!certain || !board) return;
    const now = settings();
    if (text(now) !== base) {
      base = text(now);
      write(SETTINGS, base, now);
    }
    for (const match of engine.notStarted(board, Date.now())) {
      const path = pathOf(match.id);
      const books = typedFor(match.id);
      const content = text(books);
      if (content === (stored.get(path) ?? "{}")) continue;
      write(path, content, Object.keys(books).length ? matchDocument(match, books) : null);
    }
  }

  function keep() {
    clearTimeout(timer);
    timer = setTimeout(flush, WAIT);
  }

  // ---------- database to memory ----------

  // What came in replaces what is here, unless it was changed here meanwhile.
  function takeSettings(data) {
    const content = text(data);
    if (content === stored.get(SETTINGS)) return false;
    const mine = base !== null && text(settings()) !== base;
    stored.set(SETTINGS, content);
    if (mine) return false;
    const { names, most, ...rest } = copyOf(data); // `most` is from an earlier version
    Object.assign(memory, rest);
    memory.books = Object.fromEntries(names.map((n) => [n, memory.books[n] ?? {}]));
    base = text(settings());
    return true;
  }

  function takeOdds(path, data) {
    const books = data?.books ?? {};
    const content = text(books);
    const before = stored.get(path) ?? "{}";
    if (data) odds.set(path, data);
    else odds.delete(path);
    if (content === before) return false;
    stored.set(path, content);
    const id = running && board?.matches.find((m) => pathOf(m.id) === path)?.id;
    if (!id || text(typedFor(id)) !== before) return false;
    for (const book of new Set([...Object.keys(memory.books), ...Object.keys(books)])) {
      if (books[book]) (memory.books[book] ??= {})[id] = { ...books[book] };
      else delete memory.books[book][id];
    }
    return true;
  }

  // At the start: the typed odds of the matches on the list.
  function fillBooks() {
    for (const { id } of board?.matches ?? []) {
      for (const [book, typed] of Object.entries(odds.get(pathOf(id))?.books ?? {})) {
        if (memory.books[book]) memory.books[book][id] = { ...typed };
      }
    }
  }

  // The list is sent without what can be worked out here.
  function unpack(data) {
    const from = (outcome, chance) => (1 + data.selections[outcome].good) / chance;
    return { ...data, matches: data.matches.map((m) => ({
      ...m,
      outcomes: Object.fromEntries(Object.entries(m.outcomes).map(([o, [chance, average]]) =>
        [o, { chance, average, from: from(o, chance) }])),
    })) };
  }

  async function start(shared, onChange, onTrouble) {
    memory = shared;
    trouble = onTrouble;
    db = window.betslipStore ?? (window.claude?.use ? await window.claude.use("db") : null);
    if (!db) throw new Error("This page can't keep your data here.");
    const certainOf = new Set();

    // Subscribes once. The promise is kept as soon as the first data is there.
    const follow = (name, ref, take) => new Promise((ready, fail) => {
      ref.onSnapshot((snap) => {
        const news = take(snap);
        if (!snap.metadata.fromCache) certainOf.add(name);
        if (!certain && certainOf.size === 5) {
          certain = true;
          if (running) flush();
        }
        // An empty answer from the cache may only mean that nothing was read yet.
        if (!snap.metadata.fromCache || snap.exists || snap.size) ready();
        if (running && news) changed(name);
      }, (e) => {
        fail(new Error("Your data can't be read right now. Reload the page to try again."));
        if (running) trouble(`The connection to your data was closed (${e.code}). Reload the page to go on.`);
      });
    });

    await Promise.all([
      follow("matches", db.doc("board/matches"), (snap) => {
        if (!snap.exists || snap.data().made === board?.made) return false;
        board = unpack(snap.data());
        return true;
      }),
      follow("results", db.doc("board/results"), (snap) => {
        if (snap.exists) results = JSON.parse(snap.data().rows);
        return false;
      }),
      follow("settings", db.doc(SETTINGS), (snap) => snap.exists && takeSettings(snap.data())),
      follow("odds", db.collection(ODDS).orderBy("kickoff", "desc").limit(1000), (snap) => {
        let news = false;
        for (const { type, doc } of snap.docChanges()) {
          news = takeOdds(`${ODDS}/${doc.id}`, type === "removed" ? null : doc.data()) || news;
        }
        return news;
      }),
      follow("slips", db.collection(SLIPS).orderBy("created", "desc").limit(1000), (snap) => {
        for (const { type, doc } of snap.docChanges()) {
          if (type === "removed") slips.delete(doc.id);
          else slips.set(doc.id, doc.data());
        }
        return false;
      }),
    ]);
    fillBooks();
    running = true;
    changed = onChange;
    // Going over to the bookmaker's app must not lose the last thing typed.
    document.addEventListener("visibilitychange", () => document.hidden && flush());
  }

  // ---------- the requests ----------

  function matches() {
    if (!board) throw new Error("No matches have been sent to this page yet.");
    const open = engine.notStarted(board, Date.now());
    if (!open.length) {
      const last = new Date(board.made).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
      throw new Error(`Every match on the list has started. It was last updated on ${last}. New matches come out about twice a week.`);
    }
    return { ...board, matches: open };
  }

  const codeOf = (raw) => {
    const code = String(raw).replace(/\s/g, "");
    if (!/^[A-Za-z0-9-]{3,20}$/.test(code)) throw new Error("A booking code has 3 to 20 letters and digits.");
    return code;
  };
  const picksOf = (bet) => bet.picks.map((p) => [p.div, p.home, p.away, p.outcome].join("|")).sort().join();

  async function store(id, bet) {
    try {
      await db.doc(`${SLIPS}/${id}`).set(bet);
      slips.set(id, bet);
    } catch {
      throw new Error("That couldn't be saved. Check the connection and try again.");
    }
  }

  async function save(ask) {
    const code = ask.code ? codeOf(ask.code) : "";
    const divs = new Map(board.matches.map((m) => [m.id, m.div]));
    const bet = (picks, book, bonus = 0) => ({
      created: new Date().toISOString(), target: ask.target, book, code, bonus,
      picks: picks.map((p) => ({ div: divs.get(p.id), home: p.home, away: p.away, kickoff: p.kickoff,
        outcome: p.outcome, meaning: p.meaning, odds: p.odds, chance: p.chance })),
    });
    let bets;
    if (ask.singles) {
      bets = engine.findSingles(board, ask, Date.now()).map((p) => bet([p], p.book));
    } else {
      bets = engine.toSave(board, ask, Date.now(), Boolean(code)).map((slip) =>
        bet(slip.picks, slip.state === "bet" ? ask.book : `${ask.book}, odds not checked`, slip.bonus));
    }
    if (!bets.length) throw new Error("There is nothing worth saving at these odds.");
    let saved = 0;
    for (const b of bets) {
      const known = [...slips].find(([, s]) => picksOf(s) === picksOf(b));
      if (known) {
        if (code) await store(known[0], { ...known[1], code });
        continue;
      }
      await store(`${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, b);
      saved++;
    }
    return { saved };
  }

  // Results leave the list after some weeks, so what they decided is kept.
  async function settleAll() {
    for (const [id, bet] of slips) {
      if (bet.result) continue;
      const result = engine.settle(bet.picks, results, bet.bonus);
      if (result.status !== "pending") await store(id, { ...bet, result });
    }
    for (const [path, match] of odds) {
      if (match.final) continue;
      const final = {};
      for (const outcome of Object.keys(match.seen ?? {})) {
        const chance = engine.finalChance(results, match, outcome);
        if (chance) final[outcome] = chance;
      }
      if (!Object.keys(final).length) continue;
      odds.set(path, { ...match, final });
      await db.doc(path).update({ final }).catch(() => {}); // worked out again next time
    }
  }

  async function history() {
    await settleAll().catch((e) => trouble(e.message));
    const typed = [];
    for (const { books, seen = {}, final = {} } of odds.values()) {
      for (const [book, prices] of Object.entries(books)) {
        for (const [outcome, price] of Object.entries(prices)) {
          const known = seen[outcome];
          const value = toOdds(price);
          if (!known || !value || known.chance * value - 1 > board.rules.tooGood) continue;
          typed.push({ book, odds: value, average: known.average, good: known.chance * value - 1 >= known.good, final: final[outcome] });
        }
      }
    }
    const rows = [...slips].sort(([, a], [, b]) => (a.created < b.created ? 1 : -1)).map(([id, bet]) => ({
      slip: id, book: bet.book, code: bet.code,
      odds: bet.picks.reduce((n, p) => n * p.odds, 1), chance: bet.picks.reduce((n, p) => n * p.chance, 1),
      picks: bet.picks.map((p) => `${p.home} v ${p.away}: ${p.meaning}`),
      ...(bet.result ?? engine.settle(bet.picks, results, bet.bonus)),
      pays: engine.payout(bet.picks.reduce((n, p) => n * p.odds, 1), bet.bonus ?? 0),
    }));
    return { slips: rows, compare: engine.compare(typed), judge: engine.judge(typed), news: null };
  }

  async function call(path, body) {
    if (path === "/api/matches") return matches();
    if (path === "/api/slip") {
      return { ...engine.findSlip(board, body, Date.now()), singles: engine.findSingles(board, body, Date.now()) };
    }
    if (path === "/api/save") return save(body);
    if (path === "/api/history") return history();
    const bet = slips.get(body.slip);
    if (!bet) throw new Error("That bet is no longer there.");
    if (path === "/api/code") {
      await store(body.slip, { ...bet, code: codeOf(body.code) });
    } else if (path === "/api/remove") {
      try {
        await db.doc(`${SLIPS}/${body.slip}`).delete();
      } catch {
        throw new Error("Not removed. Try again.");
      }
      slips.delete(body.slip);
    }
    return history();
  }

  return { start, keep, call };
})();
