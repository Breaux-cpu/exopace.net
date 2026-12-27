/* Public-page username check for the Investigate panel.
   One name at a time. GitHub and Wikimedia only, via same-origin /api/social.
   Rejects email addresses, phone-shaped strings, and lists.
   Does not accept a URL to fetch, does not store a server-side watch list,
   and does not look up private networks.
   Works in the browser (window.EXO_SOCIAL) and in Node tests (module.exports). */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_SOCIAL = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var NOTE = "Public pages only. GitHub and Wikimedia. Nothing is stored on the server, and a result is not a location for a person.";
  var SERVICES = ["github", "wikimedia"];

  function username(raw) {
    if (raw == null) return { ok: false, error: "Enter one public username." };
    var s = String(raw).trim();
    if (!s) return { ok: false, error: "Enter one public username." };
    if (s.length > 39) return { ok: false, error: "Usernames here are 39 characters or fewer." };
    if (/[@\s,;/\\?#%]/.test(s) || s.indexOf("..") !== -1) {
      return { ok: false, error: "One username only. Email addresses, phone numbers, and lists are not checked." };
    }
    if (/^\d{7,}$/.test(s)) return { ok: false, error: "That looks like a phone number. Phone numbers are not checked." };
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(s)) {
      return { ok: false, error: "Use letters, numbers, and single hyphens. No leading or trailing hyphen." };
    }
    return { ok: true, username: s };
  }

  function path(user) {
    var got = username(user);
    if (!got.ok) return got;
    return { ok: true, username: got.username, path: "/api/social?u=" + encodeURIComponent(got.username) };
  }

  return { NOTE: NOTE, SERVICES: SERVICES, username: username, path: path };
});
