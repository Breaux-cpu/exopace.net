/* Mission-sheet stub for Investigate.
   Reconstructed from the working tree: the panel itself is assets/exo-investigate.js.
   Phone layout parks #exo-investigate into [data-slot="investigate"] when the
   operator opens data-mi="investigate". This file only asks Mission to rescan
   after the panel node exists. It does not upload a file, choose a URL, or track. */
(function () {
  "use strict";
  function poke() {
    if (window.EXO_MISSION && typeof window.EXO_MISSION.rescan === "function") {
      window.EXO_MISSION.rescan();
    }
  }
  if (typeof document === "undefined") return;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", poke);
  else poke();
  setTimeout(poke, 500);
})();
