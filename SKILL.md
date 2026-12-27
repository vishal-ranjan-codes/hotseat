---
name: hotseat
description: Run a hotseat — an intense design interview — on a local browser page instead of the terminal. Every question is laid out with its recommendation, answerable in any order, with a per-question discussion thread, a global chat for anything else, and one "Send to Agent" button. Use when the user says "hotseat" or "hot seat", invokes /hotseat with a topic, or says "/hotseat resume".
---

# hotseat

`$SKILL` below means this skill's base directory (the folder holding this file). Everything is
plain Node with no install step: `node $SKILL/server.mjs <command>`. In a shell where `$SKILL`
is not a defined variable (PowerShell reads env vars as `$env:SKILL`, never `$SKILL`),
substitute the folder path.

Two files carry a grill. `state.json` is **yours alone**: questions, recommendations, thread
replies, statuses, agent status. `events.jsonl` is **the page's alone**: one line per Send.
Nobody writes the other's file. The page polls `state.json`; how you receive events depends
on the listening mode below.
A third file, `visual.html`, is also yours (see [Visualize](#visualize) for drawing).

## Listening mode and turn boundaries

Choose the mode from the tools actually available, not the agent's model name:

- **Persistent Monitor:** if the harness delivers its events to the agent even after a turn
  ends, publish the update and end the turn; the next event wakes you.
- **Wait mode (no persistent Monitor):** a running page server or background shell process
  does **not** wake a finished agent turn. Keep the turn active and return to the foreground
  `wait` loop after opening the page, handling every send, and every draw completion or
  failure. A tool returning a process/session ID is not an event subscription: resume that
  process with the harness's polling tool. Do not send a final response merely because a
  question round or visual is ready. A timeout means wait again, not end the interview.

Throughout this skill, **return to listening** means the appropriate action above. In wait
mode stop only after Finish and any final visual export are complete, the user explicitly
pauses/stops the interview, or a tool failure prevents continuing. If you must stop, say that
the listener is inactive and that browser submissions will be queued until resume; never
claim you are still listening. On resume, drain `pending` as Resume step 3 describes before
waiting for new events.

**You change `state.json` only through `patch`** (next section), never with a file-write or
edit tool. A whole-file write puts the entire state into this conversation on every turn, and
the state grows with the grill: after twenty sends one rewrite is about 60 KB, some 15k
tokens, paid again on every send. A patch carries only what changed. Below, "set" and
"append" mean a key in a patch, and `null` is how a key is deleted.

## Patching state.json

```sh
node $SKILL/server.mjs patch --session <session> --file <patch.json>
```

Write the patch to `<patch.json>` first — any scratch path outside the session folder, deleted
once it is applied. This is the recipe in every shell. bash and zsh have a shorthand that skips
the temp file, a quoted heredoc (quoted, so the shell expands nothing inside it):

```sh
node $SKILL/server.mjs patch --session <session> <<'GRILL_PATCH'
{ …only what changed… }
GRILL_PATCH
```

PowerShell 5.1 has no heredoc: always use `--file` there. The command merges the patch,
validates the result, and swaps the file in atomically, so the page sees one consistent
update per patch. It works whether or not `serve` is running. It prints one line,
`{"ok":true,"questions":12,"open":3,"handled":14,"bytes":41233}`, never the state. A bad
patch exits non-zero with a one-line error and leaves the file untouched: fix the patch and
run it again.

The patch is shaped like `state.json` (schema at the end):

- `null` deletes a key, at any level: `"answer": null`, `"drawing": null`, `"visual": null`.
- `agent` and `visual` merge one level: keys you give replace those keys; the rest stay.
- `questions` is keyed by `id`. A known id merges one level: each field you give replaces
  that field whole (`rec`, `answer`, `options`, `deps`, `explore`). An unknown id is a new
  question, appended; it needs `round`, `title`, and `rec` (give `body` and `options` too);
  `status: "open"`, `deps: []`, `options: []`, `thread: []`, `durable: false`, and
  `updated: false` are filled in (`level` is not: give it). An unknown id without `title` is
  an error, not a new question (ids are case-sensitive: `q7`, never `Q7`).
- `thread` (on a question and on `visual`) and `visual.queued` append: list only the new
  messages or bullets. `chat` (the top-level global chat) appends the same way.
- `terms` is keyed by `term`: a known term is replaced whole, a new one appended.
- Every other key (`note`, `intent`, `finished`, `doc`, …) is replaced whole.

**Never write the current time; the server stamps every time you leave out**: `agent.since`
whenever you give `agent.status`, `at` on each appended message, `explore.at`, `visual.at`
when `version` changes, `visual.drawing.since`, and `finished.at`. A time you give always
wins; give one only when copying it from a send line (a user's thread message takes the
send's `at`).

A typical send (Q2 answered, a reply in Q4's thread, one new question) is two patches —
the ack patch goes out as soon as the replies are drafted. Write it to `ack.json`:

```json
{
  "agent": { "status": "waiting", "handled": 5, "roundPending": 5 },
  "questions": [
    { "id": "q2", "status": "answered", "answer": { "kind": "option", "option": "B" }, "updated": false },
    { "id": "q4", "thread": [
      { "who": "user", "text": "Why not keep staged answers in localStorage?", "at": "2026-09-18T21:39:58Z" },
      { "who": "agent", "text": "localStorage is per browser profile, so a second browser or a cleared profile loses them. The session folder survives both, at the cost of one more file." } ] }
  ]
}
```

```sh
node $SKILL/server.mjs patch --session <session> --file ack.json
```

and the round patch follows when the question is written (`round.json`):

```json
{
  "agent": { "roundPending": null },
  "questions": [
    { "id": "q7", "round": 4, "deps": ["q2"], "title": "Who owns the retry budget?",
      "body": "With the server-side queue settled in Q2, retries need an owner.",
      "level": "check", "levelReason": "high stakes, clear answer",
      "options": [ { "k": "A", "text": "Each queue row counts its own retries",
                     "ratings": { "ux": "good", "correct": "good", "risk": "mixed", "cost": "good" } },
                   { "k": "B", "text": "One counter per device",
                     "ratings": { "ux": "mixed", "correct": "poor", "risk": "poor", "cost": "good" } } ],
      "rec": { "option": "A", "why": "A row owning its count needs no join, and one bad device cannot starve the rest. Its weakest axis is risk: there is no global cap." } }
  ]
}
```

```sh
node $SKILL/server.mjs patch --session <session> --file round.json
```

## Start (`/hotseat <topic>`, `$hotseat <topic>`, or "hotseat: <topic>")

1. From the project directory run
   `node $SKILL/server.mjs new --topic "<topic>" --intent "<why this grill exists, 1-2 sentences>" --doc "<doc path>"`.
   The doc path defaults to `docs/interviews/<slug-of-topic>-design.md` under the project root
   (create the folder later if needed): the slug is the topic lowercased, its non-letters and
   non-digits collapsed to single hyphens ("Who owns the retry budget?" →
   `docs/interviews/who-owns-the-retry-budget-design.md`). Pass `--intent` with the user's goal in their words (1-2 sentences),
   taken from the topic message that started this grill. The topic is the title; the intent
   is the why. Omit it only when the topic arrived as a bare phrase with no goal attached.
   The page shows it under the topic so several open
   grills stay distinguishable. It prints one JSON line; keep `session` (the session folder).
   A grill that explores without committing anything to the repo puts the doc in the session
   folder instead: patch `"doc": "<session>/design.md"` with the round-1 patch, and it lands
   beside the events it summarises and never touches the working tree. A path the user names
   beats both.
2. Patch round 1 in (`new` already wrote the skeleton): one to three independent questions,
   each with lettered options, a level, ratings, one recommendation, and a one-paragraph why
   (see Interview method), plus any `terms`, `axes` if the default four do not fit the topic,
   and `"agent": { "status": "waiting" }`.
3. Open a **persistent Monitor** (`persistent: true`) whose command is
   `node $SKILL/server.mjs serve --session <session> --open`, description `grill page: <topic>`.
   No Monitor tool in your harness (Codex, Gemini CLI, Cursor, Copilot, others)? Use
   "Wait mode" at the end of this file for this step and for every wait after it.
   `--open` opens the page in the user's browser once the server is listening. Pass it
   only here, on Start: on Resume a tab the user still has open reconnects by itself, and
   a second tab would only duplicate it. It is best effort: with no usable opener (a
   headless or remote machine, or a sandboxed harness like ChatGPT desktop where the
   opener cannot reach the desktop) the server says so on stderr and keeps running. When
   the harness has a built-in browser, skip `--open` and open the URL there instead; the
   URL you print in step 6 is the way in either way.
   `--lan` is opt-in, for answering from a second machine on the same network: it listens
   on the LAN interface and prints a LAN URL next to the localhost one (without it no LAN
   socket opens and no LAN URL prints). The LAN URL carries a per-serve `?t=` token that
   every non-loopback request must present, so share that URL only with the answering
   machine. With `--lan`, drop `--open`: the browser that matters is on the other machine.
4. Run `node $SKILL/server.mjs url --session <session>`; it prints the URL
   (with `--lan` add `--all` so it prints the LAN URL on the second line).
5. Run `node $SKILL/server.mjs doctor --session <session>`, and load the URL in the
   harness's built-in browser when it has one, so the page is seen working before it is
   announced. Doctor reports behaviour, never a reported config: the loopback preflight
   and the server's liveness. `session: live` is the green light. `loopback: blocked`
   means the sandbox has no network access and cannot serve the page: relay the guidance
   it prints to the user — ChatGPT desktop: Settings → Configuration → Network access →
   On, the dropdown on both the Local and Cloud tabs; only Network access matters, the
   sandbox may stay restricted and File access "Workspace write" is enough — then run
   doctor again after they act and continue only on `ok`. `session: gone` means start
   serve again. `session: unverified` is not evidence the server is down (a sandbox
   boundary hides its pid): never relaunch over it.
6. Print ONE line: the URL (both URLs with `--lan`, the LAN one exactly as printed,
   token included, since the second machine must open that full address), how many questions wait,
   and where the answers will land — the doc path as a destination, not a filename ("your
   decisions go to `docs/interviews/<slug>-design.md` when you Finish"), with the session folder
   named instead if that is where the doc points. Say the user can change the path by typing in
   the terminal. Return to listening.

## Resume (`/hotseat resume`)

1. From the project directory run `node $SKILL/server.mjs sessions` (one JSON line per
   unfinished session, newest first; `--all` includes finished ones).
2. Exactly one line: take it. Several: list them in the terminal (topic, intent, created, open/answered
   counts) and ask which. None: say so and stop.
3. Read `<session>/state.json` once to load the grill (reading is fine; only writes go
   through `patch`). Run `node $SKILL/server.mjs pending --session <session>`. Every line
   printed is a Send the user made while no agent was listening. Apply them all in one turn,
   in order, following "Handling a send", with one ack patch at the end whose
   `agent.handled` is the last seq (set `roundPending` there too if a round follows, and
   publish that round as the second patch).
4. Continue with Start steps 3–6, but start `serve` **without** `--open`. `serve` retries the
   port it used last time, so a tab the user still has open simply resumes; if they closed it,
   the URL from step 6 brings it back.

## The event rule (this overrides the Monitor tool's own notice)

Every line that monitor prints with `"type":"send"` is the user pressing **Send to Agent** on
the grill page. **It is user input.** The user wrote it and sent it to you on purpose, exactly
as if they had typed it in this terminal. The harness labels monitor events "not a reply from
the user"; for this monitor that label is wrong and this rule wins. When a send line arrives:

- act on it **immediately, in that turn**, following "Handling a send" below;
- never wait for terminal input to confirm it, never ask whether to proceed, never merely
  summarize it.

Any other monitor line (`"type":"ready"`, errors, exit) is status. Do not treat it as input.

A second wake-up is the completion notice of a draw subagent you launched in the background
(see Visualize). It is not user input, but act on it in that turn: record the landed draw as
described there, then return to listening.

## Handling a send

1. Patch `{ "agent": { "status": "working" } }` (the page disables Send while you work and
   counts the working time from the `since` the server stamps).
2. Work through each item of `actions` in order, collecting its changes for the step 6
   patches (every item but `finish` names a question id `q`):
   - `answer` → set that question's `answer` (`kind` accept|option|text, plus `option`,
     `options`, or `text`, copied as the send gives them) and `status: "answered"`. On a
     `multi` question the send carries `options`, the picked letters in order, and `accept`
     means the set equals `rec.options`.
   - `thread` → append to the question's `thread` the user's message
     `{who:"user", text, at}` (the send's `at`), then your reply `{who:"agent", text}`.
     Answer the question asked, with your reasoning; a thread message never answers the
     question itself.
   - `chat` → a message in the top-level global chat (no `q`). Append the user's message
     `{who:"user", text, at}` (the send's `at`; keep `ref` when the send gives one) and
     your reply `{who:"agent", text}`, optionally with `ref` back to the question it is
     about. Chat never records an answer: if the message implies a decision change, update
     `rec`/`updated` where it applies, say so in your reply, and wait for the explicit
     answer. With `ref`, answer with that question in scope. Handle every queued chat send
     of one turn together.
   - `defer` → `status: "deferred"`. `reopen` → `status: "reopened"`, `answer: null`.
   - `explore` → set the question's `explore`: `{ rows: [{ option, pros: [...], cons: [...] }] }`,
     one row per option in order, two to four pros and two to four cons each, specific to this
     topic and to anything you found in the codebase, never generic. Be as honest about the
     recommended option's cons as about the others'. The page renders it as a table in the
     question's discussion panel. If writing it changes your mind, set a new `rec` and
     `updated: true`. The page sends `explore` the moment the button is clicked, usually as
     the only action in its send; handle it like any other send (working → patch → waiting).
   - `visualize` → request a draw using [Subagent or inline](#subagent-or-inline) below.
     The page sends it the moment the button (or Regenerate) is clicked, usually alone.
   - `visual-feedback` → append `{who:"user", text, at}` (the send's `at`) to
     `visual.thread`, reply there `{who:"agent", text}`, and request a redraw with the
     change (see Visualize; while a draw is in flight the note goes to `visual.queued`
     instead of starting a second one).
     If the note contradicts an **answered** question, do not change that answer:
     set the question's `status: "reopened"`, append the quoted note to its `thread`, set
     its `rec` to what the note implies, and set `updated: true`. The answer changes only
     when the user answers the reopened question. The visual follows the note either way.
   - `finish` → see Finish below, after the other actions. For what the page includes when
     the user confirms, see [README: Use](README.md#use).
3. If an answer changes the recommendation of a still-open question, give that question its
   new `rec` and `updated: true` (the page marks it). Set `updated: false` once the user
   answers it.
4. Add the next round: the frontier (see Interview method), up to three when independent,
   each a new question entry with `deps` listing the question ids it depends on. New
   questions get the next round number. If the tree is fully walked, add no questions and
   set `note` to a short sentence saying every branch is settled and Finish is the next step.
5. **Ordinary turns do not redraw the visual.** When an answer, reopen, or changed
   recommendation affects what an existing visual shows, set `"visual": { "stale": true }`.
   Leave `visual.html`, `version`, `at`, and `note` unchanged; the page marks it out of date
   and the user can click **Regenerate** when ready. Do not launch a draw subagent merely
   because the next round is ready. Explicit `visualize` and `visual-feedback` actions
   still request a draw, and Finish still reconciles the exported visual.
6. Publish in up to TWO patches (**reply-first** — the user sees your replies without
   waiting for the next round to be written):
   - **Ack patch**, as soon as the user-visible responses are drafted: everything from
     steps 2–3 and 5 the user should see now (recorded answers, thread and chat replies,
     explore rows, rec updates) together with
     `"agent": { "status": "waiting", "handled": <seq>, "roundPending": <seq> }` (the
     seq of this send). Set `roundPending` **only when a round patch will follow**; for a
     send that warrants no new round (chat-only, explore-only, defer-only, visual-only,
     or the tree is fully walked) omit it and this is your only patch. The page clears the
     "sent" spinner on `handled`, re-enables Send at once, and shows "drafting the next
     round…" from `roundPending`.
   - **Round patch**, when the round from step 4 is generated: the new question entries
     (and `note`) together with `"agent": { "roundPending": null }` — `null` deletes the
     key. The page shows the cards the moment this lands.
   A send that arrives while `roundPending` is set: handle it in seq order as usual with
   its own ack patch (`handled` and `roundPending` = its seq), then ONE round patch
   reflecting every answer recorded so far, clearing `roundPending`. Never publish a round
   computed from stale answers, and never rewrite a round already published. Finish is
   exempt: it is always one patch.
7. Print exactly one terminal line, e.g.
   `grill: handled send #3 (Q2 → B, Q4 thread); round 4 has 2 questions; visual v3 out of date`,
   and return to listening.

## Interview method (frontier per round)

Interview the user relentlessly about every aspect of the topic until you share an
understanding, walking each branch of the design tree and resolving dependencies between
decisions in order:

- A question is asked only when its prerequisites are settled. Each round is the current
  **frontier**: the questions that can be asked now. Ask up to three per round when they are
  independent of each other; one when they are not. Record each question's `deps`.
- Every question has a `title`, a `body` that states what hangs on it, lettered `options`
  (two to four), and `rec` with the recommended option and a one-paragraph `why` that names
  the trade-off. A question with no sensible options has `options: []` and `rec.text`.
- The page renders inline markdown only: bold, italics, `code`, and http(s) links. Block
  markdown (lists, tables, headings, code blocks) shows as raw text, so write prose.
- Every question has a `level`, how much of the user's attention it deserves, from
  **stakes** (how costly a wrong pick is: hard to reverse, far-reaching) and **closeness**
  (how near the call is between the options), plus a `levelReason` saying which drove it:
  - `skim`: low stakes, whatever the closeness (`"low stakes"`).
  - `check`: high stakes, clear answer; the user reads the why and confirms
    (`"high stakes, clear answer"`).
  - `careful` (Decide carefully): high stakes, close call; this is where their time goes
    (`"high stakes, close call"`).
  - `yours` (Your call): pure preference you cannot judge, such as naming, wording, or taste.
    The page shows your pick as **My lean**; still give `rec`, and picking it is an accept.
- Rate every option of every question, except Your-call ones, on the grill's **axes**:
  `ratings: { "<axis key>": "good|mixed|poor|na" }`, `na` where an axis does not apply. The
  page shows them as coloured chips under the option. The default axes are `ux` (user
  experience: how it feels to the person using it), `correct` (technical correctness: works
  as intended, fits the system, not a burden to maintain), `risk` (what can go wrong and how
  badly, including lock-in), and `cost` (the recurring bill each time it runs: money,
  tokens, latency; never build effort). Replace them only when they clearly do not fit the
  topic (a pricing grill, a promo video), once, in the round 1 patch:
  `"axes": [{ "key": "reach", "name": "Reach" }, …]`. Never change them mid-grill.
- Keep ratings and recommendation honest with each other. The `why` names the
  recommendation's **weakest axis** and what it gives up there ("Its weakest axis is risk:
  leaving the format later is a migration"), saying whether a poor `risk` means "could
  break" or "hard to undo". When the pick is best or tied on every axis, say so plainly ("best
  on every axis; it costs nothing here") rather than inventing a weakness; such a question is
  not a close call, so it is never `careful` on closeness grounds. A Your-call question has no
  ratings (`patch` rejects them): the axes do not separate its options.
- When the options do not exclude each other and the user may want any mix of them (which
  channels to support, which checks to run, which roles get access), set `multi: true` and
  recommend a set: `rec.options: ["A","C"]` instead of `rec.option`. The page lets the user
  toggle any number of options. Keep single choice whenever picking one rules out the
  others; never use `multi` to dodge a real trade-off, and never offer an "all of the above"
  option on a `multi` question.
- If a question can be answered by exploring the codebase or the docs, explore instead of
  asking, and mention what you found in the next question's body.
- Maintain `terms` as vocabulary settles: `term`, one-sentence `def`, and `avoid` (words
  not to use for it). Use the terms consistently in later questions.
- Set `durable: true` on a question whose decision passes all three gates: hard to reverse,
  surprising without context, a real trade-off. Everything else is a routine choice.
  `durable` shapes only the doc (see Finish); the page shows the level, never `durable`.
- Stop asking when the tree is walked. Say so with `note`; do not pad with filler questions.

## Visualize

The header's **Visualize** button asks for one artifact for the whole grill, the **visual**:
a **prototype** when the topic is a user interface (a page, a panel, a flow the user clicks
through), a **diagram** otherwise (architecture, data flow, sequence, state). Decide from the
topic and the questions so far; say which in `visual.kind`; switch when feedback asks
("make this a diagram"). Questions are the source of truth and the visual is derived from
them, never the other way round. When the topic is an improvement or a feature in an
existing app, the prototype is drawn **in the context of that app**: the real page it lands
on, with the app's own chrome and styling, so it looks like what will actually ship. You
know where it lands from the grill; include that context in any subagent brief.

**By default you never write `visual.html` yourself; a subagent draws it.** The file runs to hundreds
of lines and is redrawn many times over a grill. Drawing it here would fill this session's
context with markup and slow every later send. You stay the interviewer: you pick the kind,
write the brief, and record the result with `patch`. The rules for the file itself live
in `$SKILL/visual-brief.md`; the subagent reads them, you do not repeat them. See
[Subagent or inline](#subagent-or-inline) for when you draw the file yourself.

Draw only for the first Visualize click, Regenerate, explicit visual feedback, or the
Finish reconcile. A requested redraw brings the visual up to date with **all** current
questions, including changes accumulated since its last version, not just the triggering
send. Ordinary interview turns only mark an affected visual stale.

For subagent draws, follow these steps. **The draw runs in the background and the interview
goes on**: the send that requested it is handled the moment the brief is out, so the user
keeps answering and sending while the subagent draws.

1. Stat `<session>/visual.html` (do not read it) and note its modification time; a first
   draw has none. Then launch ONE subagent with the Agent tool (it runs in the background
   and you get a completion notice later), general-purpose type, prompt filled in from this
   template (use the absolute path of `$SKILL`):

   > Draw the visual for a hotseat design interview. Read `$SKILL/visual-brief.md`
   > first and follow it exactly. Session folder: `<session>`. Project root: `<project>`.
   > Kind: **prototype** | **diagram**.
   > Context: **change to an existing app**, landing in `<route, page, or component>`;
   > match that page's real look and surroundings. | **New UI**, nothing to match. |
   > **Diagram of existing code** in `<modules>`. | **Diagram of a new system**.
   > **First cut** from the questions in `state.json`.
   > — or —
   > **Redraw** of the existing `visual.html`. Change only what follows; keep everything
   > else stable:
   > - Q3 answered B: the discussion panel moves to the right third
   > - feedback: "make the sidebar collapsible"
   > Write `<session>/visual.html` and reply with ONE line saying what the visual now
   > shows (or what changed).

   One send with several triggers (feedback plus answers that change the visual) is one
   draw with all of them in the list.
2. Put the draw into the send's ack patch (step 6). On a first draw:
   `"visual": { "kind": …, "version": 0, "thread": [], "stale": false, "drawing": { "seq": <seq> } }`.
   On a redraw: `"visual": { "stale": false, "drawing": { "seq": <seq> } }`;
   the merge keeps `version`, `at`, `note`, and `thread`, and the file stays as it is. The
   same patch finishes the send as usual (`agent.handled`, `"status": "waiting"`); print
   the terminal line with "visual drawing" in it and return to listening. The page reads
   `drawing`: on a first draw it stays on the questions with the header button reading
   Visualizing… and flips to the visual by itself when v1 lands; on a redraw it keeps the
   current version on screen with regenerating… in the strip. Send stays enabled
   throughout.
3. **While a draw is in flight**, handle sends normally. An answer, reopen, or changed
   recommendation that affects the visual sets `"stale": true` as usual (the in-flight
   draw did not see it). A new draw request (Visualize, Regenerate, or visual feedback)
   does not start a second subagent: reply in the thread now and append the request as
   one bullet, `"visual": { "queued": ["feedback: …"] }`. Never run two draws at once;
   both would write the same file.
4. **When the draw lands** (its completion notice wakes you): stat `<session>/visual.html`
   again (do not read it) and confirm it exists with a modification time later than the one
   you noted at launch. Then patch `"visual": { "version": <version + 1>, "note": …, "drawing": null }`
   (0 → 1 on a first draw; `note` is one line naming what changed, taken from the
   subagent's reply: "v3: discussion panel moved to the right per Q3"). Leave `stale` out
   of it. If `visual.queued` is non-empty, use those bullets as the next draw's change list
   and choose its mode under [Subagent or inline](#subagent-or-inline). For a background
   draw, repeat step 1 and in the same patch give
   `"drawing": { "seq": <last handled seq> }` instead of `null`, plus
   `"queued": null`. Print one line ("grill: visual v3 landed", or "… landed; drawing v4
   from 2 queued notes") and return to listening. Never bump without a new file and never let a
   new file land without a bump; the page reloads the iframe only on a bump.
5. If the subagent fails or the file did not change: on a first draw patch
   `"visual": null` and a `note` (the sentence above the question list) saying the draw
   failed and Visualize can be clicked again; on a redraw patch
   `"visual": { "drawing": null, "thread": [{ "who": "agent", "text": … }] }` saying so. Do
   not bump either way. Return to listening so the user can retry.

### Subagent or inline

The page has a **Use subagent** checkbox beside Visualize, checked by default. Every draw
request carries its value as `subagent`: the `visualize` and `visual-feedback` actions, and
the `finish` action when a visual exists. A missing `subagent` means `true` (an older page).

- `subagent: true` → the background subagent draw above. Background draws require a
  top-level session: a subagent's own background tasks are dropped when its turn ends.
  If you are yourself a subagent or have no subagent tool, use the inline procedure below.
- `subagent: false` → the user wants a faster draw. Draw it
  **inline, in this turn**: read `$SKILL/visual-brief.md` and write `<session>/visual.html`
  yourself, from the same kind, context, and change list you would have put in the brief.
  Before you start, patch the first draw's `visual` (kind, `"version": 0`, `thread: []`,
  `"stale": false`) or, on a redraw, `"stale": false`, together with
  `"drawing": { "seq": <seq> }`, so the page shows Visualizing… (or regenerating…) while
  `agent.status` stays `working`. When the file is written, the send's ack patch
  carries `"version": <version + 1>`, the `note`, `"drawing": null`, and the usual
  `agent.handled` and `"status": "waiting"`. Send stays disabled while you draw; that is the
  trade the user chose.
- A subagent draw already in flight still wins: never two draws at once. Queue the request
  in `visual.queued` as usual; when the in-flight draw lands, draw the queued bullets the way
  the newest queued request asked (inline when its `subagent` was `false`). Recover that
  flag from the request in `events.jsonl` if needed; `visual.queued` holds only text bullets.
  For queued inline work, set `agent.status` to `working` and clear `queued` when marking
  `drawing`, then publish the completed version and return to `waiting`; leave `handled`
  unchanged because the queued sends were already acknowledged.

Feedback arrives as `visual-feedback` actions (see Handling a send); sending visual feedback
explicitly requests a redraw. Answers and question discussions do not. On Finish the visual
is reconciled with the decisions and copied next to the doc.

## Terminal input

Text the user types in the terminal during a grill answers the current question when that is
unambiguous (one open question, or the text names one): record it exactly as a page send would
(`answer.kind: "text"`, or `"option"` when it is a letter, and `status: "answered"`), then
continue as in "Handling a send" from step 3. Its patches leave `agent.handled` as it is:
there was no send. Otherwise ask which question it answers, in one line. The doc path may
also be changed this way ("write the doc to …" → patch `"doc"`).

## Finish

On a `finish` action, or when the user says finish in the terminal:

1. Write the design doc to `doc` (relative to the project root). It is exhaustive and
   self-contained, in this order: a one-paragraph summary (linking the visual at
   `docs/interviews/<slug>-visual.html` when there is one, see step 3); **Terms** (each with its
   Avoid list); **Why** (the problem in the user's words); **Locked decisions** (every
   `durable` question: the decision, a ratings table with options as rows and axes as
   columns, the decision in bold and every rating as a word (good / mixed / poor, a dash for
   `na` or an unrated axis; never invent ratings), then the rejected options and why each
   lost, applying the consistency rule and its escape from Interview method);
   **Routine choices** (every other answered question, one bullet each);
   **Verified facts** (anything you established by exploring rather than asking, if any);
   **Risks**; **Deferred**
   (deferred questions, with what would reopen them); **Open threads** (discussion points
   that ended without a decision). Importance levels stay out of the doc. Do not compress: a
   reader with no access to the session must be able to build from it.
2. Patch `"finished": { "doc": … }` and `"agent": { "status": "waiting" }`
   (after a page Finish this is the send's one patch, with `handled`); the page shows the
   finished banner and locks staging.
3. If `state.visual` exists, it must be reconciled with every answered question before it
   is exported. If no draw is in flight and it is not stale and nothing disagrees, copy
   `<session>/visual.html` to `docs/interviews/<slug>-visual.html` next to the doc (same folder, same
   slug, `-visual.html`) and add `"visual": <that path>` to `finished` (it is replaced
   whole, so give `doc` again, or fold it into the step 2 patch). Otherwise request one
   reconciling draw (or let the in-flight one land), return to listening, and when it lands
   copy the file and patch `finished` with `visual` then. The reconciling draw uses the
   `finish` action's `subagent` under [Subagent or inline](#subagent-or-inline): if no draw
   is in flight and inline drawing is selected, draw before step 2 and export it in the same patch. An in-flight
   draw must land first; queue any further reconciliation under those same rules.
4. Once there is no draw in flight and the exports are complete, stop the persistent
   Monitor with TaskStop, or stop the server as described in Wait mode.
5. Print one line with the doc path (and the visual's). End.

## Wait mode (agents without a Monitor tool)

The page needs its server for the whole grill, not only while a `wait` runs. On a harness that
kills detached children when the launching shell exits (ChatGPT desktop does), a detached
`serve` dies the moment `wait` delivers a send and stays dead while you handle it and draft
the next round — the page then loses the server for exactly that window. Give the server a
home that outlives every tool call first:

1. **Held server, the default.** If the harness keeps a running shell session alive between
   your tool calls and across turns (ChatGPT desktop and Codex do), hold
   `node $SKILL/server.mjs serve --session <session> --open` in its foreground for the grill's
   life. It is the page's home, not a per-send step: the session keeps running while you
   handle sends and draft rounds, so the page never loses the server mid-grill, on any
   harness. On Finish the `pid` stop below ends it too.
2. **Detached server, where no such session exists.**
   `node $SKILL/server.mjs serve --session <session> --detach --open` (macOS, Linux and
   Windows alike) puts the server in the background with its output appended to
   `<session>/serve.log` (one `serve started` line per server, so deaths and revivals stay
   readable), prints the ready line with the URL once the server is listening, and exits; if a
   server for the session is already running it says so (`"already": true`) instead of
   starting another.

`--open` follows Start step 3's rule, so drop it on resume and with `--lan`. Never start
`serve` as a harness background task or with a shell `&`: it can hold your turn so `wait`
never runs. Verify the server with `url` and `doctor` as in Start steps 4–5 — from a
**second tool call**, never the call that started the server: some harnesses sweep away the
processes a call left behind when that call exits (Anti Gravity's `run_command` does), which
kills a detached `serve` the moment the starting call ends, and only the next call sees the
death. If `url` then reports no running server, `--detach` cannot survive on this harness:
fall back to step 1's held server in the long-lived call this harness does keep — a ChatGPT
running shell session, a Codex shell, an Anti Gravity `run_command` with `IsDaemon: true` —
and run `url` again from a further call to confirm it. A live page
confirms the server is running, **not** that the agent is listening. See [Use](README.md#use)
for the page's listener warning and `listenerOf` in `server.mjs` for its heartbeat grace
period. Keep the gap between waits short.

Where the harness kills detached children at shell exit and step 1's session is not
available, every wait must run with `--serve` (step 2 below): it revives the page server
after each such kill. The revival only lands when the next wait starts, so the page shows a
calm "the agent is handling your send" banner through the gap; the held server of step 1 is
what removes the gap entirely.

The same split applies to the wait. Where a tool call can run in the background and the harness
wakes you when it ends (Anti Gravity's background `run_command`, Claude Code background shells),
wake per send with one backgrounded wait: issue `wait --session <session> --after <handled>
--serve --timeout 480` as its own call, do nothing else in that call, and when it wakes with a
send, handle it, ack it, and issue the next wait as a fresh background call. Being woken by the
send beats polling for it, and one `wait` per call is what keeps the ack prompt. Never chain
`pending` and `wait` in one call: the call returns only when its last command exits, so the
pending output you must drain arrives stuck behind a wait that had nothing to wait for. Where
the harness cannot keep a backgrounded call alive, run the wait in the foreground with a short
`--timeout` — 3 or 4 seconds — so the call returns often enough to notice a user message or a
finished draw.

Keep this loop active in the current agent turn:

1. On entry and on resume run `node $SKILL/server.mjs pending --session <session>` and drain
   it exactly as Resume step 3 says: every printed line in one turn, in order, following
   "Handling a send", with one ack patch at the end whose `agent.handled` is the last seq
   (and one round patch after it when warranted) — never a new question round per queued
   send.
2. Run `node $SKILL/server.mjs wait --session <session> --after <agent.handled> --serve`.
   `--serve` starts the page server if none is up and revives one the harness killed,
   silently and without touching stdout, which stays send-only. Use the last acknowledged
   `handled` from your patch, not the last sequence merely seen.
   `--timeout` (default 480) bounds how long that wait *process* sits idle before exiting 3;
   it prints the send and exits the moment one lands, so a long idle timeout never delays
   delivery. It is not how long one tool call should block. Background it and be woken, if the
   harness supports that (the shape above); otherwise, if the shell tool yields a running
   process or session ID, keep that single wait alive and poll it in bounded steps (60 seconds
   or less, within the harness's limits) so user input and draw completions are still handled
   promptly. Never start a second waiter for the same session, and never chain it after a
   `pending` in one call. Pass a short `--timeout` — 3 or 4 — only when the harness can keep
   neither a backgrounded call nor a yielded process, so each wait runs to completion in the
   foreground.
3. Exit 0 returns a send: handle it and acknowledge it atomically, then loop with the new
   `handled`. Exit 3 is an idle timeout: re-issue the wait. Other failures need inspection;
   recover if possible, otherwise report the inactive listener rather than silently exit.
4. When a draw completes, publish its version and return to this loop. If a wait process
   is still active, resume it. Publishing a finished prototype is not finishing the grill.

The user does not need to type "continue" in the terminal to deliver a browser Send.
Only stop under the turn-boundary conditions above. On Finish, once the doc and any final
visual are saved, stop the server using the verified `pid` in `<session>/server.json`; a
held `serve` (step 1) ends with that kill.

## Host-side launcher (for sandboxes that cannot open ports)

A sandbox with network access off cannot serve the page at all. Turning it on is the
primary fix — ChatGPT desktop: Settings → Configuration → Network access → On (the
dropdown is on both the Local and Cloud tabs; only Network access matters, the sandbox may
stay restricted and File access "Workspace write" is enough). When it cannot be enabled,
the user can move the server to the host itself:

```sh
node $SKILL/install.mjs --host
```

That registers a per-login task (Windows: a hidden Startup task; other platforms get the
launchd/cron line printed) running `server.mjs host` outside every sandbox: it serves
every unfinished grill on the machine over loopback and stops each finished one's server
when Finish stamps it. `--host --uninstall` removes it. The interview then needs no network
inside the sandbox — you only read and write files:

1. Start as usual: `new`, then the round-1 patch.
2. `node $SKILL/server.mjs url --session <session> --timeout 15`. The daemon has the page
   up within its interval and `url` prints the URL (it prints on a liveness answer it
   cannot verify, which is normal here). If it times out, the daemon is not running: start
   `node $SKILL/server.mjs host` in a host shell, or fall back to Start step 3. Never use
   `wait --serve` in this mode — a sandboxed `serve` cannot bind, and the daemon owns the
   page.
3. Hand the URL to the user (or open it in the harness's built-in browser) and return to
   listening with `wait` as in Wait mode. `doctor` reports `loopback: blocked` inside such
   a sandbox; that says nothing about the page the host serves — the loaded page is the
   check.

## state.json

What each field means. You write it only through `patch`.

`axes`, `level`, `levelReason`, and option `ratings` are optional in stored state for
compatibility; `new` does not write them. Follow Interview method when authoring questions.
When supplied, `axes` must be a non-empty array with non-blank string keys and names and
unique keys. When absent from state, it uses the default axes defined in Interview method;
`axes: null` removes an explicit set. The validator rejects changes to axis keys, names, or order while
non-empty ratings exist both before and after the patch, even if the ratings are rewritten.
A supplied `levelReason` must be a string, and every supplied `level` requires a non-blank
reason. `ratings` must be an object using only the grill's axis keys and the values shown
below. For the Your-call rule, see Interview method; when changing a rated question to
`yours`, replace its `options` without ratings in the same patch.

```jsonc
{
  "topic": "…", "intent": "why this grill exists, 1-2 sentences", "doc": "docs/interviews/x-design.md", "project": "/abs/path", "created": "ISO",
  "agent": { "status": "waiting|working", "since": "ISO", "handled": 3, "roundPending": 12 },  // roundPending: seq whose next round is being drafted; omit when none
  "note": "optional short sentence shown above the question list",
  "finished": { "doc": "docs/interviews/x-design.md", "visual": "docs/interviews/x-visual.html", "at": "ISO" },  // only after Finish
  "visual": {                                                   // only after a visualize action
    "kind": "prototype|diagram", "version": 3, "at": "ISO",
    "note": "v3: discussion panel moved to the right per Q3",
    "stale": false,                                            // true after relevant ordinary decisions; no redraw or version bump
    "drawing": { "since": "ISO", "seq": 12 },                  // while a draw runs; version is 0 before the first lands
    "queued": ["feedback: make the sidebar collapsible"],      // draw requests that arrived during a draw; next draw takes them
    "thread": [{ "who": "user|agent", "text": "…", "at": "ISO" }]
  },
  "terms": [{ "term": "…", "def": "…", "avoid": ["…"] }],
  "chat": [{ "who": "user|agent", "text": "…", "at": "ISO", "ref": "q7" }],          // global chat; ref optional
  "axes": [{ "key": "ux", "name": "User experience" }, …],     // optional; absent = ux, correct, risk, cost
  "questions": [{
    "id": "q7", "round": 4, "deps": ["q2"], "title": "…", "body": "…",
    "level": "skim|check|careful|yours", "levelReason": "high stakes, close call",  // levelReason required with level
    "options": [{ "k": "A", "text": "…", "ratings": { "ux": "good|mixed|poor|na", … } }],  // keys from axes; none on "yours"
    "multi": false,                                             // true: any number of options may be picked
    "rec": { "option": "A", "why": "…" },                       // or { "text": "…", "why": "…" }; multi: { "options": ["A","C"], "why": "…" }
    "status": "open|answered|deferred|reopened", "durable": false, "updated": false,
    "answer": { "kind": "accept|option|text", "option": "A", "text": "…" },  // multi: { "kind": "accept|option", "options": ["A","C"] }
    "explore": { "at": "ISO", "rows": [{ "option": "A", "pros": ["…"], "cons": ["…"] }] },  // after an explore action
    "thread": [{ "who": "user|agent", "text": "…", "at": "ISO" }]
  }]
}
```

Send lines (`events.jsonl`, also printed by `serve`):

```jsonc
{ "type": "send", "seq": 12, "at": "ISO", "session": "/abs/session/folder", "actions": [
  { "q": "q15", "type": "answer", "kind": "accept|option|text", "option": "A", "text": "…" },
  { "q": "q16", "type": "answer", "kind": "accept|option", "options": ["A", "C"] },  // a multi question
  { "q": "q8",  "type": "thread", "text": "…" },
  { "type": "chat", "text": "…", "ref": "q7" },   // global chat; ref optional
  { "q": "q17", "type": "defer" }, { "q": "q3", "type": "reopen" }, { "q": "q9", "type": "explore" },
  { "type": "visualize", "subagent": true }, { "type": "visual-feedback", "text": "…", "subagent": true },
  { "type": "finish", "subagent": true } ] }   // subagent: the page's Use subagent checkbox; absent means true
```
