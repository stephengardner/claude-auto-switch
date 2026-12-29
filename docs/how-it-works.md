# How ccx works

## Moving a session

**A config folder per session.** Claude reads its login from its config folder
(`CLAUDE_CONFIG_DIR`). ccx runs each session on its own folder,
`~/.claude-auto-switch/sessions/<pid>`, holding that session's login. Changing
account means replacing that login, without a restart. Claude picks it up at
its next request, because ccx then changes the time on the folder's
`.credentials.json`, which Claude watches. When Claude has moved the session's
login into the macOS Keychain itself, which leaves no such file, ccx creates
it as `{}`, which holds no login, for the same reason. Only if that cannot be
done may Claude keep using the previous login for up to about 30 seconds after
a move.

**MCP sign-ins stay in the folder that holds them.** Claude keeps the sign-ins
you made with `claude mcp login` (Notion, Datadog and so on) in the same login
text as the account's own, under `mcpOAuth`. Their refresh tokens work once,
like Claude's own, so two places holding one sign-in cancel each other at the
first refresh, and ccx keeps one live holder of each. A folder Claude runs in (a
session's, the editor's) keeps its own sign-ins through every move: changing
account replaces its Claude login and nothing else, and so does a renewal
carried into it. An account's saved login keeps its own too when a login is
saved home into it from a folder that goes on running. A folder with no login
yet, such as a new session's or a newly made editor folder, starts with whatever
its account's saved login holds. A folder that ends parks its sign-ins in the
account it ends on, server by server. Folders start from copies of what is
parked, so copies of one sign-in are routine, and for a server both hold the
sign-in that expires later stays, since it was refreshed last and the earlier
copy's refresh token has been used. The ending folder's stands when the two
expire together or one does not say. A sign-in parked for a server the folder
does not hold stays, so two folders that end on one account each leave theirs,
and signing out of a server in one folder does not remove a sign-in another
folder parked for it. That is a terminal session at its end, even when its
Claude is signed out or signed in as someone else, and the editor's folder when
it is retired, even when its Claude login is no newer than the saved one or is
not the account's. The editor's folder is read in every Keychain item its
editors' Claudes keep a login in, and in its file when a spelling of its path
has no item, which is where a Claude given that spelling reads it. Where two of
them hold a server the sign-in that expires later is parked, and the one read
first when that is not known. A login that carries several sign-ins is usually
longer than one line of `security -i` takes, so ccx saves it in `security`'s
arguments, as Claude Code does. For the moment `security` runs, other programs
running as you can see those tokens in the process list, which a line on
standard input never shows, so a login that fits still goes that way.

**Never in Claude's way.** ccx relays Claude's terminal, and the keys typed
into it, on one thread, so nothing it does while Claude runs waits on that
thread. A move in place is made only while ccx holds both locks Claude takes in
its folder, around its login and around its state. While Claude holds either,
as it does while it renews its login, nothing is written and the session stays
on its account; ccx tries again at its next look, and says so once that has
gone on for 10 seconds. On macOS, ccx reads the logins kept in the Keychain off
that thread, and only when one may have changed: Claude changes its folder,
taking and letting go of a lock in it, each time it writes its login, and so
does ccx. A move in place reads and writes them off that thread too, holding
both of Claude's locks until it has finished; the session counts as on the new
account only from then, and nothing else moves it meanwhile.

**Everything else is your `~/.claude`.** The session folder links your projects
and transcripts, prompt history, `/rewind` checkpoints, plugins, skills, agents,
todos and memory. Settings start as a copy of your `settings.json`. What Claude
changes during a session (a model picked with `/model`, a permission, a hook, an
MCP server, a trusted folder) is merged back into your own `settings.json` and
`~/.claude.json`, and logged. If you changed the same setting elsewhere, yours
wins. Where a link could not be made and the session ended up with a folder of
its own (its transcripts in `projects`, `/rewind` checkpoints, todos), and
where Claude made a folder your `~/.claude` does not have yet, that folder is
merged into yours when the session ends, as plain `claude` would have written
it there. Claude's backups of the session's state, plugins, live session
records, editor links, locks and ccx's own folder for the session are not.
Where both hold a file under one name, nothing changes when yours already holds
all of the session's; when the session's is all of yours, byte for byte, and
more, the rest is added to the end of yours, unless yours is a link to a file
elsewhere; anything else stays as yours is while the session's goes to
`rescued/`.

