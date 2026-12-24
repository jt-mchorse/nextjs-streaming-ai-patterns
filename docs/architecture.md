# Architecture

The repo is one Next.js 15 App Router app at the repo root, with one
page per pattern under `app/<slug>/` (D-002 — one project, one page
per pattern; keeps the demos linkable as standalone references and
the per-pattern footprint shallow). Each page is self-contained: it
imports its own components from `components/`, its own helpers from
`lib/`, and reads its own source files from disk for the side-by-side
display.

```
nextjs-streaming-ai-patterns/
├── app/
│   ├── layout.tsx
│   ├── globals.css
│   ├── page.tsx                     ← hub page (PATTERNS array)
│   ├── streaming-text/page.tsx      ← pattern #1
│   ├── tool-use/page.tsx            ← pattern #2
│   ├── partial-json/page.tsx        ← pattern #3
│   ├── optimistic-rollback/page.tsx ← pattern #4
│   ├── error-recovery/page.tsx      ← pattern #5
│   └── api/
│       ├── stream-text/route.ts     ← SSE endpoint for streaming-text
│       ├── tool-use/route.ts        ← SSE endpoint for tool-use
│       ├── partial-json/route.ts    ← SSE endpoint for partial-json
│       ├── optimistic/route.ts      ← decision endpoint for optimistic-rollback
│       └── error-recovery/route.ts  ← checkpoint-bearing SSE for error-recovery
├── components/
│   ├── source-pane.tsx                ← Server Component (fs read + shiki)
│   ├── streaming-text-client.tsx      ← Client Component for /streaming-text
│   ├── tool-use-client.tsx            ← Client Component for /tool-use
│   ├── partial-json-client.tsx        ← Client Component for /partial-json
│   ├── optimistic-rollback-client.tsx ← Client Component for /optimistic-rollback
│   └── error-recovery-client.tsx      ← Client Component for /error-recovery
├── lib/
│   ├── anthropic-stream.ts          ← live ↔ mock mode switch (D-003)
│   ├── mock-stream.ts                ← deterministic text streamer
│   ├── mock-tool-stream.ts           ← deterministic tool-use frames
│   ├── mock-json-stream.ts           ← deterministic partial-JSON token stream
│   ├── stream-delay.ts               ← one copy of the setTimeout-clamp guard the three mock streamers share (#110)
│   ├── sse-stream.ts                 ← SSE framing seam (createSseFramer/pumpSseFrames/parseSseFrame/isAbortError; decoder flush D-013)
│   ├── partial-json.ts               ← incremental JSON parser (D-008)
│   ├── optimistic-decision.ts        ← deterministic oracle, 50/50 after click 1 (D-010)
│   ├── optimistic-pacing.ts          ← fixed wait before /api/optimistic answers (OPTIMISTIC_RESPONSE_DELAY_MS, #250)
│   ├── checkpoint-stream.ts          ← checkpoint protocol (D-011)
│   ├── recovery-phase.ts             ← error-recovery phase model (phaseOnFirstChunk)
│   ├── resume-pill.ts                ← error-recovery "resumed" pill window (RESUMED_PILL_MS, #152)
│   ├── stream-text-prompt.ts         ← the one prompt /api/stream-text streams in live mode (#156)
│   ├── plural.ts                     ← count-label pluralization helper (pluralizeCount)
│   ├── tool-call-view.ts             ← what the /tool-use card stores and draws for args and result (finishToolArgs/toolArgsText, #251)
│   └── shiki.ts                      ← syntax-highlighter singleton
├── scripts/
│   └── capture_demo.ts               ← Playwright demo tour (D-012)
├── test/
│   └── *.test.ts                     ← hermetic vitest suite (one file per pattern + helpers)
└── docs/
    └── architecture.md               ← you are here
```

