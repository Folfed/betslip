"use strict";

const $ = (id) => document.getElementById(id);
const BONUS_PICKS = Array.from({ length: 18 }, (_, i) => i + 3); // 3 to 20
const STORE = "betslip";
const FIRST_BOOK = "betPawa";
// On the phone page, phone.js does what the server does on the computer.
const phone = window.betslip;
// Expected growth of the betting money in 2025/26, in percent, by how many
// bookmakers were compared. Measured with the same rules, see README.md.
const GROWTH = [[1, 3.8], [2, 7.1], [3, 10.1], [4, 12.8], [5, 15.3]];

// Share of match rounds since 2024/25 with a slip worth betting, by total odds.
// Measured at one bookmaker without a win bonus, see README.md.
const REACHED = [[5, "half"], [10, "4 in 10"], [100, "1 in 4"], [1000, "1 in 6"], [10000, "1 in 10"]];

let board = null;
let latest = 0; // only the newest answer may update the slip
let timer = 0;
const opened = new Set(); // matches showing more bets
let current = 0; // which slip of the set is shown
const without = new Set(); // matches of the slips you've already seen, for a different one

// ---------- remembering what was typed ----------

const memory = Object.assign(
  { books: { [FIRST_BOOK]: {} }, book: FIRST_BOOK, bonuses: {}, sites: {}, guide: null, target: "10", budget: "", picks: "15", count: 5, codes: [], big: true, auto: true },
  read(),
);

function read() {
  if (phone) return {}; // kept in the page's database, see start()
  try {
    const kept = JSON.parse(localStorage.getItem(STORE)) || {};
    // Earlier versions knew only betPawa.
    if (kept.prices) kept.books = { [FIRST_BOOK]: kept.prices };
    if (kept.bonus) kept.bonuses = { [FIRST_BOOK]: kept.bonus };
    delete kept.prices;
    delete kept.bonus;
    delete kept.most; // the limit was 8 picks before long slips came
    return kept;
  } catch {
    return {};
  }
}

function remember() {
  if (phone) return phone.keep();
  try {
    localStorage.setItem(STORE, JSON.stringify(memory));
  } catch {
    /* the page still works, it just forgets */
  }
}

const prices = () => memory.books[memory.book];
const isTyped = (book) => Object.values(book).some((p) => Object.keys(p).length);

// ---------- small helpers ----------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && typeof value !== "string") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

// "1,95" and "1.95" both work. Returns null for anything that is not a number.
function toNumber(text) {
  const clean = String(text).trim().replace(",", ".");
  return /^\d+(\.\d*)?$/.test(clean) ? Number(clean) : null;
}

// "10,000" and "10 000" are ten thousand here, not ten.
const toAmount = (text) => {
  const clean = String(text).trim();
  return toNumber(/^\d{1,3}([, ]\d{3})+(\.\d*)?$/.test(clean) ? clean.replace(/[, ]/g, "") : clean);
};

const toOdds = (text) => {
  const n = toNumber(text);
  return n !== null && n > 1 && n <= 5000 ? n : null;
};
const two = (n) => n.toFixed(2);
// "Worth it from" is rounded up, so typing the number shown always counts.
const from = (n) => two(Math.ceil(n * 100 - 1e-9) / 100);
const percent = (n) => (n < 0.1 ? (100 * n).toFixed(1) : Math.round(100 * n)) + "%";
const whole = (n) => Math.round(n).toLocaleString("en-GB");
const total = (n) => (n < 1000 ? two(n) : whole(n));
const amount = (n) => n.toLocaleString("en-GB"); // 1.5 stays 1.5, 10000 becomes 10,000
const rough = (n) => whole(Number(n.toPrecision(2)));
// Small chances say more as "1 in 120" than as 0.8%.
const chanceOf = (p) => (p < 0.05 ? `1 in ${rough(1 / p)}` : `${Math.round(100 * p)}%`);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : word.endsWith("ch") ? "es" : "s"}`;
const time = (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

const stamp = (iso) => new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function call(path, body) {
  if (phone) return phone.call(path, body);
  let response;
  try {
    response = await fetch(path, body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("The engine isn't running. Double-click Start Betslip, then reload this page.");
  }
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}

// Clicking once asks, clicking again within a few seconds does it.
function sure(button, question, act) {
  const text = button.textContent;
  let asked = false;
  button.addEventListener("click", () => {
    if (asked) return act();
    asked = true;
    button.textContent = question;
    setTimeout(() => {
      asked = false;
      button.textContent = text;
    }, 4000);
  });
  return button;
}

async function copy(text, button) {
  const words = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Can't copy here";
  }
  setTimeout(() => (button.textContent = words), 1800);
}

// ---------- matches ----------

function oddsField(match, outcome) {
  const s = board.selections[outcome];
  const known = match.outcomes[outcome];
  if (!known) return el("span", { class: "cell" });
  const meaning = s.meaning.replace("{home}", match.home).replace("{away}", match.away);
  const input = el("input", {
    class: "odds-in",
    inputmode: "decimal",
    autocomplete: "off",
    id: `${match.id}#${outcome}`,
    placeholder: from(known.from),
    "aria-label": `${memory.book} odds for ${meaning}, ${match.home} v ${match.away}. Worth it from ${from(known.from)}`,
    oninput: (e) => {
      const mine = (prices()[match.id] ??= {});
      if (e.target.value.trim()) mine[outcome] = e.target.value;
      else delete mine[outcome];
      changed();
    },
  });
  input.value = prices()[match.id]?.[outcome] ?? "";
  const name = s.main ? null : el("b", {}, s.tap === "Yes" ? "Both score" : s.tap === "No" ? "Not both" : s.tap);
  return el("label", { class: "cell", title: `${meaning}. Chance: ${percent(known.chance)}`, "data-match": match.id, "data-outcome": outcome },
    name, input, el("small", {}));
}

