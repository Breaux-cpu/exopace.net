import { epochAgeDays, feedState, LIVE_DAYS } from "./exo-watch.js";
import "./exo-tle.js?v=1";

const MARK = " · NOT EXACT";

export function catalogFeed(text, now = Date.now()) {
  const lines = String(text || "").split(/\r?\n/);
  let age = null;
  let sawLine = false;
  for (const line of lines) {
    if (!line.startsWith("1 ")) continue;
    sawLine = true;
    const rowAge = epochAgeDays(line, now);
    if (rowAge == null) continue;
    const norad = line.slice(2, 7).trim();
    if (norad === "25544") return { state: feedState(rowAge), age: rowAge };
    if (age == null || rowAge < age) age = rowAge;
  }
  if (!sawLine || age == null) return { state: "ERROR", age: null };
  return { state: feedState(age), age };
}

// "under 1 hour old", "14 hours old", "3 days old": whole units, no decimals.
export function ageWords(age) {
  if (age == null || !Number.isFinite(age) || age < 0) return "of unknown age";
  const hours = age * 24;
  if (hours < 1) return "under 1 hour old";
  if (hours < 36) { const h = Math.round(hours); return h === 1 ? "1 hour old" : `${h} hours old`; }
  const d = Math.round(age);
  return `${d} days old`;
}

// When the orbit data stops being good: LIVE_DAYS after the epoch it was computed from.
export function staleAt(age, now = Date.now()) {
  if (age == null || !Number.isFinite(age)) return null;
  return new Date(now - age * 86400000 + LIVE_DAYS * 86400000);
}

function when(date) {
  try {
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  }
}

export function feedLabel(state, age) {
  if (state === "ERROR" || age == null || !Number.isFinite(age)) return "ORBIT DATA DID NOT LOAD";
  // Say how old the orbit elements are instead of calling cached data LIVE.
  const old = ageWords(age).toUpperCase();
  return state === "STALE" ? `ORBIT DATA OUT OF DATE · ${old}` : `ORBIT DATA ${old}`;
}

// The longer line in the selection card, shown on every screen size (the chip is hidden on phones).
export function orbitNote(state, age, now = Date.now()) {
  if (state === "ERROR" || age == null || !Number.isFinite(age)) return "did not load · reload the page; pass times need it";
  if (state === "STALE") return `out of date: ${ageWords(age)} · pass times and positions may be off by minutes`;
  return `${ageWords(age)} · good until ${when(staleAt(age, now))}`;
}

function bare(text) {
  return String(text || "").replace(/ · NOT EXACT$/, "");
}

function isFeedChip(text) {
  return /^(FEED|ORBITS|ORBIT DATA)\b/.test(bare(text));
}

export function paintFeed(root, result) {
  const label = feedLabel(result.state, result.age);
  const inexact = result.state === "STALE" || result.state === "ERROR";
  for (const node of root.querySelectorAll("span.chip")) {
    if (!isFeedChip(node.textContent)) continue;
    if (node.textContent !== label) node.textContent = label;
    if (node.classList) {
      if (result.state === "ERROR" || result.state === "STALE") node.classList.add("err");
      else node.classList.remove("err");
    }
    if (node.setAttribute) node.setAttribute("title", "Orbit data (Celestrak) " + orbitNote(result.state, result.age));
  }
  const notes = root.querySelectorAll("[data-exo-orbit]");
  for (const node of notes || []) {
    const text = orbitNote(result.state, result.age);
    if (node.textContent !== text) node.textContent = text;
    const bad = result.state === "STALE" || result.state === "ERROR";
    if (node.classList) {
      if (bad) node.classList.add("orbit-bad");
      else node.classList.remove("orbit-bad");
    }
  }
  for (const node of root.querySelectorAll(".passlist .pt, span")) {
    const text = bare(node.textContent);
    if (!/^AOS\b|^LOS T-|^rises in |^overhead · sets in |^Next pass /.test(text)) continue;
    const next = inexact ? text + MARK : text;
    if (node.textContent !== next) node.textContent = next;
  }
}

async function readCatalog() {
  try {
    // /api/tle first, the committed snapshot if that fails. The age comes from the epochs in the text, so it is the true age of the copy used.
    const loader = globalThis.EXO_TLE;
    if (loader) return catalogFeed((await loader.fetchGroup("stations")).text);
    const response = await fetch("/tle/stations.txt", { cache: "no-store" });
    if (!response.ok) return { state: "ERROR", age: null };
    return catalogFeed(await response.text());
  } catch {
    return { state: "ERROR", age: null };
  }
}

export function startFeed(doc) {
  let result = { state: "ERROR", age: null };
  let queued = false;
  const paint = () => {
    queued = false;
    paintFeed(doc, result);
  };
  const schedule = () => {
    if (queued) return;
    queued = true;
    const view = doc.defaultView;
    if (view && view.requestAnimationFrame) view.requestAnimationFrame(paint);
    else paint();
  };
  const observer = new MutationObserver(schedule);
  observer.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });
  const refresh = () => readCatalog().then((next) => {
    result = next;
    schedule();
  });
  refresh();
  // A page left open keeps an honest age: re-read the catalog every hour.
  const view = doc.defaultView;
  if (view && view.setInterval) view.setInterval(refresh, 3600000);
  return observer;
}

if (typeof document !== "undefined") startFeed(document);
