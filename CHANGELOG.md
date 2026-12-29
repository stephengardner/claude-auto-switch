# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and the project aims to follow
semantic versioning.

## [2.6.36]

### Fixed

- **A session signed out mid-run no longer sits there.** When Claude refused a
  turn with "Please run /login", ccx moved the session only once the token
  endpoint proved the login finished. Any other answer (the usage endpoint
  asking it to wait, a busy lock, being offline) left it where it was, said
  nothing, and looked again only when Claude failed another turn, so an
  unattended session could sit signed out while other accounts had room. Now
  one check of a few seconds decides. The account's newer stored login is
  carried in when there is one; otherwise the login the session holds is
  renewed, straight at the token endpoint when Claude said the token expired,
  since the usage endpoint is often rate limited. When that works, Claude reads
  its login again and the carry-on prompt is typed, so the session carries on
  where it is. When the token endpoint refuses, the account leaves rotation and
  the session moves in place to another account, as it does for a limit. When
  nothing can be learned in time, it moves all the same, the account stays in
  rotation, and its login is asked about again a few minutes later. A worker
  takes the same answers by relaunch. Each outcome, with its reason, is in the
  event log.
- **A session is not passed round for it.** Until a turn is answered, ccx keeps
  in mind which accounts were refused: one of them is gone back to only when it
  holds another login or no other account is left, and a session moves off
  logins it could learn nothing about at most once for each other account. After
  that it stays where it is, and the event log says so. An answered turn clears
  all of it, so a session open for days goes back to an account that has worked
  since.
- **A refusal is judged for the login it was about.** One recorded before this
  Claude was started, or read again in an old conversation, renews no login and
  moves no session. One that comes within 35 seconds of the login being renewed
  or replaced, which is how long Claude may stay on the old one, is looked at
  again when they are over, unless a prompt was taken meanwhile. The event log
  has a line for each.
- **A move for a refused login waits for whoever is typing.** With text in
  Claude's input box that has not been sent, or a dialog open, and a key pressed
  within the last minute, the session is left alone until they stop. If they
  signed in again meanwhile, it stays on that login; if they close Claude, it
  closes. Where the login turns out to work, a draft in the input box is never
  relaunched over: it is left as it is, and the event log says that the login
  works again.
- **The accounts' logins are kept safe while it is decided.** A session's copy
  that the token endpoint refused, or that is older than the login the account
  holds, is never saved over the account's (the event log says
  `stored-login-kept`), and a stored login already known to be refused is never
  carried into a running session. A refresh token works a single time, so
  sessions refused together renew the login they share once, in the account's
  folder and under its lock, and the others take up the result. A renewal that
  answers after the session has moved on is saved for its own account, and none
  is written over a login signed in with while it was under way. A login only
  the session holds is not left behind while something else is writing to
  its account: the move is tried again. And when Claude is closed while a
  renewal is under way, ccx says after three seconds what it is waiting for, up
  to half a minute.
- **A session started when every account looked out of room is carried on when
  its login is refused**, where the whole run used to end.
- **A saved login with no refresh token leaves rotation once it stops working.**
  Nothing can renew such a login, and ccx said so ("no refresh token stored")
  every five minutes, but never wrote it down where rotation looks, so a limit
  moved a session onto it and every new session started on it, each refused on
  every turn until somebody ran /login. Once its access token has expired or
  been turned away it now counts as signed out everywhere a refused login does,
  and comes back by itself when a new login is saved, or when its usage is
  answered again a few minutes later. One whose access token still works is left
  alone.
- **A renewal whose save failed goes home with its own account.** ccx keeps such
  a renewal beside the session's login and saves it a few seconds later. When
  the session had moved to another account by then, it was put in the place of
  that account's login, and saved as that account's when the session ended. One
  save that failed as the session moved could lose it altogether. A session now
  lets go of it only once its own account's folder holds it, read back. A folder
  that does not take the login keeps the renewal beside it, to be saved from
  there, and the event log says so; a move in place waits until it is saved.
  Which of two logins is the newer is still judged by how long each says it
  lasts, as before: a computer clock set back between two renewals can keep the
  older one, and the next session on that account then asks for a sign-in.
- **"Adopted the working one" is said only of a login that was checked.** A
  session start whose stored login was dead took a live session's copy and
  said it had adopted a working login before asking about it; that copy was
  often as dead. The log now says what the check after it found: working,
  dead too, or not checked.

### Changed

- `ccx history --json` gives `login-refused` as the reason of a move made in
  place because Claude was refused for its login, and has two new reasons for
  logins, `renewed-after-refusal` and `stored-login-kept`.

## [2.6.35]

### Added

- **`ccx state` says what the dashboard works out.** Every account now carries
  `configDir` (its profile folder), `runway` (the work it can do before a window
  stops it, in 5-hour windows, with the window that binds, what is left of its
  week and whether it is worth moving onto), `heldBack`, `pick` (its place in
  the order rotation picks from, or null), `onHold` and `pool`, and its usage
  carries `readAt`, when its numbers were last read successfully, which `at`
  cannot say since a failed read moves `at` on over the old numbers. At the top,
  `sessions` (each running session's pid, account, folder and config folder),
  `whenOut` (where a session on the active account goes once that account
  cannot be used: the account, never the active one, the model, whether the
  model changes) and `settings` (the rotation settings in force). All values,
  never the screen's words; `schemaVersion` stays 1, since nothing was renamed
  or removed.
- **A cheap `ccx state`.** `--cached-logins <seconds>` uses a login check at
  most that old instead of asking Claude about every account again, which is
  most of what a read costs. `ccx state`, `ccx list`, `ccx status` and an open
  dashboard (every 20 seconds) remember the checks they make; a check is used
  only for the same account in the same folder, and never once its login file
  has changed, appeared or gone (a login kept in the macOS Keychain is bounded
  by the age alone), and removing, adding or renaming an account, or signing it
  in with `ccx login`, forgets the one under its name.
  Each account says when its check was made (`loginCheckedAt`).
- **Pools.** `ccx pool <account> <pool>` puts an account in the one group it
  is drawn from, `ccx unpool` takes it out, and `ccx pools` lists them. Kept on
  the account's own record and written the way a tag is. Pools never change
  rotation. A ccx older than 2.6.32 drops them, as it drops tags, when it
  rewrites the accounts file.
- **`ccx history --json` gives the moves.** `switchEvents` beside
  `credentialEvents`: each move's kind (moved, move-failed, move-waiting,
  move-asked, editor-moved, ran-out, started), when, from and to which account,
  and why (capacity, asked, proactive, follows-active, session-start,
  continued); a move made early, by `ccx auto` or a session itself, says
  proactive from the request on, since a request now carries why it was made.
  Every login event now carries a `reason` as well, recorded by what wrote it,
  and worked out for older records from what was written then.
- **More JSON.** `ccx tag`, `ccx untag`, `ccx pool` and `ccx unpool` answer
  `--json`, refusals included, and `ccx resume-prompt --json` carries a
  `schemaVersion` like every other JSON output.

### Fixed

- **The login history stops growing.** `credential-log.jsonl` kept every event
  ever written, while everything that reads it reads only its last 256 KB: one
  machine's had 43,504 lines, 4.2 MB over 85 days. Past 256 KB it is now
  moved aside whole as `credential-log.jsonl.1`, replacing the one before, so
  what is read is always there and each file holds about 256 KB, a few lines
  more when several processes write as it moves (524,447 bytes together at most
  over 20,000 appends, measured). Moved, never copied, so a line another ccx was
  writing as it moved lands in one file or the other. The first move after an
  upgrade takes the old file whole, and the next one, 256 KB of events later,
  replaces it.
- **The cost `ccx state` is documented at.** "Polling every couple of seconds is
  fine" did not survive a measurement (48.75 s for one read of 17 accounts);
  docs/reading-ccx-from-another-program.md says what a read costs, and how to
  make it cheap.

## [2.6.34]

### Fixed