const outcomesOf = (main) => board.order.filter((o) => board.selections[o].main === main);

function matchRow(match) {
  const more = el("div", { class: "more", hidden: true },
    match.news ? el("p", { class: "news" }, `Team news: ${match.news}`) : null,
    el("div", { class: "more-cells" }, ...outcomesOf(false).map((o) => oddsField(match, o))));
  const extra = Object.keys(prices()[match.id] ?? {}).some((o) => board.selections[o] && !board.selections[o].main);
  more.hidden = !(opened.has(match.id) || extra);
  const words = () => (more.hidden ? (match.news ? "News, more" : "More") : "Less");
  const button = el("button", {
    type: "button",
    class: "more-button",
    "aria-expanded": String(!more.hidden),
    "aria-label": `More bets and team news for ${match.home} v ${match.away}`,
    onclick: () => {
      more.hidden = !more.hidden;
      if (more.hidden) opened.delete(match.id);
      else opened.add(match.id);
      button.textContent = words();
      button.setAttribute("aria-expanded", String(!more.hidden));
    },
  }, words());
  return el("article", { class: "match" },
    el("div", { class: "teams" }, el("time", {}, time(match.kickoff)),
      el("h3", { "aria-label": `${match.home} v ${match.away}` }, el("span", {}, match.home), el("span", {}, match.away))),
    ...outcomesOf(true).map((o) => oddsField(match, o)), button, more);
}

function showMatches() {
  const list = $("list");
  const shown = board.matches.filter((m) => memory.big || !m.big);
  const hidden = board.matches.length - shown.length;
  const days = new Map(); // day -> league -> matches
  for (const match of shown) {
    const leagues = days.get(day(match.kickoff)) ?? new Map();
    days.set(day(match.kickoff), leagues);
    leagues.set(match.league, [...(leagues.get(match.league) ?? []), match]);
  }
  const nodes = [];
  for (const [name, leagues] of days) {
    nodes.push(el("h3", { class: "day" }, name));
    for (const [league, matches] of leagues) {
      nodes.push(el("div", { class: "league", "aria-hidden": "true" }, el("b", {}, league),
        ...outcomesOf(true).map((o) => el("span", {}, board.selections[o].tap)), el("span", {})),
        ...matches.map(matchRow));
    }
  }
  list.replaceChildren(...nodes);
  list.setAttribute("aria-busy", "false");
  $("list-title").textContent = shown.length ? plural(shown.length, "match") : "No matches in these leagues right now";
  $("list-help").hidden = !shown.length;
  $("list-help").textContent = `The grey number is the lowest odds worth taking. Type what ${memory.book} shows, and it turns green if it pays enough.`;
  $("notes").replaceChildren(...board.notes.map((n) => el("p", {}, n)));
  showLadder();
  if (phone) $("updated").textContent = `Updated ${stamp(board.made)}`;
  $("hidden-note").hidden = !hidden;
  $("hidden-note").textContent = `${plural(hidden, "match")} from the five biggest leagues ${hidden === 1 ? "is" : "are"} left out. You can include them under Change settings.`;
}

const COUNTS = [1, 3, 5, 10];

// ---------- the best settings for each total ----------

// Those of the highest tested total that isn't above yours.
const bestFor = (target) => board.best?.filter((b) => b.target <= target).at(-1) ?? board.best?.[0];

// Choosing a total sets the rest, until you change something yourself.
function useBest() {
  const target = toAmount(memory.target);
  const best = target > 1 ? bestFor(target) : null;
  if (!memory.auto || !best) return;
  const other = memory.big !== best.big;
  [memory.count, memory.picks, memory.big] = [best.count, String(best.picks), best.big];
  $("picks").value = memory.picks;
  $("big").checked = memory.big;
  if (other) showMatches();
}

function showPlan() {
  const target = toAmount(memory.target);
  const best = target > 1 ? bestFor(target) : null;
  $("plan").hidden = !best;
  if (!best) return;
  const most = toNumber(memory.picks) ?? 15;
  const words = `${plural(memory.count, "slip")} of up to ${plural(most, "pick")}, ${memory.big ? "with" : "without"} the five biggest leagues`;
  $("plan").replaceChildren(...(memory.auto ? [el("strong", {}, `Best settings for ${amount(target)}: `), `${words}. Already set for you.`]
    : [el("strong", {}, "Your own settings: "), `${words}. `, el("button", { type: "button", class: "link", onclick: () => {
      memory.auto = true;
      without.clear();
      current = 0;
      useBest();
      showLadder();
      changed(0);
    } }, "Use the best settings")]));
}

// How likely it is that at least one slip wins, under every total and every
// number of slips.
function showLadder() {
  const known = (target, count, big = memory.big) => board.ladder[target]?.[big ? 1 : 0]?.[COUNTS.indexOf(count)];
  showPlan();
  for (const b of document.querySelectorAll("[data-count]")) {
    const count = Number(b.dataset.count);
    const chance = known(String(toAmount(memory.target)), count);
    b.setAttribute("aria-pressed", String(count === memory.count));
    b.querySelector("small").textContent = chance ? chanceOf(chance) : "";
    b.setAttribute("aria-label", chance ? `${plural(count, "slip")}, chance about ${chanceOf(chance)}` : plural(count, "slip"));
  }
  const auto = memory.auto && board.best;
  $("odds-help").textContent = auto ? "Under each total: how often you win at least one slip with its best settings, at average odds."
    : memory.count === 1 ? "Under each total: how often its best slip wins, at average odds."
      : `Under each total: how often at least one of ${memory.count} slips wins, at average odds.`;
  for (const b of document.querySelectorAll("[data-target]")) {
    const best = auto ? bestFor(Number(b.dataset.target)) : memory;
    const chance = known(b.dataset.target, best.count, best.big);
    const name = `Total odds ${Number(b.dataset.target).toLocaleString("en-GB")}`;
    b.querySelector("small").textContent = chance ? chanceOf(chance).replace("in ", "in\n") : "";
    b.setAttribute("aria-label", chance ? `${name}, chance about ${chanceOf(chance)}` : name);
  }
  $("odds-help").hidden = !Object.values(board.ladder).some((c) => c[memory.big ? 1 : 0]);
}

