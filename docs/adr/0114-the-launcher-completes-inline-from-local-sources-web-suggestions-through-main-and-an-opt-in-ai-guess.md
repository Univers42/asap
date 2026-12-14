# 0114. The launcher completes inline from local sources, from the engine's suggest endpoint through main on the desktop only, and from an AI guess only through the files edition's own provider, opt-in

- Status: accepted (devil ruling 2026-12-14)
- Date: 2026-12-14
- Deciders: devil (ruling); the osionos launcher builder and the osionos-electron builder live with it
- Amends: HC34 (track-H ruling, osionos `docs/superpowers/specs/2026-12-06-track-h-ruling.md:111`), by name, for the AI guess only. ADR 0111's "search suggestions while typing" non-goal (groot-webtab `docs/adr/0111-…md:126`) is lifted for the desktop local profile only.

## Context

The design is `docs/superpowers/specs/2026-12-14-launcher-completion-design.md` (55 lines). The owner asked for it explicitly. Facts (osionos worktree osionos-bfirst at 47cefce7b, groot at ef2a571c):

- The input is a plain `<input role="combobox">` with `aria-autocomplete="list"` and `aria-expanded={false}` hard-coded (`src/widgets/top-bar/ui/LauncherBody.tsx:142-150`). The list's open state is not announced today.
- Tab is already bound to something else. In a Quick AI mode, Tab POSTs a Quick AI run (`ui/LauncherResults.tsx:182-188`, `liveQuickAiText` at `:59`). Outside those modes it moves through rows (`model/launcherNav.ts:48`). Tab is also buffered before the list chunk mounts (`model/launcherKeyBuffer.ts:28`). If gray text accepted with Tab in an AI mode, the half-typed prompt would be sent.
- The search engine template syncs to the server (`model/launcher/launcherSync.ts:38`, `launcherPrefs.ts:26`). A custom template runs only after a device-local allow (BD9, `src/shared/lib/webTab/searchAllowance.ts:13`). A synced custom template that also received suggestions would send every keystroke to a URL this device never allowed.
- Frecency is in localStorage, capped at 300 (`model/launcher/frecency.ts:28`). localStorage is already under an LRU budget (ADR 0056), so it cannot hold 5,000 URLs (about 0.5–3.5 MB).
- The desktop's AI route (`apps/osionos-electron/native/localAi.mjs`) works like this:
  - It accepts exactly `{messages, model}` (`:28-41`), so a caller cannot ask for a token cap.
  - On the OpenAI wire it sends no `max_tokens` (`native/aiWire.mjs:18`).
  - It has ONE stream slot (`busy`, `:45-50`). A second call gets 429.
- "Loopback provider" (`native/aiProvider.mjs:22`) means only "http on localhost". It does not mean local or free: a LiteLLM proxy on localhost forwards to a paid API.
- The non-files editions run AI through `chat.send`, which creates a conversation (`model/launcher/quickAiRun.ts:23-26`). Shared free-tier keys allow 50 requests a day (OB10).
- Remote desktop profiles (beta, production) have no preload (`apps/osionos-electron/desktop-profiles.js:1-5`), so they cannot reach main.
- Suggest endpoints were measured on 2026-12-14 from this host with `curl -D -` and `Origin: https://app.example`:

| Engine | Status | Access-Control-Allow-Origin | Set-Cookie |
|---|---|---|---|
| DuckDuckGo `/ac/?q=&type=list` | 200 | absent | none |
| Google `complete/search?client=firefox` | 200 | absent | `__Secure-ENID` |
| Bing `api.bing.com/osjson.aspx` | 204 (no body) | absent | 4 cookies, `MUID` for 2 years |
| Brave `/api/suggest` | 429 | absent | — |
| Startpage `/osuggestions` | 302 | absent | — |

  No engine allows a cross-origin read. The web build therefore cannot fetch suggestions without the suggest proxy that the design rules out. Only DuckDuckGo and Google answered.

## Decision

| Source | Verdict |
|---|---|
| Local (pages, commands, quicklinks, visited sites) | **PROCEED-WITH-CONDITIONS** (LS1–LS16) |
| Web suggestions on the desktop local profile, DuckDuckGo and Google | **PROCEED-WITH-CONDITIONS** (LS17–LS30) |
| Web suggestions on the web build, in remote profiles, and for Bing, Brave, Startpage and custom templates | **BLOCK** until LS31 |
| AI guess on the desktop files edition's own provider, opt-in | **PROCEED-WITH-CONDITIONS** (LS32–LS45) |
| AI guess through the hosted AI (osionos-ai, `chat.send`) or on by default | **BLOCK** (`.out-of-scope/launcher-ai-guess-on-hosted-ai-or-by-default.md`) |

