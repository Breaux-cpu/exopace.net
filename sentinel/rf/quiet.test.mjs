import test from "node:test";
import assert from "node:assert/strict";
import { SAFE_RADIUS_M, batteryLine, insideSafe, meters, nextName } from "./quiet.js";

const home = { id: "h", name: "Home", lat: 35.346, lon: -89.836, radius: 150 };

test("inside a safe place only within its radius and with a good enough fix", () => {
  assert.equal(insideSafe([home], { lat: 35.346, lon: -89.836, accuracy: 20 }).name, "Home");
  assert.equal(insideSafe([home], { lat: 35.3469, lon: -89.836, accuracy: 20 }).name, "Home"); // ~100 m
  assert.equal(insideSafe([home], { lat: 35.348, lon: -89.836, accuracy: 20 }), null); // ~222 m
  assert.equal(insideSafe([home], { lat: 35.346, lon: -89.836, accuracy: 500 }), null); // fix too vague
  assert.equal(insideSafe([], { lat: 35.346, lon: -89.836 }), null);
  assert.equal(insideSafe([home], null), null);
});

test("distance and names", () => {
  assert.ok(Math.abs(meters({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }) - 111195) < 50);
  assert.equal(nextName([{ name: "Safe place 1" }]), "Safe place 2");
  assert.equal(SAFE_RADIUS_M, 150);
});

test("battery line is plain and only when the browser reports a level", () => {
  assert.equal(batteryLine(null, true), "");
  assert.equal(batteryLine({ level: 0.5, charging: true }, true), "Battery 50%, charging.");
  assert.match(batteryLine({ level: 0.12, charging: false }, true), /^Battery 12%\. .*stop it or plug in/);
  assert.match(batteryLine({ level: 0.8, charging: false }, true), /auto-stop/);
});
