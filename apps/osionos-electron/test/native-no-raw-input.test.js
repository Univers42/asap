"use strict";

const { it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const native = path.join(__dirname, "..", "native");
const files = fs.readdirSync(native).filter((name) => name.endsWith(".mjs"));
const source = (name) => fs.readFileSync(path.join(native, name), "utf8");

// Caveat: PP8 and PP7g check literal source, so comments count and computed names can escape detection.
it("PP8 native modules omit raw input and image requests", () => {
  const forbidden = /\b(?:XInput|QueryPointer|GrabKey|GrabKeyboard|GrabPointer|GetImage)\b/;
  for (const file of files) assert.doesNotMatch(source(file), forbidden, file);
});

it("PP8 the wire never sends a forbidden request opcode", () => {
  // PP8 also covers numeric requests whose names never appear in the wire code.
  const forbidden = new Set([26, 31, 33, 38, 73]);
  const requests = source("x11Wire.mjs").matchAll(/\b(?:send|act)\s*\(\s*(\d+)\s*,/g);
  for (const [call, opcode] of requests) assert.ok(!forbidden.has(Number(opcode)), call);
});

it("PP7g exactly one native call site moves the keyboard focus", () => {
  const callers = files.filter((name) => name !== "x11Wire.mjs");
  const calls = callers.flatMap((name) => source(name).match(/\bsetInputFocus\s*\(/g) ?? []);
  assert.equal(calls.length, 1);
});
