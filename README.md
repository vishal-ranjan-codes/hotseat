# hotseat

A grilling design interview on a local browser page instead of a terminal transcript.
The agent asks its questions as cards — lettered options, a highlighted recommendation,
a one-paragraph rationale — and you answer them in any order: click an option, accept
the recommendation, write free text, defer, reopen. Every card has its own discussion
thread, there is a global chat for anything that is not an answer, and one press of
**Send to Agent** ships everything you staged as a single turn. The agent's replies land
the moment they are drafted, the next round of questions follows, and when the design
tree is fully walked, **Finish** writes the exhaustive design doc.

![A grill in progress: a recommendation accepted on one question and a question asked in
another one's discussion thread shipped with one Send, the reply arriving first and the
next round after it, a pros and cons table from Explore deeper, a prototype from
Visualize, and that prototype redrawn after one note of feedback](docs/demo.gif)

Above: one Send carries an accepted recommendation and a thread question; the reply
opens the next round. One click on **Explore deeper** lays out the pros and cons of each
option, **Visualize** draws the design so far, and one note in its feedback thread
redraws it with the change asked for. Recorded against a real session by
[`design/record-demo.mjs`](design/record-demo.mjs).

## On the page

- **Question cards** — title, what hangs on it, lettered options (or free text when
  options do not fit), and a recommendation pointing at one of them. Answer by option
  click, one-click accept, or free text; a "Pick one or more" card takes any number.
  Defer and reopen keep your place; staged actions and typed drafts survive a reload.
- **Importance levels** — every question says how much attention it deserves: Skim,
  Check, Decide carefully, or Your call, with a one-line reason. Rating chips under each
  option score it on user experience, technical correctness, risk, and cost, so the
  trade-offs read at a glance.
- **Threads and chat** — each card has its own discussion thread; the Chat tab is for
  anything else: clarifying questions, side discussions, half-formed thoughts. Chat
  never records an answer — decisions stay explicit on the cards.
- **Explore deeper** — a pros/cons table per option, specific to this topic and to what
  the agent finds in the codebase, in the card's discussion panel.
- **Visualize** — one picture of the design so far: an interactive prototype when the
  topic is a UI, a diagram otherwise, drawn by a subagent in the background so the
  interview goes on while it draws. Feedback redraws it; decisions that change what it
  shows mark it **Out of date** until you Regenerate.
- **Finish** — writes the design doc (default `docs/interviews/<slug>-design.md`) with the durable
  decisions locked away from the routine ones and the shared vocabulary up top.
- **Instant updates** — everything the agent writes reaches the page over an event
  stream the moment it lands, with polling as an automatic fallback. Replies appear
  before the next round is drafted, with a hint that the round is coming.
- **Keyboard** — `j`/`k` move between questions, `1`–`4` pick an option, `a` accepts the
  recommendation, `d` defers or reopens, ⌘/Ctrl+↩ sends; `/` focuses the filter.
- **Resume** — sends made while no agent was listening are replayed when it returns,
  and a tab you left open reconnects on its own.

## Install