**Detecting a spent account.**

- Claude writes every refused turn into the conversation's transcript, with
  error codes. ccx reads that record, not the screen, so text that talks about
  limits never moves a session. Where Claude's printed words are all ccx has (a
  terminal before its record can be read, a print run's output, an editor
  chat's closing words), they only start the usage check. ccx knows Claude
  2.1.302's wording ("You've hit your session limit · resets 6pm", including a
  spend limit on usage credits) and ignores its usage gauge and its fast mode's
  own limit, after which Claude goes on at standard speed.
- Before acting, ccx confirms the limit against the account's real usage. When
  that check can't answer (its budget is shared by every session on the
  machine), one kind of refusal confirms it instead: one Claude recorded for
  the current turn with `usage_limit_reached` and a limit it names. It holds as
  wide as that limit, the whole account or one model, until the reset it names.
  With no reset named, an account-wide limit keeps the end another session
  already recorded for the account, and anything else takes the configured
  backoff. It never counts while ccx knows of another live Claude on the same
  conversation, because they all write to one record.
- This covers terminal sessions, workers, `claude -p` runs through ccx, and
  editor chats started by `ccx-claude` (below). A `claude -p` run that names no
  conversation (no `--resume`, `--continue`, `--session-id`, `--fork-session`,
  `--from-pr`, `--teleport`, `--cloud` or its old name `--remote`) gets one of
  ccx's own (`--session-id`), so its record can be found. ccx reads these flags
  as Claude does, short ones in a cluster too (`-pc` is print mode with
  `--continue`), and puts every flag it adds before any `--`.
- Two launches still wait for the usage check, because ccx can't tell that a
  refusal there was the run's own: a `claude -p` run with headless rotation
  turned off (its answer goes straight to you, not through ccx), and the launch
  ccx falls back to when no account has a login (a whole terminal session, which
  ccx looks at only once it ends).

