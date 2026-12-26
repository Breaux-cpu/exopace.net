/* Tactical ? Keyboard Shortcuts Help Overlay for /mission/.
   Accessible modal dialog (role="dialog", aria-modal="true", Esc close, focus trap & restore). */
(function () {
  "use strict";

  var SHORTCUTS = [
    ["Ctrl+K / Cmd+K", "Open command palette"],
    ["/", "Open command palette (when not typing)"],
    ["?", "Toggle keyboard shortcuts help"],
    ["Esc", "Close open drawer, panel, or dialog"],
    ["Tab / Shift+Tab", "Move focus between Mission controls"],
    ["Enter / Space", "Activate focused control or lock target"],
  ];

  function isTyping(target) {
    if (!target || !target.closest) return false;
    return !!target.closest("input, textarea, select, [contenteditable='true']");
  }

  function boot() {
    if (typeof document === "undefined") return;
    var btn = document.getElementById("exo-pill-help");
    var backdrop = document.getElementById("exo-help-backdrop");
    var dialog = document.getElementById("exo-help-dialog");
    var closeBtn = dialog ? dialog.querySelector(".exo-help-close") : null;
    var listEl = dialog ? dialog.querySelector(".exo-help-list") : null;
    if (!backdrop || !dialog || !closeBtn) return;

    if (listEl && !listEl.children.length) {
      SHORTCUTS.forEach(function (row) {
        var dt = document.createElement("dt");
        var kbd = document.createElement("kbd");
        kbd.textContent = row[0];
        dt.appendChild(kbd);
        var dd = document.createElement("dd");
        dd.textContent = row[1];
        listEl.appendChild(dt);
        listEl.appendChild(dd);
      });
    }

    var lastFocus = null;

    function isOpen() {
      return !backdrop.hidden;
    }

    function setOpen(open) {
      if (open === isOpen()) return;
      if (open) {
        lastFocus = document.activeElement && typeof document.activeElement.focus === "function"
          ? document.activeElement
          : btn;
        backdrop.hidden = false;
        if (btn) btn.setAttribute("aria-expanded", "true");
        closeBtn.focus();
      } else {
        backdrop.hidden = true;
        if (btn) btn.setAttribute("aria-expanded", "false");
        if (lastFocus && typeof lastFocus.focus === "function") {
          try { lastFocus.focus(); } catch (e) { /* ignore */ }
        }
        lastFocus = null;
      }
    }

    if (btn) {
      btn.addEventListener("click", function () {
        setOpen(!isOpen());
      });
    }

    closeBtn.addEventListener("click", function () {
      setOpen(false);
    });

    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) setOpen(false);
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && isOpen()) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        return;
      }
      if (e.key === "Tab" && isOpen()) {
        var focusables = dialog.querySelectorAll("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])");
        if (!focusables.length) return;
        var first = focusables[0];
        var last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
        return;
      }
      if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
        e.preventDefault();
        setOpen(!isOpen());
      }
    });

    window.EXO_SHORTCUTS = {
      open: function () { setOpen(true); },
      close: function () { setOpen(false); },
      isOpen: isOpen,
    };
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
    else boot();
  }
})();
