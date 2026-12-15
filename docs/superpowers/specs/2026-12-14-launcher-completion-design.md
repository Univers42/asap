# Launcher completion: inline gray completion, web suggestions, AI guess

Status: DRAFT 2026-12-14, for a devil ruling. Owner ask (verbatim intent): the search bar must
"showcase and propose the prefill of a lot of stuff with a copilot that can prefill in gray
placeholder", "like Raycast", including "autofill to go through internet". It "lacks power".

## Facts (osionos e36f4106a + 47cefce7b)

- The launcher (`src/widgets/top-bar/`) already has fuzzy page search (`fuzzyScore.ts`, `rank.ts`),
  frecency (`frecency.ts`, 30-day half-life, local), a calculator (`calc.ts`), AI rows
  (`aiCommandRows.ts`, `quickAiRun.ts`), quicklinks, the address row (`addressRow.ts`), web search
  (`webSearchActions.ts`, engine setting in `searchEngineSetting.ts`), and web tab commands.
- It has NO inline completion, NO web suggestions, NO history of visited sites, and NO AI guess.
- Ruling HC34: a Quick AI POST happens only on an explicit key, never from a render or an
  effect. An AI guess while typing contradicts HC34 and needs a re-rule.
- ADR 0111 (web tab) put "search suggestions while typing" out of scope: every keystroke would go
  to the engine. The owner now asks for it.
- The input is a plain `<input>` (`ui/LauncherBody.tsx:142`).

## Design

One completion line drawn in gray after the caret (an overlay span aligned to the input text, no
contenteditable). Tab or → at the end accepts it; Esc clears it; typing continues it when the
next character matches. Rows below still show every source. The gray text is the top candidate.
Sources, first match wins for the gray text:

1. **Local, instant (no network):** page titles, commands, quicklinks, visited sites (a new
   local-only history of web tab URLs + titles, capped, per profile, clearable, never synced),
   all ranked by the existing frecency. Prefix match only for the gray text (a gray text that is
   not a prefix of what you typed is not a completion).
2. **Web suggestions (network):** the chosen engine's public suggest endpoint (DuckDuckGo
   `duckduckgo.com/ac/?q=`, Google `suggestqueries.google.com/complete/search?client=firefox&q=`,
   Bing, Brave, Startpage). On the desktop it is fetched from main, with no cookies, no referrer,
   and a 150 ms debounce. It shows up to 4 "Search the web for …" rows plus gray text when no local
   source matched. It goes on only after the query looks like a web query (not a page-title match,
   not a command prefix), and never for a query that looks like a secret (high entropy or long
   token) or a local path. The setting is on by default, with a one-line notice the first time it
   is used. The web build gets it only where the engine allows CORS (else off).
3. **AI guess (copilot):** after a 400 ms pause and ≥ 3 words, one short completion (≤ 12 tokens)
   from the existing AI service. It shows as gray text only, never as a run, and is cancelled on
   the next keystroke. Owner's provider/quota rules apply. The setting is off by default, or on by
   default only if a local model is available (Colibrì idea: llama.cpp 4B, measured 70 tok/s on the
   RX 6600). Re-rule of HC34: a guess is not a run (no conversation, no tools, no page context
   unless the page is open).

## Budgets

- First gray text from local sources: ≤ 16 ms after a keystroke (one frame) on 10k pages.
- Web suggestions: shown ≤ 300 ms after the pause on a normal link; a late answer for an old query
  is dropped.
- RAM: the history is capped (e.g. 5k URLs) and adds no resident process.

## Out of scope

Reading the open web page; suggestions from other apps; a suggest proxy on our servers.