HC34 is re-ruled as **HC34′**: a Quick AI *run* still POSTs only on an explicit Tab or Enter on the AI row. A *guess* may be requested while typing only under LS32–LS45. A guess has no conversation, no tools, no page or selection context, a fixed token cap, and it is never a run.

### Conditions

#### Gray text, shared by all sources

- **LS1** The gray text is the remainder of exactly one candidate whose text starts with the typed text (case-insensitive; Unicode NFC on both sides). The typed characters keep the owner's case. A candidate that is not a prefix match draws no gray text. Test: "pyt" + "Python" draws "hon"; "yth" + "Python" draws nothing.
- **LS2** Gray text is drawn only when all of these hold: the caret is at the end, the selection is empty, no IME composition is running (`isComposing`), the text runs left to right, and the palette mode is plain search. It is never drawn in a prefix mode, and in particular never in a mode with a `QUICK_AI_TEXT` entry. In any other state it is cleared. Tests cover caret in the middle, a selection, composition (CJK), Hebrew text, and a `?` mode.
- **LS3** Keys:
  - Tab (no Shift) and → accept the gray text only while gray text is shown. Accepting appends the remainder and sends nothing.
  - With no gray text shown, Tab keeps its current meaning (Quick AI under HC34, or row movement), and → moves the caret.
  - Esc clears the gray text first. A second Esc keeps its current meaning.
  - Enter never includes gray text that was not accepted. It acts on the typed text and the active row as today.
  - A test proves Tab with gray text never reaches `startQuickAi` (spy count 0), including when Tab is held by the early-key buffer before the list chunk mounts.
- **LS4** The overlay matches the input: same font, padding (`pl-10`) and `scrollLeft`. It is `aria-hidden`, has `pointer-events: none` and does not wrap. If the text overflows the input, the gray text is hidden. A visual test at 3 widths compares the gray text's x position with the caret.
- **LS5** Accessibility:
  - Set `aria-autocomplete="both"` while any completion source is on, and `"list"` otherwise.
  - Make `aria-expanded` reflect whether the list is open (today it is hard-coded `false`, `LauncherBody.tsx:147`), with `aria-controls` pointing at the listbox.
  - A polite live region says "<full completed text>, Tab to accept" after a 500 ms quiet period. It says each distinct completion at most once and is emptied when the gray text clears.
  - The completion is never spoken from the overlay itself.
  - An axe pass and one NVDA or VoiceOver recording are attached to the PR.
- **LS6** Gray text contrast is at least 4.5:1 against the input background under every theme the app ships (the 25-theme sweep, as in WD/K1). It is not "gray because it looks gray".
- **LS7** Precedence: local, then web, then AI. When the typed text changes, a late answer from a lower source never replaces a higher source's gray text for the same text, and never draws for text that is no longer current. Every request carries a query id, and a stale id is dropped. A test drives the sequence: type "ab", type "abc", the "ab" answer arrives and draws nothing.

#### Local source and visited-site history

- **LS8** The local candidate comes from a prefix index that is built once and rebuilt only when its source changes (the `pageRankIndex` memo pattern, `pageRankIndex.ts:22-26`). Per keystroke it is a sorted array with binary search, O(log n), never a scan of all titles.
- **LS9** Budget: computing the local gray text takes 16 ms or less at p95, measured on 10,000 pages, 300 frecency entries and 5,000 history entries, in an isolated benchmark of the completion function: 200 runs, median and p95 reported, with the command in the PR. It is not a wall-clock assertion inside a canvas test (that one fails under load; see the `db-column-calculation` flake). The UI test asserts only that the gray text appears.
- **LS10** History is recorded only by main, on a committed top-frame navigation of the web tab to http(s). Main stores `scheme://host[:port]/path`. Query, fragment and userinfo are stripped before storage. Previews (the `asap-preview` scheme), `app:`, errors and blocked loads are not stored.
- **LS11** The title is stored as text, at most 200 characters, with control and bidi characters removed. History rows and history gray text complete and show the **host and path**, never the title alone, so a page titled like a bank cannot pass as one. The title is a secondary line rendered as React text.
- **LS12** Storage is a JSON file in the profile's userData, one file per profile and signed-in user id. It is capped at 5,000 entries and 1 MiB, and the least frecent entries are evicted. Writes are debounced, use write-to-temp then rename, and a corrupt file reads as empty. Nothing goes to localStorage.
- **LS13** History is never synced. It is absent from `LauncherPrefs`, `launcherSync`, server prefs, Quick AI context, AI guess input and any export. A test asserts that the sync payload has no history key.
- **LS14** The renderer reads history through the local preload: one snapshot when the launcher opens, plus an append event per visit. It never reads per keystroke over IPC. Remote profiles have no history.
- **LS15** Clearing:
  - A command "Clear browsing history" deletes the file and the in-memory snapshot. A test checks that the next launcher open shows none.
  - The web tab's clear-data (SB15) also clears history.
  - Removing a profile, or signing a user out of it, deletes that user's file.
