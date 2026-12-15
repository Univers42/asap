'use strict';
// ADR 0114 LS28: n=50 live suggestion round trips to DuckDuckGo through main's suggester,
// reported as median/p95 ms. Run by hand only (it reaches the network):
//   node test/measure/web-suggest-latency.js [engineId] [n]
// Caveat: measures main's fetch + parse only. The IPC hop and the React draw after it are not
// in the number, so the LS28 figure (debounce end to rows drawn) is this plus a few ms.

const { createSuggester } = require('../../desktop-web-suggest.js');

const WORDS = ['weather', 'recipe', 'train', 'python', 'music', 'news', 'football', 'translate', 'coffee', 'museum'];

async function main() {
  const engineId = process.argv[2] || 'duckduckgo';
  const n = Number(process.argv[3] || 50);
  const suggester = createSuggester();
  const times = [];
  let empty = 0;
  for (let i = 0; i < n; i += 1) {
    const text = `${WORDS[i % WORDS.length]} ${String.fromCharCode(97 + (i % 26))}`;
    const started = process.hrtime.bigint();
    const answer = await suggester.query({ engineId, text, queryId: i });
    times.push(Number(process.hrtime.bigint() - started) / 1e6);
    if (!answer.suggestions || answer.suggestions.length === 0) empty += 1;
    if (answer.paused) throw new Error(`rate pause at request ${i}`);
  }
  const sorted = [...times].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  console.log(JSON.stringify({ engineId, n, medianMs: Math.round(at(0.5)), p95Ms: Math.round(at(0.95)), maxMs: Math.round(sorted.at(-1)), empty }));
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