- **A session ccx moves to another account carries on by itself again.** Claude
  Code 2.1.349 and later stops, at the first message after its login changes,
  on "This session belongs to another account" (Exit, Change login, Copy, or
  Continue and don't ask again), and nothing answers it in a session ccx
  carries on unattended, so every move after a limit sat there until someone
  came back. Each move now records Claude's own "Continue, and don't ask
  again" answer in the session's folder before Claude reads it, for moves into
  the account it moves to from every other account ccx holds. The session
  keeps its id, so ccx goes on following it. A login ccx does not hold (one
  signed in by hand with `/login`, or your own when it is not registered) is
  still left to Claude's question, which warns that the conversation goes to
  that account's organization. Answers already there are kept, and none of
  this reaches your own `~/.claude.json`.
- **A `~/.claude.json` that holds no object no longer breaks a session's
  first start.** A file holding `null`, a list or a number was read as the
  user's config and threw; it now counts as none, as a missing or unreadable
  file already did.

## [2.6.33]

### Added

- **`ccx state` says who a signed-out account claims to be, as a claim.** A
  signed-out account with no address recorded (added without `--email`, and
  never signed in through a ccx that confirmed its owner) had no `email`, even
  when its profile said who it was. It now carries `claimedEmail`: what the
  profile's own `.claude.json` says it is signed in as. It is unchecked, and
  `ccx login` does not check a sign-in against it, so it is never proof of
  which account will approve one. It is given only when there is no `email`,
  and left out when any account reports or is recorded as that address, or
  another account without an `email` claims it too, since a refused sign-in
  leaves the profile claiming the address it was refused for. `email` keeps
  its meaning: the address `claude auth status` reports, else the one
  recorded for it. Reading never writes the record.

### Fixed

- **`ccx list` and `ccx status` name an account as `ccx state` does.** They gave
  only the address `claude auth status` reported, so a signed-out account had
  none even when one was recorded for it. They now give the reported address,
  else the recorded one, so `ccx list --json` and `ccx status --json` give a
  signed-out account its recorded `email` (an addition; no schema bump).
- **A sign-in refused for being another account says "recorded as".** The
  address it names is the one ccx recorded, from `ccx add --email` or from an
  earlier sign-in whose owner the API confirmed; "registered as" said the
  first even when it was the second.

## [2.6.32]

### Added

- **Tags on accounts.** An account out of rotation can now say why: it is lent
  to someone, kept for a bot, or used for other work. `ccx tag <account> pat
  bot` labels it, `ccx untag` removes labels (`--all` for every one), and `ccx
  tags` lists every tag with its accounts and which are disabled. Tags are
  lowercase, 1 to 32 characters of letters, digits, `.`, `_` and `-`, at most
  16 per account; anything else is refused with the tag named, never changed
  quietly. They live on the account's own record, so a rename keeps them and a
  removal drops them, and they never change rotation.
- **Acting on a tag.** `ccx disable --tagged pat` and `ccx enable --tagged pat`
  change every account carrying it (repeat `--tagged` to need several), and
  `ccx list --tagged pat` shows only those. `ccx disable lent --tag pat` disables
  and tags in one step, and `ccx add work2 --tag bot` tags at creation. Nothing
  is changed when a tag is bad, or when no account carries the one asked for;
  the refusal names the tags in use.
- **Tags on screen.** A dashboard row ends with its tags (`#pat #bot`), the line
  about the highlighted account names them, and `g` edits them in a box that
  holds the current ones (empty clears them). `ccx list` has a TAGS column,
  `/ccx swap` shows them, and `ccx state` gives every account `tags`.

### Changed

- **A field from a newer ccx survives this one.** The account and usage files
  keep fields this version does not know when it rewrites them, rather than
  dropping them, which is how 2.6.30's "no 5-hour limit" was lost while sessions
  started before it still ran.

## [2.6.31]

### Fixed

- **A dashboard left open moves to a newer ccx.** A `ccx dashboard` went on
  running the code it was started with for as long as it stayed open. One
  started two minutes before 2.6.26 was installed ran 2.6.21 for 13 days, and
  each time it renewed an idle account's login it saved it through 2.6.21's
  Keychain save, which cut it short (#179): eight accounts broke that way. The
  dashboard now starts the newer ccx in its place, with the same command, at
  its next refresh once nobody has pressed a key for 5 seconds and nothing is
  open on it. While a box, a question or the settings panel stays open, it
  renews and saves no logins, and says so on the screen.
- **So do `ccx auto` and `ccx daemon run`.** `ccx auto` moves before its next
  check, and the daemon at its next look. A daemon started with
  `ccx daemon start` starts the newer one in the background the same way, so
  `ccx daemon stop` stops that one. Each moves only while it holds no lock, so
  a move of the editor's login a switch started finishes first, and the older
  process then ends, so nothing it left waiting runs again on the old code.
- **An editor chat stops saving logins once a newer ccx is installed.** Its
  Claude is the editor's, so the chat cannot move; it records a limit as
  before, but leaves moving the editor's folder, and taking a renewal its
  Claude made home, to the newer ccx from the next chat, and says so once in
  the log.
- **A renewed login is kept until it is saved.** A renewal retires the old
  login with Anthropic before the new one is saved, so a save that failed lost
  the account, and the copy kept before it (`.credentials.prev.json`) was the
  login Anthropic had just retired: five of the eight above could only be
  mended by signing in again. ccx now writes each renewal first to an
  owner-only file beside the login, `.credentials.renewed.json`, and removes
  it once the save worked. When the save fails, the renewal reports why, no
  renewal is sent for that account until the kept one is saved (what is stored
  is the login it retired), and the next look saves it whole if it is newer
  than what is stored:
  the next renewal check, a usage refresh, a running session (every 5 seconds,
  for its own folder and its account's, and as it ends) and
  `ccx doctor --fix`, which does it before putting back a login cut short. A
  renewal of a login other profiles shared is carried to them then, and into
  the editor's folder where that still holds the login it retired. `ccx doctor`
  names an account with a renewal waiting, and counts the kept file as a login
  file in its git check.

## [2.6.30]

### Added

- **ccx knows a verified account has no 5-hour limit.** Since 2026-10-30 a
  verified Ultra account has only weekly limits, and Anthropic's usage answer
  for it has no 5-hour window at all: `five_hour` is null and `limits` has no
  `session` entry. ccx read that as a 5-hour number it could not get, so the
  dashboard drew `?` in the 5-hour column, as for an account nobody had
  looked at, and the line under the table offered such an account for "a full
  5-hour window". ccx now records it as a fact about the account
  (`noFiveHourLimit` in the stored usage and in `ccx state`), kept apart from a
  number that was not read. It is claimed only on positive evidence: the
  answer's `limits` list must be there and the week must have been read, so an
  older or partial answer never hides a real 5-hour window behind it. Once
  recorded, it stands until a reading shows a 5-hour window again; a failed
  read, or one that cannot tell, leaves it as it was. The 5-hour reading is
  also taken from the `session` entry when the `five_hour` block has no number.
- **The dashboard, `ccx usage` and `/ccx swap` say `no limit`.** The 5-hour
  cell of such an account reads `no limit` (`none` once the bars are gone, in
  the same width, so the columns stay in line). The line about the highlighted
  account says `no 5-hour limit (a verified account)`, and where a session
  goes next is told by the week: `ultra (no 5-hour limit; 72% of its week
  left, resets in 11h 40m)`.
- **The pick order reads it by its weeks alone.** With no 5-hour window to cut
  it, its runway is a whole window whenever its week holds one, and nothing
  binds inside that. Having no 5-hour limit is deliberately not a bonus on its
  own: against an account with a fresh 5-hour window both can run the whole
  window, so the week that would expire unused first still goes first, since
  budget left at a reset is lost and the later move costs one uncached read.
  An account with a 5-hour window ranks exactly as before. The window cost an
  account learned while it still had a 5-hour window is kept.

### Fixed

- **A removed account's usage goes with it.** `ccx remove` (and `x` in the
  dashboard) left the account's stored usage behind, so an account added later
  under the same name started from the old one's numbers. Removing now drops
  them, as a rename already moves them, and `ccx add` drops anything an older
  version left under the new name.
- **A usage refresh no longer undoes what changed while it ran.** It read the
  stored usage, spent seconds asking for each account's numbers, then wrote
  back everything it had read, so a rename or removal made meanwhile, or
  another session's refresh, was lost. It now writes back only its own
  accounts, over the file as it is at that moment: never one removed or
  renamed meanwhile, never a failed read over an entry someone else updated,
  and never an older reading over a newer one. The dashboard also re-reads
  the stored usage after it adds, renames or removes an account.

### Changed

- **New README pictures.** The dashboard picture is drawn at full width, with a
  verified account in it, and every picture now draws its bars as bars and pins
  each column to the grid, so they line up whatever font the reader has. Block
  characters used to come out taller than a line and a little apart, and the
  headings drifted off their columns.

## [2.6.29]

### Fixed

- **Switching account no longer swaps out your MCP sign-ins.** Claude keeps the
  sign-ins you made with `claude mcp login` in the same login text as the
  account's own, under `mcpOAuth`, and every move wrote the next account's whole
  saved text over the folder's, so what the folder's Claude had signed in to was
  replaced by whatever that copy had last captured, often nothing. A refresh
  token of such a sign-in works once, so two places holding one cancel each
  other at the first refresh, and ccx now keeps one live holder of each. A
  folder Claude runs in (a terminal session's, the editor's) keeps its own
  through a switch, a renewal carried into it and a login pulled in from the
  account's saved copy, and an account's saved login keeps its own when a login
  is saved home into it from a folder that goes on running. A folder that ends
  parks its sign-ins in the account it ends on, server by server. For a server
  both hold, the sign-in that expires later stays, since new folders start from
  copies of what is parked and the later one was refreshed last, and the ending
  folder's stands when the two expire together or one does not say. A sign-in
  parked for a server the folder does not hold stays, so two folders that end on
  one account each leave theirs, and signing out of a server in one folder does
  not remove a sign-in another folder parked for it. A terminal session parks at
  its end, even when its Claude is signed out or signed in as someone else, and
  the editor's folder when it is retired, even when its Claude login is no newer
  than the saved one or is not the account's. The editor's folder is read in
  every Keychain item its editors' Claudes keep a login in, and in its file when
  a spelling of its path has no item, where it used to be read in the first
  only. Where two hold a server the sign-in that expires later is parked, and
  the one read first when that is not known. A folder with no login yet starts
  with what its account's saved login holds. Each Keychain item of the editor's
  folder, whichever way an editor spells its path, keeps its own. A login with
  no MCP sign-ins on either side is written exactly as before. A login long
  enough to carry several goes in `security`'s arguments, as since 2.6.26;
  docs/how-it-works.md says what that shows other programs.
- **A move that fails partway puts back what the folder held.** A terminal
  session's move was undone from the copy of the login kept at the last install,
  and none is kept when the folder holds no working login, so the undo could put
  back an older login than the one the folder held. It now puts back the text the
  folder held when the move began, and keeps a sign-in its Claude refreshed
  meanwhile.
- **A text that holds only MCP sign-ins is no longer taken for a Claude login.**
  A login counted as usable when it held any non-empty value, a rule that keeps
  ccx from refusing a login format it does not know, and MCP sign-ins met it. A
  text with only those could be saved home as an account's login or counted as a
  working one. They no longer count toward it.
- **`ccx doctor` and a `ccx-claude` launch count the editor's folder as signed
  out when the login it holds was refused.** A refusal is filed under the whole
  text of the account's saved login, which the folder's now differs from by its
  MCP sign-ins, so it was not found. A folder that holds a login its Claude
  renewed since is not counted as signed out.

## [2.6.28]

### Added

- **Conductor's chats run through `ccx-claude`, on the editor's own folder.**
  One top-level line in `~/.conductor/settings.toml`,
  `claude_code_executable_path = "<path of ccx-claude>"`, runs every Conductor
  chat through ccx (docs/setup.md). Both ways `ccx-claude` is started, as the
  extension's `claudeProcessWrapper` and as Conductor's executable, now bring
  the editor's folder up on the active account and run Claude on it, with your
  settings, `CLAUDE.md`, skills, agents, MCP servers and history. Before, Claude
  ran on the account's own folder, which holds only a login, so a chat lost all
  of that and its history was split by account (#157, which #168 fixed for the
  editor's setting but not for `ccx-claude`). Conductor's arguments reach Claude
  untouched, and ccx writes nothing to Claude's standard output and holds no
  standard input. Claude is given the folder as the editor's setting spells it,
  or ccx's own path when none does, so every Claude on the folder keeps its
  login in one Keychain item, and a renewal is never in a second one that the
  next move would overwrite. ccx notes that spelling in the folder's record, so
  editing the setting away by hand does not leave the item unread while that
  Claude goes on using it.
- **A launch through `ccx-claude` never waits long and never drops your setup.**
  A chat that is starting makes one try at each step. It does not wait for ccx's
  editor lock or for Claude's locks, and what it could not do then, a refresh or
  the move to the active account, is left to the retry a refusal makes or to
  ccx's next event. It runs on the editor's folder whenever that folder exists
  and holds a working login. It runs on the account's own folder, as before,
  only when there is no folder and none could be made, or the folder has no
  working login to run on, and the event log says why.
- **A limit a `ccx-claude` chat meets moves the editor to the next account at
  once.** A confirmed limit used to set the active account for the next chat
  only, and the chat that met it failed every turn until it was closed. ccx now
  moves the editor's folder in place, so the open chat's next message goes out
  on the next account; the turn that was refused stays refused. When Claude's
  locks hold the move off, the next refusal for the limit already recorded tries
  it again, no more than once every 20 s, and asks the usage endpoint nothing.

### Fixed

- **A refusal is judged against the account the editor's folder holds when it is
  judged.** It used to be the account picked at launch, though other ccx
  processes move the folder too. The usage check runs on that account's own
  folder, never the editor's, whose login is renewed and replaced. A refusal that
  comes within 40 s of a move may be the login the folder left, and is passed
  over, so it costs no check and holds up no other. A renewal the editor's Claude
  made of the account is taken home before the check. A limit the check confirms
  is recorded even when the folder has moved off the account meanwhile, since
  the check ran on that account's own login; only the pick of a next account and
  the move are skipped then, and the event log says the editor had already moved.
- **The editor's folder is not retired under a Conductor chat.** The extension's
  chats are told by the record Claude keeps, which names the extension; a Claude
  `ccx-claude` runs is now noted while it runs, with the folder it runs on, and
  `ccx off`, `ccx editor off`, a retirement already pending and the take-over of
  a folder ccx did not make wait for it. A note holds off only what is done to
  its own folder, so a Conductor user who always has a chat open does not defer
  the merge of an account's folder, or the removal of a folder ccx took over,
  for ever. The note goes when `ccx-claude` ends however it ends, including when
  it gives up on a Claude that will not end. A launch through `ccx-claude` clears
  a retirement that is pending, as an editor setting naming the folder does.

## [2.6.27]

### Fixed

- **A move under a running Claude no longer holds up its terminal on the
  macOS Keychain (#173).** Once a move in place held Claude's two locks, it
  read and wrote the logins it moved between by running `security` on the
  thread that relays Claude's terminal and the keys typed into it: for a
  switch with both logins in the Keychain, two reads and two writes, eight
  calls since 2.6.26 made a write three, each allowed up to 2 s. That Keychain
  work now runs off the thread, with both locks held until the move has
  finished or been rolled back, and their times kept fresh, so a Claude that
  wants one meanwhile finds it busy, not abandoned. The session counts as on
  the new account only once the move has
  finished: a switch, the move a limit makes and the move for an Artifact call
  each act on it then, and meanwhile nothing else moves the session, no limit
  is read off the screen, and the launch does not end. A move that fails
  partway is rolled back and says nothing of the account it was going to; one
  asked for with `ccx use` used to throw out of the session's poll, where
  nothing caught it. Found on the way: a move put in the next account's login
  as the session last read it, even when another ccx had renewed it a moment
  before, and a switch asked for while a move was being made was dropped with
  it. An account added while Claude runs has its login read off the thread
  before anything decides on it, and a switch to it waits until then.

## [2.6.26]

### Fixed

- **A long login is saved whole in the macOS Keychain.** ccx saved a login by
  one line to `security -i`, which takes about 4 KB a line and stores a longer
  one cut short, so any login over about 2,000 characters (one carrying
  sign-ins to other services is) was saved broken, and Claude then found no
  login there. A running session saving its renewed login home did this again
  on every try, so an account's stored login broke minutes after each sign-in,
  and `ccx list` showed nearly every account signed out. A login too long for
  one line is now saved in `security`'s arguments, as Claude Code saves one;
  for the moment `security` runs, other programs running as you can see it
  there, which a line on standard input never shows, so a login that fits
  still goes that way. A save the item does not then show puts back what it
  held before, and one made with no way to read what the item holds is not
  made.
  `ccx doctor` names a login saved cut short, and `ccx doctor --fix` puts back
  the one kept before it, for each account no running session holds; a
  running session saves its own working login home once it moves to this
  version.

## [2.6.25]

### Fixed

- **A session's own transcripts and folders go into `~/.claude` when it ends
  (#175).** Where a terminal session's link to `~/.claude/projects` could not
  be made, its chats were in a `projects` folder of its own, and were deleted
  with the session folder, so `--resume` and `/resume` could not find them; a
  folder Claude made in the session that `~/.claude` did not have yet went the
  same way. Both are now merged into `~/.claude` by the rule the session's
  other folders use since 2.6.24: a chat yours also has under that name and
  differs from is kept in `rescued/<pid>-projects/`, and while one cannot be
  kept, the session folder stays for the next clean-up. Claude's backups of the
  session's state, plugins, live session records, editor links, locks and the
  folder ccx keeps in a session for the Artifact hook are left out. A session
  whose folders are all links, the usual case, hands back nothing and looks
  inside none of them. Also, linking a folder that has been moved aside ten
  times or more now merges the copy it has just moved aside, rather than the
  ninth.

## [2.6.24]

### Fixed

- **A session's own copy of a file is kept, never dropped, when it ends
  (#170).** A folder a terminal session held of its own rather than by a link
  into `~/.claude` (a `/rewind` checkpoint or todo folder made where the link
  could not be made) was merged into `~/.claude` when the session ended, and
  where `~/.claude` already had a file of the same name with other contents,
  yours stayed and the session's went with its folder, with nothing in
  `rescued/`. Such a file is now settled by the rule the editor's folder
  uses: nothing changes when yours already holds all of the session's; when
  the session's is all of yours, byte for byte, and more, the rest is added to
  yours, unless yours is a link to a file elsewhere; anything else stays as
  yours is while the session's is kept in `rescued/<pid>-<folder>/`. While it cannot be kept there, the session folder
  stays, and the next clean-up tries again.

## [2.6.23]

### Fixed

- **A running session no longer stalls its terminal on the macOS Keychain
  (#167).** On macOS a running session read its logins from the Keychain by
  running `security` on the thread that relays Claude's terminal and the keys
  typed into it, several times a second (the login check every 400 ms, the
  look for a renewal made elsewhere every 5 s, the checks before a move and a
  renewal). Each read stopped the terminal for its length, so Claude's output
  stuttered and typing lagged all the time. While Claude runs, a read on that
  thread is now answered with the login as last read, and a login is read
  again, by a `security` process that leaves the thread free (with the same
  2 s limit), only when its folder says it may have changed. Claude 2.1.302
  writes its login only inside a lock it makes and removes in its folder
  (`.storage-write.lock`, and `.oauth_refresh.lock` around a whole renewal),
  which changes the folder's time after the write, and every write ccx makes
  changes it too, so a renewal Claude makes is noticed at the next look, as
  before. A login is read again too while its folder is still settling, and
  at least once a minute whatever its folder says. Every login a session
  looks at is kept for as long as Claude runs, so a switch made after a quiet
  spell never reads one on that thread.
- **What a session does when a login changes runs off the thread too.**
  Saving a renewal Claude made home to its profile, carrying it to profiles
  that share the login and into the editor's folder, taking up a renewal made
  elsewhere, and renewing a login before a move now wait for their locks on
  timers and read and write the Keychain with the thread free.
- **A move in place never writes past its Claude's locks (#171).** A terminal
  session's move to another account waited up to 2 s for the lock its Claude
  takes while renewing its login, with the terminal stopped, and then wrote the
  new login anyway, so a renewal under way could land on top of it. The move
  is now made only while ccx holds both locks that Claude takes, around its
  login and around its state (`.claude.json.lock`), as the editor's move is,
  tried once at each look and never waited for on the thread. While either is
  taken nothing is written, no other session is told this one is on the next
  account, and the session stays on its account: a switch you
  asked for is kept and made at a later look, and says so after 10 s; a move a
  limit makes is tried again every 200 ms for 10 s, then the session is
  relaunched on the next account instead; a move for an Artifact call waits
  for the next look. A renewal ccx carries to a profile sharing the login never
  writes past that profile's lock either.
- **Bringing the editor's folder into step from a session waits for nothing.**
  At a switch the session moves the editor too, and that refresh could wait up
  to 5 s for ccx's own write-back lock with the terminal stopped; from a
  session it now tries that lock once and leaves the refresh to the next event.
  A renewal the editor's Claude made, saved home from a session, tries the lock
  of a profile sharing that login once, where it waited 2 s and then wrote past
  it.

## [2.6.22]

### Fixed

- **The editor runs Claude in a folder of its own, the user's Claude but for
  the login (#157).** `ccx editor on` used to set the editor's
  `CLAUDE_CONFIG_DIR` to a link ccx pointed at the active account's own folder,
  so the editor's chats were split by account (a chat started on one account
  did not resume on another), and the editor ran without the user's settings,
  `CLAUDE.md`, skills, agents and commands. It is now a real folder at the same
  path (`~/.claude-auto-switch/editor-active`), built by the same code as a
  terminal session's folder: `projects` and the rest of `~/.claude` linked in,
  the user's settings, and Claude's state built from the user's own, with only
  the login the editor's.
- **A switch moves the editor in place.** The next account's login and identity
  are written into the editor's folder only while ccx holds both locks its
  Claude takes, its login's and its state's; while either is taken, ccx looks
  again every 200 ms for 10 s without holding anything up, then leaves the move
  to its next event, `ccx doctor` included, and never writes past them. On
  macOS the login goes into the Keychain item Claude names after the folder
  exactly as the editor's setting spells it (a trailing separator or a
  different case included). On macOS the editor stopped following switches once
  its Claude had saved a login, and that save removed a profile's login file
  (#129); now its save goes into its own folder, and no profile loses its file.
  A login the editor's Claude renewed goes home as the editor moves off it. A
  move, the editor's or a terminal session's, whose write of the next account's
  identity fails is rolled back, rather than left on the new login beside the
  last account's identity, and a move to an account with no identity of its
  own leaves none of the last one's behind.
- **The folder never ends, so it is kept in step with the user's files.** At
  every switch, `ccx on`, `ccx editor on`, `ccx doctor` and every terminal
  session's start, its settings, the choices in `.claude.json` (MCP servers,
  trusted folders, preferences) and `CLAUDE.md`, `keybindings.json` and the
  prompt history are synced both ways by the three-way rule a session's
  hand-back uses: what the editor changed goes to the user's files, what the
  user changed comes into the editor, and where both changed one thing the
  user's stays and the editor's copy is kept in `rescued/`. Writes to the user's
  files take ccx's write-back lock, the editor's `.claude.json` is written under
  the lock Claude takes for it, every file is written whole, and two refreshes
  never run at once.
- **Renewing the login the editor holds keeps the two apart.** ccx renews it
  only while holding the editor folder's lock as well as the profile's, for
  the whole renewal, with the token request's usual 30 s, writes the renewal
  into the folder before letting go, and sends nothing while the editor's Claude
  holds the lock. Claude 2.1.302 renews only within 5 minutes of expiry, ccx 10
  minutes ahead, so on schedule they never meet; when they do, Claude finds the
  lock busy, sends nothing, and reads ccx's renewal at its next look. A renewal
  made elsewhere of that login is carried into the folder, waiting for its lock
  without holding up a terminal session. One that cannot be written into the
  folder then is queued, one per login it replaces: the process that renewed
  tries it again once a second for 10 s, then every running ccx session (every
  5 s) and every usage refresh looks, and the editor's next event pulls it in
  as well, since the editor's Claude would otherwise send the retired token at
  its own renewal and be signed out. One the editor's Claude made there
  goes home, once the API confirms whose it is, before ccx renews that account,
  including at a session start and, looking once a minute, from a terminal
  session on the same account. While whose it is cannot be asked (the lookup
  gets 3 s), it cannot be saved home, or the Keychain item it would be in cannot
  be read, ccx renews nothing of that account, and a session start goes ahead
  on the login it has.
- **An existing install moves into the folder by itself, losing nothing.** At
  the first switch or session start, the old link is replaced by the folder at
  the same path, so the editor's setting is not changed and the editor need not
  restart. The chats and checkpoints in every account folder are merged into
  `~/.claude` by hard link where the volume allows, and the prompts the user's
  history lacks are added to it. Where `~/.claude` already has a file of
  that name, a chat that ran on in the account folder has the rest of it added,
  and a file that differs otherwise is kept in `rescued/` while the user's
  stays. An account folder's own
  `settings.json`, `CLAUDE.md`, `keybindings.json` and Claude choices that are
  not the user's are kept in `rescued/` rather than applied, and nothing in an
  account folder is moved or deleted. A login the editor's Claude kept in a
  Keychain item of its own goes home to the account it belongs to. While an
  editor chat started through the link is open, the move waits for up to a day;
  when it goes ahead with one still open, it merges once more after that chat
  closes, for what it went on writing where the link led, and a merge that
  fails is tried again at later refreshes until it succeeds.
- **`ccx editor off` retires the folder losing nothing.** Its login goes home,
  what it holds of the user's files is handed back, any folder its Claude made
  of its own is merged into `~/.claude`, it is removed with the login wherever
  a Claude on it could read it, and the editor's setting is removed. While an
  editor chat started through it is open, the folder stays, and ccx retires it
  at its next event after those have closed; while something in it cannot be
  merged, it stays too, and ccx tries again at its next event. `ccx editor off`
  says which. How each editor's setting spelled the folder is kept before the
  setting goes, two editors included, so the Keychain item named after it is
  never left behind with a login in it.
- **A folder at the editor's path that ccx did not make is taken over.** An
  editor's Claude makes one when it runs on that path with ccx's folder gone.
  ccx used to leave it, and `ccx editor on` still said the editor was set up.
  Once no editor chat is open in it, its chats and files go into `~/.claude`
  by the move's rule, its own settings and the like into `rescued/`, the login
  its Claude ran on home to its account (into `rescued/` when ccx has no such
  account), and ccx's folder is built in its place. The folder taken over is
  kept aside until all of that has been kept, once each; a Claude state file
  there that does not parse is kept whole. `ccx editor on` and `ccx on` now
  say when the editor could not be set up, and why.
- **A Claude folder never shares a lock.** A folder in `~/.claude` that is a
  lock, such as the one Claude holds while it renews its login, is no longer
  linked into a session's or the editor's folder as it starts; the link handed
  one Claude's lock to another. A terminal session's folder also stays, for
  the next clean-up, while a folder of its own could not be merged into
  `~/.claude`, where it used to be removed with it, and so does one when no
  home directory can be found to find `~/.claude` by; the move of an older
  editor install then keeps its note to merge the account folders again.
- **One kind of folder for every Claude ccx runs in a terminal or as a worker.**
  The build a session folder had inline is now one piece
  (`session/claude-folder`), used by terminal sessions, workers and the editor.
  `claude -p` runs still run in the account's own folder (#160).

## [2.6.21]

### Fixed

- **A running session no longer freezes Claude's terminal while it waits for
  the limits ledger or the event log (#165).** ccx relays Claude's output, and
  the keys typed into it, on the same thread that records a limit met under a
  running Claude and writes each line of the event log. Both waited for their
  lock by blocking that thread: up to a minute for the ledger (since 2.6.17)
  and five seconds for the log, whenever another ccx was in the middle of a
  change. The ledger's wait now leaves the thread free, by the same rules: a
  live holder is still waited for until its lock is a minute old. Until the
  limit is written, the session counts it as written, and any later ledger
  change of that process writes it first, so the changes reach the file in the
  order they were made. A log line that finds
  the lock taken is kept and written once the holder lets go, in order. What
  is still waiting is written as the process exits, and before a session
  hands itself over to a newer ccx.
- **The relay test of #165 measures the relay.** It failed once on Windows
  with a 1,863 ms gap. That gap was the quiet after Claude exits, which on
  Windows is always over a second: node-pty reports an exit only a second
  after it, and ccx then waits for the last output. In 20 rounds it was
  1,267 to 1,365 ms, against a 1,500 ms limit. The test now judges only what
  Claude wrote while it ran, against each time ccx found the lock taken, so a
  stalled machine cannot fail it and a wait on the relay's thread does.

## [2.6.19]

### Fixed

- **ccx knows Claude 2.1.302's words at a limit (#164).** 2.1.302 says every
  limit of the account's own as "You've hit your …" ("You've hit your session
  limit · resets 6pm", "You've hit your limit · resets 9pm", "You've hit your
  monthly spend limit · raise it at …"), and none of ccx's limit words matched
  it. Where Claude's words are all ccx has (a terminal before its record can be
  read, a `claude -p` run or a worker that keeps none, an editor chat's closing
  words), a spent account went unnoticed. Those words now start the usage
  check, which still decides. A spend limit on usage credits counts: Claude
  says it only for a refused turn, and records that turn as a spent usage
  limit. Fast mode's own limit does not: Claude goes on at standard speed, so
  its notice ("Fast limit reached and temporarily disabled") no longer starts
  a check, nor do the usage-credits panel or the hint at the end of the usage
  gauge ("· /usage-credits to keep using Claude Code").
- **Two editor tests no longer depend on a 4 s window (#163).** They gave the
  first refused turn a reset 3 to 4 s after sending it, so a Windows runner
  that took longer to judge it saw the limit as already over. The reset is now
  hours away, each test waits for ccx's verdict, and "after the reset" is
  reached by moving the recorded limit's end on the test's ledger. A hot-swap
  test with a 100 ms hold now runs on a clock it moves itself.

## [2.6.18]

### Fixed

- **`ccx-claude` no longer keeps an editor chat's whole debug log (#158).** The
  extension starts every chat's Claude with `--debug --debug-to-stderr`, and
  that Claude runs until the chat closes, so ccx held a string that grew for
  hours and read all of it for limit words as the chat ended. ccx now passes
  standard error on as before and keeps only the last 65,536 characters of
  Claude's own words there. Claude 2.1.302 writes each debug entry as one line,
  `<time> [LEVEL] <message>`, and those lines are never kept or judged: they
  talk about rate limits in ordinary turns, and they name models, which could
  narrow what the usage check reported. A chat that closes on such a line no
  longer costs a usage check.
- **A terminal judges a held refusal on the conversation it was read from
  (#159).** A refused turn read while a check was under way, or during the
  pause after one, was judged later on the conversation the session followed
  by then, so after a `/clear` another live Claude on the first conversation
  went unseen, and its refusal could be taken for this session's. The record
  watch now hands out each refusal with the conversation it was read from, and
  every check takes it from there, in the terminal and in the editor alike;
  the time of the last typed prompt is still read when the check is made.

## [2.6.17]

### Fixed

- **On Windows, ending a Claude that has just ended no longer kills some other
  process five seconds later (#152).** node-pty reports a terminal's exit a
  second or more after it happens, so ccx can set out to end a Claude that is
  already gone: one that said there was nothing to resume and exited, or one
  that exited by itself on a limit as ccx confirmed it. taskkill then failed,
  and ccx fell back to node-pty's own kill(), which starts a helper to list the
  terminal's processes. The helper cannot attach to an ended terminal, and five
  seconds later node-pty kills Claude's old pid, whichever process Windows has
  given it to by then. ccx no longer hands a Claude to node-pty's kill() on
  Windows: when taskkill fails, a Claude still running is ended by its pid, and
  one that has ended is left to report its exit.
- **A limit recorded while another ccx is held up in the middle of a change is
  no longer lost (#152).** A change to the limits ledger holds its lock for a
  few milliseconds. ccx waited 5 s for a holder that was still running and then
  wrote without the lock, so when the machine stalled for a few seconds the
  holder, as it went on, wrote back what it had read and erased the change.
  The Windows CI runner stalled that long: a 1 s timer in another test fired
  8.3 s late. A running holder is now waited for until its lock is a minute
  old and then taken over, and one that has exited is still taken over at
  once. The wait holds up whatever asked for as long as the holder holds,
  which is milliseconds unless the machine is stalled.
- **The two Windows tests #152 still held open wait for events (#152).** The
  terminal probe at the top of each terminal test file killed a probe that had
  already ended, so five seconds later node-pty killed its pid. In the
  usage-check file that kill lands in the second test just after its Claude
  starts (39 rounds of 40), and the one time that test failed, its session
  ended right then. The probe is shared now and is never killed. The ledger race tests held the lock for a fixed 2 s; the other
  process now holds it until ccx is seen waiting for it.

## [2.6.16]

### Fixed

- **An editor chat through `ccx-claude` moves the editor off a spent account
  while the chat is still open, even while ccx's usage check is turned away
  (#153).** One Claude answers every turn of an editor chat and ends only when
  the chat closes, and ccx looked only at its standard error then, long after
  a refusal stops speaking for the turn in front of it. ccx now follows that
  Claude's own records while it runs, as it does a terminal session's: the
  conversation from the per-process record Claude keeps in the account's
  folder (a new chat, a resumed one, and a `/clear` inside one process), and
  that conversation's record as it grows. A turn refused for a spent limit is
  judged by the same rules as in a terminal: a limit Claude names, newer than
  this Claude's start and its last typed prompt, not yet reset, and no other
  live Claude on the conversation. A confirmed limit is recorded on the ledger
  and the editor's active account moves, once per limit: a retried turn, or
  limit text on standard error at the end about a limit the record already
  proved, records nothing again. A resumed chat's record is read from where it
  ended at launch, since the extension starts Claude to send a turn at once.
- **What the editor counts as already recorded is the ledger's word.** An
  editor's Claude outlives a limit's reset, so a chat that meets the limit
  again after it is checked and recorded again, and so are its closing words.
  A refused turn the check found no limit behind holds the next ones back for
  20 s, by the same rule as a terminal session (`session/check-backoff`), so
  each retried turn no longer asks the shared usage endpoint again; one held
  back is asked about as Claude exits. A refusal held back is judged on the
  conversation it was read from, so a `/clear` meanwhile cannot hide another
  live Claude on it, one held for the whole account is no longer pushed out
  by a later one for one model, and none is left unasked behind one the
  ledger has meanwhile come to hold.
- **`ccx-claude` finishes a check under way when the extension ends it.** The
  extension sends SIGTERM 2 s after it closes a chat whose wrapper still runs,
  and SIGKILL 5 s later. The wrapper now passes SIGTERM on to Claude while it
  runs, gives a check under way 4 s to be written down, and then ends; before,
  Node ended it at once and the limit was lost. Windows gets no SIGTERM from
  the extension, only the SIGKILL.
- **One follower and one judgement for every launch.** The terminal session and
  the editor now follow Claude's records through one piece
  (`session/record-watch`), and the terminal, the editor and `claude -p` judge
  a refused turn, other live writers included, through one function
  (`judgeRefusal`). The terminal's pause after a check that confirms nothing
  now comes from the same piece the editor uses (`session/check-backoff`).
  The terminal and `claude -p` behave as before.

## [2.6.15]

### Fixed

- **ccx waits for a slow Windows PowerShell to name its execution policy
  (#152).** To set up the `claude` shim, ccx asks each PowerShell where its
  profiles are and what its execution policy is, and it gave up after 15 s.
  Windows PowerShell started cold loads the module that answers the policy
  last, and on the Windows CI runner that took longer than 15 s: the answer
  was cut off after the profiles, the policy read as Unknown, and a
  Restricted or AllSigned policy, which stops the shim from running, would
  have gone unreported. ccx now gives each PowerShell a minute before taking
  it to be stuck. A PowerShell that answers in under a second, as one usually
  does, is not waited on any longer than before.
- **The tests that failed now and then on Windows wait for what they check
  (#152).** They waited on lengths of time: a refusal written 1.2 s after
  another, as long as ccx takes between two reads of Claude's record; a
  carry-on prompt called delivered 0.3 s after it was typed, before ccx's next
  read could show it refused; and a fake Claude that left after a fixed stay.
  They now wait for the event instead, with time only as a backstop.

## [2.6.14]

### Fixed

- **ccx reads Claude's command line the way Claude does (#151).** Two
  misreadings made Claude refuse a run or drop what ccx added:
  - **`-p` in a cluster.** `claude -pc "..."` is print mode with `--continue`
    to Claude, but ccx saw print mode only in a separate `-p` or `--print`, so
    it ran the command as a terminal session and added `--session-id`, which
    Claude refuses beside a continue. Print mode is now read in any spelling
    (`-pc`, `-cp`), and `-dp` is still `--debug p`, not print mode. The same
    reading finds `-c` and `-r` in a cluster for a terminal session (`-cd api`,
    `-r<id>`), and a swap takes only those letters out of the cluster.
  - **Flags after `--`.** Claude reads everything after `--` as the prompt.
    The model fallback (`--model`), the conversation flags a session or a
    swap adds (`--session-id`, `--resume`, `--continue`), the worker's
    `--session-id` and the arguments handed to a newer ccx went at the end, so
    with a `--` they became words of the prompt and were never applied. Each
    now goes before the `--`, and nothing after it is read or removed as a
    flag.
  - A command line with no `--` and no cluster gets exactly the arguments it
    did before, with one exception: `--remote` and `--rc`, the other names of
    `--cloud` and `--remote-control`, now take their value as those do, so
    the word after them is no longer taken for a prompt. Claude's short
    options and which take a value were read from the 2.1.302 binary: `-d`,
    `-r`, `-w` and `-n` take one; `-p`, `-c`, `-h` and `-v` do not.

## [2.6.13]

### Fixed

- **A plain `claude -p` run through ccx moves on when its turn is refused,
  even while ccx's usage check is turned away (#146).** Since 2.6.9 a refusal
  Claude recorded confirms the limit when the usage check cannot answer, but
  ccx found a `-p` run's record only by the conversation its arguments named
  or its JSON output reported, and plain text reports none. So `claude -p
  "..."` with no conversation flag, the way pipelines run it, still read a
  429 from the usage check as "not capped" and stopped. Now:
  - When the person names no conversation (no `--resume`, `--continue`,
    `--session-id` or `--fork-session` in any spelling, short forms and
    `--resume=<id>` included, and no `--from-pr`, `--teleport`, or `--cloud`
    and its old name `--remote`), ccx starts each launch with a new
    conversation of its own, `--session-id <uuid>`, before any `--`, and
    reads the record by that id when the run fails. Nothing else changes for
    the person: each run was a new conversation before too, and `--continue`
    afterwards picks up the newest conversation in the folder whoever chose
    its id.
  - A flag the person passed is left exactly as typed, since Claude refuses
    `--session-id` beside `--resume` or `--continue` without
    `--fork-session`.
  - Every guard stays: words alone never rotate a run, a refusal counts only
    when the run printed it, and another live ccx session or Claude on the
    same conversation blocks it.
  - Still not covered, now said in the README with the reasons: the editor
    launch, a `claude -p` run with headless rotation turned off, and the
    launch ccx falls back to when no account has a login.

## [2.6.12]

### Fixed

- **`ccx doctor`'s git safety check no longer reports other projects' files
  as ccx secrets (#147).** It matched the files of whatever repository it ran
  in against names such as `profiles/`, `accounts.json` and `ledger.json`, so
  a load generator's `profiles` folder in another project failed it. It also
  never looked at ccx's own folder unless it ran inside that folder's
  repository, so a dotfiles repository tracking `~/.claude-auto-switch` went
  unnoticed from anywhere else. Now:
  - It asks git about ccx's folder (`~/.claude-auto-switch`, or the one you
    set), the profiles folder and each account's folder, and fails when a
    repository tracks any file in them other than `config.json`, ccx's
    settings, which a dotfiles repository may keep on purpose. It names the
    folder, the repository and the files.
  - In `~/.claude` and in the repository it runs in, it looks only for login
    files, by exact name: `.credentials.json`, `.credentials.prev.json` and
    `oauth-token`. Your CLAUDE.md, settings and skills in git are fine.
  - A repository whose list of files was over 1 MiB passed without being
    read: Node stopped git partway, and that read as no repository. Lists
    up to 64 MiB are read now, and a repository whose files git still
    cannot list is reported as not checked instead of passing.

## [2.6.11]

### Fixed

- **A limit one session records is no longer erased by another (#143).**
  Every change to the limits ledger read the whole file and wrote it back,
  with nothing to stop two processes doing that at once, so the second write
  erased the first one's limit and that account went back into rotation while
  it was still out. A `claude -p` run through ccx was the worst case: it read
  the ledger as it started and wrote that copy back as it ended, minutes
  later, erasing every limit recorded meanwhile. Now:
  - Every change to the ledger (a session or worker meeting a limit, a
    `claude -p` run, the editor launcher, `ccx cap`, renaming an account)
    reads, changes and writes it as one step under a lock beside it,
    `ledger.json.lock`, held only for that step. A lock left by a ccx that
    has exited is taken over at once. One still held after 5 seconds, or
    one that cannot be made at all, is written past rather than waited on,
    since waiting would freeze the session asking, and the event log says
    so (`ledger-unlocked`). Written past, the two changes can still erase
    each other as any two could before: a holder that was stalled writes
    back what it read before it stalled, over this change, or this change
    lands over the holder's.
  - A `claude -p` run records each limit as it confirms it, so other
    sessions see it while the run goes on. A ledger it cannot write loses
    that record, never the request: the run goes on to the next account,
    and the event log says what was not recorded (`ledger-write-failed`).
  - When a `claude -p` run finishes fine, ccx clears only what that shows
    is over: the account's limits on the whole account, and its limit on
    the model the run used, recorded before the run started. A limit on
    another model stays, as does one another session recorded once the run
    had started, even in the same millisecond. Before, a run that ran out
    of Fable and then finished on Opus wiped the Fable limit it had just
    found.
  - An older ccx that is still running does not take the lock, so its
    changes can still collide until it is running this version.

## [2.6.10]

### Fixed

- **Claude's own usage-limit menu no longer holds a moved session.** On a
  limit, Claude 2.1.280 opens `/rate-limit-options` by itself ("Stop and wait
  for limit to reset", "Wait here, then continue automatically", "Switch to
  usage credits") and waits on it until somebody answers. ccx moved the
  session to an account with room, but its carry-on prompt cannot be typed
  behind a menu, and while a subagent was still writing it would not restart
  Claude either, so the session sat there, moved but stopped, until you
  pressed a key. ccx now closes that menu (Esc, as you would) once it has
  moved the session, and types the carry-on prompt in place, so subagents
  and background work keep running. It closes only that menu: ccx reads
  Claude's screen for the menu's own words, drawn just as Claude began
  waiting, and any other dialog, a permission prompt say, is left alone.
- **A session started anyway, because every account looked out of room,
  watches for limits again once there is somewhere to go.** Such a session
  let its limits be for its whole life. One started that way and moved to a
  healthy account a minute later sat on that account's next limit for good,
  with nothing in the log. It now lets a limit be only while no other
  account could take the session, asked when the limit turns up, so a reset
  or an account enabled meanwhile counts.

## [2.6.9]

### Fixed

- **A session that hits a usage limit moves to another account even when
  ccx's own usage check is turned away.** ccx confirms a limit with
  Anthropic's usage endpoint before it moves a session. That endpoint has a
  small budget shared by every session on the machine, so it answers 429
  exactly when many sessions are busy, which is also when limits are met. ccx
  then treated the limit as unproven and left the session at Claude's "wait or
  upgrade" menu, although other accounts had room (#140). Now:
  - When the usage check cannot answer (a 429, another error, no answer in
    time, or no login to ask with), Claude's own record of the refused turn
    confirms the limit. A session in the terminal moves in place as it does for
    any confirmed limit, a worker moves on to the next account, and so does a
    `claude -p` run through ccx.
  - The record says which limit it was and when it resets
    (`rate_limit_info`, written by Claude 2.1.292 and later). The session or
    weekly limit is the whole account's; the Opus, Sonnet or Fable limit is
    that model's only, so the session changes model and the account goes on
    with the others. A limit ccx does not know the name of still waits for the
    usage check. The account, or the model, is held until the reset the
    refusal names.
  - Only a refusal that speaks for the turn in front of the session counts:
    one recorded with the API's code for a spent usage limit
    (`usage_limit_reached`), after this Claude started, after the last prompt
    typed at it, no more than 2 minutes ago, for a limit that has not reset
    since. After ccx changes the login under a running Claude, a refusal in the
    next 40 seconds counts only when its turn began at least 30 seconds after
    the change: Claude keeps a login it has read for up to 30 seconds, and a
    request sent on it is answered a little later. That lets the carry-on
    prompt's own refusal count when the account it moved to is out too.
  - Every Claude on a conversation writes to its one record, so a refusal
    never counts while ccx knows of another live Claude on the same
    conversation: another ccx session in it, or any Claude whose own
    per-process record names it (a Claude started by hand, Claude Desktop,
    or an editor launch). A record a killed Claude left behind does not count
    once its pid belongs to a process started later. A Claude that keeps its
    records anywhere else is not seen. For a worker and a `claude -p` run the
    refusal must also be in the run's own output.
  - So a session handed off from Claude Desktop in `same` mode waits for the
    usage check, as before, for as long as Desktop keeps its Claude on that
    conversation.
  - A `claude -p` run's own record is found by the conversation it names
    (`--session-id`, `--resume`) or reports (`--output-format json` or
    `stream-json`; a fork only by what it reports), and read from its end. Of
    the refusals since the run started, the one it printed counts, and none
    does when two read alike. A refused turn there now starts the check by
    itself, since Claude's wording for one ("You've hit your session limit")
    need not match the limit text ccx looks for.
  - Covered: sessions in the terminal, workers, and `claude -p` runs through
    ccx whose conversation is named or reported. Not covered yet: the editor
    launch, a `claude -p` run with headless rotation turned off, a plain-text
    `claude -p` run with no conversation flag, and the launch ccx falls back to
    when no account has a login. Those still wait for the usage check.
  - Words on the screen alone still never move a session.
  - When the endpoint asks ccx to back off, ccx waits as long as it asks, up to
    4 seconds from its first ask, and asks once more.
  - `ccx history` says what confirmed the limit, or what the check is still
    waiting on, for example "the usage check could not answer (status 429),
    and Claude has not recorded the turn as refused".

## [2.6.8]

### Fixed

- **Right after `npm i -g @anthropic-ai/claude-code` with install scripts
  off, Claude starts.** ccx holds off repairing an install that changed in the
  last three minutes, since npm may still be writing it, and that hold also
  kept ccx from starting Claude from the second package, so running npm again
  only started the three minutes over. ccx now judges the second package's
  program on its own: once it is as long as its own headers say and has gone
  half a minute without changing, Claude starts from it while the rest
  settles, without waiting on another ccx's repair. The message says how long
  the hold has left. `ccx doctor --fix` puts that program in place at once,
  after saying npm may still be at work, but never starts npm while the
  install may be busy, since a second npm would work against the first.
- **A platform program still downloading is never reinstalled over.** One
  shorter than its own headers say is left while its size changes, and only
  reinstalled once it has stayed one size for ten minutes, as a dead npm's
  leftover.
- **A `bin\claude.exe` cut short of its own headers, a copy that never
  finished, is never started, wherever it is found.** It counts as a broken
  install: Claude starts from the whole platform program, `ccx doctor` names
  it with its fix, and the whole program is put over it once the short file
  has stayed one size for ten minutes, so a copy still being made is not
  replaced part way.
- **A clock that was ahead no longer holds a repair off for hours.** A change
  time more than two seconds in the future is not taken as a recent change.
- **A repair that failed once is tried again by itself.** Being offline, a
  registry error or npm's timeout leaves the install as it was, and ccx used
  to wait for the install to change before trying again. It now tries again
  an hour later.
- **A launch that starts Claude from the second package says nothing about a
  repair it did not make.** It used to print why on every launch; `ccx
  doctor` reports it.
- **Releasing a lock no longer removes another holder's.** A holder whose
  lock was taken over after it ran past the longest hold removed the new
  holder's lock when it finished, whether the new holder was another process
  or another task of the same one. A lock whose holder could not be written
  (a full disk) is no longer left behind, and a lock a dead ccx left under a
  pid Windows has since given to this process is taken over at once.

## [2.6.7]

### Fixed

- **On Windows, ccx repairs an npm install of Claude Code that has lost its
  program, and starts Claude.** Claude Code's npm package ships
  `bin\claude.exe` as a short placeholder script, and its setup step puts the
  real program over it from a second package, `@anthropic-ai/claude-code-win32-x64`
  (or `-arm64`). When the install loses its program, it is left with only the
  placeholder, with no program, or with no package folder at all, while npm's
  `claude` and `claude.cmd` stay behind. The suspected cause, not yet confirmed (#138), is an update that ran
  while Claude was open and stopped part way, since Windows can refuse to
  delete or overwrite the file of a program that is running. ccx then said it had found `claude.cmd` and
  could not launch it, and gave no fix. Now:
  - ccx never picks the placeholder. It tells it apart by its first bytes,
    since every Windows program starts with "MZ" and the placeholder does not.
  - When the second package still holds the real program, ccx puts it back in
    place the way the package's own setup does, with a hardlink or else a
    copy, and needs no network. It replaces only the placeholder or an empty
    spot, never a real program, and leaves a file another process has open
    alone. If that fails, ccx starts Claude from the second package directly.
  - Otherwise ccx reinstalls the same version with the npm that belongs to the
    folder, saying so before and after, with npm's own output in between. When
    the package folder is gone, the version comes from the copy npm moved aside
    and left behind, if there is one, and is otherwise the current release.
    ccx starts npm as `node.exe` running npm's own script, since Node refuses
    to start `npm.cmd` without a shell.
  - A launch repairs only the install it is about to start: one Claude could
    not start from at all, or could start only from the second package. At
    most once per run, and never while another ccx is repairing, which it
    waits for instead. `ccx doctor --fix` repairs every broken install it
    finds.
  - An install that changed in the last few minutes is left alone, since npm
    may still be writing it, and nothing is taken from it.
  - A repair that did not work is written down, and ccx does not run npm for
    that install again until the install changes. `ccx doctor` says so, and
    `ccx doctor --fix` tries again.
  - `ccx worker` never repairs, since a repair can take minutes and a worker
    has to stop when its `--timeout` says; it stops at once with the message.
  - An older Claude Code that runs `cli.js` (2.1.110 and older) is never taken
    for a broken install, and is started as node running its `cli.js`, where
    ccx used to start node itself.
  - When the repair cannot help, the message names the install folder, says it
    is missing its program and what most likely caused that, and gives the
    fix: close every Claude window, then run
    `npm i -g @anthropic-ai/claude-code`, install the native build, or run
    `ccx doctor --fix`.
  - `ccx doctor` reports such an install, and `ccx doctor --fix` repairs it.

## [2.6.6]

### Fixed

- **An account signed out at Anthropic leaves rotation, wherever ccx finds
  out.** Until now ccx only knew a login was finished when renewing it
  failed, and it renews a login only once the stored expiry says so. A login
  revoked before then (signed out at claude.ai, or the account put on hold)
  still looked signed in: rotation kept choosing it, the dashboard kept it in
  rotation, and a session started on it met "Please run /login". Now ccx asks
  Anthropic instead of trusting the stored expiry:
  - The usage read the dashboard, `ccx usage` and every session already make
    for each account notices a token Anthropic turns away, and the login is
    renewed at once. If Anthropic refuses that, the login is written down as
    finished, the account leaves rotation, and the dashboard's recent lines say
    so. A login a session or your editor may be using is never renewed this
    way, as before.
  - A session start asks about the account's token first, so a session never
    starts on a revoked login; it starts on the next account instead.
  - When Claude says "Please run /login" in a running session, ccx asks
    Anthropic whether the login is really finished. If it is, the account
    leaves rotation and the session moves to the next account and carries on
    with its conversation, as it does when an account runs out of room. If the
    login still works, nothing moves. Workers do the same.
- **An account Anthropic put on hold says so.** Its login is refused with
  "account_on_hold" and a link to claude.ai/restricted. The dashboard shows it
  as "on hold" rather than "signed out", since signing in again does not bring
  it back, and keeps it out of rotation.

## [2.6.5]

### Fixed

- **The dashboard no longer fills the scrollback with copies of its top lines
  on Windows.** When the dashboard had more lines than the window had rows, for
  example after a sign-in added a notice and a recent line, every refresh
  scrolled the window, and on Windows, where the dashboard draws on the main
  screen, each scrolled line stayed behind: the title and the rule under it
  piled up above the dashboard every few seconds. The dashboard now always
  leaves the bottom row free. On a short window the lines under the table give
  way first (recent activity, oldest first, then the account detail, the
  Desktop lines, the settings line, "when one runs out", and last the line
  about sessions on removed accounts), and then the accounts scroll to keep the highlighted one in view, as the settings panel
  already did. The title, the notice and the keys stay.

## [2.6.4]

### Changed

- **The message after an in-place account move no longer mentions the move.**
  It now reads: "The usage limit no longer applies. Continue where you stopped
  and retry anything it cut off. If nothing was cut off, say so in one line and
  wait." The session only needs to know the limit is over, since the error it
  can still see names a reset time, and what to retry. With no restart implied,
  it has no reason to start again agents that are still running. A prompt you
  set yourself is still typed as written.

## [2.6.3]

### Changed

- **A shorter message after an in-place account move.** The prompt typed into a
  session moved to another account without a restart no longer names ccx, and
  says the same in fewer words: "This session switched accounts after a usage
  limit. Nothing was restarted, so running agents and tasks are still going.
  Continue where you stopped and retry anything the limit cut off. If nothing
  was cut off, say so in one line and wait." A prompt you set yourself is still
  typed as written.

## [2.6.2]

### Changed

- **A session is no longer restarted when every account looks out of room.**
  When an account ran out and every other one was recorded as out too, ccx
  ended Claude and started it again on an account anyway, because that
  record is cached and can be wrong: usage credits, a limit recorded against
  the wrong account, a window that has since reset. Ending Claude ends every
  subagent, background command and scheduled loop it has running. ccx now
  makes the same guess by the same rule (the active account, else the first
  in the account list), but moves the session onto it under the running
  Claude, types the carry-on prompt, and says in `ccx history` that every
  account looked out of room. The guess is never the account that just ran
  out, nor any other account the session has itself seen run out while that
  limit lasts, so two accounts that are both out cannot pass a session back
  and forth. When that leaves nothing to try, the session is relaunched as
  before.
- **A switch, or a move after a limit, no longer restarts Claude to renew the
  next account's login.** A login that was due for renewal could not go under
  a running Claude, so a switch onto that account (`ccx use`, `/ccx`, an
  early move), or a move to it after a limit, restarted Claude and let the
  start renew it. The session now renews it first and then moves in place, as
  a visit for an Artifact call already did. It still never renews a login
  another session or your editor may be using, because renewing replaces the
  login and signs them out; then the switch waits for a restart as before, and
  `ccx history` says why. The restart's start still renews it without that
  check, as it always has (#128). A renewal that could not be made, because
  another session was using the login or the renewal failed, is tried again
  after 20 seconds while the switch waits; one that found the login being
  renewed elsewhere at that moment, after 2 seconds. A login whose lock folder
  cannot be created (a profile folder ccx may not write in) is not renewed
  from a session, and a switch onto it restarts as before, saying so. The
  editor (`ccx editor on`) is pointed at the new account as before, and its
  login may now be renewed by a session moving onto it: Claude, the editor's
  included, renews a login under the same lock ccx takes, in that profile's
  folder, reads it again under the lock, and sends nothing when it has
  changed (read from Claude Code 2.1.294 to 2.1.299). The editor's Claude
  reads that profile's login file through the pointer, except on macOS once
  it has saved a login of its own in the Keychain, after which it no longer
  follows the pointer (#129). Because it takes and lets go of that lock
  through the pointer, the pointer is not moved while the lock in the
  account it is on is in use: it waits up to ten seconds, then moves it
  anyway. A running session goes on meanwhile, but `ccx use`, swap, rotate,
  run and auto stay open until the pointer has moved. A profile that shares its login with the one the editor is on
  has a lock of its own, so it is still not renewed while the editor may be
  using it. No command that
  ends when it has printed renews anything. After a limit, ccx waits at most
  five seconds for the renewal, and less when the check that found the limit
  was slow, trying again every 0.2 seconds while something else is renewing
  that login; a slower renewal finishes by itself, and the session moves
  where it can without it.
- **A login is never renewed twice at once.** A refresh token works once, so
  a second renewal of the same login is refused, and reads as a login that
  needs signing in again. Within one process, a renewal of a login already
  being renewed, from the same profile or another holding the same login,
  now gets that renewal's result. Between processes, ccx took Claude's lock
  but read the token before taking it, and went ahead without the lock after
  two seconds; it now reads the login again once it holds the lock, and
  sends nothing when it cannot get it. A running session only tries the lock
  and never waits for it, since waiting would stop Claude's output and keys.
  A token request that gets no answer is given up after 30 seconds rather
  than holding the lock. Found while adding the renewals above; not seen
  happen.

### Fixed

- **A session no longer fails when the file naming the active account cannot
  be read.** Choosing an account read `active.json` and stopped with an
  error when it was malformed, which ended a session at its start, or when
  its account ran out. That file only says which account to prefer, so the
  choice now goes on as if it named none.
- **A session told to stay put no longer moves anyway.** `ccx use B` asks a
  session to move; `ccx use A` before it has moved said nothing to a session
  already on A, so the first request still moved it to B. It is now taken
  back, by `ccx use` with one session, with `--all`, or with several and
  none moved, and by the dashboard for every session on that account,
  chosen or not.

## [2.6.1]

### Fixed

- **`claude` went through ccx in one shell only.** `ccx on` put the `claude`
  function into a single file: on Windows the console profile of whichever
  PowerShell answered first, elsewhere `.zshrc` or `.bashrc` by your login
  shell. Every other shell ran Claude directly, with no switching, so ccx
  worked in one window and not in the next one opened in the same folder:
  in Cursor's terminal and not in a Windows PowerShell window, or in zsh and
  not in bash. Running `ccx on` from the other shell changed nothing, and
  `ccx doctor` checked only that one file. Now `ccx on` covers every shell in
  use:
  - Windows PowerShell always, PowerShell 7 when installed, each in its
    `profile.ps1`, which every host reads (Windows Terminal, a standalone
    window, an editor's terminal, the PowerShell extension's terminal, the
    ISE). The copy an older ccx put in the console-only profile is removed,
    because that profile is read later and its copy would run instead.
  - Git Bash, when it is installed and has been used.
  - zsh in `.zshrc` (under `ZDOTDIR` when it is set), and bash in `.bashrc`
    and in the login file bash reads instead (`.bash_profile`, `.bash_login`
    or `.profile`) unless that file loads `.bashrc`, so a login shell, which
    is what a Mac terminal starts, gets it once.

  zsh, bash and Git Bash count as in use when the shell is the login shell,
  has a startup file or a history file, or already has the function; the
  others are left alone, and `ccx on --shell <name>` sets one up anyway.
  `ccx off` removes the function from every file ccx could have written.
  **After updating, run `ccx on` once** to add the shells an older ccx left
  out; nothing does that on its own. Unless ccx has shown its `ccx on` tip
  before, the first session to end with a shell still missing says so, once.
- **`ccx doctor` lists each shell** and whether typing `claude` goes through
  ccx there, a shell that has it in only some of its files, or a second copy
  it would also load. Where a Windows execution policy (`Restricted` or
  `AllSigned`) stops PowerShell running its profile and npm's `ccx` command,
  it says so and gives the command that allows local scripts for you alone,
  without running it, or, when Group Policy sets the policy, that only an
  administrator can change it. Under that policy `ccx on` writes no profile,
  which would put an error in every window. cmd has no profile, and doctor says it
  is not covered.

## [2.6.0]

### Added

- **Pages published with Claude's Artifact tool can stay on one account.** A
  page is private to the account that published it, and only that account
  can change it, so with several accounts pages scattered and a session on
  one account could not update a page another had published. Two settings,
  both off by default:
  - `ccx config artifacts.home <account>`: every new page is published as
    that account, whatever account the session is on.
  - `ccx config artifacts.updates owner`: a change to a page (an update, an
    asset upload or copy, sharing it, deleting it), or a read of it, goes out
    as the account that owns it.

  Every such call is held on its account for its length. When the session is
  on another account, ccx moves it in place to that account and straight
  back, through the same move `ccx use --session` makes, so the login it
  leaves is saved home first and nothing restarts. When it is on that account
  already, ccx still holds it there and has Claude pick up the login in its
  folder, which can lag an ordinary move by up to 30 seconds. Two calls for
  one account at once share the move, and the session goes back after the
  later one. The session's own ccx ends a hold when the call is over, when its
  result shows up in the conversation, before Claude's next request after the
  call (Claude Code 2.1.294 or later, the oldest version checked), when Claude
  ends, or after two minutes, so it never depends on the
  hook after the call running (a call refused by a question, a permission
  rule or another hook runs none). A usage limit hit during the move belongs
  to the other account and is not counted against the session's. A call that
  cannot be held there is refused with the reason rather than published on
  the wrong account: the account is not signed in, the session signs in with
  another account's `ccx token`, it was signed in as someone else from inside
  with `/login`, or `config.json` does not load.

  A page made from an Artifact type is always new, and goes to the home
  account. A page deleted through a ccx session leaves `ccx artifacts`, and
  publishing its file again makes a new page. `CAS_ARTIFACTS_HOME` and
  `CAS_ARTIFACTS_UPDATES` set the two for one session, where the hooks are
  installed.

  Claude can hold the login it read for up to 30 seconds after a move, so a
  call already on its account changes the time on the session's
  `.credentials.json` too, the signal every move in place gives since 2.5.2.
  Measured on macOS with the login in the Keychain: a read right after a move
  went out as the old account without that signal, and as the new one with
  it.

- **`ccx artifacts`** lists the pages ccx has recorded and the account that
  owns each, and **`ccx artifacts scan`** asks each signed-in account for the
  pages it already has, with one headless Claude. The scan is best effort:
  a headless Claude has the Artifact tool only with a variable Claude Code
  does not document.

- With either setting on, `ccx on` adds four hooks to
  `~/.claude/settings.json` (three on the Artifact tool, one after each batch
  of tool calls); with both off it removes them, as `ccx off` always does.
  With both off, ccx installs nothing for this. The dashboard asks before it
  edits that file; `ccx config` edits it as soon as the value is set. `ccx
  doctor` says when the hooks are missing, cannot run, are left with both
  settings off, or name an account that is gone, and gives the `ccx config`
  line that fixes each. Renaming an account carries its pages and the setting
  with it.

### Fixed

- **A moved session on a Mac could still go out as the old account for 30
  seconds when Claude had saved its login to the Keychain itself.** That
  leaves the session folder with no `.credentials.json` (as 2.5.3 noted), so
  the time ccx changes after a move had no file to change, and requests in
  those 30 seconds, a page published for one call among them, went out on
  the login Claude still held. ccx now creates the file as `{}` in that case,
  which Claude takes as a change and which holds no login: Claude and ccx
  read the Keychain first, and on its own `{}` reads as signed out, so it is
  never saved over a login.

## [2.5.3]

### Fixed

- **Ending an idle Claude could throw away a prompt being written, or a
  subagent at work.** ccx ends Claude without a limit in two cases: a newer
  ccx taking the session over, and a switch it cannot make in place (a
  session started with a long-lived token, or an account with only a
  token). It waited for Claude's own record to say it had been idle for 20
  seconds, and nothing else. Now it also waits until the input box is empty
  (nobody has typed in this Claude, or the last key sent a prompt Claude
  recorded), so a draft is never lost, however long ago it was typed; and
  until no subagent's record has grown for 20 seconds, counted only after
  ccx has watched them that long; a record it cannot read counts as one
  that may be working. Measured on Claude 2.1.296: a running
  background subagent already keeps Claude's record at "busy", and a
  background command or a Monitor at "shell", so neither was ended; the
  subagent check is there in case a status says idle with one at work. Not
  measured: a scheduled task waiting to fire.
- **A switch that will not happen said it would.** For a Claude that keeps
  no record of whether it is idle, ccx said it would restart the session
  "once Claude is idle", which never comes. It now says the session is not
  restarted for it, and that `ccx use <name> --now` does.
- **The README, and the 2.5.2 notes, said a moved session picks up its new
  login at its next request.** That holds while the login is in the session
  folder's `.credentials.json`, whose time ccx changes after a move. When
  Claude has moved the session's login into the macOS Keychain itself, the
  folder has no such file (every Keychain session folder on one machine,
  checked), and Claude may keep using the previous login for up to about 30
  seconds after a move.

## [2.5.2]

### Changed

- **An account running out no longer ends what a session has running.** When
  an account hit its limit, ccx ended Claude and relaunched it on the next
  account with the carry-on prompt, because a relaunch was the only way to
  hand a session that prompt. Ending Claude ended every subagent, background
  command, monitor and scheduled loop the session had started, and their
  unfinished work was lost. ccx now replaces the login under the running
  Claude and types the prompt into it. It types only when all of these hold:
  half a minute has passed since the login was replaced (Claude 2.1.296 reads
  a changed login file at its next request, and holds one read from the macOS
  Keychain for 30 seconds); Claude's own record says it is at its prompt,
  which it does not say during a turn, while a subagent runs or while a
  dialog is open; and the input box is empty, meaning nobody has typed in
  this Claude, or the last key pressed was the Enter that sent a prompt
  Claude recorded. Once you press a key after the move, ccx leaves the
  typing to you. A prompt that is refused although the new account has room
  is typed once more after another wait. After a second refusal, or when the
  prompt cannot be typed (a draft is in the box, a dialog stays open for a
  minute, or this Claude keeps no record of what it is doing), a session whose
  main thread stopped on the limit is relaunched with the prompt, as before,
  and one moved only because a subagent met the limit is left as it is. That
  relaunch never comes while Claude says a turn or a subagent is running, or
  while a subagent's record is still growing. Still relaunched at once, as
  before: a limit on one model, a next account whose login must be renewed
  first or that has only a long-lived token, and a session started with a
  long-lived token, since Claude reads that token and never the login in its
  folder.
- **A session moved without a restart is told so.** The default prompt says
  "This session was restarted", which would be false, and a session that
  believes it starts again the agents that are still running. In place it is
  told that it was moved, that what was running still is, and to run again
  whatever a usage limit ended. A prompt you set (`resume.prompt`) or a
  session armed (`ccx resume-prompt`) is typed as ccx keeps it, on one line,
  the same text a relaunch would pass. A run launched
  with a prompt of its own is told as well; a relaunch could not tell it
  anything, so it used to sit idle after a move.
- **A subagent's limit message starts the move.** ccx ignored a refused turn
  in a subagent, so a session waiting on background subagents watched them
  fail one by one until its main thread made a request of its own. A
  subagent's refusal now starts the same check and the same move in place,
  and is still one limit for the account: one entry in the ledger, one line
  in `ccx history`. It never ends Claude. When the session cannot be moved in
  place, nothing happens until the main thread meets the limit itself, as
  before; a refusal the main thread meets while the subagent's is still being
  checked gets its own check once that one is done.

### Fixed

- **A switch in place could do nothing, or leave a session with no login.**
  `ccx use`, `/ccx` and an early move replace the login in the session's
  folder. A session started with a long-lived token (`ccx token`) never reads
  that login, so it stayed on its account while ccx said it had moved; and
  moving a session onto an account that has only a long-lived token removed
  the login from its folder under the running Claude. Both now restart the
  session on the account asked for, by the same rule the move on a limit
  follows, and so does a switch to an account whose login must be renewed
  first, as it already did. Such a restart now waits until Claude has been
  idle for 20 seconds, so it never cuts off a turn, a subagent or a
  background command, where the renewal case used to restart at once; a
  Claude that keeps no record of whether it is idle is not restarted for it.
  `ccx use --now` still restarts at once. A worker (`ccx worker`) is never
  idle while it runs, so it finishes on the account it is on.
- **After a move in place, Claude could go on using the old account for up
  to 30 seconds.** On macOS a login Claude has saved itself lives in the
  Keychain, and replacing it there changes no file. Claude keeps the login it
  read for up to 30 seconds and drops it early only when the time of
  `.credentials.json` in its folder changes, so a request right after a move
  could go out as the account the session had just left. Every move now
  changes that file's time, never its contents, so Claude reads the new login
  at its next request.
- **A limit met by a login ccx does not have was recorded against a
  registered account.** When the check found that the session's folder was
  signed in to an address no account here has, ccx meant to move the session
  without recording the limit against anyone. Moving it in place cleared that
  finding before the limit was written down, so the account the session was
  believed to be on was set aside until its reset, though it had room. A
  move that fails part-way now leaves that finding as it was, too.
- **A running session could drop out of `ccx sessions` for good.** A session
  that could not refresh its lease for two minutes while its process stayed
  alive, as when the machine sleeps, had the lease deleted by whatever read
  the leases next, and never wrote another. Until it next changed account it
  was missing from `ccx sessions`, `ccx use --session` could not name it, and
  its login was not protected from being renewed underneath it. A reader now
  removes only the lease of a process that is gone, and a session writes its
  lease again at its next tick if the file is missing or unreadable, and says
  so in `ccx history` (#111).
- **A switch request left for a session that was killed stayed on disk for
  good.** `ccx use --session`, `/ccx swap` and a session's own early move
  each write a small request file named for the session's pid, which the
  session removes as it takes it or as it ends. One that was killed first
  never did, and the file was only ever looked at again if a later session
  happened to get the same pid. Each session now removes, as it starts, the
  requests of sessions whose process is gone.

## [2.5.1]

### Fixed

- **Trimming the event log could lose an event another ccx was writing at
  that moment.** Several ccx processes add to `events.jsonl`, and once it
  passes 64 KB one of them moves it aside, keeps the newest 200 events and
  deletes it. A process that had opened the file just before the move and
  wrote just after wrote into the file being deleted, so the event never
  reached `ccx history` or the dashboard. Every write now holds the same short
  lock that trimming holds, so a trim waits for a write in progress and a
  write waits for a trim. The lock names the process holding it, and is taken
  over when that process has exited, never just because it is old: a trim
  cannot refresh its lock while it works, so age said nothing about whether it
  was still at work. Each event costs about 0.1 ms more to write (measured on
  a Mac).
- **A trim stopped part way could lose events at the next one.** A trim that
  was killed after moving the log aside left it as `events.jsonl.rotating`,
  and the next trim moved the live log onto that name, replacing it. It is now
  folded into the archive first, and only once: the archive records which
  file it last took in, so one killed after writing the archive does not
  count those events twice or push older ones out.
- **Handing back prompt history could drop a prompt another Claude had just
  added.** When a session's `history.jsonl` was a copy rather than a link to
  `~/.claude/history.jsonl`, ccx rewrote the user's file to add the session's
  prompts, and a prompt another Claude session added in the meantime went with
  the old file. The session's prompts are now appended instead.

## [2.5.0]

### Changed

- **The dashboard is redrawn to be read at a glance.** `ccx dashboard`, and
  the frame a bare `ccx` prints, now list the accounts you can use first, in
  the order ccx would pick them, with the next one marked `next in line`.
  Accounts that are out of room come under their own heading, soonest back
  first, and signed-out or disabled accounts under another. Rows used to be
  in the order the accounts were added, so the pick order had to be hunted
  for in a column and spent accounts sat among the usable ones.
- **Bars and numbers show what is left.** They showed what was used, while
  the status line shows what is left, so a full bar meant "spent" in one
  place and "plenty" in the other. The columns are now `5-HOUR LEFT` and
  `WEEK LEFT`, and a full bar is an untouched window.
- **Every window's reset is beside its own bar, on every row**: `resets in
  4h 16m (3:15 AM)`, with the clock time for a wait under a day. Only
  accounts that were out had a time, and only one. The cell is blank while no
  5-hour window is running, since one starts at first use.
- **One word for out.** An account that is out reads `back in 2d 8h`: when
  the last thing blocking it lifts, the same `status.until` that `ccx state`
  publishes. It is said under the window that is blocking it, or at the end
  of the row when what it waits for is ccx's own record of being refused,
  which has no column. "capped" and "week spent" were two words for that one
  thing. An account ccx is holding back because
  its week is nearly spent now says `held back`, where it said "ready".
- **Every column lines up.** Each is as wide as its widest cell in the frame,
  blank cells included, so the bars form straight columns whatever the
  account names and reset texts are.
- **Sessions are counted in each account's row** (`5 sessions`) instead of
  listed on one long line that wrapped. Enter and `f` still ask which session
  to move, as before. A session still running on an account that was removed
  has no row, so it gets a line under the table.
- **A model column appears only when it matters.** `FABLE LEFT`, or whichever
  model has a weekly limit of its own, is drawn only while that limit is in
  play: the model is spent on some account, or has less left there than the
  account's week. It took a third of the width and was almost always zeros.
- **Recent activity is in plain words**, three lines at most, with repeats
  folded into one: `a session moved to work` where it said `switching to
  "work" (no restart; takes effect within ~30s)`. `ccx history` keeps the
  lines as they are logged.
- **A row never wraps.** As a terminal narrows, the table gives up the clock
  times, then the bars, then the words `resets in`, keeping every number and
  reset time. Narrower still, the notes go, then the reset times, and long
  names are shortened last.
- The title reads `ccx <version>`, with the account new sessions start on and
  the model that comes first. The line under the table reads `when one runs
  out`, then the account a session would go to and why.
- The cursor stays on its account when the rows reorder under it, so a key
  acts on the account that was highlighted.

Nothing ccx decides has changed: this is how the dashboard is drawn. `ccx
dashboard --json` and `ccx state` keep their fields, their wording and the
order of their accounts. The keys, the questions they ask and the settings
screen work as they did.

## [2.4.0]

### Added

- **Remove an account from the dashboard (`x`).** The dashboard could add,
  rename, sign in and disable an account, but removing one meant leaving it
  for `ccx remove`. `x` on the highlighted account asks first, and says what
  the removal touches: any session running on the account (it keeps going on
  its own copy of the login until it next moves, then uses another account, or
  ends if none is left), whether it is the account new sessions start on,
  whether it is your only account, and whether your editor is on it. Nothing
  is removed by default: enter alone or `esc` leaves the account as it is,
  and an answer the question does not ask for removes nothing. `y` removes it
  from ccx and keeps its folder and login. `purge <name>` also deletes the
  folder, which the question says deletes the login, so the account must be
  signed in again to come back. If a session starts on the account while the
  question is open, it is asked again rather than acted on. The removing is
  `ccx remove` itself.

### Changed

- **`ccx remove --purge` removes nothing while the account's folder is in
  use.** A running session saves its login back into that folder when the
  login is renewed and when the session ends, creating the folder again, so a
  purge under a running session came back holding a login for an account ccx
  no longer listed. The editor reads the folder directly, as does every Claude
  outside ccx through the link `ccx daemon install` keeps, and a purge left
  either pointing at nothing until the next switch. And `ccx add --dir` lets
  two accounts be registered on one folder, or one inside the other's, where
  purging one deleted the other's login. `--purge` now says what is using the
  folder and exits 1 with the account still registered. Run it again once
  nothing is, or without `--purge` to keep the folder. Removing without
  `--purge` is unchanged.

## [2.3.2]

### Fixed

- **The status line named the wrong account in a session that had been
  moved.** It showed the account new sessions start on, with that account's
  usage, rather than the account of the session drawing it. A move aimed at
  one session (`/ccx swap`, `ccx use --session` or `--here`, or ccx moving a
  session off a capped account) leaves that account alone, so every moved
  session reported somebody else's room, and a session close to its limit
  could read as having plenty. Each terminal session's line now names the
  account ccx gave that session, and its usage and sign-in warning are that
  account's. When ccx has no record of a session's account it goes by the
  account the session's folder is signed in as, and failing that says
  `ccx: account unknown` rather than guess. The editor's line still follows
  the active account, which is the one the editor uses.

## [2.3.1]

### Changed

- **The `/ccx` skill knows how accounts get signed in, here and on a
  server.** It tells Claude never to copy a login between machines (a
  refresh token works once, so one copy is logged out at the next renewal),
  to sign a server in from a machine with a browser with `ccx login --host
  <ssh-host> --all`, to run `ccx keepalive on` there, and to hand sign-ins to
  the person's own terminal, since they need a browser and may ask for a
  pasted code. Run `ccx on` after updating to refresh the installed skill.

## [2.3.0]

### Added

- **Sign in a server's accounts from your laptop.** `ccx login --host
  <ssh-host> [name | --all]` asks ccx on the server which accounts need a
  sign-in, registers any that exist here and are missing there (the name and
  address, never a login), and relays each sign-in: the server starts it and
  sends the link, this machine's browser approves it, and the code read from
  Anthropic's page goes back. Only an exact Claude Code sign-in link is
  approved without you seeing it; any other link on an Anthropic address is
  shown for you to check, and links anywhere else are never opened. Without a
  browser ccx can drive, it shows the link and takes the code here. Each
  machine keeps its own login, because a refresh token works once and two
  machines sharing one log each other out.
- **`ccx login` works over SSH.** On a machine with nobody at a browser (an
  SSH session, or Linux with no display), it hands the sign-in to the
  terminal, where Claude prints the link and takes the pasted code. It used
  to wait five minutes for a browser that was not there.
- **`ccx keepalive on | off | status`.** A crontab line that runs `ccx usage`
  every four hours, which renews logins that have expired while nobody used
  them. A server can go days without a session, and an idle login has been
  reported to lapse after about a day.
- **`ccx doctor` on a server** says how to sign in without a browser, and
  suggests `ccx keepalive on` when nothing renews idle logins.

### Changed

- **A sign-in that comes back as a different account is refused.** When the
  browser was signed in to another account, ccx recorded whichever account
  came back as the profile's address, so the profile was relabeled and the
  account it was meant for was later refused as its duplicate. The previous
  login is now put back, and ccx names the account the browser is signed in
  to. This includes `ccx add <name> --email <address>`.

### Fixed

- **A refused sign-in put back a login that no longer worked.** When ccx
  refused a sign-in (a duplicate, or now the wrong account), it restored the
  login a renewal had last retired, which the server had already
  invalidated, and said the profile was put back. It now keeps what the
  profile held just before the sign-in and restores exactly that, or leaves
  no login when there was none.
- **A sign-in link split across two reads was taken half written.** The link
  is now read only once it is complete.

## [2.2.0]

### Added

- **Workers: one task, one account (`ccx worker`).** Runs a task headless
  (`claude -p`) as its own process on an account ccx picks, for an
  orchestrator: a Claude session handing work out, or a program. The
  out-of-process version of a subagent, which shares its parent's one login.
  - Runs as your own Claude, in a session folder that shares your `~/.claude`,
    so agent definitions (`--agent <name>`), settings and MCP servers are
    there.
  - When its account runs out mid-task, the cap is confirmed, and the same
    conversation resumes on the next account with a note to carry on, rather
    than the task starting over.
  - Workers spread out: each prefers a healthy account no other session or
    worker is using, including workers started at the same moment (the pick
    and a claim on it are one step under a shared lock).
  - Prints Claude's answer as `json` (default, with a `ccx` field naming the
    accounts that did the work), `stream-json` (with a closing `ccx` line) or
    `text` (with a report on standard error). In `json`, standard output is
    always one object, an error result saying why when Claude gave none.
  - A brief of any length: one too long for a command line goes in by standard
    input. `--cwd` for a git worktree per coder, `--permission-mode`, and
    Claude flags after `--`.
  - Nothing global moves: the active account, the editor's link and the
    terminal are left alone. Started from inside a Claude session, a worker
    takes none of that session's login or host variables.
  - `--timeout <minutes>` bounds a worker: at the timeout ccx ends Claude and
    everything Claude started, and the worker exits with 124 and says so.
    Ending a worker with a signal (Ctrl+C, SIGTERM) does the same, and so does
    a move to another account. On Windows a program cannot signal, and ending
    the process outright leaves a command Claude was running; use `--timeout`
    or `taskkill /T`. See docs/workers.md.

### Changed

- `ccx run --account <name> -- -p ...` starts a headless run on that account;
  `--account` was ignored for headless runs.
- A login variable inherited from wherever ccx was started
  (`CLAUDE_CODE_OAUTH_TOKEN` and its companions) no longer reaches the Claude
  ccx starts. Claude reads it before the session's own credential, so it put a
  session on an account other than the one ccx chose, and usage and refusals
  were then counted against the wrong account. A token exported in the shell
  is not a ccx login (`ccx token <name>` gives an account one), and the login
  check and the startup check no longer count it either.

### Fixed

- A character split between two reads of Claude's output (the error output of
  a headless `ccx run`, a status line command's output) came out as two
  replacement marks; it is now decoded whole.

## [2.1.3]

### Fixed

- **A session could move onto an account you had disabled.** A session read
  its accounts once, when it started, so an account disabled, added or
  removed while it ran was invisible to it: hours later it moved onto the
  disabled one. Sessions now re-read the account list whenever it changes, at
  every decision that uses it.
- **Handing a session to a newer ccx on an account that can no longer be used
  ended the session** ("no enabled account named ..."). A run told to start on
  an account that is disabled, signed out or gone now says why and starts on
  the account with the most room instead. Sessions still running an older ccx
  can hand over with such an account, so this matters even after updating.

## [2.1.2]

### Fixed

- **`claude` would not start on a Mac after a fresh install** ("posix_spawnp
  failed"). node-pty, which ccx opens every terminal with, ships its macOS
  terminal helper without permission to run, and its install does not restore
  it. ccx now restores it before opening a terminal; where the install cannot
  be changed (one owned by root), it uses a copy of its own with the
  permission set.
- **Why the tests passed anyway, and what changed.** CI restored that
  permission before the tests ran, and the terminal tests skipped themselves on
  a machine that could not open a terminal. Both are gone: the tests run on the
  install exactly as npm lays it down, and in CI a terminal that cannot open
  fails them. A new CI job packs the release, installs it the way a user does
  on macOS, Linux and Windows under Node 20 and 22, and checks that it runs and
  opens a terminal.

## [2.1.1]

### Changed

- **The settings key is easy to find.** The dashboard's settings line now
  starts with `s settings`, where a narrow terminal cannot cut it off; it used
  to end the line, in grey, and was missed. Every key hint draws its key
  bright and what it does dim, so the keys stand out in a line of words, and
  `[ ] order` joins the hints.

## [2.1.0]

### Changed

- **A nearly spent week is held back.** Under the smart order, an account whose
  week (or the model's own week) is 80% or more used now comes after every
  healthy account that can run at least half a 5-hour window, however fresh its
  own window; against one with less, the two compete on runway. Runway alone
  tops out at one window, so a fresh window on a week with 11% left scored as
  well as one on an untouched week, and was picked second. Set the line with
  `ccx config holdBackAtPercent` (50 to 99, or off); the dashboard says why an
  account is held back.
- **An unmeasured account's window cost is 15% of its week**, up from 10%.
  Measured accounts cost 14.5% to 21%, so 10% read a nearly spent week as a
  full window more often than it held one.
- **Enter and f in the dashboard move the session you mean.** They posted one
  shared request that whichever session looked first took, so with two sessions
  running, which one moved was a coin flip, and a session already on that
  account could take the request and drop it. Now the only running session
  moves, and with several the dashboard asks which (`a` for all, enter alone
  for none). `ccx use` does the same and takes `--all`; with several sessions
  and none named it sets the account new sessions start on, says that none was
  moved, and still exits 0.
- **An early move only moves its own session**, and `ccx auto` moves the
  sessions on the account it leaves, each by a request addressed to it.
- Sessions started on a ccx older than 1.47 read only the shared request, so a
  move from the dashboard or `ccx use` no longer reaches them. They move to a
  newer ccx by themselves when idle; restarting one does it at once.
- **Running sessions pick up a changed setting** at their next move, restart,
  usage check or update, not only the pick settings: the restart prompt,
  following updates, how long a spent account is skipped, and moving early.

### Added

- **Every setting in the dashboard.** `s` opens a panel with every setting, its
  value, what it does and when a change takes effect. The arrows step a value,
  enter types one (numbers, a model chain of your own, the restart prompt), `d`
  puts the default back. Values are checked before they are saved; a Desktop
  setting asks first, as it edits Claude's hooks.
- **`ccx config`** lists the same settings, explains one (`ccx config <key>`),
  or changes one (`ccx config <key> <value>`, `default` to reset).
- The dashboard shows which session is on which account.

### Removed

- The `rotation.autoRelaunchInteractive` and `priorityOrder` config keys, which
  nothing read.

## [2.0.1]

### Changed

- **The README is rewritten for 2.0**: what ccx does and how it works, the pick
  rule and models, the dashboard keys, every command and config key with its
  default, and every file ccx writes, in half the length. The screenshots are
  redrawn from the 2.0 dashboard.
- The dashboard names the smart rule "longest run first", so its settings line
  fits a normal terminal.
- `ccx order --help` names `smart`, the default.

## [2.0.0]

A major version because of how much ccx changed since 1.52 in what it touches
and how it decides. Nothing needs doing to upgrade, and running sessions move
to it by themselves.

### What changed since 1.52, in one place

- **Limits are read from the conversation's own record, never the screen**
  (1.53). Sessions no longer restart because limit-like words were on screen.
- **A restarted session carries on by itself** (1.53), and the prompt it gets
  no longer mentions ccx or accounts (2.0).
- **Running sessions move to a newer ccx by themselves** when idle (1.53).
- **A ccx session is your own Claude but for the account** (1.54): everything
  in `~/.claude` is shared with it, and what Claude saves in a session (a
  model picked with `/model`, a permission, a hook, an MCP server, a trusted
  folder) goes back into your own `settings.json` and `.claude.json`, merged
  with your own changes. ccx's private copy of your settings is gone; your
  settings win.
- **Opus first, and a new way of picking the next account** (2.0, below).

### Changed

- **The next account is the one that can run longest.** The new `smart` order,
  now the default, measures every account in one unit: how much of a 5-hour
  window's work it can still do before any window stops it. Weekly room is
  converted into 5-hour windows through what one full window costs that
  account's week, which ccx learns from the account's own readings. So an
  account whose 5-hour window is nearly spent is a poor move however much of
  its week is left, and so is one whose week is nearly spent however fresh its
  5-hour window; comparing their percentages directly, as before, treated 30%
  of a week like 30% of a 5-hour window. Between accounts that can run about
  as long, the one whose leftover weekly budget would expire unused soonest
  goes first, then your priority order. An account with less than a quarter
  of a window left is used only when nothing better exists, since a move
  rereads the conversation on the new account. `ccx order most-room` and
  `ccx order priority` still choose the old rules, and a config that sets one
  keeps it.
- **Sessions prefer Opus, falling back to Fable** only when Opus room is spent
  on every account (`modelPreference` now defaults to `["opus", "fable"]`). A
  preference set in your config keeps.
- **The default restart prompt** is now: "This session was restarted. If you
  were in the middle of something, carry on exactly where you stopped. If
  your work was already finished, say so in one line and wait."

### Added

- **The dashboard shows and changes how rotation decides.** A `#` column gives
  each account's place in the pick order (1 is next), `next →` says why that
  account, the highlighted account's line says how much of a 5-hour window it
  has room for and which window binds, and a settings line shows the model
  preference and the pick rule. `M` cycles the model preference (Opus then
  Fable, Fable then Opus, Opus only, Fable only), `o` cycles the pick rule,
  and `[` and `]` move the highlighted account up or down your priority order.
  Changes are saved to your config and logged, and running sessions pick them
  up at their next move (sessions now reread the rotation settings each time
  they pick an account). A model chain set with `ccx models` that is not one
  of the four is left alone.
- **A record of every hand-back.** Each time a session's changes are written
  into your `settings.json` or `.claude.json`, the event log says which keys
  changed (the model by name, never other values, which can be secrets).

### Fixed

- The README documented a `priorityOrder` config key that nothing reads.
  Priority is per account: `ccx priority <name> <n>`, or `[` and `]` in the
  dashboard.

## [1.54.1]

### Fixed

- **`ccx doctor` no longer reports sessions on different accounts as a
  problem.** Its session check compared the newest session with the account new
  sessions start on, which was right when every session shared one folder.
  With a folder each, a terminal on another account was reported as "two
  sessions share one session directory", with advice to end one of them. Every
  running session is now compared with the account ccx gave it.

## [1.54.0]

### Changed

- **A ccx session is your own Claude, but for the account.** A session runs
  Claude on a folder of its own, because that is the only place Claude reads
  its login from, and a login per session is what lets a session change
  account in place. Until now most of what Claude keeps in that folder stayed
  there and went with it: prompt history, `/rewind` checkpoints, plugins (a
  fresh install of several hundred MB per session), the editor link `/ide`
  looks for, todos and plans. Every folder of `~/.claude` is now shared with
  your sessions except Claude's backups of its own state, and so is prompt
  history.
- **What Claude saves during a session is saved where plain `claude` would save
  it.** A session starts from your real `settings.json`, and when Claude stops,
  or restarts on another account, what it changed goes back to your own files:
  a model picked with `/model`, a permission allowed for good, a hook, a theme,
  a folder's allowed tools and MCP servers. Each is merged into what is there,
  lists entry by entry, so two sessions in one folder both keep what they
  added. If you changed the same thing elsewhere meanwhile, your change wins;
  what you removed stays removed. When a session and you both edited your
  `CLAUDE.md`, yours stays and the session's is kept in
  `~/.claude-auto-switch/rescued/`. Claude's bookkeeping about each folder
  (costs, durations, the last conversation) is not carried, and a session
  folder left by an older ccx gives back nothing but its model. A status line
  set from inside a session goes in wrapped by ccx's, the way `ccx on` would
  have put it.
- **ccx no longer keeps a copy of your settings of its own.**
  `~/.claude-auto-switch/session-settings.json` was laid over your real
  settings in every ccx session, so a ccx session could run another model or
  screen mode than your settings named, and editing them changed nothing. It
  is folded into your real settings once, only for keys your real file does
  not have (where both have a value, yours wins), and renamed to
  `session-settings.json.retired`.
- **A relaunch starts from your settings as they are at that moment**, the way a
  fresh `claude` would, so a change made in another session or by hand reaches
  this one too.

### Upgrading

- Sessions on 1.53.0 move to this version by themselves. Where your settings
  name a model and ccx's old copy named another, sessions now run the one your
  settings name; `/model` once changes it everywhere.

## [1.53.0]

### Changed

- **Whether a session hit a wall is decided by the conversation's own record,
  never by its screen.** Claude writes every refused turn into the
  conversation's record with its own codes (`isApiErrorMessage`, `error`,
  `apiError`, the HTTP status), and ccx now reads those, as they are written.
  Matching words on the screen restarted healthy sessions every few minutes
  whenever the work itself was about limits, since their screens were full of
  the words. The screen is only consulted for a conversation whose record does
  not exist yet.
- **A restarted session carries on by itself.** After any restart, usually on
  another account, ccx tells the session to carry on where it stopped (or, if
  its work was finished, to say so and wait). It used to come back idle at its
  prompt unless it had armed a prompt itself, so an unattended session simply
  stopped. `ccx resume-prompt --clear` turns it off for one session, and
  `resume.auto` in the config for all of them.
- **Running sessions take updates by themselves.** A session moves to a newer
  ccx installed while it runs, in the same terminal, on the same conversation
  and account: when Claude is being relaunched anyway, or once it has been idle
  for twenty seconds, never mid-turn (`update.follow` in the config). On
  Windows, sessions load node-pty from a copy of their own, so they no longer
  hold the install and `npm install -g` works while they run.

### Added

- **Claude Desktop conversations can move to a terminal that switches
  accounts.** Desktop runs every conversation on the account the Desktop app is
  signed into and hands it that login itself, so nothing outside Desktop can
  switch it. `ccx desktop` says which of your accounts Desktop is spending and
  how much of it is left, and lists what is open there; `ccx desktop move <n>`
  carries a conversation on in a terminal window through ccx, with its history,
  on the same model, effort and permission mode it had in Desktop, and with a
  prompt so it picks itself up. A conversation Desktop is still working on is
  only picked up once Desktop stops (`--wait`), so two programs never write into
  one conversation. It continues as a copy by default, leaving Desktop's
  original as it was (`ccx desktop mode fork|same`).
- **Or by itself.** `ccx desktop handoff limit` moves a conversation when a
  Desktop turn ends on a usage limit; `handoff credits` also holds back a
  message sent in Desktop once its account is past its plan, so it continues in
  a terminal on an account with room, with that message, instead of spending
  usage credits. Both work through Claude Code hooks in `~/.claude/settings.json`,
  which ccx adds and removes. They run node on a small ccx script directly, with
  no shell, so they behave the same under Git Bash or PowerShell, and every
  session that is not Desktop's is gone before ccx is loaded. A held message is
  handed to the terminal in a file, never on a command line, so quotes and
  length survive Windows PowerShell; one too long for Claude's own command line
  (over 15,000 characters) goes to Desktop as usual instead of being held.
- **`/ccx` and `ccx swap`: every account at a glance, and a swap from inside
  Claude.** `ccx on` adds a `/ccx` skill. It shows each account's 5-hour, weekly
  and model usage as bars, what is spent and when it comes back, and the account
  with the most room, then asks which to move to, with a card per account. In a
  ccx session the swap happens in place; in Claude Desktop the conversation
  continues in a terminal on the account you pick. `ccx swap` is the same from a
  terminal, and `ccx swap --json` the board as data.
- **The dashboard shows Claude Desktop**: which account it spends and what is
  open there, with keys to change when conversations move (`d`), copy or same
  (`m`), the carry-on text (`t`), and to move one (`D`).
- `ccx run --account <name>` starts on that account (a signed-out one is
  refused, and one out of usage is said so before another is used);
  `--start-prompt <text>` sends a first message, before the armed prompt takes
  over, in a resumed conversation or a new one alike, and still in the new one
  started when the conversation to resume is not there.

### Fixed

- **ccx sessions see your own skills, agents, commands, output styles, user
  memory and keybindings.** A ccx session runs on a config folder of its own so
  its login can be swapped, and only `projects` was shared with `~/.claude`, so
  everything else there was missing from every ccx session. Folders are now
  linked like `projects`, and files hard-linked where the drive allows. An edit
  that only the session ended up holding (an editor that saves by replacing the
  file, or a memory first written there) goes back to yours when the session's
  folder is cleared.
- **A prompt ccx hands Claude is always read as a prompt.** One that started
  with `-` stopped Claude starting, and one that was a single word naming a
  Claude subcommand (`mcp`, `update`) ran that subcommand instead; both are now
  passed so Claude reads them as text.
- **`claude --version` and `claude --help` in PowerShell reached ccx.** The shim
  ran `ccx run -- @args`, and PowerShell swallows a bare `--` when it hands
  arguments to another PowerShell command, which npm's `ccx.ps1` is, so ccx read
  Claude's flags as its own. Run `ccx on` once to update the shim; `ccx doctor`
  says when it is out of date. Questions about Claude itself now also skip
  starting a session.
- Tests no longer write into the Claude session they are run from, or into the
  repository.
- `ccx on` backs up your shell profile before it replaces an older shim, so an
  edit made inside the old block is still in the backup.

## [1.52.0]

### Added

- **Start a session already armed.** `ccx run --resume-prompt "<text>" -- <args>`
  arms the prompt the session resumes with after a swap from the moment it
  starts, instead of from inside it with `ccx resume-prompt`. When the run itself
  resumes a conversation (`--resume <id>` or `--continue`), the very first launch
  picks it up with the prompt too, so a conversation handed over to ccx carries
  on by itself straight away.

### Fixed

- **A swap comes back to the conversation that is actually on screen.** ccx
  resumed the conversation it started the session in or, for a session started
  with `--continue` or the `--resume` picker, "the most recent conversation in
  this folder". After `/clear` or `/resume`, or with another session open on the
  same project, a swap could land in a different conversation, and when that one
  was open somewhere else, two processes wrote into it. ccx now follows Claude's
  own record of which conversation each process is in, which Claude updates on
  every switch, so a swap resumes exactly the one you were in.
- **Forks stay forks.** A session started with `--resume <id> --fork-session` is
  now named up front, and a swap resumes that copy. Before, every swap copied
  the conversation again, and a swap that did not know the copy's id copied the
  original again, dropping everything done since. A swap that lands before the
  copy's first message, when nothing of it is saved yet, now copies it again
  rather than starting an empty conversation.
- **`--resume=<id>` works through ccx.** That spelling, the one Claude Desktop
  uses, was read as a fresh start, and ccx added a `--session-id` that Claude
  refuses to combine with a resume.
- **A swap before the first message no longer ends the session.** A conversation
  is not written to disk until its first message, so resuming it before then
  finds nothing. Claude says so in words ccx did not recognise, and the session
  ended; it now starts fresh on the new account.
- **ccx's status line is back in ccx sessions.** Settings a session changes are
  carried into the next one, and a session from before `ccx on` wrapped your
  status line carried the old line as if it were a change, overriding ccx's own
  line in every later session. While ccx's status line is installed, the one in
  `~/.claude/settings.json` now always wins; without it, a status line set inside
  a session is carried as before.
- **A new session no longer inherits a dead one's leftovers.** Session folders
  are named by process id, and Windows reuses those. A session that found a
  folder left behind by a dead process with its id took it over as found,
  including the conversation that process was in and the prompt it had armed.
- **No more abandoned temp files.** On Windows a write is refused for a moment
  while another ccx process has the file open. The write gave up at once and
  left its temp file behind, hundreds of them in a busy ccx folder, two of which
  were account switches that never happened. Writes now retry briefly and clean
  up when they still fail, and old leftovers are removed when a session starts.
- **`ccx proactive` and `ccx models` write only what you change.** They wrote
  the whole effective config back, which put any temporary `CAS_*` environment
  override, and every default, into `config.json` for good, so a better default
  in a later version never reached you. A file that already holds the defaults
  keeps working as before; delete a line from it to go back to following the
  default.

## [1.51.0]

### Added

- **An unattended session carries on by itself after an account swap.** When ccx
  swaps accounts by restarting Claude, the conversation resumes, but it resumes
  idle at the prompt: fine with someone at the keyboard, a dead stop for a long
  autonomous run, which then waits for a person to type "continue". A session can
  now arm the prompt it wants when it comes back, `ccx resume-prompt "<text>"`, and
  every relaunch after a swap resumes the same conversation WITH that prompt, so
  the work picks itself back up. An armed session is relaunched on a limit rather
  than switched in place, because the limit already ended the turn it interrupted
  and only a relaunch can hand the session its prompt; one launched with a prompt
  of its own, which the armed prompt stands aside for, is still switched in place.
  The prompt belongs to one running session (it lives in that session's own
  folder and ends with it), is held to one line of printable text of at most
  2,000 characters (refused, never cut, when it breaks those rules), stands aside
  when the session was launched with a prompt of its own (Claude takes only one),
  and is never given to a fresh conversation started because there was nothing to
  resume. Run it from inside the session, or name one with `--session <pid>` or
  `--here`; `--clear` disarms. Nothing is armed by default, so nothing changes for
  anyone who does not ask.

## [1.50.0]

### Added

- **Normal browser sign-in on macOS.** macOS keeps Claude Code logins in the
  Keychain, so ccx used to need a long-lived token per account there
  (`ccx token <name>`). ccx now reads and writes each profile's own Claude Code
  Keychain entry, the same one Claude keeps for that profile's folder, so
  `ccx add` and `ccx login` work with the usual browser sign-in on macOS too.
  Account checks, usage probes and renewals read the same store Claude does,
  with the Keychain entry taking precedence over a file just as it does in
  Claude, and a finished session's Keychain entry is cleaned up along with its
  folder. Session copies and rollback snapshots stay owner-only files, and
  `ccx token` still works. Thanks to @mikeharty (#87).

### Changed

- **Renaming a Keychain-backed account keeps its folder.** Its Keychain entry is
  tied to the folder's path, so moving the folder would strand the login. The
  account's name changes and the folder keeps its old name, as already happens
  when a folder cannot be moved.
- **`ccx remove --purge` removes the account's login too**, both the Keychain
  entry and the file, and only then forgets the account. If that cleanup fails,
  the account stays registered so you can run `--purge` again, instead of being
  forgotten with its login left behind. For a profile folder outside ccx's own
  tree, the folder is still left in place, but the login inside it is removed.

## [1.49.0]

### Added

- **Rotation reaches for the least-used account first.** ccx now defaults to a
  `most-room` account order: when it needs an account, it picks the one with the
  most headroom left on its binding window (the tighter of the 5-hour and weekly
  limits), so work spreads across your accounts and you hit a limit later. This
  applies everywhere ccx chooses an account: starting a session, rotating on a
  cap, `ccx rotate`, and the dashboard's "next up" line. A pinned account
  (`ccx use`) still wins, and account priority is the tiebreak when two accounts
  are equally roomy.

  Set it with `ccx order`. Use `ccx order most-room` (the default) or
  `ccx order priority` for the classic lowest-priority-first order; `ccx order`
  with no argument shows the current mode.

## [1.48.0]

### Changed

- **Running out on an account no longer restarts your session.** When an account
  hits its usage limit mid-session, ccx now moves that session to a healthy
  account IN PLACE: it swaps the account underneath the running Claude, and your
  next message goes to the new one, with no restart. Before, ccx ended the session
  and relaunched it with `--continue`, which tore down whatever was running,
  including sub-agents. Now the conversation, the screen, and any work in flight
  are kept.

  This works because real Claude stays on screen after a usage limit rather than
  exiting, so the credential under it can be swapped and the very next request
  picks up the new account. That credential-reread was verified against the real
  Claude binary, and the ccx flow around it is integration-tested against a real
  pseudo-terminal. ccx waits a moment to be sure
  the session is genuinely still alive before swapping: in the cases where Claude
  exits on the limit itself, it falls back to the previous relaunch-and-resume, so
  nothing is lost either way. The in-place move needs a healthy account that
  serves the same model; when the only option would need a different model (which
  requires a relaunch to apply), or there is no other account, it falls back to
  the old path. A model-only limit still stays on the account and changes model as
  before.

### Added

- **Switch one session's account without touching the others.** With several
  `claude` sessions open, `ccx use <account> --here` moves only the session
  running in the current folder, and `ccx use <account> --session <pid>` moves one
  by pid. `ccx sessions` lists what is running now (pid, account, folder) so you
  know what to name. The move is the same seamless in-place swap `ccx use` already
  does: the running session picks up the new account within about thirty seconds,
  with no restart and nothing lost, so one session can be on one account while
  another is on a different one. Plain `ccx use <account>`, with no target, still
  broadcasts to whichever session is running and sets the account new sessions
  start on.

### Fixed

- **Quitting the dashboard, or signing in from it, no longer crashes the
  terminal on Windows.** Pressing `q` sometimes took the whole terminal window
  with it, and starting a sign-in from the dashboard did the same, most visibly
  inside an editor's integrated terminal (Cursor, VS Code). It was intermittent
  because it was a race, which is why the same key was fatal in one window and
  harmless in another.

  Two things were racing the pseudo-terminal (ConPTY) being torn down, and both
  are fixed:

  - **Leaving the alternate screen.** The dashboard drew its live view on the
    alternate screen buffer, and leaving that buffer (`?1049l`) as the process
    exits, or as it hands the screen to a sign-in, races the console host being
    torn down and crashes it, taking the parent shell with it ("No process is on
    the other end of the pipe"). On Windows the dashboard now stays on the main
    screen. It already repainted in place every frame, so the live view is
    unchanged; the only thing given up is restoring your previous scrollback when
    it exits. Every other platform keeps the alternate screen. Measured across
    many trials, the sign-in flow crashed the shell about half the time with the
    alternate screen and not once without it.

  - **The order of handing the terminal back.** Dropping raw mode while the
    keyboard is still being read makes the console layer restart the read in line
    mode and then cancel it the expensive way, juggling the screen buffer.
    Stopping the read _first_, while still raw, cancels it cheaply. This ordering
    is now used both in the dashboard and in the `ccx run` teardown, which
    carried the same hazard.

## [1.47.0]

### Added

- **`ccx state`: everything ccx knows, as JSON, for another program to read.**
  Every account, what it has left, whether it can be used right now and when it
  comes back, and where rotation goes next. It runs the same code path the live
  dashboard draws from, so a tool reading ccx and the screen in front of you
  judge the state by the same rules. Each call is still a snapshot of the
  moment it was taken.

  The usable-or-not answer travels with the numbers rather than being left for
  the reader to work out. That rule is easy to get subtly wrong and the failure
  is invisible, which this project knows because it got it wrong itself: the
  dashboard printed "ready" beside a window reading 100% while rotation refused
  to touch that account.

  If you are building on ccx, read
  [docs/reading-ccx-from-another-program.md](docs/reading-ccx-from-another-program.md).
  The files under `~/.claude-auto-switch/` are ccx's own bookkeeping and change
  shape between releases; the commands are the contract.

### Changed

- **Every machine-readable output now carries a `schemaVersion`** and wraps its
  rows: `status`, `usage` and `list` join `doctor` and `history`. Two of five
  having one was a trap for whoever wrote against the other three. `--json` on
  those three now returns `{ schemaVersion, accounts }` rather than a bare
  array or map, and answers with an empty envelope rather than prose when no
  account has been added yet.

## [1.46.0]

### Fixed

- **A limit ccx could not explain no longer leaves you stuck.** ccx never turns
  text on screen into a limit by itself: it asks the API, which is why a
  conversation that merely talks about rate limits does not end your session.
  That check had one failure mode, and it was the worst kind. When the API
  could not account for a limit that was genuinely happening, ccx declined to
  switch, and declined again, and kept declining, while the log filled with
  reasons not to act.

  Those refusals are now counted. A replayed message arrives in a burst
  seconds after a session resumes; a real limit keeps coming back minutes
  apart. Once the same unexplained limit has recurred three times over five
  minutes, ccx stops trusting the check and moves you, scoped to the model you
  are actually on and without recording a limit nobody could measure.

- **ccx now knows which model you are really running.** It remembered the model
  it picked when the session started, and that outlasted everything. The moment
  you changed model with `/model`, the two disagreed, and a real limit on the
  model you were actually using was dismissed as a limit on one you were not.
  Claude reports the model on every status line render, so that is what ccx
  uses now.

### Added

- **Logs say which ccx wrote them.** Every entry records the version, `ccx
history` marks the point where the build changed rather than repeating one
  number down the page, and the dashboard title shows the running version. A
  report of "it did this" can now be tied to the code that did it.

- **A refusal records what it was based on.** When ccx declines to switch, the
  log keeps the model as ccx believed it and as Claude reported it, side by
  side. When those two disagree, every decision after them is answering about
  the wrong model, and the log now shows that instead of printing one of them.

## [1.45.0]

### Fixed

- **The dashboard could say "ready" about an account it would not use.** A row
  showed its five-hour window at 100% and "ready" on the same line. The status
  came only from ccx's own record of limits it had been refused by, while the
  numbers beside it came from the API, and nothing compared the two. Rotation,
  which reads the numbers, would meanwhile have skipped that account entirely.

  Status is now worked out from the same numbers the row is drawing, so the
  table and the switching logic cannot disagree.

- **A switch could put you in a different conversation.** Picking the
  conversation back up after a swap used "continue the most recent conversation
  in this directory". Most recent in the DIRECTORY, not the one this terminal
  was in: with two sessions open on one project, a switch in either could
  resume the other one's thread. Each run now names its own conversation and
  resumes it by name, so nothing depends on which one was touched last.

### Added

- **How long until a spent model comes back.** When a model reads 100%, the
  status says which model and when it returns, counting from the last window
  that has to lift rather than the model's own: `fable spent 2d 20h`. Knowing
  it is out is only half the question.

## [1.44.0]

### Fixed

- **A ccx session no longer freezes your Claude settings.** When a session
  ended, ccx copied its whole settings file aside so a `/model` pin would
  survive into the next one. That copy wins over `~/.claude/settings.json`,
  so copying everything froze every setting you happened to have at that
  moment: editing the real file changed nothing inside a ccx session, and the
  frozen value could not be removed by any normal means.

  Found the hard way, with `"tui": "fullscreen"` stuck on a machine and
  surviving every edit to the real settings, because a copy from an old
  session kept putting it back. Sixteen keys were overriding that file,
  including hooks, permissions and a status line captured before `ccx on`
  wrapped it.

  Only the keys that actually differ from your real settings are carried now.
  A `/model` pin still sticks, a setting you turn off actually turns off, and
  a hook you add later reaches your next session. It also repairs itself: once
  the real settings agree, the override drops out on its own.

## [1.43.1]

### Added

- **`ccx doctor` now checks the status line.** The shim is transparent by
  design, so without the status line nothing on screen says ccx is running at
  all. The checkup reports whether Claude will show your account, whether a
  status line of your own is there instead, and points at `ccx on` when it is
  missing.

### Fixed

- **A command pointed at one home no longer edits another.** Working out where
  the PowerShell profile lives means asking the real PowerShell, which knows
  nothing about a home directory passed in for a test. So a command aimed at a
  temporary home was handed the real profile path and edited it. Passing an
  environment now means "this is the machine", and everything stays inside it.

## [1.43.0]

### Added

- **`ccx on` now sets up Claude's status line for you.** Until now, seeing
  which account you were on meant reading the README and hand-editing
  `settings.json`, which nobody does on a new machine. The shim is transparent
  by design, so without this there was nothing on screen to say ccx was even
  running. Setup now covers it, on any machine.

  The edit is deliberately narrow, because that file holds your hooks and your
  permission rules. It merges one key and carries everything else through
  untouched. A status line you already had is **wrapped**, never replaced: it
  keeps printing and ccx adds its part to the end. `ccx off` puts your original
  back exactly as it was, fields and all. A settings file that does not parse
  is left alone rather than rewritten, the file is replaced by an atomic rename
  so a failed write cannot leave you with half a settings file, and ccx will
  not wrap your line at all if it cannot first save a copy to restore.

  `statusLine` is the only thing ccx adds to `~/.claude`. Skip it with
  `ccx on --no-statusline`.

### Fixed

- **The dashboard no longer draws past the edge of the window.** Every line
  that carries free text (the account detail, the events, the `next →`
  prediction, the typing box and its errors, notices, confirmations and the
  title) is now measured against the terminal. The key hints are ordered by
  how much you need them and drop from the tail, so a narrow window loses
  `e enable` rather than `q quit`.

## [1.42.0]

### Added

- **The dashboard shows what it knows, and what it is about to do.** Every
  window is drawn with the same bar and colour scale as `ccx usage`, so the
  two pages describe the same numbers the same way. The model column is named
  after the model and holds that one model in every row. And a `next →` line
  runs the real rotation planner over live usage, the ledger's model caps and
  your `modelStrategy`, so the screen says where you will land before you land
  there rather than only what each account currently has.

### Fixed

- **The table shrinks to the terminal instead of wrapping off the edge of it.**
  It previously came to exactly 80 columns in an 80-column terminal, so a
  longer account name or a longer wait wrapped the row. The bars now narrow,
  then disappear, then the headings shorten, then names truncate: a row of
  bare percentages is plainer, a wrapped row is useless.

- **An unread window says `?`, never `0%`.** Zero claimed an account was
  completely free when the truth was that nobody had measured it, which on a
  fresh install is every account.

- **A model cap and a usage window are matched by name properly**, so a limit
  recorded as `claude-fable-5[1m]` and a window called `Fable` are one thing.
  Unmatched, an account read as having room on a model it was capped on.

- The title says which model rotation **prefers**, rather than claiming to
  know which one a running session is on, which it cannot see from outside
  that session.

## [1.41.0]

### Fixed

- **"could not resolve the real claude binary" on a machine where Claude is
  installed.** ccx only ever asked PATH. When an installer adds its directory
  to PATH, a shell (or editor) started before that never inherits it, so
  `where claude` found nothing and ccx reported the binary as missing while
  the operator could run it perfectly well themselves. It now looks where
  Claude Code actually installs itself as well: the native installer's
  `.local/bin`, the local install `claude migrate-installer` leaves behind,
  both npm global layouts, and bun.

- **A confusing line in the terminal.** A PATH miss let `where` print "INFO:
  could not find files for the given patterns" straight to the screen, which
  read as a fault. Finding nothing on PATH is now ordinary and silent.

- **The error, when there genuinely is nothing to find,** lists every place
  that was searched and both ways to point ccx straight at the binary,
  instead of naming a config key and stopping.

## [1.40.0]

### Fixed

- **Running out of one model no longer moves the whole run off that model.**
  One account running out of Fable was treated as every account running out of
  Fable: ccx switched to Opus for the rest of the run and never reconsidered,
  even after rotating onto an account with a quarter of its Fable week left.
  Spent models are now remembered per ACCOUNT, and the model is re-decided on
  every account change.

- **A session no longer gets capped by a model it is not running.** After
  moving to Opus, the account's spent Fable window stayed at 100% all week, so
  every replayed cap message from a resumed conversation re-confirmed it and
  ended the session within seconds. Measured on a real machine: ten rotations
  in six minutes, each session under twenty seconds. A spent window for a model
  you are not using is not a limit on you.

- **Rotation stopped walking through accounts whose model was also spent.**
  When a confirmed limit says which model ran out, that answer now picks the
  next account, so a Fable limit goes straight to an account with Fable left
  instead of trying two more spent ones by priority order first.

### Added

- **`ccx models`: choose what gets used up first.** `model-first` (the new
  default) stays on one model across every account before falling back;
  `account-first` uses each account up across the chain before moving on. A
  one-model chain (`ccx models fable`) means never fall back: ccx reports that
  Fable is gone everywhere rather than switching you to something you did not
  ask for. Interactive sessions and headless `ccx -p` runs follow the same
  planner, so the setting means one thing wherever you run.

### Changed

- The account choice and the model choice are made together, by one planner
  (`usage/rotation-plan.ts`), instead of by two pieces of code that disagreed.
  The in-session model switch used to fire before rotation could choose, which
  is what moved a whole run to Opus while another account still had Fable.

## [1.39.0]

### Fixed

- **"Please run /login" out of nowhere, at its root.** A refresh token is
  single-use: renewing rotates it, and every other copy dies that instant.
  With one directory per session, an account's login lived in several places
  at once (the profile plus every live session on that account), each renewing
  on its own clock, and whoever renewed first killed the rest. The profile was
  often the stalest copy, so new sessions started on a corpse and demanded a
  sign-in immediately. The profile is now the hub and sync runs both ways: a
  renewal that happened anywhere is carried into every running session before
  its next refresh can die, and a dead profile login is recovered from a live
  session of the same account instead of asking you to sign in.

- **A session signed in as the wrong account no longer refuses to switch.**
  After a mid-session /login the session can be a different account than ccx
  believes. The limit banner on screen belonged to the ACTUAL account, but the
  cap check asked the BELIEVED account, got "not capped", and refused to
  switch, on every render, forever. The check now asks the login the session
  is actually running on, resolves who it belongs to, records the cap against
  that account, and rotates; the next launch realigns the session with the
  chosen account.

- **Random characters in the terminal, third time, and why the second fix did
  not hold.** Killed children leave mouse tracking on, and the reset ran in
  onExit, which is BEFORE ConPTY flushes the dead child's trailing output;
  that flush re-enabled the modes the reset had just turned off. The reset now
  runs after the flush window, the run's last act is one more reset, and a
  crash guard covers a wrapper that dies without its finally blocks.

- **Usage is watched for every session, not only when a feature asks.**
  Refreshing the usage snapshot was coupled to proactive rotation (off by
  default), so with no dashboard open, nothing refreshed anything: a snapshot
  ten hours stale while seven sessions ran, rotation choosing targets from the
  morning's numbers, and idle profiles' logins quietly rotting. Every session
  now keeps the snapshot alive, cheaply (fresh-enough skip plus a try-lock so
  concurrent sessions never multiply the probes).

### Added

- **Several sessions can run one account at the same time, visibly.** Session
  leases are per session (account + pid) instead of per account, so every
  session keeps its no-renew protection instead of the last one silently
  taking the only slot.

- **The event log says why, not just what.** Events carry a kind and the
  evidence behind the decision (who was believed, who was actual, what the
  probe answered, what was recorded), so "why did it do that" is answerable
  from `ccx history` alone.

## [1.38.0]

### Fixed

- **Healthy accounts are no longer capped.** The cap check asked the SHARED
  session directory's credential, so with two ccx runs rotating at once an
  exhausted account answered on behalf of a healthy one. Measured on a real
  machine: five accounts capped for five hours each inside 87 seconds, one of
  them with 97% of its five-hour window still free. That account then refused
  to start anything, including with an explicit `--model`. The check now asks
  the account it is about to cap, using that account's own credential.

- **A limit is never recorded from screen text alone.** The headless path had
  no verification at all, so any output matching the cap patterns took an
  account out for hours. Both paths now share one rule, and anything short of
  a confirmed limit (an unreachable endpoint, a 429, a missing token) is not a
  cap. A limit that is real will trigger again; a healthy account wrongly
  capped stays broken for hours.

### Added

- **Running out of one model switches model instead of giving up.** A
  per-model limit stops that model, not the account, so ccx now changes model
  and carries on rather than rotating away from an account that still has room.
  The order is your `modelPreference` (default Fable then Opus). Rotating
  accounts solved nothing when every account shared the same spent model,
  which is how a machine with plenty of capacity reported that everything was
  capped.

## [1.37.1]

### Fixed

- **Stray characters like `;171;15M` no longer appear in the input box.**
  They were never random: that is an SGR mouse report, and the numbers are a
  cursor position. Claude's interface turns on mouse tracking and bracketed
  paste when it starts and turns them off when it exits normally, but ccx ends
  a session by killing it, on every rotation, every account switch and the
  no-conversation retry. A kill skips the child's exit handler, so those modes
  stayed on and the terminal carried on reporting into whatever read input
  next. With any-motion tracking still set, every mouse MOVE sent one.

  ccx now puts those modes back itself when a session ends. It cannot ask a
  process it just killed to do it, and it must not assume the next session
  will, because the reports are generated in the gap before anything is
  listening.

## [1.37.0]

### Fixed

- **ccx now says why it gave up.** With every account either capped or refused,
  running `claude` came straight back to a blank prompt. Refusing was right;
  saying so only in the event log was not. The ending went out through the
  channel that deliberately draws nothing, which exists so ccx never scribbles
  over Claude's screen mid-session. Nothing owns the screen once there is
  nothing left to run, so it now writes to stderr.

- **That message names every account that is out, not just the ones that ran
  out during this session.** Accounts capped before the session started were
  never mentioned, so you could be told two accounts needed signing in while
  the two that were actually out of room went unnamed.

- **Pressing `l` in the dashboard no longer kills it.** Three faults, each able
  to end the program on its own: a terminal that goes away (`write EPIPE` from
  the sign-in's progress line, `read EPIPE` from stdin), a sign-in that could
  not start (a child that fails to spawn emits `error` and never `close`), and
  an unguarded loop body. All three arrive as events rather than throws, so
  nothing at the call site could catch them.

## [1.36.4]

### Fixed

- **`ccx list` no longer shows a refused login as signed in.** The table is
  where you look to find out which accounts you can use, and it repeated the
  health probe's answer. The probe reports a refused login as signed in, because
  the credential file still looks like one, so this was the most misleading
  place to say it.

- **The editor pointer stopped judging by whether the credential file exists.**
  A signed-out profile keeps a complete credential with empty tokens, so file
  presence was never the question. That check was replaced everywhere else in
  1.17.0 and survived here, which meant `ccx doctor` could report the editor as
  pointed at a working account when it was pointed at a signed-out or refused
  one.

## [1.36.3]

### Fixed

- **`ccx login --all` no longer skips the accounts that need signing in.** It
  asked the health probe which accounts were logged OUT, and the probe reports a
  refused login as signed in, because the file still looks like one. So the
  command that exists to fix a refused login skipped exactly those accounts and
  announced that they were all fine.

  It now targets whatever cannot actually be used, which is the same question
  the rest of ccx asks, taken the other way round.

## [1.36.2]

### Fixed

- **A refused login no longer counts as available to `ccx run`, `ccx rotate`,
  the dashboard or `ccx doctor`.** The health probe asks Claude whether a
  profile looks signed in, and it cannot know that the token endpoint refused
  that exact credential afterwards. Only the editor path subtracted those; the
  other four built the same set from the same expression and did not.

  So a login ccx already knew was finished could still be chosen to run on,
  rotated to, offered by the dashboard's rotate key, and counted in doctor's
  "N of M signed in".

  There is one shared answer now, and no copies of the raw expression are left.

## [1.36.1]

### Fixed

- **`ccx doctor` no longer calls it healthy when nothing is left to run on.**
  The limits check asked whether every ENABLED account was capped. An account
  whose login the token endpoint has refused is still enabled and cannot be
  used, so a couple of dead profiles made the total look fine while every
  account that could actually start a session was capped.

  Found on a real machine, where it reported ok with both working accounts
  capped and two refused logins padding the count.

  It counts the accounts that could actually run now, names the ones that need
  signing in first, and offers the command for them.

## [1.36.0]

### Fixed

- **A duplicated account is no longer left to expire in the background.** The
  usage refresh refused to renew any login another profile shared, because
  renewing rotates the token and would have retired the other copy. That refusal
  was symmetric: for a duplicated account it fired on BOTH halves, so neither
  was ever renewed there. Both tokens expired, their usage became unreadable,
  and the rotation policy went blind on exactly the accounts it exists to choose
  between.

  Now the renewal happens and is carried across to the profiles that shared it,
  using the same machinery as the session paths. A session using one of those
  profiles is still a reason to refuse, which is what the original guard was
  really protecting: renewing would sign that session out mid-work. That check
  reads the leases at the moment it decides, rather than from a snapshot taken
  before a loop that makes a network call per account.

  It narrows that window rather than closing it. A session claiming an account
  in the milliseconds before the token request still loses its credential,
  because the rotation happens at the server. Closing it needs a reservation
  that session start also takes, which is filed separately.

  Renewing across an `await` is one call rather than a snapshot and a renewal
  either side of it, because an ordering split across an await is even easier to
  get wrong than one split across three statements.

## [1.35.0]

### Added

- **`ccx doctor` now says when two sessions are sharing one session directory.** Every
  `ccx run` uses the SAME session directory, and starting a session copies that
  account's login into it. Two sessions at once therefore write the same file,
  and the later one silently takes the first one's account: the first terminal
  keeps working, on a login it was not given, while ccx still reports the
  account it chose. A limit hit there is recorded against the wrong account.

  Nothing is corrupted by this, because the save-back guard already refuses to
  write the borrowed login into the wrong profile. What was missing was any way
  to SEE it, which is what this reports, naming the sessions and their process
  ids.

  It also reports when the session's login belongs to a different account than
  the active one, and stays quiet for the two cases that look similar and are
  not faults: a running Claude that renewed its own token in place, and two
  profiles that legitimately share one login.

  Read-only, local, and no network: `ccx doctor` is what you run when a session
  behaved oddly, and it must not change anything while answering.

  This is a diagnostic, not the fix. Sessions sharing one directory is the
  underlying design issue and is filed separately.

## [1.34.1]

### Fixed

- **The login a RUNNING Claude refreshes is carried across too.** 1.34.0 fixed
  the renewal ccx does at session start. It left the path that fires far more
  often: a long-running Claude refreshes its own token every few hours, ccx
  saves that back into the active profile, and a profile sharing that login was
  still left holding the retired one. Same death, slower road.

  Both paths now carry the renewal across.

  The save and the carry are one call rather than three statements, because the
  order is the correctness property and it cannot be seen afterwards: the
  snapshot of who shares the login has to be taken BEFORE the write, since
  writing destroys the value that identifies them. As three statements at the
  call site, removing the carry entirely broke no test at all, which is exactly
  how it would come back.

## [1.34.0]

### Fixed

- **Two profiles holding the same login no longer kill each other.** Signing in
  twice can quietly produce a duplicate, because the browser stays signed in
  between `ccx login` runs. Renewing rotates the refresh token and retires the
  previous one immediately, so the moment either profile renews, the other is
  holding a dead token and the next thing to touch it gets `invalid_grant`.

  The usage refresh already refused to renew a shared login for exactly this
  reason. A session STARTING on one renewed it with no such check, and the
  sibling was finished from that moment.

  Refusing at session start would be the wrong answer, because the session needs
  a working token to run at all. So the renewal is carried across instead: the
  profiles are the same account, so they end up holding the same login, and both
  keep working. Each profile that gets carried across says so in `ccx history`.

  This is not hypothetical. It is how an account here died: the credential log
  shows a session start renewing one profile at the same moment its duplicate
  was refused with "Refresh token not found or invalid".

  A profile is only written when it still holds exactly the credential that was
  just retired. Anything else is left alone, because writing over it would be a
  guess about someone's login.

## [1.33.5]

### Fixed

- **Writing the event log can no longer crash a session, or lose events.**
  Several ccx processes share this log: a session writes swaps, the dashboard
  tails it, the editor launcher adds its own. Every write rewrote the whole file,
  which was wrong in two ways at once. Reproduced with four concurrent writers:

  - **It threw.** The rewrite renames a temp file onto the target, and on Windows
    that fails with `EPERM` when another process is doing the same. Three of four
    writers crashed. Nothing wrapped the call, so a log line could take down a
    session start or a swap. In a real terminal the old build prints a node
    stack trace over the session.
  - **It lost events.** Two writers read the same state and the second rewrite
    erased the first one's event: 74% of events disappeared.

  Events are now appended one line at a time, which cannot collide and needs no
  temp file, and a failed write is swallowed. Telemetry must never be able to
  stop the thing it is describing. Under the same test: nothing lost, nobody
  crashed, and a process hammering the log managed tens of thousands of writes
  in twenty seconds where the old one managed 432.

  Compaction never replaces the live file either. It moves it aside in one
  atomic step, so an event appended while a compaction is running lands in a
  fresh file that compaction does not touch. Doing it the obvious way, reading a
  snapshot and writing it back, would have reintroduced exactly the lost-update
  bug this change removes, in the one place left that still rewrites anything.

- **A storm no longer pushes real events out of the log.** Trimming folds
  repeated messages BEFORE taking the tail, so a caller stuck in a loop occupies
  one record however long it runs, and everything else survives alongside it.
  That displacement has happened twice on this machine, both times blinding
  `ccx dashboard` and `ccx history` exactly when they were the tools being
  reached for.

  Trimming is also triggered by file SIZE, which is free to ask for, rather than
  by counting lines, which meant reading the whole file on every append. That
  first version cost 51ms per event; it is now under 1ms.

## [1.33.4]

### Fixed

- **An account that was never signed in is no longer left out of the ending.**
  When the swap loop ran out of accounts it chose between "wait for a reset" and
  "sign in again" by looking at which logins had been refused. An account with
  no login at all was in neither group: it is invisible to selection, so nothing
  recorded it, and the session ended by suggesting a wait that could never
  produce a login.

  It is now named in its own words. "Sign in again" is wrong for an account that
  has never worked, so the two are kept apart: `refused needs signing in again.
fresh is not signed in yet. Run: ccx login refused`.

  Scope worth being exact about: this is the mixed case, where something has a
  login so the swap loop runs and then runs out. When NO account has a login the
  loop is never entered, and that path already said `cannot run: no enabled
account is logged in (run: ccx login --all)`, which was already right.

  The choice between these endings is now one pure function with the three
  states named, rather than conditionals at the call site. Telling someone to
  wait when waiting cannot help has been fixed on four separate surfaces in this
  project, each time locally, which is what made it worth having one place.

## [1.33.3]

### Fixed

- **Rotation no longer starts a session on a login that has already been
  rejected.** The swap loop only learned a login was finished by launching it
  and watching it fail, so an account the token endpoint had definitively
  refused was still picked first. What that looks like in a terminal is Claude
  opening on "Not logged in", with nothing to say which account is at fault or
  what to do about it.

  Accounts with a recorded refusal are now skipped before anything is launched.
  They are skipped by being put into the same set that a rejection discovered at
  runtime goes into, which is what keeps the ending honest: that set is what the
  closing message reads to choose between "wait for a reset" and "sign in
  again". Filtering them out of the selection instead would have left the set
  empty and produced "every account has hit its limit", sending you off to wait
  for a reset that cannot repair a sign-in.

  When some accounts are out of room AND others need a sign-in, both are now
  named, because waiting fixes one group and never fixes the other.

  `ccx doctor`, the editor launcher and the usage refresh ask the same stricter
  question now, so a rejected login is not reported as live and is not probed
  for usage it cannot return.

## [1.33.2]

### Changed

- **One shared answer to "does this account have a login".** The same expression
  was written out in five places, and the reasoning behind it existed in only
  one of them: a signed-out profile keeps a complete credential file with empty
  tokens, so the file being there is not a login. The other four copies carried
  the rule without the reason, which is how a rule quietly gets "simplified" by
  someone reading only one of them.

  No behaviour change: every copy was identical, and the existing tests all pass
  untouched. The point is to have one place left to change when the answer needs
  to get smarter, which it does: several commands still cannot see a login the
  token endpoint has definitively rejected. That change comes next, separately,
  so it arrives as a diff about the decision instead of hiding inside a move.

## [1.33.1]

### Fixed

- **`ccx usage` no longer sends you to an account that cannot sign in.** It
  ranked purely on how much room each account had, so a login the token endpoint
  had already rejected could be named as the roomiest place to go. Advice is
  worse than rotation here: rotation tries such an account and recovers on its
  own, while a recommendation just produces a failed session and no explanation.

  Those accounts are now left out of the suggestion and marked `NEEDS SIGN-IN`
  on their own row, so the advice is traceable to what it came from.

  When they are the only ones left, the report says to sign in and gives the
  command, rather than "every account has hit a limit". Waiting for a reset
  never fixes a login, and sending someone away to wait for something that
  cannot happen is the worse failure of the two.

## [1.33.0]

### Fixed

- **The status line says "needs sign-in" for a login that has actually been
  refused.** It already had that warning, but it could only see a credential
  FILE with no token material. A dead refresh token leaves a file that looks
  complete, so the warning never fired and the line instead reported healthy
  headroom, in Claude's own interface, for an account that cannot authenticate.

  When the token endpoint refuses a login for good, that verdict is now written
  down, keyed by the credential's contents. Signing in again produces different
  contents, so the note clears itself and no stale record can hold down an
  account that works.

  The same record spares a fresh session the request it used to spend
  rediscovering a refusal that was already known. Only a definitive refusal is
  recorded; a network blip or a server error stays retryable, because a bad
  moment must never bench a healthy account.

## [1.32.5]

### Fixed

- **`ccx history` no longer spends its whole screen on one repeated line.** The
  login trail is append-only, so a run of the same message stayed as one entry
  per occurrence and pushed everything else out of view. On the machine this was
  found on, seven of the eight most recent entries were the same "renewal
  refused" line, hiding two successful renewals and a refusal that had protected
  a running session.

  Consecutive identical events now collapse for DISPLAY, with a count and the
  time of the most recent one, shown as `(x7)`. The limit therefore counts
  things that happened rather than copies of one of them.

  Nothing is rewritten. Every occurrence stays in the file, because this is an
  audit trail and folding it on write would turn a cheap append into a read on
  the credential path. Folding when read costs nothing there and rescues what is
  already recorded.

## [1.32.4]

### Fixed

- **An event log that is ALREADY full of repeats is readable again.** 1.32.3
  collapsed a repeating message as it was written, which stops the log being
  emptied in future but does nothing for a log that has already been emptied.
  That is the log worth rescuing: two hundred copies of one line, with every
  real event pushed out, and nothing improving until all two hundred age out.

  Repeats are now folded when the log is READ as well, so an already-stormed log
  shows one entry with its count immediately, without rewriting a file you may
  still be watching. The limit counts things that happened rather than copies of
  one of them, so asking for the last five events no longer spends all five on a
  single repeat.

## [1.32.3]

### Fixed

- **One repeating message can no longer empty the event log.** `ccx dashboard`
  and `ccx history` read a bounded log of the last 200 events, so anything stuck
  repeating used to push every other event out of it. That happened twice, once
  filling all 200 entries with a single line, and both times it blinded exactly
  the tools you reach for when something is wrong.

  A message identical to the one before it now collapses into that entry with a
  count and the time of the most recent occurrence, shown as `(x200)`. Nothing
  is hidden: "this is happening, and a lot" is still there, and the rest of the
  history survives alongside it. Only consecutive repeats collapse, so the order
  of events is never rewritten.

  Each event still rewrites the file, so a repeating message still costs one
  small write apiece. What changed is the size: the file being rewritten holds
  one collapsed record rather than two hundred copies of the same line.

## [1.32.2]

### Fixed

- **A login that cannot be renewed is no longer asked again every few minutes.**
  When the token endpoint answers `invalid_grant`, that refresh token is gone for
  good: no number of retries can change the answer, and only signing in again
  can. ccx now remembers the refusal against the credential's contents, so it
  stops asking until the credential changes, which is exactly what `ccx login`
  does.

  This was costing a pointless request per account per check, and worse, a line
  in the credential log each time. On the machine this was found on, one dead
  login had been re-asked 472 times, and 98% of those came less than six minutes
  apart. That log is the first thing anyone reads to work out why a login broke,
  so burying it was the real damage. The first refusal is still recorded, since
  that is the one that answers the question.

  A temporary failure is deliberately NOT remembered, so a blip never benches a
  healthy account.

## [1.32.1]

### Fixed

- **A usage limit that has already reset is no longer treated as a live limit.**
  Usage figures are cached, and a number only climbs while its window is open, so
  a figure past its own reset time is not merely old, it is wrong: it reports
  "spent" about a limit that has already lifted.

  This was visible in several places at once. `ccx usage` painted such a window
  red as SPENT and named it as the thing stopping you; it left recovered accounts
  out of "most room right now"; the dashboard kept a column pinned at the number
  a model hit before its window rolled over, and could even name the wrong model
  as the tightest; and the status line inside Claude reported a model as spent
  for an account that was free.

  Rows for a window that has reset now read empty and say "reset since it was
  last read", so the change in the number is explained rather than silent.

  Rotation is affected too, and that is the part that cost real work: proactive
  rotation and the background daemon both decided where to move from these
  figures. An account whose usage cannot be read keeps its last known numbers
  while its fetch time is refreshed, so a dead or unreadable account could look
  permanently capped. A check based on how old the entry is would never have
  caught that; the reset time is the only honest signal, and every stored window
  carries one.

- **"No usage has been read yet" no longer appears for accounts that have been
  read.** Whether anything was measured and whether a limit is currently in
  force are different questions, and answering the first with the second sent you
  looking for a fault that did not exist. A run that read only per-model figures
  now says so, rather than claiming every account has hit an account-wide limit.

## [1.32.0]

### Added

- **Rotation follows the model you are using.** A per-model limit stops that
  model, not the account, so moving to another account whose Fable is also spent
  solves nothing. When the model in use runs out, ccx now looks for an account
  that still has room on THAT model first.

  Only when no account has any is the model changed, and then it follows a
  preference order rather than whatever happens to be free. The default is Fable
  then Opus, and it says so when it happens rather than quietly moving you.

  Both parts are configurable in `~/.claude-auto-switch/config.json`:

  ```json
  { "rotation": { "modelPreference": ["fable", "opus"], "preferSameModel": true } }
  ```

  Set `preferSameModel` to false to rotate on account limits alone, which is how
  ccx behaved before this existed.

  The chosen model is applied to the session that starts, not merely announced,
  and it stays applied for the rest of the run: a model that ran out does not
  come back within a session, so re-checking it would only churn. That includes
  the fresh retry after a resume finds no conversation, which used to fall back
  to the model that had just run out.

  Model preference applies only when a model is actually in play (`--model` or a
  pin in `settings.json`). With nothing pinned, Claude picks its own default and
  ccx cannot read which one, so those sessions rotate on account capacity alone
  rather than having a model imposed on them.

  Cached usage is read as current capacity rather than as history. Every stored
  number carries the time its window resets, and one past its own reset says
  "spent" about a limit that has already lifted, so it is ignored instead of
  acted on. Without this, a snapshot taken before a reset would move a session
  off a model that was available again, and announce a limit that no longer
  existed.

- Fixed: "starting fresh" after a failed resume kept the `--continue` you typed,
  so it repeated the same resume instead of starting fresh.

## [1.31.1]

### Fixed

- **A refused credential is no longer re-checked forever.** Before copying a
  login into an account, ccx asks Anthropic who it belongs to. That answer was
  recorded as handled only when the copy went ahead, so a login the guard
  REFUSED was asked about again on the very next tick, and the next, twice a
  second for as long as the session ran. Every one of those is a network call.
  It locked the machine up and wrote 200 identical lines to the log in 104
  seconds.

  A refusal is a settled answer about that particular login: nothing about it can
  change until the file does, so asking again can only produce the same refusal.
  It is now recorded as handled either way. A failed disk write and an
  unreachable API are still retried, because neither of those settled anything,
  and treating them as settled would leave a refreshed token unsaved.

## [1.31.0]

### Fixed

- **ccx writes nothing to the terminal while Claude owns it. Nothing at all.**
  The `[ccx]` messages were moved off the screen in 1.28.0 by sending them as a
  terminal notification instead, on the reasoning that an escape sequence renders
  nothing and is therefore safe. That reasoning was wrong.

  It renders nothing, but it is still bytes pushed into a terminal that is
  mid-draw. Land them inside a sequence Claude is writing and the terminal's
  parser is left half-way through one: text comes out garbled and overlapping,
  and the terminal can be left in a mode Claude is not expecting, so mouse
  reports arrive as ordinary typed text (`5;200;7M` appearing in the prompt).

  The rule is now absolute and enforced in one place rather than at each call
  site, because a rule checked at four call sites is one that gets missed at the
  fifth. While another program owns the terminal, every notification, title
  change and message goes to the log only. `ccx dashboard` and `ccx history`
  are where they are read.

## [1.30.0]

### Fixed

- **A broken account is rotated past, not blocked on.** ccx would start a session
  on an account whose stored login was finished, because the check for "has a
  login" only looked for token material and an expired token still has some. The
  session then began on a dead token, Claude said `Login expired`, and there was
  nothing on screen to act on.

  That turned into a loop. Signing in from inside the session put the new login
  in the session folder, ccx correctly refused to copy someone else's account
  into that profile, the profile kept its dead login, and the next session did
  the same thing again.

  An account whose login cannot be renewed and is rejected by the server is now
  skipped, exactly like one that has hit its limit, and the next account is used
  instead. It is deliberately NOT recorded as capped: nothing is exhausted, and a
  cap would keep it out of rotation for hours over something a sign-in fixes.
  When every login is finished, the message says to sign in and names the
  command, rather than telling you to wait for a reset that will never come.

## [1.29.0]

### Fixed

- **Signing in from inside a session can no longer overwrite the wrong account's
  login.** This is the one that hurt. Running `/login` in a running session makes
  Claude write the new credential into the shared session folder, and ccx copies
  a changed credential back to the account it believes it is on. The check meant
  to stop a wrong copy compared the identity file Claude keeps beside the
  credential, which is not updated at the same instant, so it compared a stale
  identity, found nothing to disagree with, and wrote the NEW account's login
  into the OLD account's profile.

  The result was two profiles holding one account, limits then read from the
  wrong place, and being capped out of accounts that had room, which forces
  another `/login` and goes round again.

  The check now asks the API who the credential actually belongs to before
  copying it anywhere, and that answer decides. It is the only input that cannot
  lag: refusing merely when the identity is unknown was not enough, because the
  stale file names the OLD account, which MATCHES, so the wrong write sailed
  through. The call is affordable because it happens on a credential that
  changed, not on every check: a refresh every few hours, or a sign-in. Anything
  it cannot confirm is refused. The two outcomes were never symmetric: refusing loses a refreshed
  token, which the next sign-in restores, while allowing overwrites a login with
  someone else's and corrupts the account map in a way local state cannot undo.

- **The identity-mismatch message no longer reaches the screen.** It can fire on
  every credential change, it explains an internal decision that cannot be acted
  on mid-session, and it was appearing inside Claude's interface. It goes to the
  log; `ccx doctor` reports the same mismatch properly.

## [1.28.2]

### Fixed

- **Every kind of escape sequence is now held, not only some of them.** The
  reassembly added in 1.28.1 covered CSI and OSC but let DCS, SOS, PM and APC
  fall through as if they were two-byte escapes, so those could still be cut in
  half and forwarded in pieces.

  Only OSC ends on a BEL character, which is an xterm compatibility rule rather
  than a general one. Applying it to the others would end a sequence early on a
  BEL byte that is simply part of its payload, forwarding the fragment: the same
  bug again, and harder to notice.

## [1.28.1]

### Fixed

- **Stray characters like `35;112;43M` no longer appear in Claude's input.**
  Those were mouse-motion reports with their `ESC[<` prefix missing. ccx relays
  your keystrokes to Claude, and the terminal delivers input in whatever chunks
  it likes, so a report split across two of them was forwarded as two separate
  writes. The reader then swallowed the prefix and showed the rest as if you had
  typed it. Motion tracking produces a flood of these, which is why it kept
  happening.

  The relay now reassembles a sequence before forwarding it, holding back a chunk
  that ends part-way through one. A lone Escape keypress looks exactly like the
  start of a sequence, so anything held is released shortly after if nothing
  follows, and Escape still works.

## [1.28.0]

### Fixed

- **ccx no longer writes into Claude's interface.** While a session runs, Claude
  owns the screen, so anything ccx printed landed inside its interface. That is
  exactly what those `[ccx]` lines appearing mid-conversation were.

  The worst of them fired whenever limit-looking text rendered and the API then
  refuted it, which includes a conversation that merely TALKS about rate limits,
  so it looked like it was appearing for no reason. It was.

  While a session is up, ccx now speaks through the terminal notification and
  title, which draw nothing, and through the event log that `ccx dashboard` and
  `ccx history` read. The one thing still printed is a login problem found before
  the session starts, which is worth interrupting for. The per-session
  `session on "name"` line is gone entirely: the account is already in Claude's
  status line (`ccx statusline`) and in the terminal title.

### Changed

- **`ccx usage` is properly coloured.** Every window below 90 percent used to
  render the same grey, so a page of numbers read as one flat block and an
  account at 5 percent looked like one at 85. Usage is now on a four-band scale
  (green with room, amber getting tight, red nearly gone, bright red spent), the
  filled part of each bar carries the colour while the remainder stays dim, and
  the closing recommendation is highlighted because it is the line you act on.

## [1.27.0]

### Added

- **`ccx usage` rewritten as a full report.** Every window for every account, with
  a bar, a percentage and when it comes back, then a line naming which window is
  actually closest to stopping that account, and finally where there is most room
  right now. The old output was a cramped table with the reset times on a second
  line, which left you to work out the useful part yourself.

  It is careful about one distinction the old version got wrong: a spent MODEL
  window (Fable, say) stops that model, not the account. Those accounts are still
  offered as places to work, with the model caveat spelled out, instead of being
  written off.

### Fixed

- **Ctrl-C in the dashboard now ends it exactly the way `q` does.** The signal
  handler called `process.exit` from inside itself, which skips the caller's own
  teardown and, on Windows, races the console being torn down. It now hands the
  terminal back first, then hands control to whoever claimed it: the dashboard
  winds its loop down through its normal exit path rather than being cut off
  mid-frame, and where there is no such owner the signal is re-raised, falling
  back to the conventional 128+signal exit code if it cannot be.

## [1.26.3]

### Fixed

- **A flaky test of our own.** The check that cancelling a sign-in does not block
  measured how long the call took, and failed on 2 runs in 4: starting a process
  on Windows can take most of a second even when the call itself does not block,
  so wall clock cannot separate the two cases. It now reads the source instead,
  which is deterministic and pins the same decision. A test that flakes is worse
  than no test, because it teaches people that red means nothing.

## [1.26.2]

### Fixed

- **A sign-in that worked is no longer reported as failed.** ccx judged a sign-in
  by whether it could drive the browser, and gave up the moment it could not,
  without waiting. So finishing the sign-in by hand, which is exactly what the
  message on screen told you to do, always ended with "did not finish" and
  "was not signed in", while the account was signed in and working.

  The verdict now comes from what actually ended up stored: a new login means it
  worked, whatever the browser step or the exit code said, and no new login means
  it did not, even if the helper exited cleanly. An account that was already
  signed in and unchanged reports that, rather than failure. When the browser
  cannot be driven, ccx says so and then waits, instead of walking away from a
  sign-in that is still in progress.

## [1.26.1]

### Fixed

- **The dashboard sign-in key works in lower case.** It was capital `L` only, so
  pressing `l` did nothing at all, which is what people press and what was
  reported. Hiding the action behind shift did not make it safe, it made it
  impossible to find.

  The reason for the capital was real (`l` sits next to `j` and `k`, so a stray
  press while moving would have handed the screen to a browser), and it is now
  handled properly: either case asks `Sign in "name" again? [y/N]` first. `y` or
  Enter goes ahead, any other key cancels and leaves everything as it was.

## [1.26.0]

### Added

- **Sign an account in again from the dashboard.** Highlight it and press `L`.
  The dashboard steps out of the way, the ordinary sign-in runs on the normal
  screen (browser and all), and the dashboard comes back when it finishes. Use it
  to re-authenticate an account whose login has died, or to point a profile at a
  different account: sign out at claude.ai first, and the same duplicate refusal
  applies as `ccx login`, so two profiles still cannot end up on one account.

  It is a capital `L` on purpose. It hands the screen to a browser sign-in, so it
  should be hard to hit while moving around with `j` and `k`.

  While the sign-in runs the dashboard is not on screen, because it cannot be:
  the sign-in needs the terminal it was holding. The screen says so, and says
  that Ctrl-C gives up and returns you to your shell.

## [1.25.0]

### Fixed

- **A session no longer starts on a login that is already dead.** ccx would copy
  a stored login into a new session and launch whatever the state of it, so an
  account whose login had expired hours earlier produced a fresh session where
  the first thing on screen was Claude saying you were logged out, with nothing
  to explain it. The login is now checked first. If it only needs renewing, it is
  renewed, which is safe at exactly that moment because nothing is using the
  account yet. If it is genuinely finished, ccx says which account and gives you
  the command that fixes it, instead of letting it look like a mystery sign-out.

### Added

- **The dashboard shows every usage window, not just the worst one.** There are
  now separate columns for the 5-hour window, the weekly window, and the model
  window closest to its limit (for example `Fable 100%`), each coloured on its
  own. The single column it replaces showed only whichever number was worst, so
  an account could read `Fable 100%` with no way to see that the hour and the
  week were completely free, or read `6%` while a model window was spent.
- **A detail line for the highlighted account**, spelling out each window and
  when it comes back: `work: 5h 6% (back in 1h35m)   week 57% (back in 3d)
Fable 100% (back in 2d)`.
- Long waits now read in days rather than dozens of hours: `back in 3d`, not
  `back in 72h0m`.

## [1.24.0]

### Fixed

- **"Login expired, please run /login" in the middle of working, having done
  nothing.** This was ccx's fault, and here is the mechanism. Renewing a login
  REPLACES it: the moment a new token is issued, the old one stops working. ccx
  copies an account's login into a shared folder so it can swap accounts under a
  running session, so while you work there are two copies of one login. Opening
  the dashboard (or `ccx usage`, or proactive rotation) renews every account whose
  numbers look stale, including the one you are using, and that renewal retired
  the token the running session was holding. The evidence was three different
  logins for one account sitting in three folders at once.

  A session now says which account it is using, for as long as it runs. Anything
  that renews logins skips those accounts and reads their usage from the session's
  own copy, which is the fresher one anyway. The announcement is ignored once its
  process is gone or it stops being refreshed, so a crashed session cannot block
  renewals forever.

- **The same protection for the account your editor uses.** The editor reads an
  account's login directly, so ccx is not involved in those sessions and cannot
  see that one is running. That account is now left alone too. The one exception
  keeps its usage readable: a running Claude refreshes its own login within
  minutes of expiry, so a login that has been dead for half an hour is held by
  nothing, and renewing it is safe.

- **The next terminal no longer starts on a dead login.** A token that Claude
  refreshed mid-session used to reach the account's own folder only when the
  session ended, so for as long as you kept working, that folder held a login that
  had already been retired, and the next `claude` started on it and asked you to
  sign in. The refreshed login is now copied back as soon as it changes.

- **Quitting the dashboard no longer kills the terminal.** Exiting with the
  terminal still in raw mode was measured to kill the shell in every trial, while
  setting and restoring it was harmless in every trial. The dashboard did restore
  it, but its keypress handler runs on its own stack, so an error raised while
  handling a key ended the program without unwinding, leaving raw mode on. Errors
  from a keypress are now shown in the dashboard instead of ending it, and the
  restore is registered with the process itself, so a crash, a signal, and Ctrl-C
  all hand the terminal back.

### Added

- **Add and rename accounts from the dashboard.** `a` asks for a name and
  registers a new account; `n` renames the highlighted one. A rename moves its
  limit history and usage numbers with it (leaving those behind read as "my usage
  reset itself"), follows it with the active pointer, and renames the profile
  folder to match, unless a session is using it, it lives somewhere custom, or the
  name is taken, in which case it says why the folder stayed put.

## [1.23.0]

### Changed

- **Two profiles can no longer end up on the same login.** This was the single
  most damaging thing that could happen: signing in a second profile while the
  browser was still signed in to the first gave both profiles the same login.
  Renewing a login replaces it, so renewing either profile silently ended the
  other, and the account stayed dead until it was signed in again by hand. Two
  accounts were lost exactly that way. Four changes so it cannot recur:
  - **A sign-in is now accepted or refused in one shared place**, used by both
    `ccx add` and `ccx login`. This matters because `ccx add` is the path that
    actually creates duplicates (your browser is still signed in to the account
    you added last), and it used to run the login directly, so a check living in
    `ccx login` did not apply to it at all.
  - **A duplicate is refused, not warned about.** ccx asks who the new login
    belongs to, and if another profile already holds that account it puts the
    profile back to its previous login, or removes the refused login when there
    is no previous one to go back to. Either way the duplicate is never left
    active. From `ccx add`, the new registration is dropped too, so you end up
    exactly where you started.
  - Automatic renewal **skips** any profile that shares a login with another one.
    Only the renewal is skipped: usage still updates for that profile, and the
    reason is recorded once, when a renewal was actually due.
  - `ccx doctor` gained a `separate logins` check that spots shared logins with
    no network call, so it reports even when offline. It reads the local
    fingerprints, so it is also the check that still works when the API does not.

Nothing in the report ever contains a token: sharing is detected by comparing
hashes.

## [1.22.1]

### Fixed

- The tests that drive a real terminal now **skip loudly** where a machine will
  not allocate one, instead of failing. A skipped test says so and names the
  reason; it is not counted as covered.

## [1.22.0]

### Fixed

- **A used-up model no longer looks like being signed out.** Hitting the limit on
  one model (Fable, say) was recorded as the whole account being out, so ccx
  refused to start on any model and left the session with no login at all, which
  reads as "not logged in". Model limits are now recorded per model: other models
  keep working, the message says which model is out, and as a last resort ccx
  starts on the account you were already using rather than refusing.

## [1.21.0]

### Fixed

- **Renewing a login now takes Claude's own lock** before writing, so ccx and
  Claude cannot write the credential file at the same moment. Every credential
  change is also recorded to a log you can read with `ccx history` (no tokens,
  only what happened and when), which is what turned "I keep having to sign in
  again" from a mystery into a traceable event.

## [1.20.0]

### Fixed

- The status line only claims an account when ccx is **actually** running the
  session. Started Claude directly? It says `no ccx` instead of naming an
  account it is not managing.

## [1.19.0]

### Changed

- README rewritten to describe what ccx does now, in plain English.

## [1.18.0] and [1.17.1]

### Added

- The status line reports the room you have **left**, not the amount used, and
  mentions the reset time only when it is close enough to matter.
- `ccx statusline --wrap <command>` composes with a status line you already have,
  instead of replacing it.

## [1.17.0]

### Added

- **See which account you are on, without ccx getting in the way.** Claude owns
  the screen while it runs, so anything ccx prints is either scribbled over or
  steps on the interface. Two quiet channels instead:
  - `ccx statusline` prints one line for Claude's own status line (the account
    in use and the limit closest to stopping it). `ccx statusline --install`
    shows the settings snippet; it composes with a status line you already have.
  - A switch now asks the TERMINAL to notify you and updates the window title.
    Both are escape sequences that draw nothing, so the session is untouched,
    and terminals that do not support them simply ignore them.

### Fixed

- **A signed-out account is no longer treated as available.** A signed-out
  profile keeps a complete credential file with empty tokens, so ccx could pick
  it, fail to start, and record it as having hit its usage limit. Found by the
  first real cap test: a genuine limit correctly moved the session on, then a
  signed-out account was wrongly blamed for a limit it never hit.
- **A refused credential now clears the session instead of leaving the previous
  one in place**, which had let a session keep running as the account it was
  supposedly moving away from.

## [1.16.0]

### Added

- **The dashboard now shows the limit that will actually stop you.** An account
  can read 0% for the hour and 62% for the week and still be unusable because
  one model's weekly window is spent. The usage column now shows whichever
  window is closest to its limit (for example `Fable 100%`), coloured as it gets
  close, instead of a reassuring average.
- **`ccx doctor` reads like a report** rather than a log: plain-language names,
  a green / amber / red mark per check, and one list of the exact commands that
  would fix what it found. `--json` emits the same result for scripts.
- **Signing in records which account a profile holds**, so later checks compare
  against something known rather than what a profile claims about itself.

## [1.15.1]

### Changed

- **Moving a live session to another account is now opt-in.** It changes what
  you are working in, so it no longer happens unasked: `ccx proactive on`
  (optionally `--percent`), `ccx proactive off`, `ccx proactive` to see where it
  stands. Running `ccx auto` yourself still works while it is off.

## [1.15.0]

### Added

- **Move to a roomier account before you run out.** A running session watches its
  own usage and, when the window that will actually stop you gets close to its
  limit, hands the conversation to the account with the most room left, in
  place. `ccx auto` does the same for scripts and scheduled runs, with
  `--once`, `--json`, `--dry-run`, `--model`, `--threshold`, and stable exit
  codes (0 switched, 2 nothing to do, 3 off, 1 error).
- **`ccx doctor` now verifies who each profile is actually logged in as.** Local
  files report the account a profile _claims_; only the API can say whose login
  a stored token really is. This catches profiles holding the wrong account, or
  two profiles sharing one login, and names the exact `ccx login` fix.
- **Stale accounts renew themselves.** An account you are not using goes stale
  within hours, and a stale token cannot report usage, which used to leave
  rotation blind to exactly the accounts it should switch to. Renewal writes the
  result immediately and atomically, keeps the previous generation, and reports
  a genuinely dead login as needing sign-in rather than changing anything.

### Fixed

- **A logged-out session can no longer destroy a stored login.** When a session
  is signed out, Claude leaves a complete but EMPTY credential; ccx treated that
  as real and could save it over a good account. Credentials must now actually
  contain a login to be written anywhere.
- **Writing a login into the wrong profile is refused.** If a session is signed
  in as a different account than the profile it came from, its credential is no
  longer saved back over that profile.
- **Usage is fetched one account at a time.** Asking for several at once made
  the usage endpoint turn most of them away, and those failures used to
  overwrite good numbers with blanks; failures now keep the last known values.

## [1.14.0]

### Fixed

- **Switching accounts inside an editor terminal no longer kills the session.**
  In a VS Code / Cursor integrated terminal (itself a pseudo-terminal), ending a
  session the way an account swap does sent Windows down an asynchronous
  teardown path that raced the next session's startup and corrupted the ccx
  process a few seconds later, taking the whole session with it. ccx now ends
  the session's process directly so the teardown is ordinary and ordered.
  Measured on the failing setup: 5 crashes in 7 swap runs before, 0 in 6 after.

### Added

- **Credential safety net.** Every credential write now keeps the previous one
  alongside it, so a failed swap rolls back instead of leaving an account logged
  out, and a corrupt or empty credential can never overwrite a good login.
- **Cooperation with Claude's own credential lock** during a swap, so a swap can
  no longer collide with Claude refreshing its token in the background. It is
  deliberately best-effort with a short bounded wait: it closes the race in the
  normal case and can never block your swap.

### Changed

- **Credential files are written atomically** (write beside, then replace), so a
  crash or a killed process can never leave a half-written login on disk.
- **The terminal is claimed once per run** instead of being re-configured by
  every session, so swapping accounts no longer toggles terminal state while a
  pseudo-terminal is being torn down.

## [1.13.0]

### Added

- **Real per-account usage in the dashboard and a new `ccx usage` command.**
  See each account's 5-hour and weekly utilization, reset times, and the
  per-model weekly windows (e.g. Fable), pulled from Anthropic's own usage
  endpoint. The dashboard gains a `USAGE` column; `ccx usage` prints the full
  breakdown including which model window is the binding one. Usage is
  TTL-cached (5 min) so it is fetched at most once per account per window.

### Changed

- **Usage and cap verification now use Anthropic's dedicated usage endpoint**
  (a plain GET) instead of reading rate-limit headers off a tiny message
  request. This costs zero tokens, and it exposes the per-model weekly windows
  the header approach could not see, so a per-model cap (Fable) is verified
  against Fable's own window rather than a healthy all-models number.

### Fixed

- **Running `/login` as a different account mid-session no longer corrupts the
  original profile.** The save-back now compares the session's current identity
  against the profile it would write to and refuses when they differ, so two
  profiles can never end up sharing one login.

## [1.12.1]

### Fixed

- **A real session limit no longer terminates your session.** Claude exits
  itself when the session limit hits; the cap verification introduced in 1.11.0
  was asynchronous, so Claude's exit beat the verdict and ccx concluded "normal
  exit" and quit, killing the whole session instead of rotating. The exit path
  now waits for the in-flight verdict (and checks the final output flush, which
  ConPTY delivers after exit) before deciding: a confirmed cap at exit rotates
  to the next account and continues the conversation, exactly like a cap during
  a live session.
- **A bare 429 no longer counts as proof of a cap.** Verified live: some models
  (Fable) return 429 for every account, capped or not, with no usage headers;
  trusting that would have rotated accounts on a phantom cap. Only a response
  carrying the unified usage headers can confirm a limit; anything else falls
  back to a base-model check of the account-wide state, and an unconfirmable
  match never switches accounts.
- **Fixed a crash a few seconds after an account switch or cap rotation**
  (Windows heap corruption, `0xC0000374`, found and fixed in live end-to-end
  runs with real accounts): the per-session exit path released the terminal's
  input handle and re-killed an already-killed pseudo-terminal; the next
  session's relaunch then resumed that corrupted input handle and the whole ccx
  process died during its startup. Terminal-input release now happens once,
  after the last session ends, and a swapped-out session is never killed twice.
  Verified live: start on one account, real reply, forced switch, second
  session healthy with no crash.

## [1.12.0]

### Added

- **`ccx doctor` now verifies every integrity invariant**, so one command
  answers "is ccx healthy and leaving Claude alone?":
  - `terminal-shim`: installed in the profile your shell actually loads, and
    carries the safe fallback (uninstalling ccx can't break `claude`);
    `ccx on` upgrades an outdated block in place.
  - `shared-history`: the session root links to `~/.claude/projects` (your
    `/resume` lists and memories are one store, not forked).
  - `accounts`: REAL probed login state per account (a dead token with a
    leftover credential file is reported as needing login, not as healthy),
    with the exact `ccx login <name>` fix named.
  - `caps`: which accounts are currently marked capped, and a hard failure if
    every enabled account is (the "nothing can run" state).

## [1.11.1]

### Fixed

- **Uninstalling ccx can no longer break `claude`.** The shell shim now falls
  back to the real Claude binary when ccx is not on PATH (both PowerShell and
  bash/zsh), so removing the package without running `ccx off` first leaves
  `claude` working normally. Verified live in both shells, both branches.
- **Closed another replayed-text trap before it bit anyone:** the
  "No conversation found to continue" detector now only watches the first flush
  of output on an actual `--continue` launch, so a replayed conversation that
  merely CONTAINS that phrase can no longer interrupt a session (same failure
  class as the false-cap cascade, found by auditing for it).

## [1.11.0]

### Fixed

- **ccx sessions now share your real Claude history and memories.** ccx used to
  run sessions under its own private config root, which made `/resume` look
  empty in every repo and hid your project memories from ccx-launched sessions
  (and hid ccx sessions from plain `claude`). The session root's `projects`
  folder is now a link to `~/.claude/projects`, so both see ONE store: `/resume`
  is complete everywhere, memories are shared, and nothing forks again. Existing
  ccx-side history is merged in automatically (never overwriting anything), with
  a backup kept.
- **Cap detection is now verified against the API, ending the false-switch
  loops for good.** Rendered text (a replayed cap message during `--continue` /
  the resume picker, or even code that mentions rate limits) can no longer
  trigger a rotation: a match only triggers a minimal API check with the live
  credential, and ccx acts solely when the API confirms the account is actually
  limited. This kills the resume-picker switch loop the previous fix missed.
- **ccx sessions now run with your real settings** (hooks, permissions, status
  line): the user-level `~/.claude/settings.json` is merged into the session,
  with session-specific keys (like the model pin) winning.
- **The ccx process exits promptly when a session ends** instead of hanging on
  lingering terminal handles.

## [1.10.2]

### Fixed

- **No more false "every account is capped" cascade.** When one account really
  hit its limit, rotating to the next relaunched it with `--continue`, which
  replays the prior conversation and re-renders that cap message; the watcher
  matched the replayed text and falsely capped every account in turn (and the
  rapid churn could corrupt a login). Cap detection is now gated on user
  activity, so a cap message shown at startup or during a `--continue` replay
  (before you have typed) is treated as historical, not a fresh cap.
- **A corrupt or half-written session credential can no longer overwrite a good
  account login** (guards against a killed OAuth refresh logging an account out).
- **Quitting the dashboard with `q` exits immediately**, instead of leaving a
  dangling refresh timer that kept the process (and the terminal) hung.

## [1.10.1]

### Fixed

- **`ccx on` now sets up your editor even when `settings.json` has comments.**
  Editor settings are JSONC (comments and trailing commas are allowed), which
  plain JSON parsing rejects, so ccx used to refuse with a "could not safely
  parse" warning and silently skip the editor setup for most VS Code / Cursor
  users. It now reads and edits JSONC safely, applying minimal edits that
  preserve every comment and your formatting, backs the file up first, and still
  refuses only a genuinely malformed file.

## [1.10.0]

### Changed

- **Switching a running session is now seamless by default.** Picking an account
  (dashboard Enter, or `ccx use <name>`) swaps the credential file under the
  running session; Claude re-reads it within ~30s (its credential cache TTL) and
  the SAME session moves to the new account, no restart, nothing lost. Before,
  the switch restarted the session with `--continue`, which reloaded the TUI and
  lost live state.

### Added

- **Force-now (instant) switch** for when you want it immediately: `ccx use <name>
--now`, or press `f` on a row in the live dashboard. This keeps the old instant
  behavior (restart + `--continue`), trading the TUI reload for zero latency.

## [1.9.0]

### Added

- **Switch a running session in place.** Pick an account in the live dashboard
  (Enter) or run `ccx use <name>` while a session is running, and that session
  swaps to the chosen account and resumes the SAME conversation with `--continue`,
  no restart. Before this, picking an account only affected your next session;
  now it reaches the session you are already in. (Caps still auto-switch as
  before.) A logged-out or already-current pick is ignored.

## [1.8.4]

### Fixed

- **Dashboard: press Enter to use the account under the cursor.** The live
  dashboard now activates the highlighted account when you press Enter (or `u`),
  so you can pick any account, including the 3rd or 4th, not just cycle the top
  two with `r rotate`. The footer hint is now `enter use`; the old `p pin` label
  was misleading (it silently did the same thing). Your next `claude`, in the
  terminal and the editor, uses the account you pick.

## [1.8.3]

### Fixed

- `ccx on` now installs the transparent `claude` shim into the PowerShell
  profile your shell actually loads. It asks PowerShell for its real `$PROFILE`
  and falls back to the OneDrive-redirected Documents folder, so on the common
  Windows setup where OneDrive redirects Documents the shim no longer lands in a
  profile that never loads. Before this, `claude` kept running the real binary
  and nothing auto-switched, including inside the Cursor / VS Code terminal.

## [1.1.0]

### Added

- **Always-on daemon** (`ccx daemon`): makes rotation happen everywhere with zero
  action, including the IDE extension. It points the OS-level `CLAUDE_CONFIG_DIR`
  at a junction it controls, so every Claude client follows the active account.
- **Free limit detection** by watching `usage-cache.json` (percent used, reset
  times, rate-limited flag), the signal Claude Code already shares across
  clients. Rotates proactively at `capThresholdPercent` (default 95%) to the
  account with the most headroom.
- `ccx daemon install` / `uninstall` (junction + env var, never touches
  `~/.claude`), `status`, `start` / `stop` (background watcher), and `run`
  (foreground).

## [1.8.1]

### Fixed

- The editor uses its own pointer (`editor-active`) instead of sharing the
  daemon's `active` link, so `ccx editor off` and `ccx daemon uninstall` no
  longer disturb each other.

## [1.8.0]

### Added

- `ccx doctor` now reports editor integration status (which editors are set up).

### Verified

- Traced the Cursor / VS Code extension's own code: it reads the
  `environmentVariables` setting and injects it into the Claude process. Combined
  with the pointer resolving to the active account, the editor path is confirmed
  end to end from the extension's actual code.

## [1.7.1]

### Changed

- Messaging centered on "set up once with `ccx on`, then just use `claude`".

## [1.7.0]

### Changed

- **Nicer dashboard**: a framed layout with rules, colored status dots, and
  clearer active/selected markers. No faked data (no usage bar without real,
  fresh usage numbers).

### Added

- **Safe, all-platform editor integration**: `ccx editor on` points Cursor /
  VS Code at your active account via `CLAUDE_CONFIG_DIR`, and the pointer follows
  your account switches (including terminal caps). It never changes how the
  editor launches Claude, so there is no risk to your editor.

## [1.6.0]

### Changed

- Friendlier, clearer README that leads with the value and states plainly where
  it works (terminal everywhere; editors on macOS/Linux; Windows editor support
  in progress).

### Fixed

- The editor launcher now runs the exact command an editor hands it, on the
  chosen account (correct wrapper behavior).
- `ccx editor on` refuses safely on Windows (where the extension cannot launch
  the wrapper yet) instead of breaking Claude in the editor.

## [1.5.0]

### Added

- **Dashboard priority column** (`PRI`), completing the account fields the
  dashboard shows (account, email, plan, status, active, priority, events).
- **`ccx setup`**: a state-aware onboarding guide that prints the single clearest
  next step for where you are.
- **First-run shim tip**: after your first `ccx run`, a one-time tip points you
  to `ccx on` for transparent `claude`.

## [1.4.0]

### Added

- **Live swap events**: `ccx dashboard` shows swaps as they happen, via a shared
  event log that `ccx run` writes to, so an open dashboard reacts to a session
  running in another terminal.
- **Smart bare `ccx`**: running `ccx` with no command shows a getting-started
  guide (when no accounts exist) or a quick status glance (when they do),
  instead of raw help.

## [1.3.0]

### Added

- **Live dashboard** (`ccx dashboard`, alias `ccx watch`): an auto-refreshing
  view of every account (status, active marker, capped-until) with a selection
  cursor and keys to pin, enable/disable, and rotate without leaving the screen.
  `--once` prints a single frame for scripts.

## [1.2.0]

### Added

- **Transparent hot-swap**: run Claude Code through `ccx` and it switches to
  another account when the active one hits its model cap, continuing the same
  conversation in place.

### Security

- Account names validated and destructive operations contained to the profiles
  tree; credential/identity/token files written owner-only; Windows resolves the
  real `claude` binary; malformed config fails cleanly.

## [1.0.0]

### Added

- **Foundation** (Phase 1): isolated per-account profiles, health probing via
  `claude auth status`, the account registry, the selector policy, the launcher,
  and the `ccx` commands (`add`, `list`, `status`, `use`, `rotate`, `run`,
  `remove`), the transparent shim (`ccx on` / `off`), and `ccx doctor`.
- **Rotation brain** (Phase 2): a rate-limit ledger, cap detection, auto-rotate
  on cap for headless runs, `ccx cap` for manual caps, and a `CAPPED UNTIL`
  column in `ccx list`.
- **Real-browser auto-login** (Phase 3): `ccx login <name>` / `--all` drives your
  real Chrome over the DevTools protocol to click Authorize, plus a browser-port
  reachability check in `ccx doctor`.
- **Polish** (Phase 4): `ccx enable` / `disable` / `priority` for shaping the
  rotation order, bash/zsh shim variants alongside PowerShell, and `ccx token`
  for minting a long-lived headless token via `claude setup-token`.
- Fake `claude` test harness for zero-spend, zero-login testing; GitHub Actions
  CI on Ubuntu and Windows; 0 dependency vulnerabilities.
