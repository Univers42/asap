"use strict";
// Search suggestions fetched in main (ADR 0114 LS17–LS21). The renderer names an engine from the
// frozen table and sends the typed text; it can never supply a URL. Node's global fetch (undici)
// keeps no cookie jar, so a cookie an engine sets is never sent back (LS19). Nothing here logs the
// request, the response or the text (LS29).

const USER_AGENT = "Mozilla/5.0";
const TIMEOUT_MS = 1500;
const MAX_BYTES = 64 * 1024;
const PER_MINUTE = 60;
const MINUTE_MS = 60_000;
const MAX_ROWS = 4;
const MAX_CHARS = 200;

// Both engines answer the OpenSearch suggestion shape: [query, [suggestion, ...], ...rest].
const openSearchList = (json) => (Array.isArray(json) && Array.isArray(json[1]) ? json[1] : null);

// LS31: each engine joined with a captured 200 (2026-12-14), a parser test, and the cookies it sets.
const ENGINES = Object.freeze({
  duckduckgo: Object.freeze({ url: (q) => `https://duckduckgo.com/ac/?q=${encodeURIComponent(q)}&type=list`, parse: openSearchList, cookies: Object.freeze([]) }),
  google: Object.freeze({ url: (q) => `https://www.google.com/complete/search?client=firefox&q=${encodeURIComponent(q)}`, parse: openSearchList, cookies: Object.freeze(["__Secure-ENID"]) }),
});

const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

function cleanSuggestions(list) {
  if (!Array.isArray(list)) return [];
  const rows = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const text = item.replace(UNSAFE, "").trim().slice(0, MAX_CHARS);
    if (text && !rows.includes(text)) rows.push(text);
    if (rows.length === MAX_ROWS) break;
  }
  return rows;
}

async function readCapped(body, max) {
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

function validRequest(engines, { engineId, text, queryId } = {}) {
  const typed = typeof text === "string" ? text.trim() : "";
  if (typeof engineId !== "string" || !Object.hasOwn(engines, engineId)) return null;
  if (typed.length < 2 || typed.length > 100 || !Number.isSafeInteger(queryId)) return null;
  return { engine: engines[engineId], engineId, typed };
}

function createSuggester({ engines = ENGINES, fetch = globalThis.fetch, now = Date.now, onRequest = null, httpsOnly = true, timeoutMs = TIMEOUT_MS } = {}) {
  let inFlight = null;
  const sentAt = [];
  const underRate = () => {
    while (sentAt.length && now() - sentAt[0] >= MINUTE_MS) sentAt.shift();
    return sentAt.length < PER_MINUTE;
  };
  const cancel = () => {
    if (inFlight) inFlight.abort();
    inFlight = null;
  };

  async function fetchRows(url, engine, signal) {
    const response = await fetch(url, {
      method: "GET",
      headers: { "user-agent": USER_AGENT, accept: "application/json, text/javascript" },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal,
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return [];
    }
    const text = await readCapped(response.body, MAX_BYTES);
    return text === null ? [] : cleanSuggestions(engine.parse(JSON.parse(text)));
  }

  async function query(request) {
    cancel();
    const asked = validRequest(engines, request ?? {});
    const none = { queryId: asked ? request.queryId : null, suggestions: [] };
    if (!asked) return none;
    const url = asked.engine.url(asked.typed);
    if (httpsOnly && new URL(url).protocol !== "https:") return none;
    if (!underRate()) return { ...none, paused: true };
    sentAt.push(now());
    const controller = new AbortController();
    inFlight = controller;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (onRequest) onRequest({ engineId: asked.engineId });
    try {
      return { queryId: request.queryId, suggestions: await fetchRows(url, asked.engine, controller.signal) };
    } catch {
      return none;
    } finally {
      clearTimeout(timer);
      if (inFlight === controller) inFlight = null;
    }
  }

  return { query, cancel };
}

module.exports = { ENGINES, TIMEOUT_MS, MAX_BYTES, PER_MINUTE, UNSAFE, cleanSuggestions, createSuggester, readCapped };