**Editor chats through `ccx-claude`.** When the Claude Code extension starts
Claude through `ccx-claude` (its `claudeCode.claudeProcessWrapper` setting), or
Conductor does ([its `claude_code_executable_path`](setup.md#conductor)), one
Claude serves a whole chat and its output goes to the editor, not through ccx.
Either way Claude runs on the editor's own folder (below), brought up on the
active account as it starts, so the chat has your settings, `CLAUDE.md`, skills
and history. `ccx-claude` gives its Claude the folder as the editor's setting
spells it, so every Claude on it shares one Keychain item. The start makes one
try at each step and never waits on a lock: what it could not do then, a refresh
or the move to the active account, is left to a refusal's retry or to ccx's next
event, and Claude runs on the folder whenever it exists and holds a working
login. When there is no folder, or it holds no working login, the chat runs on
the account's own folder, which holds only a login, and the event log says why.
ccx follows Claude's records while it runs: the conversation it is in (a `/clear`
included) and its refused turns, judged by the same rules as in a terminal, and
against the account the folder holds when the refusal is judged, since other ccx
processes move the folder too. A confirmed limit is recorded once for as long as
it lasts, and ccx moves the folder to the next account in place, so the open
chat's next message goes out there. The turn that was refused stays refused. A
limit confirmed after another ccx moved the folder off that account is recorded
all the same, and nothing is moved. A refusal that comes within 40 s of a move
may be the login the folder left, and is passed over. When a move waits on
Claude's locks, a refusal for the limit already recorded tries it again, no more
than once every 20 s. A Claude run this way counts as an editor chat open in the
folder it runs on, and in no other, until `ccx-claude` ends, so that folder stays
while it runs. When a chat closes, a check still under way gets 4 s to be written
down. The extension has Claude write its debug log to standard error: ccx passes
all of it to the editor, never reads it as a limit, and keeps only the last
65,536 characters of the rest. `ccx on` and `ccx editor on` work differently:
they point the editor at the same folder with a setting, and no ccx process runs
beside its Claude.

**The editor's own folder.** `ccx on` and `ccx editor on` set the editor's
`CLAUDE_CONFIG_DIR` to `~/.claude-auto-switch/editor-active`, a folder built
like a session's: your projects, settings, memory, skills, agents and commands,
with only the login its own. A switch (`ccx use`, the dashboard, a session
moving) replaces that login in place, only while the locks Claude takes are
free and never past them, so an open editor chat carries on on the next account
at its next message. On macOS the login goes into the Keychain item Claude
names after the folder as the editor's setting spells it. The folder never
ends, so at every switch, `ccx on`, `ccx editor on`, `ccx doctor` and session
start ccx syncs it with your files both ways: what the editor changed goes into
your `settings.json`, `~/.claude.json` and memory, what you changed comes in,
and where both changed one setting yours wins and the editor's copy goes to
`rescued/`. A limit met inside an editor chat that was not started through
`ccx-claude` is not noticed by itself yet; the editor moves when ccx switches.

`ccx editor off` hands back what the folder holds, saves its login home and
removes it. While an editor chat started through it is open, a Claude
`ccx-claude` runs on it, or something in it cannot be handed back, it stays, and
ccx retires it at a later event. A folder
at that path that ccx did not make is taken over once no editor chat is open in
it, its chats and files kept, and `ccx editor on` says when it could not set
the editor up.

**Moving an older install.** ccx used to point the editor at a link to the
active account's own folder. The first switch or session start after updating
replaces the link with the folder, at the same path, so the editor's setting
does not change. The chats and checkpoints in every account folder are merged
into your `~/.claude` (hard links; nothing is moved or deleted), prompts your
history lacks are added, and an account folder's own settings, memory,
keybindings and Claude choices that are not yours go to `rescued/`. A login the
editor's Claude kept in a Keychain item of its own (#129) goes home to its
account. While an editor chat started through the link is open, the move waits,
for up to a day.

**A renewal is kept until it is saved.** Renewing a login retires the old one
with Anthropic before the new one is saved, so a save that failed used to lose
the account. ccx now writes each renewal first to an owner-only file beside the
login, `.credentials.renewed.json`, and removes it once the save is read back.
When the save fails, no renewal is sent for that account until the kept one is
saved, since what is stored is the login it retired, and the next look at that
account saves it, if it is newer than what is stored: the next renewal check,
a usage refresh, a running session (every 5 seconds for its own folder and
account, and as it ends), and `ccx doctor --fix`, which does this before it
puts back a login cut short. A renewal of a login other profiles shared is
carried to them then, and into the editor's folder when that holds the login it
retired. A session that moves off the account, or ends, lets go of a renewed
login only once the account's own folder holds it, so it never lands in the next
one's place. Where that folder does not take the login, the renewal is kept
there and saved by the next look: a move in place is tried again until it is, a
relaunch goes ahead. The event log says so, and when the folder took no file
either. A session that is killed takes a renewal only it held with it. Nothing
that copies or hands back a folder's files takes the kept file for a login, and
`ccx doctor` names an account with one waiting.

**Detecting a finished login.** A login can be revoked long before its stored
expiry: signed out at claude.ai, or the account put on hold. ccx asks Anthropic
rather than trusting the expiry. A token the usage endpoint turns away is
renewed at once (never one a session or your editor may be using), and when the
token endpoint refuses that, the account leaves rotation. A login saved with no
refresh token cannot be renewed at all, so it leaves rotation the same way once
its access token has expired or been turned away. When only Claude has said so,
its usage is read again a few minutes later, and an answer brings the account
back. A session start asks
first. A "Please run /login" inside a running session is decided within one
check of a few seconds: the account's newer stored login is carried in when
there is one, and otherwise the login Claude was refused with is renewed,
straight at the token endpoint when Claude said the token expired, since the
usage endpoint is often rate limited. When that works, Claude reads its login
again and the carry-on prompt is typed, so the session carries on where it is.
The prompt is left out when the main thread has been answered since the refusal,
a subagent's for one, and not refused again after that.
When the token endpoint refuses it, the account leaves rotation and the session
moves in place to another account, as for a limit (below). When nothing can be
learned in time, the session moves all the same, the account stays in rotation,
and its login is asked about again a few minutes later. A token endpoint that
turns the renewal away without saying the login is finished counts as nothing
learned. Each outcome is in the event log. An account Anthropic put on hold
shows as `on hold`, since signing in again does not bring it back.

A session is not passed round for this. ccx keeps in mind which accounts were
refused and how often the session was moved for it, and only until a turn is
answered. Until then an account that was refused comes after every other, unless
it holds a login Claude was not refused with there, and a session moves off
logins nothing could be learned about at most once for each other account it
has. After that, or with no other account to go to, it stays where it is, is not
told to carry on, and the event log says so once. A login the token endpoint
refused is always moved off, if need be onto an account nothing could be learned
about. With no account left to start on, the run ends and names those it found
to need signing in. An account the session was relaunched off because nothing
could be learned about its login is left out for two minutes: a run that ends
within them does not name it, though it may still work.

Whether a turn was answered is read from Claude's record of the conversation: an
answer to the main thread that names the model it came from. It counts when it is
later than the last move, renewal or start of Claude. A subagent's does not,
since nothing says which login it was asked with. If half an hour of prompts
shows neither an answer nor a refusal, the event log says once that no answer can
be seen, and the record of refusals then lasts for the whole run.

Nor is a session moved for old news. A refused turn counts by the time Claude
recorded it. One from before this Claude was started is passed over. One from
before the session's login was last renewed or replaced, or from the 35 seconds
after that, which Claude may need to read the new login, waits until they are
over. Then Anthropic is asked about the login the session holds. The event log
has a line for each. A refusal that a prompt or an answer came after is not
judged, whenever it is read: what became of that turn says more. Nor is one left
waiting in a conversation Claude is no longer in.

Several rules keep this from costing a login. Sessions on one account are
refused together, and a refresh token works once, so the login they share is
renewed in the account's folder, under its lock, and whoever comes second takes
up what the first brought back. A copy the token endpoint refused, or one older
than what the account holds, is never saved over the account's login, and a
stored login known to be refused is never carried into a session. A login
signed in with while the check ran is left alone, whatever a renewal under way
brings back, and the session stays on it.
A renewal that answers late is saved for its own account: ccx puts no other
login into that session's folder, and does not end, until it is. Closing Claude
can therefore take up to half a minute, and ccx says so after three seconds. A
login only the session holds is not left behind while something else is writing
to its account; the move is tried again.

A move for a refused login waits for whoever is at the keyboard: while there is
text in the input box they have not sent, or a dialog open, and they pressed a
key within the last minute. Closing Claude then closes it. And once the login is
found to work, a draft in the input box is left as it is: Claude is not
relaunched to hand it the carry-on prompt, and the event log says that the login
works again.

**Moving.** A refused turn has already ended, so the session needs another
account and to be told to carry on. ccx replaces the login under the running
Claude, so its subagents, background commands and scheduled loops keep running,
then types a short carry-on prompt into it once Claude is back at its prompt
with nothing typed in the input box (set the prompt with `ccx resume-prompt`, or
`resume` in the config). A subagent's refused turn starts the same move, before
the main thread meets the limit. On a limit Claude opens its own usage-limit
menu (`/rate-limit-options`) and waits there; after a move ccx closes that menu
so the carry-on prompt can be typed, and answers no other dialog. When the next account's login is due for
renewal, ccx renews it first and then moves in place, unless another session may
be using that login, since renewing it would sign that session out. Your editor
being on it does not stop this: ccx renews it under the editor folder's lock as
well, and writes the renewal into that folder.
When every account looks out of room, ccx moves the session in place to the
account a relaunch would have started it on anyway, and says so, because that
judgement is cached and can be wrong. It never guesses its way onto an account
the session itself has seen run out while that limit lasts; when that leaves
nothing to try, the relaunch takes over, as before. A session started anyway,
because every account looked out of room, lets the limit it started under be,
and acts on limits again as soon as another account has room. ccx relaunches Claude with
`--resume <conversation>` and the prompt instead when the limit is one model's,
when the next account has only a long-lived token, when the session was started
with a long-lived token, when the next account's login is due for renewal and
cannot be renewed here, or when the session has stopped and the prompt cannot
be typed safely: something is typed in the input box, a dialog stays open, or
Claude does not say what it is doing. A switch you make yourself (`ccx use`,
`/ccx`) happens in place, by the same rule, renewing a login that is due first;
when it needs a restart instead, ccx waits until Claude has been idle for 20
seconds (`--now` restarts at once).

**One session at a time.** Each session moves on its own: a refused turn moves
that session and no other. A switch you make from the dashboard or with
`ccx use` moves the only running session, or, with several running, the ones
you name (`ccx use <name> --session <pid>`, `--here`, `--all`; the dashboard
asks).

**Updates.** When a newer ccx is installed, each running session moves to it
when Claude is next relaunched or has been idle for 20 seconds, never mid-turn.
So does everything else of ccx's that keeps running: the dashboard at its next
refresh once nobody has pressed a key for 5 seconds and nothing is open on it
(until then it renews and saves no logins, and says so), `ccx auto` before its
next check, and `ccx daemon run` at its next look, a daemon started with
`ccx daemon start` restarting in the background. Each starts the newer ccx in
its place with the same command and ends with it. An editor chat cannot move,
since its Claude belongs to the editor, so once a newer ccx is installed it
saves no more logins, leaves moving the editor's folder to the newer ccx from
the next chat, and says so in the log. `update.follow` off keeps all of these
where they are.

## Which account is next

`ccx order`, `o` in the dashboard, or its settings (`s`) pick the rule:

- **smart** (default): the account that can run longest before any window stops
  it. An account has a 5-hour window, a weekly window, and a weekly window per
  model (Fable). ccx measures them in one unit, full 5-hour windows of work:
  weekly room is converted using what one 5-hour window costs that account's
  week, learned from its own readings (15% until measured). So a 5-hour window
  90% used, or a week 99% used, both mean almost no runway.
  - A week 80% or more used (the account's, or the model's own) is **held
    back**: that account comes after every healthy account that can run at
    least half a 5-hour window, however fresh its own window. What is left of a
    nearly spent week is the least certain number on screen, a second session
    can drain it twice as fast, and kept for last it bridges the hours when
    every healthy account is waiting on its 5-hour window. Against a healthy
    account with less than half a window, it competes on runway: holding back a
    full window for 40% of one would only mean another move within two hours.
    Set the line with `ccx config holdBackAtPercent <50-99|off>`.
  - Among accounts within a tenth of a window of each other, the one whose
    leftover weekly budget would expire unused soonest goes first, then your
    priority order.
  - An account with under a quarter window left is used only when nothing
    better exists: a move rereads the whole conversation without a cache.
  - A **verified** account (Ultra, since 2026-10-30) has no 5-hour limit, so
    only its weeks can stop it, and its runway is a whole window whenever its
    week holds one. That is not a bonus on its own: against an account with a
    fresh 5-hour window, both can run the whole window, so the week that would
    expire unused first still goes first. Budget left at a reset is lost, and
    the later move costs only one uncached read. It does count wherever a
    5-hour window is partly spent, since that window no longer cuts the
    verified account's runway. ccx tells such an account by the usage it reads:
    no 5-hour window, and no "Current session" bar on Claude's usage page.
- **most-room**: the least-used account, by its tighter percentage.
- **priority**: your own order, set with `ccx priority <name> <n>` or `[` and `]`
  in the dashboard.

A pinned account (`ccx use <name>`) comes first while it is enabled, signed in
and not out of room; otherwise the rule above picks, as if nothing were pinned.

## Models

A spent model window stops that model, not the account. ccx keeps a session on
its model while any account has room for it, and only then moves down your
preference chain:

```sh
ccx models                            # show the current chain
ccx models opus fable                 # Opus, then Fable (the default)
ccx models opus                       # Opus only, never fall back
ccx models --strategy account-first   # use each account up across the chain instead
```

`M` in the dashboard cycles the common chains, and its settings (`s`) take a
chain of your own. This applies when a model is in play (`--model`, or `model`
in your settings); otherwise ccx rotates on account capacity alone.