- **LS16** Resident memory: no new process. With the file at its cap, main's heap delta after loading it is 8 MiB or less, measured.

#### Web suggestions

- **LS17** The renderer sends main only `{engineId, text, queryId}`. Main holds a frozen table that maps an engine id to its suggest URL and parser. The renderer can never supply a URL, and a custom template never gets suggestions. Only the engines measured in LS31 are in the table: today DuckDuckGo and Google.
- **LS18** Only the local preload exposes the call. Remote profiles and the web build have no suggestion path and show no suggestion rows. A test loads a remote profile and asserts the API is absent.
- **LS19** Main fetches with Node's global `fetch` (undici, which keeps no cookie jar), or with `net.fetch` on an in-memory partition `osionos-suggest` and `credentials: "omit"`. The rules for the request:
  - Never use the default session or the web tab partition `osionos-browser`.
  - Send no Cookie and no Referer, and a fixed generic User-Agent.
  - Use `redirect: "error"`, https only, a 1,500 ms timeout and a 64 KiB response cap.
  - A test against a local stub server records the request headers and asserts there is no Cookie or Referer. Two requests to a stub that sets a cookie never echo it back.
- **LS20** The response is parsed as JSON. Each engine's parser is unit-tested against a captured response. Up to 4 strings are kept, each at most 200 characters, with control and bidi characters removed, rendered as React text. Any parse failure shows nothing and no error toast.
- **LS21** No more than one request is in flight. A new query aborts the previous one. Debounce is 150 ms after the last keystroke. There are at most 60 requests per minute per device; above that suggestions pause quietly until the minute ends.
- **LS22** A request is sent only if every gate passes:
  - the palette is in plain search mode with no form view;
  - the text is 2 to 100 characters after trimming;
  - no local source (page title, command, quicklink, history) matches the text by prefix or above the fuzzy threshold. Test: a page titled "Acme merger"; typing "Acm", "Acme" and "Acme m" sends 0 requests;
  - the address row does not read the text as a URL or host;
  - the secret/path filter (LS23) passes.