const WORDS = {
  good: () => "pays enough",
  low: (need) => `needs ${need}`,
  near: () => "ok with bonus",
  check: () => "typing error?",
  small: () => "under 1.20",
  unknown: () => "",
  bad: () => "not odds",
};

function showMarks(marks) {
  for (const cell of document.querySelectorAll(".cell[data-match]")) {
    const { match, outcome } = cell.dataset;
    const typed = prices()[match]?.[outcome];
    const mark = typed === undefined ? null : toOdds(typed) === null ? "bad" : marks[match]?.[outcome];
    const known = board.matches.find((m) => m.id === match).outcomes[outcome];
    cell.className = mark ? `cell ${mark}` : "cell";
    cell.querySelector("small").textContent = mark ? WORDS[mark](from(known.from)) : "";
  }
}

// ---------- bookmakers ----------

function useBook(name) {
  memory.book = name;
  showBooks();
  if (board) showMatches();
  changed(0);
}

function showBooks() {
  const names = Object.keys(memory.books);
  const buttons = names.map((name) => el("button", {
    type: "button", class: "book", "aria-pressed": String(name === memory.book), onclick: () => useBook(name),
  }, name));
  const add = el("button", { type: "button", class: "book add", onclick: () => {
    const input = el("input", { maxlength: "30", placeholder: "Bookmaker's name", "aria-label": "Name of the bookmaker to add" });
    const finish = () => {
      const name = input.value.trim();
      if (!name) return showBooks();
      const known = names.find((n) => n.toLowerCase() === name.toLowerCase());
      if (!known) memory.books[name] = {};
      useBook(known ?? name);
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(); }
      if (e.key === "Escape") showBooks();
    });
    add.replaceWith(el("span", { class: "new-book" }, input, el("button", { type: "button", class: "book", onclick: finish }, "Add")));
    input.focus();
  } }, "Add another");
  const remove = el("button", { type: "button", class: "link" }, `Remove ${memory.book}`);
  sure(remove, `Remove ${memory.book} and its odds?`, () => {
    delete memory.books[memory.book];
    delete memory.bonuses[memory.book];
    delete memory.sites[memory.book];
    useBook(Object.keys(memory.books)[0]);
  });
  $("books").replaceChildren(...buttons, ...(names.length < 12 ? [add] : []), ...(names.length > 1 ? [remove] : []));
  $("bonus-title").textContent = `Win bonus ${memory.book} shows, in %`;
  const bonus = (memory.bonuses[memory.book] ??= {});
  const fields = BONUS_PICKS.map((n) => el("input", { inputmode: "decimal", oninput: (e) => {
    bonus[n] = e.target.value;
    hints();
    changed();
  } }));
  const hints = () => {
    const known = bonusOf(memory.book);
    fields.forEach((field, i) => (field.placeholder = known[BONUS_PICKS[i]] ?? 0));
  };
  fields.forEach((field, i) => (field.value = bonus[BONUS_PICKS[i]] ?? ""));
  hints();
  $("bonus").replaceChildren(...fields.map((field, i) => el("label", {}, `${BONUS_PICKS[i]} picks`, field)));
}

// The win bonus in percent for every number of picks. The bonus never falls with
// more picks, so an empty field counts as much as the one before it.
function bonusOf(book) {
  const found = {};
  let last = 0;
  for (const n of BONUS_PICKS) {
    const typed = toNumber(memory.bonuses[book]?.[n] ?? "");
    if (typed !== null && typed <= 1000) last = typed;
    if (last) found[n] = last;
  }
  return found;
}

// ---------- the slip ----------

function question() {
  const listed = new Set(board.matches.map((m) => m.id));
  const books = {};
  for (const [book, matches] of Object.entries(memory.books)) {
    books[book] = {};
    for (const [match, typed] of Object.entries(matches)) {
      if (!listed.has(match)) continue;
      books[book][match] = {};
      for (const [outcome, text] of Object.entries(typed)) {
        const odds = toOdds(text);
        if (odds !== null) books[book][match][outcome] = odds;
      }
    }
  }
  return {
    book: memory.book, prices: books[memory.book], books, bonus: bonusOf(memory.book), big: memory.big,
    target: toAmount(memory.target), most: toNumber(memory.picks) ?? 15, count: memory.count, without: [...without],
  };
}

// Typing next to a suggested pick. It counts once you leave the field, so a
// half-typed number is never judged.
function checkField(pick) {
  const key = `${pick.id}#${pick.outcome}`;
  const input = el("input", {
    class: "odds-in",
    inputmode: "decimal",
    autocomplete: "off",
    placeholder: from(pick.from),
    "data-check": key,
    "aria-label": `${memory.book} odds for ${pick.meaning}, ${pick.home} v ${pick.away}. Worth it from ${from(pick.from)}`,
    onchange: () => {
      const inList = $(key);
      if (!input.value.trim()) return;
      (prices()[pick.id] ??= {})[pick.outcome] = input.value;
      if (inList) inList.value = input.value;
      changed(0);
    },
    onkeydown: (e) => {
      if (e.key !== "Enter") return;
      const fields = [...document.querySelectorAll("[data-check]")];
      (fields[fields.indexOf(input) + 1] ?? $("target")).focus();
    },
  });
  const typed = prices()[pick.id]?.[pick.outcome];
  if (typed !== undefined) input.value = typed;
  return el("div", { class: "pay" }, input);
}

const money = (share) => {
  const budget = toAmount(memory.budget);
  return budget ? two(budget * share) : `${(100 * share).toFixed(share < 0.001 ? 2 : 1)}%`;
};