## The streaming-text request flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant P as Server Component<br/>(/streaming-text)
  participant S as SourcePane (RSC)<br/>+ shiki
  participant C as Client Component<br/>(StreamingTextClient)
  participant R as Route Handler<br/>(/api/stream-text)
  participant A as Anthropic SDK / mock

  B->>P: GET /streaming-text
  P->>S: read app/api/stream-text/route.ts
  P->>S: read components/streaming-text-client.tsx
  P->>S: read lib/anthropic-stream.ts
  S-->>B: HTML with highlighted source
  P-->>B: HTML shell with <StreamingTextClient/>
  B->>C: hydrate
  C->>R: fetch /api/stream-text?prompt=...
  R->>A: streamText(prompt) (async generator)
  loop per token
    A-->>R: { text: "..." }
    R-->>C: data: {"text":"..."}\n\n
    C-->>B: setText(prev + text)
  end
  alt the upstream finished (message_stop, end_turn / stop_sequence)
    R-->>C: event: done\ndata: {}\n\n
    C->>B: stop cursor blink
  else cut at max_tokens, refused, or ended before message_stop
    R-->>C: event: error\ndata: {"error":"..."}\n\n
    C->>B: stream error: ...
  end
```

`event: done` means the model finished the answer (#167). The live path reads
`message_delta.stop_reason` and waits for `message_stop`; an answer cut at
`max_tokens`, or an upstream body that ends mid-answer, ends in `event: error`
instead, so the client never shows a truncated answer as whole.

### Reading a stream: decoder, then framer (D-013)

Every SSE reader in the repo runs the same two-step teardown, in this order:

```ts
for (const frame of framer.push(decoder.decode())) onFrame(frame); // decoder flush
for (const frame of framer.flush()) onFrame(frame);                // framer flush
```

The framer flush emits nothing: since #187 a trailing `\r` ends its line as
soon as it arrives, so every completed frame already came out of `push`, and an
unterminated tail is dropped on purpose. It stays in the teardown as the
framer's end-of-stream hook (#114 was the held-back `\r` it used to release;
#204 corrected this paragraph). The decoder flush releases a trailing incomplete UTF-8 sequence
that `{ stream: true }` was holding for the rest of a codepoint that never
arrived — as `U+FFFD` (#115).

The second one changes no frame today, and that is measured rather than
assumed: across LF/CRLF/CR-framed bodies with multibyte payloads, every
byte-truncation of each, and read-chunk sizes {1, 2, 3, 5, whole}, the frames
are identical either way. It is present because the bytes it recovers are the
only evidence that a stream ended mid-character, and **#97** is open on whether
a truncated tail should surface as an error rather than being dropped. The
equivalence test is also the tripwire for that: the day the framer starts
emitting its unterminated remainder, it goes red and points at D-013.

### What the structural locks read: `stripComments` and its census (D-014)

Most locks in `test/` assert something about *code* — "this identifier is
present", "no test file walks source with a private `readdirSync`" — and so
they run each file through `stripComments` first, to keep prose about a rule
from satisfying the rule (#123, #126). `stripComments` is two regex
replacements: drop `/* ... */`, then drop everything after the first `//` not
preceded by `:`. It is deliberately not a lexer (D-014): it runs inside every
lock, and a helper that half-lexes is wrong in cases nobody enumerated, while
a declared limit is wrong in cases anyone can read.