- **LS23** The secret/path filter refuses text that:
  - contains `/`, `\`, `~`, `:` or `@`;
  - starts with a drive letter;
  - contains a whitespace-free run of 16 or more characters that mixes at least 3 of the classes lower/upper/digit/symbol, or a run of 20 or more characters whose Shannon entropy is 3.5 bits per char or more;
  - contains 6 or more consecutive digits (OTPs, card numbers, phone numbers);
  - has a known key prefix (`sk-`, `ghp_`, `gho_`, `xox`, `AKIA`, `eyJ`, `-----BEGIN`).

  The filter's file carries a `Caveat:` line. It misses a low-entropy passphrase of ordinary words, and it refuses some legitimate queries (a part number). A table test has at least 30 rows of both kinds.
- **LS24** On by default, but the notice comes before the first send. The first time a query passes LS22, the list shows the one-line notice ("Words you type here go to <engine host> for suggestions. Turn off") and sends nothing. Requests start only after the notice has been rendered once on this device. The acknowledgement is stored per device and is never synced. "Turn off" sets the setting in one action. A test asserts 0 requests before the notice has rendered.
- **LS25** The setting is per device, in Settings › Web search engine, next to the engine. Changing the engine, or turning the setting off, aborts the request in flight.
- **LS26** Suggestion rows are "Search the web for <text>" and go through the existing `openWebSearch` (`webSearchActions.ts:21`). Choosing one counts as a typed search. They never navigate to a URL taken from the suggestion.
- **LS27** Web gray text appears only when no local gray text exists, and follows LS1.
- **LS28** Budget: on a normal link, the median time from the end of the debounce to rows drawn is 300 ms or less (n=50 against DuckDuckGo, command in the PR). A late answer is dropped (LS7). The benchmark labels its network as measured, not assumed.
- **LS29** Nothing in the request, the response or the text is logged, in main or in the renderer (as localAi L11).
- **LS30** A desktop smoke on Linux and macOS runs this sequence: type, notice, type again, rows. It then turns the setting off, types, and asserts 0 requests in a request log kept by a test-only hook.
- **LS31 (lifts the web BLOCK)** An engine joins the LS17 table only with:
  - a captured 200 response;
  - a parser test;
  - the cookies it sets, listed in the PR.

  The web build and remote profiles get suggestions only after a ruling on how they can (no engine sends ACAO, as measured above). The design's own out-of-scope rules out a proxy on our servers.

#### AI guess (HC34′)

- **LS32** Only the desktop files edition offers the AI guess, through main and the owner's configured provider (`aiProvider.mjs`). The web build, remote profiles and the hosted AI (`chat.send`, osionos-ai) never request a guess. A test asserts that `useChatStore.send` and `createConversation` are not called while typing.
- **LS33** It is off by default on every edition and every provider, a loopback provider included (loopback is not "local" or "free", `aiProvider.mjs:22`). One toggle in Settings › AI turns it on. Next to the toggle, the UI states the provider host and "each pause sends what you typed".
- **LS34** It uses a separate route, `POST /api/ai/local/guess`:
  - The body is exactly `{text, queryId}`.
  - Main builds the messages from a fixed system prompt plus the text. The renderer sends no messages, model, url or context.
  - Main sets `max_tokens: 12` on both wires (it is missing on the OpenAI wire today, `aiWire.mjs:18`), plus `temperature` 0.2 and `stream: false` or a reader that stops after 12 tokens.
- **LS35** The guess has its own slot. It never takes the chat `busy` slot (`localAi.mjs:45-50`). A chat request aborts a guess in flight. A guess never makes a chat return 429. Test: start a guess, then start a chat; the chat gets 200.
- **LS36** A guess is sent only when:
  - the text has at least 3 words and is 12 to 200 characters long;
  - there has been a 400 ms pause;
  - plain search mode is on, with no local or web gray text;
  - LS23 passes (for every provider, loopback included).
- **LS37** Cancellation: the next keystroke, Esc, blur, closing the launcher, or a chat request aborts the upstream fetch. The PR states, in a `Caveat:`, that an abort saves output tokens only: a remote provider has already billed the prompt.
- **LS38** Quota per device: one in flight, at most 20 per minute and 300 per day. The counters live in main and are not resettable from the renderer. Above the cap, guesses stop until the window ends, and a one-line notice is shown once. Settings shows today's count.
- **LS39** Context: only the typed text. There is no page id, page content, selection, conversation, roster, history, memory or tool. "Page context when the page is open" from the design is refused (AM page-content taint). A test asserts the upstream body has exactly 2 messages and matches a snapshot.
- **LS40** Output handling:
  - Cut at the first newline.
  - Remove control and bidi characters.
  - Keep at most 80 characters.
  - Drop the result if it is empty or the text has changed (LS7).
  - Show it only as gray text, never as a row, a run or a command.
  - Accepting it (LS3) only appends text, and Enter then acts on the typed text as usual.
- **LS41** Budget: when the time from the pause to the guess exceeds 1,500 ms, the guess is dropped silently. The PR reports p50 and p95 of pause → gray text for the owner's configured provider (n=30). If a local llama.cpp model is claimed, it is measured on the Mac as well as the RX 6600 host.
- **LS42** No prompt, guess or text is logged (L11). Errors are reduced to a code.
- **LS43** HC34′ is quoted by name in the PR and in the `quickAiRun.ts` header: "a run POSTs only on an explicit key; a guess is not a run and follows LS32–LS45".
- **LS44** If no provider is configured, or the provider answers 401, 403 or 429, guesses stop for the session with one notice. They are not retried per keystroke.
- **LS45** Every unit meets LC24:
  - files are at most 300 lines;
  - `tsc` passes, and `eslint --max-warnings 0`;
  - canvas tests, e2e tests and the electron `node --test` suite are green;
  - no `dangerouslySetInnerHTML` under the launcher (`rg`).

## Consequences

- Order of work: local (LS1–LS16), then web (LS17–LS30), then AI (LS32–LS45). Each is its own PR and its own release bump.
- The ADR 0111 non-goal stays true for the web build and remote profiles.
- The a11y debt that LS5 fixes (`aria-expanded` hard-coded `false`) is fixed even if completion is later turned off.
- Risk scores, worst first:
  - **Confidence 4/5 before conditions.** Load-bearing assumptions were unverified: CORS (measured: none), the token cap (measured: absent), the Tab collision (measured: real), and history in localStorage (refuted by the budget).
  - Cost on failure 3/5: keystrokes or secrets reach a third party, or a paid provider is billed per pause.
  - Blast radius 2/5: the launcher and one main route.
  - Reversibility 2/5: the code is reversible, but text already sent to a third party cannot be recalled.

## Alternatives considered

- **Fetch suggestions in the renderer.**
  - It fails on all 5 engines (no ACAO).
  - It would need a CSP `connect-src` widening on the web image (ADR 0076).
  - The desktop renderer would share the default session's cookies.
- **Put the completion into the input as selected text** (Firefox URL bar). This is accessible natively, but it breaks IME composition and undo. The overlay with LS2 and LS5 costs less.
- **AI guess on by default with a loopback provider.** Refused: loopback is not proof that the model is local or free.
- **AI guess through osionos-ai.** Refused: every pause would create a conversation and spend the shared quota (OB10 has 50 requests a day).