function stakeText(share) {
  const budget = toAmount(memory.budget);
  if (budget ? budget * share < 0.01 : share < 0.0001) return `Stake only the smallest amount ${memory.book} takes.`;
  return `Stake at most ${money(share)}${budget ? "" : " of your betting money"}.`;
}

// While you're getting the code, the tile is a box to tick.
function tile(pick, guide) {
  const kind = pick.tap.length > 2 ? "tap long" : "tap";
  if (!guide?.open) return el("span", { class: kind }, pick.tap);
  const key = keyOf(pick);
  const button = el("button", {
    type: "button", class: kind, "aria-pressed": String(key in guide.done),
    "aria-label": `${pick.meaning}: tapped on ${memory.book}`,
    onclick: () => {
      if (key in guide.done) delete guide.done[key];
      else guide.done[key] = `${pick.meaning} (${pick.home} v ${pick.away})`;
      button.setAttribute("aria-pressed", String(key in guide.done));
      const count = $("ticked");
      if (count) count.textContent = ticked(guide);
      remember();
    },
  }, pick.tap);
  return button;
}

function pickRow(pick, pay, guide) {
  const name = guide?.open ? el("button", { type: "button", class: "copy-name" }, `Copy \u201c${pick.home}\u201d`) : null;
  name?.addEventListener("click", () => copy(pick.home, name));
  return el("li", {}, tile(pick, guide),
    el("div", {}, el("strong", {}, pick.meaning),
      el("small", {}, `${pick.home} v ${pick.away}, ${time(pick.kickoff)}`),
      el("small", {}, `Tap ${pick.tap.replace(" ", "\u00a0")} in the ${pick.market} market`), name),
    pay);
}

const enough = (pick) => pick.odds >= pick.from - 1e-9;
const paid = (pick, ok, ...texts) => el("div", { class: ok ? "pay ok" : "pay" },
  el("span", { class: "num" }, two(pick.odds)), ...texts.map((text) => el("small", {}, text)));

function callOut(kind, title, text) {
  return el("div", { class: "call" }, el("span", { class: `card ${kind}` }), el("h2", {}, title), text ? el("p", {}, text) : null);
}

// How long one slip a day takes to win once, on average.
function wait(days) {
  if (days < 45) return `${Math.round(days)} days`;
  if (days < 540) return `${Math.round(days / 30.4)} months`;
  return `${rough(days / 365)} years`;
}