The cost is that three constructs produce a `//` that is not a comment — a
protocol-relative URL, a `//` inside a string literal, and a regex literal
whose body ends `\*\/` before its flag group. The third is `stripComments`'
own definition line (#127), and it was undeclared until D-014.

These limits used to be *asserted* unreachable. That assertion was scoped to
`readSourceFiles()` — `lib` + `components` + `app` — while the locks that
strip actually read **test** files, where all 26 truncations live.
`test/strip-comments-truncation-census.test.ts` replaces the assertion with a
count over every directory any lock strips, and keeps a separately-named arm
on the shipped-source slice: a `lib`/`components`/`app`/`scripts` file entering
the census fails on its own assertion, because that is the case where a
truncation would silently weaken a lock over shipped code.

**D-015 (#134): the population is derived, the list is a floor.** The same
corpus question, one layer over. `strip-comments.test.ts` asserted three
properties across a literal three-element list, under a comment reading "the
five files in neither `test/` nor `SOURCE_DIRS`". Measured with the shipped
walkers the population is exactly five — `next-env.d.ts`, `next.config.ts`,
`playwright.config.ts`, `scripts/capture_demo.ts`, `vitest.config.ts` — so the
count was right and the list was short, leaving two files unchecked.

The comment defended its own mechanism: the list "is asserted rather than
counted so a file leaving the repo fails loudly instead of shrinking a number".
That is true for a file *leaving* and exactly wrong for one *entering* — a
transcribed list cannot notice a new member. Both mechanisms are now present
because they protect opposite directions: the derived set notices an arrival,
and an `arrayContaining` floor notices a departure. A non-empty check guards the
new failure mode, since a derived set that shrinks to nothing passes silently.

This is distinct from #132's fix, which corrected `readRepoFiles`' doc block —
that sentence describes the *root-level* files, where four is the right number,
while this one describes root-level **plus** `scripts/`, where five is. Two
adjacent claims with two different correct counts is exactly the situation in
which transcribing one goes unnoticed — and the counts are live: #132 measured
76 repo files a day before this run measured 78.

## Why a route handler instead of pure RSC streaming

React 19 + Next 15 do *not* provide a stable zero-JS pattern for
per-token-in-the-browser streaming text from a Server Component. Server
Components can stream their JSX progressively via `<Suspense>` boundaries,
but each boundary resolves once with its full content — there's no public
API for a Server Component to yield a partial string and re-render in-place
on the client without client JS.

The honest answer is therefore: server-side streaming happens in the route
handler (yielding tokens into the HTTP response body), and browser-side
incremental rendering happens in a Client Component that reads the
ReadableStream. Both pieces are required for the end-to-end pattern.

The shape of `/api/stream-text` (SSE format, `data: {json}\n\n` framing)
is the canonical Next 15 streaming endpoint. The Client Component is
~100 lines and self-contained — no `ai` SDK dependency.

## The no-key fallback (D-003)

`lib/anthropic-stream.ts` exports `streamText(prompt)`. If
`ANTHROPIC_API_KEY` is set, it calls `Anthropic.messages.stream(...)`
and yields `text_delta` events. If unset, it yields from
`lib/mock-stream.ts`'s deterministic fixture with realistic per-token
jitter. A `seed` makes that jitter reproducible; it does not skip the delay
(#206, #215). Pass `baseDelayMs: 0, jitterMs: 0` for an instant stream, as
the other two mock streamers do.

The three mock streamers and `streamCheckpoints` share one delay guard, in
`lib/stream-delay.ts`.
`setTimeout` clamps any delay over `2**31 - 1` to 1 ms, so a deliberately slow
stream silently becomes an instantaneous one with only a `TimeoutOverflowWarning`
on stderr (#102) — and the operand it clamps is `baseDelayMs + floor(rand() *
jitterMs)`, not either field alone. That rule was inlined three times, and all
three copies defaulted an omitted field to `0` in the sum while their generators
defaulted it to a real delay, so the guard checked a smaller number than the one
that reached the timer and approved exactly the config that overflows (#110).
Each module now names its defaults once, and passes the same constants to the
guard and to the generator, so the two cannot disagree by construction.
`checkpoint-stream.ts` was not a caller until #230, because it had no delay at
all, so `/api/error-recovery` sent its pre-drop burst and its resumed answer
each within about a millisecond. It now paces each text event with the same
`baseDelayMs` / `jitterMs` / `seed` (default 30 / 30), the same guard, and the
same seeded PRNG.

Both branches yield the same `{ text: string }` shape, so the route
handler never branches on mode. Each pattern page's header surfaces
which mode is active so the operator isn't confused about whether the
demo is "real." A page whose route has no live path says `mock`
outright rather than reading `getStreamMode()` (#169, #171).

`streamText(prompt)` carries an entry-point `validatePrompt` guard
(#32) so a misconstructed prompt fails loud in both modes the same way
— pre-#32 the `live` branch surfaced the error at API time while the
`mock` branch silently ignored the prompt and emitted the canned
stream. Sibling shape to the per-streamer `validateOptions` already in
place on the four mock streamers (#24, #25, #26, #27). `getStreamMode`
trims `ANTHROPIC_API_KEY` (whitespace-only = absent → mock mode) and
`ANTHROPIC_MODEL` (empty/whitespace → `DEFAULT_MODEL` fallback) so a
half-configured live mode can't reach the SDK as `model: ""`.

## The source-pane invariant (D-004)

`components/source-pane.tsx` is a Server Component that reads source
files from disk at request time and syntax-highlights them with shiki.
The page declares which files to display; the pane reads them. There
is no copy-paste of code into JSX strings — the displayed source is
always literally the file on disk.

This means a code change anywhere in the imported file (route handler,
client component, helper) is immediately reflected in the displayed
source on next request. Drift is impossible by construction.

## Shipped patterns

All five patterns ship today. The streaming-text request flow above is
the canonical end-to-end shape; each subsequent pattern adds one
distinct mechanism on top of the same SSE envelope (D-005, D-006).

- **`app/streaming-text/`** (#1) — the foundational shape. Route
  handler yields `data: {text}\n\n` frames; client reads via
  `ReadableStream` and progressively renders. Everything below is
  incremental work on this skeleton.
- **`app/tool-use/`** (#2) — same SSE envelope with additional
  `tool_use_*` event kinds. The client renders the tool call, the
  streaming JSON arguments, the result, and the resumed reasoning. A
  visible Interrupt button calls `abort()` on the fetch (D-007). The
  client classifies its own `AbortError` as `interrupted`, keeping the
  transcript up to the last frame it received. The abort reaches the
  route as a cancelled body, and the streamer stops at its next event
  boundary. The streamer's own `message_stop` with
  `stop_reason: "interrupted"` is dropped, because nobody is left to
  read it (#204).
- **`app/partial-json/`** (#3) — progressive rendering of a structured
  response as the model emits it. A dep-free in-repo state machine
  (`lib/partial-json.ts`, D-008) tolerates open strings, open
  arrays/objects, trailing commas, and mid-token primitives, returning a
  best-effort partial `value` plus an `isComplete` flag so UI fields fade
  in from their skeletons as each slot first contains a value.
- **`app/optimistic-rollback/`** (#4) — React 19 `useOptimistic` + a
  deterministic decision oracle keyed by `(id, click_count)` — the first
  click on an item always succeeds, subsequent clicks split 50/50 — on
  the server (`lib/optimistic-decision.ts`, D-010). Successes commit a
  name other than the one showing, which the client sends as
  `current_name` (#154); failures roll back with a rendered reason and a
  border-flash animation. The rollback path is reproducible by construction.
  The route answers a valid request after a fixed
  `OPTIMISTIC_RESPONSE_DELAY_MS` (`lib/optimistic-pacing.ts`, 400 ms, no
  jitter), standing in for the model call, so the optimistic state is on
  screen long enough to see; a 400 is not delayed and the wait ends early
  when the request is aborted (#250).
- **`app/error-recovery/`** (#5) — checkpoint protocol layered over
  SSE (`lib/checkpoint-stream.ts`, D-011). The route handler emits a
  `kind: "checkpoint"` event every few tokens; on a deliberate drop the
  client reconnects with `?checkpoint=N`, where N is the furthest
  position it knows was delivered: the drop's `last_token` if the error
  frame carries one, else the last checkpoint or rendered token
  (`resumeTokenPosition`, #58, #80). Accumulating text never resets.
  Checkpoints are token-position integers, so the server keeps no
  per-session state.

A captured Playwright demo tour driving all five pages is in
`scripts/capture_demo.ts` (D-012); the binary commit is the
operationally-gated follow-on tracked in issue #16.

## The test-side structural locks, and the unit they count (#126)

Several locks in `test/` are *source scans*: they read this repo's own
files and assert a rule over the code. They share two helpers in
`test/support/source-files.ts` — a recursive walk (`sourceFiles`) and a
comment stripper (`stripComments`) — because #118, #122 and #123 each
found a private copy whose population or whose rule disagreed with its
neighbours'.

`#123` consolidated five copies of the stripper, decided the rule on the
merits (strip trailing comments too, since a trailing `// ...` after code
is prose and a positive lock is otherwise satisfied by prose), and kept
the rejected whole-line-only spelling in `test/strip-comments.test.ts`
as `LENIENT`, under the instruction that "nothing should be able to reach
for the lenient one again."

**A sixth copy existed anyway, and the lock for it counted the wrong
unit.** `it("stripComments is defined exactly once in the repo")` matches
`/^\s*(export\s+)?function stripComments\b/m` — so it counts
*declarations of a function with that name*, while the claim it stands in
for is *how many implementations of the rule exist*.
`api-routes-accept-plain-request.test.ts` held the rule as an inlined
`.replace(...).replace(...)` chain with no name, byte-identical to
`LENIENT`, and the declaration regex returned `false` against it.

The consequence was a lock that rejects correct code. That file's scan is
negative — no route may mention `.nextUrl` — over routes that
deliberately *document* why they avoid it, which is why it strips
comments at all. Under whole-line-only stripping a route whose note sits
at the **end** of the line it describes leaves that prose in the scanned
text. Measured: two such shapes fail under the lenient rule and pass
under the shared one, with both agreeing on a route that really does read
`req.nextUrl`. Latent only because every route's note happens to sit on
its own line today.

So the lock is now stated over the **rule**: no test file outside
`support/source-files.ts` and the `LENIENT` fixture may contain a
`//`-stripping regex literal. Both arms are kept, because a named copy
and an inlined one are different shapes and neither arm subsumes the
other, and both have anti-vacuous arms that rebuild both shapes.

Two smaller things moved with it. The file's private recursive
`readdirSync` was on `EXEMPT_READDIR_FILES` with the reason "private but
already recursive" — **true, and unenforced**: flatten the walk and the
exemption's own justification silently becomes false. The shared walker
produces the identical five paths, so the walk was replaced and the
exemption **deleted** rather than reworded. And the `LENIENT` fixture's
exemption is now narrowed to what it is for: every `LENIENT(x)` argument
must be a string literal or a local const initialised from one, so an
exemption for a fixture cannot become an exemption for a scanner. That
check is written over *provenance* and not over the argument's name — a
first spelling banned `LENIENT(src)` and went red on the existing, correct
call, because banning an identifier is a proxy for banning a file read.

**Two populations, and the name has to match the one it walks (#130).**
Both of the locks above said "the repo" and walked `test/` — they consumed a
local test-file helper in that same block, which was nothing more than
`sourceFiles("test", ROOT)`. Their
sibling in the same block, `no test file walks source with a private
readdirSync`, had it right: its name names *test files* and `test/` is
exactly its corpus. So the block contained both spellings of the same
question, and only one of them agreed with itself.

`test/support/source-files.ts` now exports two deliberately distinct
walks, and collapsing either into the other reintroduces the defect:

- `readSourceFiles()` walks `SOURCE_DIRS` (`lib`, `components`, `app`) and
  means **shipped source** — the right corpus for a lock about what the
  application does at runtime.
- `readRepoFiles()` walks the whole repo and means **the repo** — the right
  corpus for a structural claim about the codebase.

Widening only to the dirs `SOURCE_DIRS` names would *still* have been short
of the claim: that set reaches neither `test/`, nor `scripts/`, nor the
root-level `next.config.ts` / `playwright.config.ts` / `vitest.config.ts` /
`next-env.d.ts`. A lock is pinned on the **corpus**, not only the result —
both rules are clean over the non-test files today, so a widening that
quietly returned the same `test/` files would pass every other arm. The
arm asserts the new walk contains what neither old one could reach.

The `readdirSync` lock was deliberately **not** widened. Its name, its
corpus and its per-file `EXEMPT` reasons all already agree, and widening
it would be the over-broad neighbour.

One limit is declared rather than modelled: the rule-literal scan excludes
comments by line position instead of calling `stripComments`, because
`stripComments` truncates lines whose regex literals contain `\*\/`
followed by a flag group — including its own definition. That is tracked
separately in issue #127; using it here would have made this scan blind to
the literals it searches for.
