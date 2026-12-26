/* Conjunction wiring for /mission/ (CONJ button in the status strip + watchlist panel) and /system/ (status row).
   Markup is in the HTML from first paint, so filling it in never shifts the layout. Fetch is deferred until idle.
   Click-to-lock: a NORAD can be locked when it is in the orbit catalog Mission loads (stations, visual, weather GP JSON). */
(function () {
  var C = window.EXO_CONJ;
  if (!C) return;
  var last = null;
  var inflight = null;
  var catalog = null;
  var catalogPromise = null;
  var note = "";

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 15000) : null;
    inflight = fetch("/api/conjunctions", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        inflight = null;
        last = C.describe(data, Date.now());
        last.raw = data;
        paint();
        return last;
      });
    return inflight;
  }

  function setText(el, text) { if (el && el.textContent !== text) el.textContent = text; }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  /* —— Loaded catalog —— */
  function loadCatalog() {
    if (catalogPromise) return catalogPromise;
    var T = window.EXO_TLE;
    if (!T || !T.fetchGroupJson) { catalog = null; return Promise.resolve(null); }
    catalogPromise = Promise.all(["stations", "visual", "weather"].map(function (g) {
      return T.fetchGroupJson(g).then(function (r) { return (r && r.rows) || []; }, function () { return null; });
    })).then(function (groups) {
      if (groups.every(function (g) { return g == null; })) { catalog = null; return null; }
      var set = {};
      groups.forEach(function (rows) {
        (rows || []).forEach(function (r) {
          var id = r && (r.NORAD_CAT_ID != null ? r.NORAD_CAT_ID : r.norad);
          if (id != null && id !== "") set[String(id).trim()] = r.OBJECT_NAME || r.name || "";
        });
      });
      catalog = set;
      paintMission();
      return set;
    });
    return catalogPromise;
  }
  function inCatalog(n) { return !!(catalog && Object.prototype.hasOwnProperty.call(catalog, String(n))); }

  function lockNorad(n, name) {
    if (!inCatalog(n)) return false;
    var url = "/mission/?lock=" + encodeURIComponent(n);
    /* Full navigation so the Mission bundle reads ?lock= exactly as it does for a shared link. */
    window.location.assign(url);
    return true;
  }

  /* —— Mission button + panel —— */
  var btn = document.getElementById("exo-conj");
  var panel = document.getElementById("exo-conj-panel");

  function lockButton(ev, which) {
    var n = which === 1 ? ev.norad1 : ev.norad2;
    var name = which === 1 ? ev.name1 : ev.name2;
    var b = el("button", "exo-conj-lock");
    b.type = "button";
    b.setAttribute("data-norad", n);
    var label = "LOCK " + n;
    b.appendChild(el("span", "exo-conj-lock-name", name));
    b.appendChild(el("span", "exo-conj-lock-id", label));
    if (catalog && !inCatalog(n)) {
      b.disabled = true;
      b.setAttribute("aria-disabled", "true");
      b.title = name + " (" + n + ") is not in the loaded catalog";
    } else {
      b.title = "Lock " + name + " (" + n + ") on the globe";
    }
    return b;
  }

  function paintMission() {
    if (!btn || !last) return;
    btn.textContent = "";
    btn.appendChild(el("span", "exo-conj-full", last.pill));
    var shortL = el("span", "exo-conj-short", last.short);
    shortL.setAttribute("aria-hidden", "true");
    btn.appendChild(shortL);
    btn.setAttribute("data-level", last.level);
    /* Accessible name starts with both visible labels so voice control matches (WCAG 2.5.3). */
    btn.setAttribute("aria-label", last.pill + (last.short !== last.pill ? " " + last.short : "") + " · Conjunctions: " + last.line + ". Show close-approach watchlist");
    btn.title = "CelesTrak SOCRATES close approaches · " + last.line;
    if (!panel) return;
    setText(panel.querySelector(".exo-conj-sum"), last.summary);
    var list = panel.querySelector(".exo-conj-list");
    if (!list) return;
    list.textContent = "";
    if (!last.events.length) {
      list.appendChild(el("li", "exo-conj-empty", "No conjunction data right now. It retries every 15 minutes."));
      return;
    }
    var now = Date.now();
    last.events.forEach(function (ev) {
      var sev = C.severity(ev.minRangeKm);
      var li = el("li", "exo-conj-item");
      li.setAttribute("data-sev", sev.toLowerCase());
      var top = el("div", "exo-conj-top");
      var badge = el("span", "exo-conj-sev", sev);
      var range = el("span", "exo-conj-range", C.fmtKm(ev.minRangeKm));
      var cd = el("span", "exo-conj-cd", C.countdown(ev.tcaMs, now));
      cd.setAttribute("data-tca", String(ev.tcaMs));
      top.appendChild(badge);
      top.appendChild(range);
      top.appendChild(cd);
      li.appendChild(top);
      var objs = el("div", "exo-conj-objs");
      objs.appendChild(lockButton(ev, 1));
      objs.appendChild(el("span", "exo-conj-x", "×"));
      objs.appendChild(lockButton(ev, 2));
      li.appendChild(objs);
      var tcaTxt = "";
      try { tcaTxt = new Date(ev.tcaMs).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch (e) { tcaTxt = ev.tca; }
      var meta = "rel " + Number(ev.relVelKmS).toFixed(2) + " km/s · max prob " + C.fmtProb(ev.maxProb) + " · TCA " + tcaTxt;
      if (catalog) {
        var missing = [1, 2].filter(function (w) { return !inCatalog(w === 1 ? ev.norad1 : ev.norad2); }).map(function (w) { return w === 1 ? ev.norad1 : ev.norad2; });
        if (missing.length) meta += " · " + missing.join(" & ") + " not in the loaded catalog";
      }
      li.appendChild(el("div", "exo-conj-meta", meta));
      list.appendChild(li);
    });
    if (note) list.appendChild(el("li", "exo-conj-empty", note));
  }

  function tickCountdowns() {
    if (!panel || panel.hidden) return;
    var now = Date.now();
    panel.querySelectorAll(".exo-conj-cd").forEach(function (n) {
      setText(n, C.countdown(Number(n.getAttribute("data-tca")), now));
    });
  }

  function placePanel() {
    if (!panel || !btn) return;
    var pill = document.getElementById("exo-pill");
    var r = (pill || btn).getBoundingClientRect();
    panel.style.top = Math.round(r.bottom + 4) + "px";
    panel.style.maxHeight = Math.max(160, Math.round(window.innerHeight - r.bottom - 12)) + "px";
  }
  function closeOthers() {
    ["exo-swx-panel", "exo-seis-panel"].forEach(function (id) {
      var p = document.getElementById(id);
      if (p && !p.hidden) {
        p.hidden = true;
        var b = document.getElementById(id === "exo-swx-panel" ? "exo-swx" : "exo-seis");
        if (b) b.setAttribute("aria-expanded", "false");
      }
    });
  }
  function openPanel(open) {
    if (!panel || !btn) return;
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      placePanel();
      closeOthers();
      if (!last) load();
      loadCatalog();
      tickCountdowns();
    }
  }
  if (btn && panel) {
    btn.addEventListener("click", function () { openPanel(panel.hidden); });
    panel.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest(".exo-conj-close")) { openPanel(false); btn.focus(); return; }
      var lk = t.closest(".exo-conj-lock");
      if (lk && !lk.disabled) {
        var n = lk.getAttribute("data-norad");
        if (!catalog) {
          note = "Checking the loaded catalog…";
          paintMission();
          loadCatalog().then(function () {
            note = "";
            if (!lockNorad(n)) { note = n + " is not in the loaded catalog, so it cannot be locked here."; paintMission(); }
          });
          return;
        }
        if (!lockNorad(n)) { note = n + " is not in the loaded catalog, so it cannot be locked here."; paintMission(); }
      }
    });
    ["exo-swx", "exo-seis"].forEach(function (id) {
      var other = document.getElementById(id);
      if (other) other.addEventListener("click", function () { if (!panel.hidden) openPanel(false); });
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !panel.hidden) { openPanel(false); btn.focus(); }
    });
    document.addEventListener("pointerdown", function (e) {
      if (panel.hidden) return;
      if (panel.contains(e.target) || btn.contains(e.target)) return;
      openPanel(false);
    }, true);
    window.addEventListener("resize", function () { if (!panel.hidden) placePanel(); });
    setInterval(tickCountdowns, 1000);
  }

  /* —— System row —— */
  var sys = document.getElementById("sys-conj");
  function paintSystem() {
    if (!sys || !last) return;
    setText(sys, last.line);
    sys.setAttribute("data-level", last.level);
  }
  function paint() { paintMission(); paintSystem(); }

  function start() {
    load();
    setInterval(function () { if (!document.hidden) load(); }, 15 * 60 * 1000);
  }
  if (sys) {
    var re = document.getElementById("sys-recheck");
    if (re) re.addEventListener("click", function () { load(); });
    start();
  } else if (btn) {
    var idle = window.requestIdleCallback || function (fn) { return setTimeout(fn, 1500); };
    if (document.readyState === "complete") idle(start, { timeout: 4000 });
    else window.addEventListener("load", function () { idle(start, { timeout: 4000 }); });
  }
  window.EXO_CONJ_RELOAD = load;
})();