// The whole set: how likely it is that one of its slips wins, and what that takes.
function setPart(answer, again) {
  const { slips, any } = answer;
  const n = slips.length;
  const least = Math.min(...slips.map((s) => s.pays));
  const open = new Set(slips.flatMap((s) => s.picks.filter((p) => !p.ready).map(keyOf))).size;
  const days = 1 / any;
  const back = least / n;
  return el("section", { class: "set" },
    el("dl", { class: "sum" },
      el("div", {}, el("dt", {}, `${n} slips, each pays at least`), el("dd", {}, total(least))),
      el("div", {}, el("dt", {}, "At least one wins"), el("dd", {}, chanceOf(any)))),
    el("p", { class: "after" }, `Put the same small amount on each. One win pays back ${back < 10 ? back.toFixed(1) : whole(back)} times what all ${n} cost.${days >= 15 ? ` With a set like this every day, that's about once in ${wait(days)}.` : ""}`),
    n < memory.count ? el("p", { class: "after" }, `Only ${n} different slips reach this total right now.`) : null,
    open ? el("p", { class: "after" }, `${plural(open, "pick")} to check for the whole set. Slips share picks, so you type each one once.`) : null,
    el("div", { class: "pager", role: "group", "aria-label": "Slips in this set" }, ...slips.map((s, i) => {
      const code = codeFor(s);
      return el("button", {
        type: "button", "aria-pressed": String(i === current), class: code ? "has-code" : s.state === "bet" ? "ready" : "",
        "aria-label": `Slip ${i + 1}${code ? ", has its code" : s.state === "bet" ? ", pays enough" : ", not checked yet"}`,
        onclick: () => {
          current = i;
          if (memory.guide) memory.guide.done = {}; // the next slip starts empty at the bookmaker
          again();
        },
      }, String(i + 1));
    })));
}

function sum(slip, idea, one = true) {
  const tries = Math.round(1 / slip.chance);
  const back = Math.round(100 + slip.average);
  const about = idea ? "about " : "";
  return [
    el("dl", { class: "sum" },
      el("div", {}, el("dt", {}, `${slip.bonus ? "Pays, with the bonus" : "Total odds"}${idea ? ", about" : ""}`), el("dd", {}, total(slip.pays))),
      el("div", {}, el("dt", {}, "Chance to win"), el("dd", {}, chanceOf(slip.chance)))),
    slip.bonus ? el("p", { class: "after" }, `Odds of ${about}${total(slip.odds)}, plus the win bonus of ${Math.round(100 * slip.bonus)}% for ${slip.picks.length} picks.`) : null,
    ...(one && tries >= 2 && tries <= 40 ? [
      el("div", { class: "tries", "aria-hidden": "true" }, ...Array.from({ length: tries }, () => el("i")))] : []),
    one && tries >= 2 ? el("p", { class: "after" }, `A slip like this wins about 1 time in ${rough(tries)}.${tries >= 15 ? ` With one a day, that's once in ${wait(tries)}.` : ""}`) : null,
    slip.picks.length < 2 ? null : el("p", { class: "after" }, idea
      ? `At average odds it pays back about ${back} for every 100 staked. ${back < 100 ? "Better odds on each pick turn that around." : "Check that yours are as good."}`
      : `On average it pays back about ${back} for every 100 staked, if the chances are right.`),
    bonusHint(slip),
  ].filter(Boolean);
}

// On a long slip the win bonus matters more than anything else you can type.
function bonusHint(slip) {
  if (slip.picks.length < 4 || Object.keys(bonusOf(memory.book)).length) return null;
  return el("p", { class: "after hint" }, `${memory.book}'s win bonus isn't counted yet. On long slips it matters a lot. `,
    el("button", { type: "button", class: "link", onclick: () => {
      document.querySelector(".options").open = true;
      $("bonus-title").scrollIntoView({ block: "start", behavior: "smooth" });
      $("bonus").querySelector("input").focus({ preventScroll: true });
    } }, "Add it"));
}

// Another slip that shares no match with the ones you've seen.
function otherSlip(slip) {
  const go = (act) => () => {
    act();
    memory.guide = null;
    changed(0);
  };
  return el("p", { class: "others" },
    slip ? el("button", { type: "button", class: "link", onclick: go(() => slip.picks.forEach((p) => without.add(p.id))) }, "Show a different slip") : null,
    without.size ? el("button", { type: "button", class: "link", onclick: go(() => without.clear()) }, "Back to the best slip") : null);
}

function saveButton(asked, text, kind = "save") {
  const button = el("button", { type: "button", class: kind, onclick: async () => {
    button.disabled = true;
    try {
      const { saved } = await call("/api/save", asked);
      button.textContent = saved ? "Saved in My results" : "Already in My results";
    } catch (e) {
      button.disabled = false;
      button.textContent = e.message;
    }
  } }, text);
  return button;
}

// ---------- the booking code ----------

const keyOf = (pick) => `${pick.id}#${pick.outcome}`;
const codeFor = (slip, book = memory.book) => {
  const keys = slip.picks.map(keyOf).sort().join();
  return memory.codes.find((c) => c.book === book && c.keys === keys)?.code ?? "";
};
function keepCode(guide) {
  const keys = [...guide.keys].sort().join();
  memory.codes = [{ book: guide.book, keys, code: guide.code },
    ...memory.codes.filter((c) => c.book !== guide.book || c.keys !== keys)].filter((c) => c.code).slice(0, 40);
}
const ticked = (guide) => `${guide.keys.filter((k) => k in guide.done).length} of ${guide.keys.length} ticked`;

// What you've done so far for this slip. It survives a change of picks, so you
// hear what to take off the slip at the bookmaker again.
function guideFor(slip) {
  const old = memory.guide;
  const keys = slip.picks.map(keyOf);
  const guide = old?.book === memory.book ? old : { book: memory.book, open: false, done: {}, keys: [], code: "" };
  const other = guide.keys.join() !== keys.join();
  if (other) guide.code = codeFor(slip);
  if (!guide.open) guide.done = {};
  guide.keys = keys;
  memory.guide = guide;
  if (other && guide.open) remember();
  return guide;
}

// "https://www.betpawa.bj/x" becomes "www.betpawa.bj". Null if it isn't a web address.
function siteOf(text) {
  const host = text.trim().toLowerCase().replace(/^https?:\/\//, "").split(/[/?#]/)[0];
  return /^([a-z0-9-]+\.)+[a-z]{2,}$/.test(host) ? host : null;
}

// A field with a button next to it. `act` returns what is wrong, or nothing.
function ask(props, button, act) {
  const input = el("input", { autocomplete: "off", autocapitalize: "none", spellcheck: "false", ...props });
  const wrong = el("small", { class: "wrong", role: "alert" });
  const go = async () => {
    wrong.textContent = "";
    try {
      await act(input.value);
    } catch (e) {
      wrong.textContent = e.message;
    }
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); go(); }
  });
  return el("div", { class: "asking" }, input, el("button", { type: "button", onclick: go }, button), wrong);
}

const codeBox = (code) => {
  const button = el("button", { type: "button", class: "link" }, "Copy");
  button.addEventListener("click", () => copy(code, button));
  return el("div", { class: "code" }, el("span", { class: "num" }, code), button);
};

function codeStep(slip, answer, asked, guide) {
  const book = memory.book;
  const ready = slip.state === "bet";
  const again = () => {
    remember();
    showSlip(answer, asked);
  };
  if (!guide.open && !guide.code) {
    return [el("button", { type: "button", class: slip.state === "bet" ? "save" : "save plain", onclick: () => {
      guide.open = true;
      again();
      $("code-step").scrollIntoView({ block: "nearest", behavior: "smooth" });
    } }, `Get the ${book} code`)];
  }
  if (guide.code) {
    return [el("section", { class: "get-code", id: "code-step" }, el("h3", {}, `Your ${book} code`), codeBox(guide.code),
      el("p", { class: "after" }, `Enter it on ${book} to get these picks back. It's in My results too.`),
      el("button", { type: "button", class: "link", onclick: () => { guide.code = ""; guide.open = true; keepCode(guide); again(); } }, "Change the code"))];
  }
  const site = memory.sites[book];
  const open = site
    ? el("li", {}, el("div", {}, el("a", { href: `https://${site}`, target: "_blank", rel: "noopener noreferrer", class: "go" }, `Open ${site}`),
      el("button", { type: "button", class: "link", onclick: () => { delete memory.sites[book]; again(); } }, "Change")))
    : el("li", {}, el("div", {}, `Open ${book}. For a link here, type its address once.`,
      ask({ placeholder: book === FIRST_BOOK ? "betpawa.bj" : "address", inputmode: "url", "aria-label": `Web address of ${book}` }, "Keep", (text) => {
        const host = siteOf(text);
        if (!host) throw new Error("That doesn't look like a web address.");
        memory.sites[book] = host;
        again();
      })));
  const off = Object.keys(guide.done).filter((k) => !guide.keys.includes(k)).map((k) =>
    el("li", { class: "off" }, el("div", {}, `Take off ${guide.done[k]}. It's no longer on the slip.`,
      el("button", { type: "button", class: "link", onclick: () => { delete guide.done[k]; again(); } }, "It's off"))));
  const tap = el("li", {}, el("div", {}, ready
    ? "Tap the picks above there, and tick them off here. Check that the odds haven't dropped."
    : "Tap the picks above there, and tick them off here. Type the odds you see: a pick that pays too little is swapped.",
  el("small", { id: "ticked" }, ticked(guide))));
  const get = el("li", {}, el("div", {}, book === FIRST_BOOK ? "Press Booking Code there. Type the code here." : "Get its booking code there. Type it here.",
    ask({ id: "code-in", maxlength: "24", placeholder: "Code", "aria-label": `Booking code from ${book}` }, "Save", async (text) => {
      const code = text.replace(/\s/g, "");
      if (!/^[A-Za-z0-9-]{3,20}$/.test(code)) throw new Error("A booking code has 3 to 20 letters and digits.");
      await call("/api/save", { ...asked, code, only: guide.keys });
      guide.code = code;
      keepCode(guide);
      again();
    })));
  return [el("section", { class: "get-code", id: "code-step" }, el("h3", {}, `Get the ${book} code`),
    el("ol", { class: "steps" }, open, tap, ...off, get),
    ready ? null : el("p", { class: "after" }, "Not every pick is checked yet, so this slip may pay too little."))];
}

