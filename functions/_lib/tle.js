// TLE parsing and validation shared by scripts/tle-refresh.mjs and the /api/tle/<group> Pages Function.
// Pure: no Node or Worker APIs, so both can import it. Change a rule here and both change.

export const GROUPS = ["stations", "visual", "weather"];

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