The skill is a plain [Agent Skills](https://agentskills.io) folder — `SKILL.md`, one
server script, one page, and an installer — with Node 20+ as its only requirement.

```sh
git clone https://github.com/vishal-ranjan-codes/hotseat
cd hotseat
node install.mjs
```

That one command links this folder into every platform skills folder that already
exists on the machine (a directory junction on Windows — no admin rights needed):
`~/.claude/skills`, `~/.codex/skills`, `~/.agents/skills`, `~/.gemini/config/skills`,
`~/.gemini/skills`, `~/.cursor/skills`, `~/.copilot/skills`, `~/.qoder/skills`, and the
project-level variants. `--all` also
creates roots for installed platforms that have none yet, `--copy` copies the files
instead of linking, `--dry-run` prints the plan without changing anything, `--host`
registers the [host-side launcher](#host-side-launcher-backup), and `--uninstall` removes
only what the installer created. Manual install works too and
keeps `git pull` as the update path:

```sh
ln -s ~/Projects/hotseat ~/.claude/skills/hotseat   # Claude Code (Cursor reads it too)
ln -s ~/Projects/hotseat ~/.agents/skills/hotseat   # Codex, Gemini CLI, Cursor, Copilot
```

Where each agent looks, and how to start a grill once it is there:

| Agent | User-level folder | Project-level folder | Start a grill |
|---|---|---|---|
| Claude Code | `~/.claude/skills/` | `.claude/skills/` | `/hotseat <topic>` |
| Codex (CLI, IDE) | `~/.codex/skills/` or `~/.agents/skills/` | `.agents/skills/` | `$hotseat <topic>` |
| Gemini CLI / Anti Gravity | `~/.gemini/config/skills/`, `~/.gemini/skills/`, or `~/.agents/skills/` | `.gemini/skills/` or `.agents/skills/` | say "hotseat: <topic>"; accept the activation prompt |
| Cursor | `~/.cursor/skills/` or `~/.agents/skills/` (also `~/.claude/skills/`) | `.cursor/skills/` or `.agents/skills/` | `/hotseat <topic>` in Agent chat |
| GitHub Copilot (CLI, VS Code, JetBrains) | `~/.copilot/skills/` or `~/.agents/skills/` | `.github/skills/`, `.claude/skills/`, or `.agents/skills/` | say "hotseat: <topic>" |
| Any other agent that reads `SKILL.md` | its skills folder | | say "hotseat: <topic>" |

Paths are from each product's documentation and verified installs as of late 2026; `/skills` (Codex, Gemini
CLI) or the agent's skill picker will show whether the install landed. The skill's
description names the phrase "hotseat", so plain language works on every agent.

What the agent needs at run time:

- **A shell tool and Node 20+.** Agents with a persistent Monitor tool (Claude Code,
  Qoder) are woken per Send by it. Agents without one use **wait mode**: `serve --detach`
  starts the page server and a single `wait` per tool call receives sends — backgrounded so
  the harness wakes the agent when a Send lands, held inside a long-lived shell call where
  the harness sweeps detached children at call exit, or foreground with a short `--timeout`
  when neither of those survives. Follow [Wait mode](SKILL.md#wait-mode-agents-without-a-monitor-tool)
  for startup, harness fallback, and turn-boundary requirements.
- **Optionally a subagent tool**, for Visualize — without one the agent draws inline.

## Use

In any project:

```
/hotseat <topic you want grilled>
```

The agent opens the page in your browser and prints its URL too, in case no browser
could be opened (a headless or remote machine). Answer by clicking an option (the
recommended one is outlined) or writing free text. Start a discussion in the
right-hand panel; use **Defer** and **Reopen** on a card when you want to. **Send N to
Agent** (⌘↩) ships staged actions together with text left in any question's discussion
or the visual feedback box. A free-text answer is sent only once staged (**Stage text**,
or ⌘↩ in its box); until then it stays in its box and does not count toward Send. If
sending fails, carried notes remain staged and removable.

The **Chat** tab is for anything that is not an answer. Enter sends immediately
(Shift+Enter for a newline); while the agent is busy your messages queue visibly and
clear as it catches up. **Ask about this** on a card opens chat with that question
attached, and the agent's replies can link back to a question.

**Visualize** in the header asks for one picture of the design so far. It appears in
place of the question list with its own feedback thread; undecided parts are drawn from
the recommendations and marked "assumed". Feedback ships with your next Send and
redraws it; a note that contradicts an answered question reopens that question rather
than silently changing your answer. Each redraw has a version number and a one-line
change note. **Use subagent** is checked by default so hundreds of lines of markup stay
out of the interview's context; once the grilling is done, untick it to draw inline
(faster, at the cost of the markup landing in context). The choice is remembered per
grill and applies to Visualize, Regenerate, feedback, and Finish reconciliation.
Finish copies the final visual next to the design doc as `docs/interviews/<slug>-visual.html`.

**Finish grill** sends at once (after an inline confirm), including the same pending
items as Send; the agent writes the design doc to the path shown in the header and
stops. To pick up an unfinished grill, in the same project:

```
/hotseat resume
```

If the agent crashed or was closed, sends you made in the meantime are replayed on
resume. An unreachable agent shows **No agent is listening · sends will queue until it
resumes** on the page, and queued sends read **Sent #N · queued until an agent listens**.
While the agent is handling a send, an unreachable page server shows **The agent is
handling your send** — the tab reconnects by itself; **Server gone. Resume the grill from
the terminal** appears only when nothing is in flight.

## How it works

Under the hood it is small on purpose: one Node script and one HTML file, no
dependencies, no build step. Two files carry a grill, with strict single-writer
ownership:

- `state.json` — the agent's alone: questions, recommendations, threads, statuses,
  agent status. It is changed only through `node server.mjs patch`, which sends just
  what changed as a small JSON patch that the script merges, validates, and writes
  atomically. A whole-file rewrite would put the entire state (60 KB by the end of a
  long grill) into the agent's context on every turn; a patch is a fraction of that.
- `events.jsonl` — the page's alone: one line per Send. It doubles as a durable queue:
  sends made while no agent was listening wait there for resume.

Session state lives outside the repo (under `~/.hotseat`, `GRILL_HOME` overrides), so
there is nothing to gitignore:

```
~/.hotseat/
  ui.json        global UI prefs shared by every grill (theme)
  host.log       output of the host-side launcher (only with install.mjs --host)
  sessions/<project-key>/<YYYYMMDD-HHMMSS>/
    state.json     written only by the agent, through `patch`
    events.jsonl   appended only by the page, one line per Send
    server.json    url, port and pid of the running server
    listener.json  heartbeat written by a running `wait`
    serve.log      server output, appended per server start
    visual.html    the prototype or diagram, served at /visual
```

`<project-key>` is the git common root of the project with slashes turned into dashes,
so every worktree of a repo sees the same sessions; outside git it is the working
directory.

## Server commands

```
node server.mjs new      --topic T [--intent I] [--doc P]     create a session, print its folder
node server.mjs serve    --session DIR [--port N] [--host ADDR | --lan] [--open | --open-command P] [--detach]
                                                          serve the page; print one line per Send
                                                          (--detach: in the background, output appended to serve.log)
node server.mjs sessions [--all]                               list this project's sessions
node server.mjs pending  --session DIR                         print sends past agent.handled
node server.mjs wait     --session DIR [--after N] [--timeout S] [--serve]
                                                          block until the next send (exit 3 on timeout);
                                                          --serve keeps the page server running too
node server.mjs host     [--interval S]                   host-side launcher daemon (see Host-side launcher)
node server.mjs url      --session DIR [--timeout S] [--all]   print the running server's url (--all adds the LAN URL)
node server.mjs doctor   [--session DIR | --url URL]          preflight and liveness diagnosis (exit 1 on a fixable fault)
node server.mjs patch    --session DIR [--file P]              apply a JSON patch (stdin or P) to state.json
```

`--open` opens the live page once the server is listening (best effort; without a
usable opener the URL on stdout is the way in). `--detach` runs the same server in the
background with its output appended to `serve.log` (one `serve started` line per server);
a server already running for the session is
reported instead of doubled. `patch` prints one short summary line, never the state; a
bad patch exits non-zero and leaves the file untouched. Ports are stable by default:
`serve` prefers 7717–7764 (`GRILL_PORT_BASE` moves the window) after the port it used
last time, so the browser's one-time localhost approval survives every restart.

## Security

Loopback is the default: `serve` listens on 127.0.0.1 and a grill never reaches beyond
its own machine by accident. Every route requires a Host header matching the loopback
spellings or a host the server printed (prevents DNS rebinding); POSTs are checked
against the page's Origin; bodies over 1 MB on `/send` and `/theme` are refused; and
`/visual` is served with `Content-Security-Policy: sandbox allow-scripts`, so even a
opened-in-a-tab prototype cannot read session responses or submit a Send.

Pass `--lan` when you answer from a second machine on the same network. The server then
prints a LAN URL carrying a random per-serve token (`http://<ip>:<port>/?t=<token>`);
every non-loopback request must present it. Treat that URL like a password — anyone
with it can read the session and send to the agent — and share it only with the
answering machine. The token is fresh on every serve.

## Host-side launcher (backup)

The primary fix for an agent sandbox that cannot open ports is enabling network access —
in ChatGPT desktop: Settings → Configuration → Network access → On (the dropdown is on
both the Local and Cloud tabs; the sandbox may stay restricted and File access "Workspace
write" is enough). When that is not possible, move the page server out of the sandbox:

```sh
node install.mjs --host
```

That registers a per-login task running `node server.mjs host` on the machine itself — a
hidden Startup task on Windows, and on other platforms it prints the launchd/cron line to
add. The daemon serves every unfinished grill over loopback (serve's security posture
verbatim, never a LAN socket), stops each finished grill's server when Finish stamps it,
and logs to `~/.hotseat/host.log`. The agent inside the sandbox then only reads and writes
session files (`patch`, `wait`), which needs no network at all. `node install.mjs --host
--uninstall` removes the task again; it never touches skills folders.

## Development

```sh
node --test test/*.test.mjs                                    # unit tests
PLAYWRIGHT_PKG=file:///path/to/node_modules/@playwright/test/index.mjs node test/page.e2e.mjs
PLAYWRIGHT_PKG=file:///path/to/node_modules/@playwright/test/index.mjs node test/chat.e2e.mjs
PLAYWRIGHT_PKG=file:///path/to/node_modules/@playwright/test/index.mjs node test/keyboard.e2e.mjs
PLAYWRIGHT_PKG=file:///path/to/node_modules/@playwright/test/index.mjs node test/split-patch.e2e.mjs
PLAYWRIGHT_PKG=file:///path/to/node_modules/@playwright/test/index.mjs node test/sse-fallback.e2e.mjs
PLAYWRIGHT_PKG=file:///path/to/node_modules/@playwright/test/index.mjs node test/listener.e2e.mjs
PLAYWRIGHT_PKG=file:///path/to/node_modules/@playwright/test/index.mjs node test/subagent-toggle.e2e.mjs
PLAYWRIGHT_PKG=file:///path/to/node_modules/@playwright/test/index.mjs node test/manual-visual.e2e.mjs
```

The browser checks need Playwright with Chromium; point `PLAYWRIGHT_PKG` at an existing
install or run them with `@playwright/test` installed next to the repo. Each starts a
real server on a throwaway session and drives the page end to end. Set
`GRILL_EVIDENCE_DIR` to save screenshots and send evidence. `design/record-demo.mjs`
re-records the GIF at the top of this page by driving the real page and server; it
needs Playwright and `ffmpeg`. CI runs the unit matrix (Node 20/22/24) and every
browser suite on each push.

## License

MIT — see [LICENSE](LICENSE). The interview method and page architecture descend from
[grill-with-ui](https://github.com/jasonku09/grill-with-ui) by Jason Ku.