function showSlip(answer, asked) {
  const out = [];
  current = Math.min(current, Math.max(answer.slips.length - 1, 0));
  const slip = answer.slips[current];
  const guide = slip ? guideFor(slip) : null;
  const book = memory.book;
  const one = answer.slips.length < 2;
  if (!one) {
    out.push(setPart(answer, () => {
      remember();
      showSlip(answer, asked);
    }));
  }
  if (slip?.state === "bet") {
    const ready = answer.slips.filter((s) => s.state === "bet").length;
    out.push(slip.picks.every(enough)
      ? callOut("bet", "All odds are high enough", `Every pick pays more at ${book} than the engine's fair price.`)
      : callOut("bet", "This slip pays enough", `Some picks pay slightly too little alone. ${book}'s win bonus makes up for it.`),
      el("ul", { class: "picks" }, ...slip.picks.map((p) => pickRow(p, paid(p, true, `${percent(p.chance)} chance`), guide))),
      ...sum(slip, false, one),
      el("p", { class: "stake" }, stakeText(slip.stake)),
      ...codeStep(slip, answer, asked, guide),
      ...(guide.code ? [] : [saveButton({ ...asked, only: guide.keys }, "Save without a code", "save plain")]),
      ...(ready > 1 ? [saveButton(asked, `Save all ${ready} that pay enough`, "save plain")] : []),
      one ? otherSlip(slip) : "",
      el("p", { class: "after" }, "In testing the advantage was small and has shrunk a lot since 2025. Follow saved slips for a while before you stake real money."));
  } else if (slip) {
    const left = slip.picks.filter((p) => !p.ready).length;
    out.push(callOut("idea", `Check ${plural(left, answer.low ? "more pick" : "pick")} on ${book}`,
      answer.low ? "Picks that pay too little are out. The grey number is the lowest odds worth taking."
        : `Type what ${book} shows. The grey number is the lowest odds worth taking.`),
      el("ul", { class: "picks" }, ...slip.picks.map((p) => pickRow(p, p.ready ? paid(p, true, enough(p) ? "pays enough" : "ok with bonus") : checkField(p), guide))),
      ...sum(slip, true, one), ...codeStep(slip, answer, asked, guide), one ? otherSlip(slip) : "");
  } else if (without.size) {
    out.push(callOut("skip", "No other slip reaches that total", "The matches of the slips you've seen are left out."), otherSlip(null));
  } else if (answer.state === "skip") {
    const n = answer.good.length;
    out.push(callOut("skip", "Don't bet today", n
      ? "The good picks don't reach your total, and nothing left to check gets there. You could lower the total."
      : `${book} doesn't pay enough on any of these, and nothing left to check reaches your total.`));
    if (n) out.push(el("ul", { class: "picks" }, ...answer.good.map((p) => pickRow(p, paid(p, true, "pays enough")))));
    const seldom = REACHED.filter(([t]) => t <= asked.target).at(-1);
    out.push(el("p", { class: "after" }, seldom ? `Skipping is normal. In testing, only about ${seldom[1]} match rounds had a slip worth betting at total odds of ${whole(seldom[0])}.` : "Skipping is normal."));
  } else {
    out.push(callOut("skip", "No slip reaches that total", "Lower the total, or come back when more matches are listed."));
  }
  // Keep the field you're in, and what you typed there, when the slip is redrawn.
  const active = document.activeElement?.dataset?.check;
  const draft = document.activeElement?.value;
  $("verdict").replaceChildren(...out);
  if (!active) return;
  const fields = [...document.querySelectorAll("[data-check]")];
  const same = fields.find((f) => f.dataset.check === active);
  if (same) same.value = draft;
  (same ?? fields.find((f) => !f.value))?.focus({ preventScroll: true });
}

function bar(name, share, text, below = false) {
  const line = el("i", below ? { class: "below" } : {});
  line.style.width = `${Math.max(1, 100 * share)}%`;
  return el("div", { class: "bar" }, el("span", {}, name), el("span", {}, line), el("span", { class: "num" }, text));
}

