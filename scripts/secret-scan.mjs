#!/usr/bin/env node
// Automated secret & private-host scanner for EXOpace CI.
// Never prints secret values — reports file, line number, and rule name only.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const SKIP_DIRS = new Set([".git", "cesium", "vendor", "node_modules"]);
const SKIP_EXT = /\.(png|jpg|jpeg|webp|gif|ico|woff2?|ttf|eot|wasm|pbf|mbtiles|bin|gz|zip|apk|pdf|svg)$/i;

// Client-side public tokens explicitly reviewed and documented (see D-12):
// env.js carries the read-only client Cesium Ion token for 3D globe imagery.
const ALLOWLIST = [
  { file: "env.js", rule: "jwt_token", matchLine: (line) => /^\s*ION_TOKEN\s*:/.test(line) },
];

const RULES = [
  { name: "tailscale_fqdn", re: /[a-z0-9-]+\.tail[0-9a-f]+\.ts\.net/gi },
  { name: "aws_access_key", re: /AKIA[0-9A-Z]{16}/g },
  { name: "github_token", re: /gh[pousr]_[A-Za-z0-9]{20,}/g },
  { name: "google_api_key", re: /AIza[0-9A-Za-z_-]{35}/g },
  { name: "private_key_pem", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: "api_key_param", re: /api_key=[A-Za-z0-9._-]{16,}/gi },
  { name: "jwt_token", re: /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { name: "hardcoded_bearer", re: /Bearer\s+[A-Za-z0-9._-]{24,}/g },
  { name: "stripe_secret", re: /sk_(live|test)_[A-Za-z0-9]{16,}/g },
];

function isAllowlisted(relPath, ruleName, line) {
  return ALLOWLIST.some((a) => a.file === relPath && a.rule === ruleName && a.matchLine(line));
}

const findings = [];
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full);
      continue;
    }
    if (st.size > 2_000_000 || SKIP_EXT.test(entry)) continue;
    const rel = relative(ROOT, full).replace(/\\/g, "/");
    if (rel === "scripts/secret-scan.mjs") continue;
    const lines = readFileSync(full, "utf8").split("\n");
    for (const rule of RULES) {
      for (let i = 0; i < lines.length; i++) {
        rule.re.lastIndex = 0;
        if (rule.re.test(lines[i]) && !isAllowlisted(rel, rule.name, lines[i])) {
          findings.push({ file: rel, line: i + 1, rule: rule.name });
        }
      }
    }
  }
}

walk(ROOT);

if (findings.length > 0) {
  console.error("SECRET SCAN FAILED (" + findings.length + " finding(s)):");
  for (const f of findings) {
    console.error("  - " + f.file + ":" + f.line + " [" + f.rule + "]");
  }
  process.exit(1);
}
console.log("SECRET SCAN PASS (0 unexpected credentials or private hosts)");
