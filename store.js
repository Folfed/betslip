"use strict";

// The website has no server and no account. This file gives phone.js the
// database it expects:
//
//   board/...  the match list and recent results, fetched from the data folder
//   mine/...   what you type and save, kept in this browser only

window.betslipStore = (() => {
  const MINE = "betslip-mine";
  const COPY = "betslip-board"; // the last list, for when there is no connection
  const AGAIN = 10 * 60 * 1000; // ms before the list is fetched again
  const LISTS = { "board/matches": "data/matches.json", "board/results": "data/results.json" };
  const OK = /^mine\/(settings|odds\/matches\/[^/]+|saved\/slips\/[^/]+)$/;
  const meta = { fromCache: false };
  const watchers = new Set();
  const lists = {};
  let fetched = 0;

  const parse = (text) => {
    try {
      const all = JSON.parse(text);
      return all && typeof all === "object" && !Array.isArray(all) ? all : {};
    } catch {
      return {};
    }
  };
  const mine = () => parse(localStorage.getItem(MINE));
  const tell = () => watchers.forEach((w) => w());
  function keep(all) {
    localStorage.setItem(MINE, JSON.stringify(all));
    setTimeout(tell);
  }

  async function fetchLists() {
    fetched = Date.now();
    const got = await Promise.all(Object.entries(LISTS).map(async ([path, file]) => {
      const answer = await fetch(file, { cache: "no-cache" });
      if (!answer.ok) throw new Error(`${file}: ${answer.status}`);
      return [path, await answer.json()];
    }));
    Object.assign(lists, Object.fromEntries(got));
    try {
      localStorage.setItem(COPY, JSON.stringify(lists));
    } catch { /* only a copy */ }
  }

  const ready = fetchLists().catch(() => Object.assign(lists, parse(localStorage.getItem(COPY))));

  async function freshen() {
    if (document.hidden || Date.now() - fetched < AGAIN) return;
    await fetchLists().then(tell, () => { fetched = 0; }); // tried again next time
  }
  document.addEventListener("visibilitychange", freshen);
  setInterval(freshen, AGAIN);
  window.addEventListener("storage", (e) => e.key === MINE && tell()); // another tab
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear it

  const snapshot = (path, data) => ({
    id: path.split("/").pop(), exists: data !== undefined, data: () => structuredClone(data), metadata: meta,
  });

  const doc = (path) => ({
    set: async (data) => keep({ ...mine(), [path]: data }),
    update: async (data) => {
      const all = mine();
      if (all[path]) keep({ ...all, [path]: { ...all[path], ...data } });
    },
    delete: async () => {
      const { [path]: gone, ...rest } = mine();
      keep(rest);
    },
    onSnapshot: async (next, fail) => {
      let last;
      const look = () => {
        const data = path in LISTS ? lists[path] : mine()[path];
        const text = JSON.stringify(data) ?? "";
        if (text === last) return;
        last = text;
        next(snapshot(path, data));
      };
      if (path in LISTS) await ready;
      if (path in LISTS && !lists[path]) return fail({ code: "offline" });
      watchers.add(look);
      look();
    },
  });

  const collection = (path) => {
    const query = {
      orderBy: () => query,
      limit: () => query,
      onSnapshot: (next) => {
        let before = null;
        const look = () => {
          const now = new Map(Object.entries(mine()).filter(([k]) => k.startsWith(`${path}/`)).map(([k, v]) => [k, JSON.stringify(v)]));
          const news = [];
          for (const [k, text] of now) {
            if (before?.get(k) !== text) news.push({ type: before?.has(k) ? "modified" : "added", doc: snapshot(k, JSON.parse(text)) });
          }
          for (const k of before?.keys() ?? []) if (!now.has(k)) news.push({ type: "removed", doc: snapshot(k) });
          const first = !before;
          before = now;
          if (first || news.length) next({ size: now.size, docChanges: () => news, metadata: meta });
        };
        watchers.add(look);
        setTimeout(look);
      },
    };
    return query;
  };

  // Everything of yours as text, to take to another phone or computer.
  const copy = () => JSON.stringify({ betslip: 1, mine: mine() });
  function load(text) {
    const { betslip, mine: theirs } = parse(text);
    const found = Object.entries(theirs && typeof theirs === "object" ? theirs : {})
      .filter(([path, data]) => OK.test(path) && data && typeof data === "object" && !Array.isArray(data));
    if (betslip !== 1 || !found.length) throw new Error("That isn't a copy from this page.");
    localStorage.setItem(MINE, JSON.stringify({ ...mine(), ...Object.fromEntries(found) }));
    return found.filter(([path]) => path.startsWith("mine/saved/")).length;
  }

  return { doc, collection, copy, load };
})();