function showSingles(singles, asked) {
  const most = GROWTH.at(-1)[1];
  const books = Object.keys(memory.books).length;
  const left = singles.length
    ? [el("h2", {}, `${plural(singles.length, "good single bet")}`),
      el("p", { class: "quiet" }, "Each one stands alone, at the bookmaker that pays most. Bet them separately: they depend less on luck than a slip."),
      el("ul", { class: "picks" }, ...singles.map((p) => pickRow(p, paid(p, false, p.book, `stake ${money(p.stake)}`)))),
      saveButton({ ...asked, singles: true }, singles.length === 1 ? "Save this bet" : "Save these bets")]
    : [el("h2", {}, "Good single bets"),
      el("p", { class: "quiet" }, "Odds that pay enough on their own show up here, at the bookmaker that pays most. Bet singly, they depend less on luck than a slip."),
      el("p", { class: "quiet" }, books === 1 ? "Add a second bookmaker above to find more of them." : "None yet. Type odds from each bookmaker in the match list.")];
  $("singles").replaceChildren(el("div", { class: "split" }, el("div", {}, ...left),
    el("div", { class: "bars" }, el("h3", {}, "More bookmakers, more good bets"),
      ...GROWTH.map(([n, growth]) => bar(plural(n, "bookmaker"), growth / most, `${growth.toFixed(0)}%`)),
      el("p", { class: "after" }, "Expected growth of the betting money in 2025/26, in testing. Real results swing widely around this, and in 2024/25 they came out slightly below zero."))));
  $("singles").hidden = false;
  $("singles").classList.toggle("later", !singles.length); // nothing to bet: matches first
}

async function update() {
  const mine = ++latest;
  const asked = question();
  const valid = asked.target !== null && asked.target > 1;
  $("target").classList.toggle("bad", !valid);
  $("clear").hidden = !isTyped(prices());
  for (const b of document.querySelectorAll("[data-target]")) {
    b.setAttribute("aria-pressed", String(Number(b.dataset.target) === asked.target));
  }
  if (!valid) {
    $("verdict").replaceChildren(callOut("error", "Enter a total above 1", "For example 5."));
    return;
  }
  try {
    const answer = await call("/api/slip", asked);
    if (mine !== latest) return;
    showMarks(answer.marks);
    showSlip(answer, asked);
    showSingles(answer.singles, asked);
  } catch (e) {
    if (mine === latest) $("verdict").replaceChildren(callOut("error", "That didn't work", e.message));
  }
}

function changed(wait = 500) {
  remember();
  clearTimeout(timer);
  if (board) timer = setTimeout(update, wait);
}

async function load(path, body) {
  $("refresh").disabled = true;
  try {
    board = await call(path, body);
    const listed = new Set(board.matches.map((m) => m.id));
    for (const book of Object.values(memory.books)) {
      for (const id of Object.keys(book)) if (!listed.has(id)) delete book[id];
    }
    useBest();
    remember();
    showMatches();
    await update();
  } catch (e) {
    $("list").replaceChildren();
    $("list").setAttribute("aria-busy", "false");
    $("list-title").textContent = "No matches to show";
    $("verdict").replaceChildren(callOut("error", "There's nothing to bet on", e.message));
  } finally {
    $("refresh").disabled = false;
    $("refresh").textContent = "Refresh";
  }
}

// ---------- results ----------

const signed = (n, digits = 1) => (n > 0 ? "+" : "") + n.toFixed(digits);
const figure = (value, title, text) => el("div", {}, el("span", { class: "num" }, value), el("h3", {}, title), el("p", {}, text));

function addCode(s) {
  const button = el("button", { type: "button", class: "link", onclick: () => {
    const form = ask({ maxlength: "24", placeholder: "Code", "aria-label": "Booking code" }, "Save", async (code) =>
      showResults(await call("/api/code", { slip: s.slip, code })));
    button.replaceWith(form);
    form.querySelector("input").focus();
  } }, "Add its booking code");
  return button;
}

function savedRow(s) {
  const remove = sure(el("button", { type: "button", class: "link" }, "Remove"), "Remove it?", async () => {
    try {
      showResults(await call("/api/remove", { slip: s.slip }));
    } catch (e) {
      remove.textContent = e.message;
    }
  });
  return el("li", { class: "saved" },
    el("span", { class: `card ${{ won: "bet", lost: "skip", pending: "pending" }[s.status]}` }),
    el("div", {}, el("ul", {}, ...s.picks.map((p) => el("li", {}, p))),
      el("p", { class: "quiet" }, `${{ won: "Won", lost: "Lost", pending: "Waiting for the result" }[s.status]}. Chance ${chanceOf(s.chance)}, ${s.book}.`),
      s.code ? codeBox(s.code) : s.status === "pending" ? addCode(s) : null),
    el("div", { class: "side" }, el("span", { class: "num" }, total(s.pays ?? s.odds)), el("br"), remove));
}

// The website keeps everything in this browser, so moving is up to you.
function moving() {
  const store = window.betslipStore;
  if (!store) return null;
  const said = el("p", { class: "after", role: "status" });
  const file = el("input", { type: "file", accept: ".json,application/json", hidden: "", onchange: async () => {
    try {
      const bets = store.load(await file.files[0].text());
      said.textContent = `Loaded, with ${plural(bets, "saved bet")}. One moment…`;
      setTimeout(() => location.reload(), 900);
    } catch (e) {
      said.textContent = e.message;
    }
  } });
  return el("section", { class: "band" }, el("h2", {}, "Another phone or computer"),
    el("p", { class: "quiet" }, "Your bets and odds are kept in this browser only. Save a copy now and then, and load it wherever you want to go on."),
    el("button", { type: "button", class: "link", onclick: () => {
      const link = el("a", { href: URL.createObjectURL(new Blob([store.copy()], { type: "application/json" })), download: "betslip-copy.json" });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      said.textContent = "Saved as betslip-copy.json.";
    } }, "Save a copy"), " ",
    el("button", { type: "button", class: "link", onclick: () => file.click() }, "Load a copy"), file, said);
}

