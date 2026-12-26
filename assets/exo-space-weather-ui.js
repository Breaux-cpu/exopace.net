/* Space weather readout wiring for /mission/ (status pill button + details panel) and /system/ (status row).
   Markup is in the HTML from first paint, so filling it in never shifts the layout. Fetch is deferred until idle. */
(function () {
  var WX = window.EXO_SPACE_WX;
  if (!WX) return;
  var last = null;
  var inflight = null;

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
    inflight = fetch("/api/space-weather", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        inflight = null;
        last = WX.describe(data, Date.now());
        last.raw = data;
        paint();
        return last;
      });
    return inflight;
  }

  function setText(el, text) { if (el && el.textContent !== text) el.textContent = text; }

  /* —— Mission pill —— */
  var btn = document.getElementById("exo-swx");
  var panel = document.getElementById("exo-swx-panel");
  function paintMission() {
    if (!btn || !last) return;
    btn.textContent = "";
    var full = document.createElement("span");
    full.className = "exo-swx-full";
    full.textContent = last.pill;
    var shortL = document.createElement("span");
    shortL.className = "exo-swx-short";
    shortL.setAttribute("aria-hidden", "true");
    shortL.textContent = last.level === "unavailable" ? "SWX —" : "Kp " + WX.fmtKp(last.raw && last.raw.kp);
    btn.appendChild(full);
    btn.appendChild(shortL);
    btn.setAttribute("data-level", last.level);
    btn.setAttribute("aria-label", last.pill + " · Space weather: " + last.line + ". Show details");
    btn.title = last.line;
    if (panel) {
      var body = panel.querySelector(".exo-swx-body");
      if (body) {
        body.textContent = "";
        last.detail.forEach(function (d) {
          var p = document.createElement("p");
          p.textContent = d;
          body.appendChild(p);
        });
      }
    }
  }
  function placePanel() {
    if (!panel || !btn) return;
    var pill = document.getElementById("exo-pill");
    var r = (pill || btn).getBoundingClientRect();
    panel.style.top = Math.round(r.bottom + 4) + "px";
  }
  function openPanel(open) {
    if (!panel || !btn) return;
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) placePanel();
  }
  if (btn && panel) {
    btn.addEventListener("click", function () { openPanel(panel.hidden); });
    panel.addEventListener("click", function (e) {
      if (e.target && e.target.closest && e.target.closest(".exo-swx-close")) { openPanel(false); btn.focus(); }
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
  }

  /* —— System row —— */
  var sys = document.getElementById("sys-swx");
  function paintSystem() {
    if (!sys || !last) return;
    setText(sys, last.line);
    sys.setAttribute("data-level", last.level);
  }

  function paint() { paintMission(); paintSystem(); }

  function start() {
    load();
    setInterval(function () { if (!document.hidden) load(); }, 5 * 60 * 1000);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && last && last.raw) { last = Object.assign(WX.describe(last.raw, Date.now()), { raw: last.raw }); paint(); }
    });
  }
  if (sys) {
    /* /system/: "Check again" re-reads this row too. */
    var re = document.getElementById("sys-recheck");
    if (re) re.addEventListener("click", function () { load(); });
    start();
  } else if (btn) {
    var idle = window.requestIdleCallback || function (fn) { return setTimeout(fn, 1500); };
    if (document.readyState === "complete") idle(start, { timeout: 4000 });
    else window.addEventListener("load", function () { idle(start, { timeout: 4000 }); });
  }
  window.EXO_SPACE_WX_RELOAD = load;
})();
