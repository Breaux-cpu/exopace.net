// TLE and GP JSON (OMM) parsing and validation shared by scripts/tle-refresh.mjs,
// the /api/tle/<group> Pages Function, and the exopace-tle-cron Worker.
// Pure: no Node or Worker APIs, so all three can import it. Change a rule here and all change.

export const GROUPS = ["stations", "visual", "weather"];

export const GP_NUMERIC_FIELDS = [
  "MEAN_MOTION",
  "ECCENTRICITY",
  "INCLINATION",
  "RA_OF_ASC_NODE",
  "ARG_OF_PERICENTER",
  "MEAN_ANOMALY",
  "BSTAR",
  "MEAN_MOTION_DOT",
  "MEAN_MOTION_DDOT",
];

export function checksumOk(line) {
  let sum = 0;
  for (const ch of line.slice(0, 68)) {
    if (ch >= "0" && ch <= "9") sum += Number(ch);
    else if (ch === "-") sum += 1;
  }
  return String(sum % 10) === line[68];
}

// Parse Celestrak 3-line TLE text into [{name, l1, l2}], throwing on any malformed record.
export function parseTle(text) {
  const lines = String(text).replace(/\r/g, "").split("\n").map((l) => l.trimEnd()).filter((l) => l.length);
  if (lines.length % 3 !== 0) throw new Error("line count is not a multiple of 3");
  const out = [];
  for (let i = 0; i < lines.length; i += 3) {
    const [name, l1, l2] = [lines[i], lines[i + 1], lines[i + 2]];
    if (!l1.startsWith("1 ") || !l2.startsWith("2 ")) throw new Error("bad record near " + name);
    if (l1.length !== 69 || l2.length !== 69) throw new Error("bad line length near " + name);
    if (!checksumOk(l1) || !checksumOk(l2)) throw new Error("checksum failed near " + name);
    if (l1.slice(2, 7) !== l2.slice(2, 7)) throw new Error("catalog number mismatch near " + name);
    out.push({ name, l1, l2 });
  }
  return out;
}

// Returns the cleaned text, or throws. Rules: every record checks out, the group is not empty, stations has the ISS,
// and the group has not shrunk by more than 20% against previousText.
export function validateGroup(group, text, previousText) {
  const rows = parseTle(text);
  if (!rows.length) throw new Error(group + ": empty");
  if (group === "stations" && !rows.some((r) => r.l1.slice(2, 7) === "25544")) throw new Error("stations: ISS missing");
  if (previousText) {
    const before = parseTle(previousText).length;
    if (rows.length < Math.floor(before * 0.8)) throw new Error(`${group}: ${rows.length} objects, was ${before}`);
  }
  // Same layout as the committed files: Celestrak's padded names, LF endings.
  return rows.map((r) => `${r.name.padEnd(24)}\n${r.l1}\n${r.l2}`).join("\n") + "\n";
}

// Epoch of one element-set line 1 as ms since 1970 (null if it does not parse).
export function epochMs(l1) {
  const yy = parseInt(l1.slice(18, 20), 10);
  const day = parseFloat(l1.slice(20, 32));
  if (!Number.isFinite(yy) || !Number.isFinite(day)) return null;
  return Date.UTC(yy < 57 ? 2000 + yy : 1900 + yy, 0, 1) + (day - 1) * 86400000;
}

// Newest element-set epoch in a catalog, or null. Lenient: it never throws, so a bad copy just reads as "unknown".
export function newestEpochMs(text) {
  let best = null;
  for (const line of String(text || "").split(/\r?\n/)) {
    if (!line.startsWith("1 ") || line.length < 32) continue;
    const e = epochMs(line);
    if (e != null && (best == null || e > best)) best = e;
  }
  return best;
}

// Parse an OMM EPOCH string (e.g. "2026-12-25T16:51:43.133184") as UTC ms since 1970, or null.
export function gpEpochMs(epochStr) {
  if (typeof epochStr !== "string") return null;
  const s = epochStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(s)) return null;
  const iso = /(?:Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : s + "Z";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

// Parse Celestrak GP JSON (OMM) text into an array of validated objects, throwing on any malformed row.
export function parseGpJson(text) {
  let rows;
  try {
    rows = typeof text === "string" ? JSON.parse(text) : text;
  } catch {
    throw new Error("invalid gp json");
  }
  if (!Array.isArray(rows)) throw new Error("gp json is not an array");
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r || typeof r !== "object" || Array.isArray(r)) throw new Error("bad gp row at " + i);
    if (typeof r.OBJECT_NAME !== "string" || !r.OBJECT_NAME.trim()) throw new Error("missing OBJECT_NAME at " + i);
    const id = r.NORAD_CAT_ID;
    if (typeof id !== "number" || !Number.isInteger(id) || id < 1 || id > 999999999) {
      throw new Error("bad NORAD_CAT_ID near " + r.OBJECT_NAME);
    }
    if (gpEpochMs(r.EPOCH) == null) throw new Error("bad EPOCH near " + r.OBJECT_NAME);
    for (const field of GP_NUMERIC_FIELDS) {
      if (typeof r[field] !== "number" || !Number.isFinite(r[field])) {
        throw new Error("bad " + field + " near " + r.OBJECT_NAME);
      }
    }
  }
  return rows;
}

// Newest OMM epoch in a GP JSON catalog (string or parsed array), or null. Lenient: never throws.
export function newestGpEpochMs(textOrRows) {
  let rows;
  try {
    rows = typeof textOrRows === "string" ? JSON.parse(textOrRows) : textOrRows;
  } catch {
    return null;
  }
  if (!Array.isArray(rows)) return null;
  let best = null;
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const e = gpEpochMs(r.EPOCH);
    if (e != null && (best == null || e > best)) best = e;
  }
  return best;
}

// Validate a GP JSON catalog. Returns canonical JSON string, or throws.
// Optional tleText: when provided, verifies every 5-digit catalog ID in the TLE copy is present in the JSON copy.
export function validateGpJson(group, text, previousText, tleText) {
  const rows = parseGpJson(text);
  if (!rows.length) throw new Error(group + ": empty gp json");
  if (group === "stations" && !rows.some((r) => r.NORAD_CAT_ID === 25544)) {
    throw new Error("stations: ISS missing");
  }
  if (previousText) {
    const before = parseGpJson(previousText).length;
    if (rows.length < Math.floor(before * 0.8)) {
      throw new Error(`${group}: ${rows.length} gp objects, was ${before}`);
    }
  }
  if (tleText) {
    const jsonIds = new Set(rows.map((r) => r.NORAD_CAT_ID));
    for (const t of parseTle(tleText)) {
      const id = parseInt(t.l1.slice(2, 7), 10);
      if (Number.isFinite(id) && !jsonIds.has(id)) {
        throw new Error(`${group}: gp json missing TLE object ${id}`);
      }
    }
  }
  return JSON.stringify(rows);
}