function showResults({ compare, judge, slips, news }) {
  const done = slips.filter((s) => s.status !== "pending");
  const profit = done.reduce((total, s) => total + s.profit, 0);
  const figures = [];
  if (done.length) {
    figures.push(figure(signed(profit, 2), "stakes won or lost",
      `${done.filter((s) => s.status === "won").length} of ${done.length} won, ${done.reduce((n, s) => n + s.chance, 0).toFixed(1)} expected.${done.length < 200 ? " Mostly luck so far." : ""}`));
  }
  if (judge.picks) {
    figures.push(figure(signed(judge.value), "value per 100 staked",
      `Your good picks against the odds at kick-off, on ${plural(judge.picks, "pick")}${judge.margin === null ? "" : `, give or take ${judge.margin.toFixed(1)}`}.${judge.enough ? "" : " Wait for at least 100."}`));
  }
  const waiting = slips.length - done.length;
  const top = figures.length ? [el("h1", {}, "How it's going"), el("div", { class: "figures" }, ...figures)]
    : [el("h1", {}, waiting ? `${plural(waiting, "bet")} waiting for a result` : "Nothing to show yet"),
      el("p", {}, "Results come in about twice a week. Then you'll see here what your bets made, and whether your picks beat the odds at kick-off. That second number tells you far sooner than profit if this works."),
      el("button", { type: "button", class: "save", onclick: () => openPage("slip") }, "Type in some odds")];
  const widest = Math.max(...compare.map((b) => Math.abs(b.gap)), 1);
  const few = compare.some((b) => !b.enough);
  $("page-results").replaceChildren(el("div", { class: "pitch" }, ...top),
    el("section", { class: "band" }, el("div", { class: "split" },
      el("div", {}, el("h2", {}, "Which bookmaker pays best"),
        el("p", { class: "quiet" }, compare.length ? `Odds you typed against the average bookmaker.${few ? " It takes about 50 odds per bookmaker for a fair picture." : ""}`
          : "Type odds from your bookmakers, good or bad. This compares each one with the average.")),
      compare.length ? el("div", { class: "bars" }, ...compare.map((b) =>
        bar(`${b.book} (${b.prices})`, Math.abs(b.gap) / widest, `${signed(b.gap)}%`, b.gap < 0))) : null),
    news ? el("p", { class: "after" }, news) : null),
    el("section", { class: "band" }, el("h2", {}, "Saved bets"),
      slips.length ? el("ul", {}, ...slips.map(savedRow)) : el("p", { class: "quiet" }, "None yet. When a slip is good enough, you can save it.")),
    moving() ?? "");
}

async function openPage(name) {
  for (const page of ["slip", "results"]) {
    $(`page-${page}`).hidden = page !== name;
    if (page === name) $(`tab-${page}`).setAttribute("aria-current", "page");
    else $(`tab-${page}`).removeAttribute("aria-current");
  }
  window.scrollTo(0, 0);
  if (name !== "results") return;
  try {
    showResults(await call("/api/history"));
  } catch (e) {
    $("page-results").replaceChildren(el("div", { class: "pitch" }, el("h1", {}, "Your results can't be shown"), el("p", {}, e.message)));
  }
}

// ---------- start ----------

function fillIn() {
  for (const id of ["target", "budget", "picks"]) $(id).value = memory[id];
  $("big").checked = memory.big;
  showBooks();
}

// Something came in from the database: another device, or a new match list.
function fromElsewhere(what) {
  if (document.activeElement?.matches("input")) { // never pull a field away while you type
    document.activeElement.addEventListener("blur", () => setTimeout(() => fromElsewhere(what)), { once: true });
  } else if (what === "matches" || !board) {
    load("/api/matches");
  } else {
    fillIn();
    useBest();
    showMatches();
    update();
  }
}

async function start() {
  if (phone) {
    $("refresh").hidden = true;
    $("updated").hidden = false;
    const slow = setTimeout(() => $("verdict").replaceChildren(callOut("error", "Still loading",
      "Your matches can't be reached yet. Check the connection. This page keeps trying.")), 10000);
    try {
      await phone.start(memory, fromElsewhere, (text) => {
        $("trouble").textContent = text;
        $("trouble").hidden = !text;
      });
    } catch (e) {
      $("list").setAttribute("aria-busy", "false");
      $("list-title").textContent = "No matches to show";
      return $("verdict").replaceChildren(callOut("error", "This page can't open your data", e.message));
    } finally {
      clearTimeout(slow);
    }
    // Back from the bookmaker's app: take out matches that have started.
    document.addEventListener("visibilitychange", () => {
      const started = board?.matches.some((m) => new Date(m.kickoff) < Date.now());
      if (!document.hidden && started) fromElsewhere("matches");
    });
  }
  fillIn();
  await load("/api/matches");
}

for (const id of ["target", "budget", "picks"]) {
  $(id).addEventListener("input", (e) => {
    memory[id] = e.target.value;
    without.clear();
    current = 0;
    if (id === "picks") memory.auto = false;
    if (board) useBest();
    if (board) showLadder();
    changed();
  });
}
for (const b of document.querySelectorAll("[data-count]")) {
  b.addEventListener("click", () => {
    memory.count = Number(b.dataset.count);
    memory.auto = false;
    without.clear();
    current = 0;
    if (board) showLadder();
    changed(0);
  });
}
$("big").addEventListener("change", (e) => {
  memory.big = e.target.checked;
  memory.auto = false;
  if (board) showMatches();
  changed();
});
for (const b of document.querySelectorAll("[data-target]")) {
  b.addEventListener("click", () => {
    memory.target = $("target").value = b.dataset.target;
    without.clear();
    current = 0;
    if (board) useBest();
    if (board) showLadder();
    changed(0);
  });
}
$("settings").addEventListener("submit", (e) => e.preventDefault());
$("clear").addEventListener("click", () => {
  memory.books[memory.book] = {};
  showMatches();
  changed(0);
});
$("refresh").addEventListener("click", () => {
  $("refresh").textContent = "Refreshing…";
  load("/api/refresh", {});
});
$("tab-slip").addEventListener("click", () => openPage("slip"));
$("tab-results").addEventListener("click", () => openPage("results"));
start();
