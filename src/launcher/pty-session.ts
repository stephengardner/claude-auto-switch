import { execFileSync } from 'node:child_process';
import { resetChildTerminalModes } from '../ui/child-terminal-modes.js';
import type { IPty } from 'node-pty';
import { nodePty } from '../util/native-pty.js';
import { matchesCapText, resetAtIn } from './cap-detect.js';
import type { RecordedRefusal } from '../session/refused-turn.js';
import type { RefusalGate } from '../session/refusal-gate.js';
import { createRecordWatch, type ReadRefusal } from '../session/record-watch.js';
import type { LoginRefusal } from '../session/transcript.js';
import { createCheckBackoff } from '../session/check-backoff.js';
import { invokerArgs, type ClaudeInvoker } from '../invoker.js';
import { writeSecretFile } from '../util/secret-file.js';
import { normalizeExitCode } from './exit-code.js';
import { createBlockedWatch, type BlockedWatchOptions } from './blocked-watch.js';
import { createCapOutcome } from './cap-outcome.js';
import { openTerminalInput, type TerminalInput } from './terminal-input.js';
import type { SessionOutcome } from './hot-swap.js';
import { wantsExistingConversation, conversationIdIn } from './conversation.js';
import { idleForMs, readLiveStatus } from '../session/live-conversation.js';
import { ACCOUNT_ENV, withoutEnv } from './child-env.js';
import { createCarryOn, inputBoxEmpty, type CarryOn, type CarryOnTiming } from './carry-on.js';
import { createKeyboardWatch } from './keyboard-watch.js';
import { createPasteModeWatch, pasteAndSend } from './paste-mode.js';
import { createLimitMenuWatch } from './limit-menu.js';

const ESC = String.fromCharCode(27);

/** What a confirmed limit was met by, and what can be done about it under the live child. */
export interface CapContext {
  /** Whether the account may be changed under the live child. */
  relieve: boolean;
  /** A manual switch is already taking over. */
  switching: boolean;
  /**
   * A subagent met the limit and the main thread has not. Ending the child on
   * that would lose every other subagent with it, so the answer is the move in
   * place or nothing.
   */
  sidechain: boolean;
  /**
   * Whether a prompt can be typed into this Claude at all: it says what it is
   * doing, so the moment it is at its prompt can be known, and it reads a
   * marked paste as text.
   */
  canType: boolean;
  /**
   * Set when the move is for a turn refused because the login does not work,
   * not for a limit (see SignedOutVerdict): 'finished' when the token endpoint
   * refused that login, 'unknown' when nothing could be learned about it.
   */
  login?: 'finished' | 'unknown';
}

/** What a turn refused for the login ("Please run /login") comes to, once asked about. */
export type SignedOutVerdict =
  /**
   * Left as it is: the session is away on another account for one call, or
   * nothing could be learned about the login and no other account can take it
   * (`stuck`), so nothing typed into it would get further either.
   */
  | { kind: 'left'; stuck?: true }
  /**
   * The login under Claude works again, on `account`: Claude reads it at its
   * next request, and the prompt, when one is due, is typed so the turn that
   * was refused is carried on.
   */
  | { kind: 'working'; account: string; carryOn?: { prompt: string; canRelaunch: boolean } }
  /**
   * Move off the account, as a limit moves it: in place when it can be, by a
   * relaunch on another account when not. `finished`: the token endpoint
   * refused the login, which is written down already; otherwise nothing could
   * be learned, and the account is not to be held against.
   */
  | { kind: 'move'; finished: boolean };

export type CapDecision =
  /** End the child so the swap loop relaunches on the next account. */
  | { kind: 'restart' }
  /** Nothing was done; the child runs on as it was. */
  | { kind: 'left' }
  /** Moved to `account` under the live child, with a prompt to type into it if one is due. */
  | { kind: 'relieved'; account: string; carryOn?: { prompt: string; canRelaunch: boolean; keepsDraft?: true } }
  /** Not moved yet, since the child holds a lock the move waits for: asked again after `afterMs`, about the same limit. */
  | { kind: 'retry'; afterMs: number };

/** What became of a carry-on prompt handed to the live session, for the log. */
export type CarryOnEvent =
  | { kind: 'typed' }
  | { kind: 'dismissed' }
  | { kind: 'refused' }
  | { kind: 'done'; outcome: 'delivered' | 'attended' | 'left'; why: string }
  | { kind: 'relaunch'; why: string };

type Hit = { reason?: string; resetAt?: number };
/** A move waiting to be made under the live child: for a limit, or for a turn refused for the login (`login`). */
type PendingMove = Hit & { sidechain: boolean; login?: 'finished' | 'unknown'; refusedAt?: number };
/**
 * A refused turn as the checks take it: its words, and its entry in the record
 * when it came from there, which says the conversation it was read from.
 */
type Evidence = { text: string; hit: Hit; refusal?: ReadRefusal };

/**
 * Why Claude cannot be ended now without cutting something off. `silent`:
 * Claude keeps no record of what it is doing, so ccx never knows.
 */
export interface RestartBlocker {
  kind: 'silent' | 'working' | 'draft' | 'subagent' | 'headless';
  why: string;
}

export interface PtySessionOptions {
  claude: ClaudeInvoker;
  args: string[];
  /** CLAUDE_CONFIG_DIR for the session (kept constant across swaps so the resume works). */
  configDir: string;
  /** Extra env for this launch (e.g. CLAUDE_CODE_OAUTH_TOKEN for the active account). */
  env?: Record<string, string>;
  /** If set, write the session's raw output here for debugging cap detection. */
  debugLog?: string;
  /**
   * Polled periodically; return an account name when the operator has picked a
   * different account mid-session, and the child is ended so the swap loop
   * relaunches, resuming this conversation on it. Return null to keep running.
   * `restartBlocker` says what ending Claude now would cut off, or null when
   * nothing would: a turn, a subagent, a background command or monitor, or a
   * prompt somebody is writing.
   */
  switchWatch?: (restartBlocker: () => RestartBlocker | null) => string | null;
  /**
   * How long Claude must have been idle, nobody must have pressed a key, and
   * no subagent's record must have grown, before ccx ends it for anything but
   * a limit: a newer ccx taking over, or a switch it cannot make in place.
   * Injected in tests; production waits 20 s.
   */
  idleBeforeRestartMs?: number;
  /**
   * Run on every poll, before anything can short-circuit it. For work that must
   * keep happening for as long as the session is alive, whatever else is going
   * on: saying the account is still in use, and copying a refreshed login back.
   */
  onTick?: () => void;
  /**
   * Called when cap-looking text renders, with that text; resolves true ONLY if
   * the account is actually limited (verified against the API). Rendered text
   * alone is untrustworthy: resuming a conversation REPLAYS history,
   * including old cap messages, and code on screen can mention rate limits.
   * When absent, a text match is trusted as-is (legacy behavior).
   *
   * `recorded`: the refused turn itself, when the conversation's record is
   * where it was seen, which the check may take as proof when the API cannot
   * answer. Absent for words on the screen.
   */
  verifyCap?: (renderedText: string, recorded?: RecordedRefusal) => Promise<boolean>;
  /**
   * Called with what Claude said when the conversation's record says a turn
   * was refused because the login no longer works ("Please run /login"), and
   * resolves to what that comes to. A move goes through `onCapConfirmed`, as a
   * limit's does, with `login` set in its context; one that cannot be made in
   * place ends the session as `needs-login` when the login is finished, and
   * as an unproven hold when nothing could be learned, so the swap loop
   * carries the conversation on elsewhere without holding the account against
   * it. When absent, nothing happens.
   */
  verifySignedOut?: (text: string, at: number | null) => Promise<SignedOutVerdict>;
  /**
   * Do not act on usage limits during this run. Used for the deliberate "run
   * anyway" case, where the limit is already known and the operator needs the
   * session to start so they can switch models. A function is asked each time
   * a limit turns up, so a run started that way can act on limits again once
   * there is somewhere to go: a reset, or an account enabled or signed in
   * meanwhile. `true` ignores them for the whole run.
   */
  ignoreLimits?: boolean | (() => boolean);
  /**
   * The run's terminal input. Sessions borrow the operator's keyboard from this
   * owner rather than taking the terminal into raw mode themselves, so a swap
   * never toggles global terminal state mid-teardown.
   */
  input?: TerminalInput;
  /**
   * Given a CONFIRMED account limit while the child is still alive, try to move
   * the session to a healthy account IN PLACE (swap the credential under the live
   * process) instead of ending it. Returns 'relieved' when it did (the child
   * keeps running on the new account, and its next request goes there), or
   * 'restart' when no in-place move is possible and the session should end so the
   * swap loop can relaunch on the next account, resuming the conversation.
   *
   * This is what stops an account cap from clobbering a running session: real
   * Claude stays on screen after a usage limit, so the account underneath it can
   * be swapped and the very next message succeeds on the new one. When absent
   * (or when it returns 'restart'), the historical end-and-relaunch path runs.
   *
   * `relieve` says whether it may move the account in place; `switching` tells it
   * a manual switch is already taking over. It records the cap to the ledger
   * itself ONLY when there will be no `capped` outcome to do so (a completed
   * in-place relief, or a preempting switch), which it decides from what actually
   * happened; otherwise the caller confirms the cap and the swap loop records it,
   * so the ledger is written exactly once.
   *
   * A relief can come with a prompt for the session, which is typed into the
   * live child once that is safe (see carry-on).
   */
  onCapConfirmed?: (hit: Hit, context: CapContext) => CapDecision;
  /** Told what became of a prompt handed over with a relief. */
  onCarryOn?: (event: CarryOnEvent) => void;
  /**
   * The account the session is on right now. Asked when a session is ended to
   * be relaunched with its prompt, which can be minutes after the move that
   * left the prompt: a switch somebody made in between (it is not told to this
   * layer) must not be undone by relaunching on the account the move went to.
   */
  currentAccount?: () => string;
  /**
   * How long somebody writing at Claude's prompt, or answering a dialog in it,
   * holds back a move made because the login was refused, counted from their
   * last key. Injected in tests; production waits a minute.
   */
  typingHoldMs?: number;
  /** Called as Claude exits, before what is still being checked has been waited out. */
  onExited?: () => void;
  /** How long each step of typing that prompt waits. Injected in tests; production uses the defaults in carry-on. */
  carryOnTiming?: Partial<CarryOnTiming>;
  /**
   * Which refused turns are held back or passed over (see session/refusal-gate).
   * While it holds, limit text on the screen is not read either.
   */
  limitGate?: RefusalGate;
  /**
   * Thresholds for deciding the session is blocked. Injected in tests so the
   * pattern can be reached in seconds instead of minutes; production uses the
   * defaults in blocked-watch.
   */
  blockedWatch?: BlockedWatchOptions;
  /**
   * Whether a newer ccx is installed and waiting to take this session over.
   * When it is, Claude is ended once it has been idle a while (from its own
   * record, never mid-turn), and the outcome says so (`handover`).
   */
  handoverWhenIdle?: () => boolean;
  /**
   * How long a REFUTED match backs off before another probe. Injected in tests
   * so the case where a wall recurs AFTER the backoff has expired can be
   * reached in seconds; production uses 20s.
   */
  refuteBackoffMs?: number;
  /**
   * Told which conversation the child is in whenever that changes, in Claude's
   * own words (see session/live-conversation). Checked on the poll and once
   * more just before ccx ends the child: Claude deletes its record as it
   * exits, and a `/resume` made a moment before a swap must not be missed.
   */
  onConversation?: (id: string) => void;
}

/**
 * The operator's environment, less the variables that choose an account: the
 * session runs as the account ccx installed (or the token ccx passes in
 * `extra`), never as one a login variable inherited from elsewhere names.
 */
export function cleanEnv(extra: Record<string, string>, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return { ...withoutEnv(env, ACCOUNT_ENV), ...extra };
}

/**
 * Run a claude session inside a pseudo-terminal, relaying it transparently to
 * the operator's terminal (so the TUI still sees a real terminal) while watching
 * the output stream for the rate-limit signal. Resolves 'capped' (and ends the
 * child) when the cap appears, or 'ok' on a normal exit.
 */
export function runPtySession(options: PtySessionOptions): Promise<SessionOutcome> {
  return new Promise((resolve) => {
    const child: IPty = nodePty().spawn(options.claude.bin, invokerArgs(options.claude, options.args), {
      name: process.env.TERM ?? 'xterm-256color',
      cols: process.stdout.columns ?? 80,
      rows: process.stdout.rows ?? 24,
      cwd: process.cwd(),
      env: cleanEnv({ CLAUDE_CONFIG_DIR: options.configDir, ...(options.env ?? {}) }),
    });

    const startedAt = Date.now();
    // The rule about which limit answer wins lives in cap-outcome, not here.
    const cap = createCapOutcome();
    /**
     * Is the SESSION getting anywhere, asked without reference to any probe.
     * See blocked-watch: every other guard here resolves uncertainty to "do not
     * act", so something has to be able to say "still stuck" that none of them
     * can veto.
     */
    const blockedWatch = createBlockedWatch(options.blockedWatch);
    /** When the main thread's refusals may be asked about again (session/check-backoff). */
    const mainBackoff = createCheckBackoff(options.refuteBackoffMs);
    /**
     * A match that was seen but never probed, because a backoff or an in-flight
     * probe was in the way.
     *
     * Held rather than discarded. Clearing the rolling buffer at the hit stops
     * one message being read as many, but a GENUINE cap can land inside the
     * backoff right after a refuted replay, and if the child then exits this is
     * the only surviving record of it. Without this the exit-time probe reads an
     * empty buffer and the session resolves "ok" on a real limit.
     */
    let unprobed: Evidence | null = null;
    /**
     * A confirmed account limit waiting for the grace period to decide seamless
     * relief vs restart (see the deferral where this is set). Cleared by
     * attemptCapRelief, which either swaps the account under the live child or
     * falls through to the confirm-and-kill restart path.
     */
    let pendingCapRelief: PendingMove | null = null;
    /**
     * Until when a subagent's refusals are not asked about again. Kept apart
     * from the main thread's backoff: several subagents fail on one limit
     * within seconds, and the answer to the first stands for all of them, but
     * it must not make the main thread's own refusal wait.
     */
    const sidechainBackoff = createCheckBackoff(options.refuteBackoffMs);
    /**
     * The main thread was refused while a subagent's refusal was being checked,
     * and that refusal is held in `unprobed`. It is not settled by the
     * subagent's answer: if the session is moved, its main thread has stopped
     * on the old account and must be told to carry on; if it is not moved,
     * the main thread's refusal gets a check and a decision of its own.
     */
    let mainRefusedMeanwhile = false;
    /** A prompt waiting to be typed into this child, after a move in place. */
    let carryOn: CarryOn | null = null;
    /** When Claude last drew its own usage-limit menu (see CarryOnView.limitMenuOpen, limit-menu). */
    let limitMenuDrawnAt = 0;
    const limitMenu = createLimitMenuWatch(process.stdout.rows ?? 24);
    /** The account that move went to, for a caller that does not say where the session is now. */
    let carryOnAccount = '';
    /** What the person has typed into this child, from what the relay forwards. */
    const keyboard = createKeyboardWatch();
    /** Whether this child reads a marked paste as text. */
    const pasteMode = createPasteModeWatch();
    /** When a subagent's record was last seen to grow: it was running then. */
    let subagentWroteAt = 0;
    /**
     * The conversation whose subagents are being watched, and since when. A
     * record that was already there when watching began is not news, so
     * until it has been watched for a while ccx cannot say no subagent is
     * at work.
     */
    let watched: { conversation: string | null; since: number } = { conversation: null, since: 0 };
    /** When the records were last read: a subagent is known to be quiet only up to then. */
    let recordCheckedAt = 0;
    /**
     * How long an UNPROVEN limit holds a pairing out of rotation.
     *
     * Nothing was measured, so there is no window to report. Long enough to
     * move off this account and model, short enough that being wrong costs a
     * couple of minutes rather than the hours a confirmed cap buys.
     */
    const UNPROVEN_HOLD_MS = 2 * 60_000;
    /**
     * How long after a login check that acted on nothing (the session was away
     * on another account) Claude's "Please run /login" is let be. Claude says
     * it on every turn.
     */
    const LOGIN_RECHECK_MS = options.refuteBackoffMs ?? 60_000;
    /**
     * How long a confirmed cap waits before it is relieved in place.
     *
     * Set longer than the exit handler's own settle (250ms) so that when Claude
     * exits ITSELF on the limit, the exit path confirms the cap and hands it to
     * the restart rotation FIRST; only a child still alive after this grace is
     * swapped in place. The banner is already on screen and the operator has to
     * read it and type again, so this delay is invisible.
     */
    const RELIEF_GRACE_MS = 400;
    /**
     * Whether a person is in the middle of something in this Claude: text in
     * its box they have not sent, or a dialog they are answering (signing in
     * again with /login is one), with a key pressed not long ago. Moving the
     * session then would take the login from under them, and ending it would
     * lose what they wrote.
     */
    const TYPING_HOLD_MS = options.typingHoldMs ?? 60_000;
    const TYPING_LOOK_MS = 250;
    const somebodyIsTyping = (): boolean => {
      const now = Date.now();
      const lastKeyAt = keyboard.lastKeyAt();
      if (lastKeyAt === 0 || now - lastKeyAt >= TYPING_HOLD_MS) return false;
      return (
        !keyboard.endedOnEnter() ||
        (!!child.pid && readLiveStatus(options.configDir, child.pid, startedAt, now)?.status === 'waiting')
      );
    };
    /** A move is being held back for them: a Claude they then close was closed, not lost to the refusal. */
    let heldForTyping = false;
    /** Claude ended with somebody in the middle of something: closed by them, whatever its login's check comes to. */
    let closedByHand = false;
    let noConversation = false;
    /** Whether a limit turning up now is to be let be (see PtySessionOptions.ignoreLimits). */
    const limitsIgnored = (): boolean =>
      typeof options.ignoreLimits === 'function' ? options.ignoreLimits() : options.ignoreLimits === true;
    /**
     * Claude's own records: the conversation it is in, and that conversation's
     * record, read as it grows (see session/record-watch). It keeps when a
     * prompt was last typed, too.
     */
    const watch = createRecordWatch({
      configDir: options.configDir,
      startsNew: !wantsExistingConversation(options.args),
      launchedAt: startedAt,
      ...(options.limitGate ? { gate: { ...options.limitGate, promptDue: () => carryOn !== null } } : {}),
    });
    /** Whether that record can be read yet. Until it can, the screen stands in for it. */
    let recordReadable = false;
    let window = '';
    let captured = '';
    let switching: string | null = null;
    let exited = false;
    let verifying = false;
    let lastHit: (Hit & { sidechain: boolean }) | null = null;
    let pendingVerify: Promise<boolean> | null = null;
    /** What Claude showed when its login was turned away, once that was confirmed finished. */
    let signedOut: string | null = null;
    /** A login check in flight, and when another may be asked after one that acted on nothing. */
    let checkingLogin = false;
    let pendingLoginCheck: Promise<void> | null = null;
    let loginQuietUntil = 0;
    let finalized = false;
    // The "No conversation found to continue" error only matters on a resuming
    // launch, and the real one prints in the FIRST flush of output. Watching any
    // longer would let a REPLAYED conversation that merely contains that phrase
    // kill the session (the same trap as replayed cap text).
    // Shared with the retry that strips these flags, so the check that decides
    // "this was a resume" and the code that undoes a resume cannot disagree.
    const watchNoConversation = wantsExistingConversation(options.args);
    /** The conversation this launch resumes by id, the one "not found" would name. */
    const resumedId = conversationIdIn(options.args);
    let totalOutput = 0;

    /**
     * Is the child process genuinely still running?
     *
     * Asked of the OS (`kill(0)`), because node-pty's exit event is not prompt on
     * Windows: it can arrive up to a second after the process is already gone, so
     * the `exited` flag is not a reliable "is it alive right now" for a decision
     * that must not swap an account under a dead child. Falls back to the flag
     * when there is no pid to check.
     */
    const childIsAlive = (): boolean => {
      const pid = child.pid;
      if (!pid) return !exited;
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        // EPERM means it exists but is owned by someone else, which still counts.
        return (err as NodeJS.ErrnoException).code === 'EPERM';
      }
    };

    /** Ask Claude which conversation the child is in, and pass on a change. */
    const noteConversation = (): void => {
      if (!options.onConversation || !child.pid) return;
      const id = watch.noteConversation(child.pid);
      if (id) options.onConversation(id);
    };

    /** A refusal as evidence: Claude's own codes, and the wording for the checks that read it. */
    const hitOf = (refusal: ReadRefusal): Evidence => {
      const resetAt = resetAtIn(refusal.text);
      return {
        text: refusal.text,
        hit: { reason: refusal.apiError ?? refusal.error, ...(resetAt !== undefined ? { resetAt } : {}) },
        refusal,
      };
    };
    /**
     * A refusal as the check is given it: with when this Claude started and
     * was last typed at, which process it is, and the conversation it was
     * read from, however long it was held. Nothing of the screen: Claude draws
     * only the cells that changed, so what it sent cannot say whether it drew
     * a refusal.
     */
    const recordedOf = (refusal: ReadRefusal | undefined): RecordedRefusal | undefined =>
      refusal ? watch.recorded(refusal, child.pid || null) : undefined;

    /**
     * Hand on each turn the conversation's record says was refused, once. This
     * is what decides whether a session hit a wall, whatever the screen says.
     */
    const checkRecord = (): void => {
      if (cap.isSet() || switching || pendingCapRelief || noConversation) return;
      // Read in every run, limits watched or not: when a prompt was last typed
      // (the watch keeps it), whether the input box is empty and whether a
      // subagent is working decide when Claude may be ended.
      const seen = watch.poll();
      recordCheckedAt = Date.now();
      recordReadable = seen.readable;
      if (seen.subagentsWrote) subagentWroteAt = Date.now();
      const conversation = watch.conversation();
      if (conversation !== null && conversation !== watched.conversation) {
        watched = { conversation, since: Date.now() };
      }
      // Not a limit, so watched even when limits are not.
      if (seen.signedOut !== null) onSignedOut(seen.signedOut);
      if (seen.refusals.length === 0 || limitsIgnored()) return;
      for (const refusal of seen.refusals) {
        const { text, hit } = hitOf(refusal);
        onLimitEvidence(hit, text, refusal.sidechain, refusal);
      }
    };

    /**
     * A turn refused because the login no longer works, decided by one check
     * (see SignedOutVerdict): the session carries on where it is, told to by
     * the prompt, or is moved off the account as a limit moves it. One check
     * at a time, and none while a limit or a move owns the session; that the
     * main thread was refused meanwhile, the watch says (answeredAt). `last`:
     * read after the child exited, the last chance there is, so the quiet
     * period does not apply.
     */
    const onSignedOut = ({ text, at }: LoginRefusal, last = false): void => {
      if (!options.verifySignedOut || checkingLogin || signedOut !== null || switching) return;
      if (cap.isSet() || pendingCapRelief) return;
      if (!last && (exited || Date.now() < loginQuietUntil)) return;
      // The prompt typed to carry on was refused for the login too.
      if (carryOn) {
        carryOn.refused(Date.now(), watch.promptAt());
        options.onCarryOn?.({ kind: 'refused' });
      }
      checkingLogin = true;
      const refusedAt = at ?? Date.now();
      pendingLoginCheck = options
        .verifySignedOut(text, at)
        .catch((): SignedOutVerdict => ({ kind: 'left' }))
        .then((verdict) => {
          checkingLogin = false;
          // A switch, or a limit acted on meanwhile, owns the session's
          // outcome, and this check does not take it over.
          if (switching || cap.isSet() || pendingCapRelief || closedByHand) return;
          if (verdict.kind === 'left') {
            loginQuietUntil = Date.now() + LOGIN_RECHECK_MS;
            // Typed again, or handed over by a relaunch, the prompt would meet
            // the same refusal: the session waits here for its login instead.
            if (verdict.stuck && carryOn) {
              carryOn = null;
              const why = 'the login is refused here too, and no other account can take the session';
              options.onCarryOn?.({ kind: 'done', outcome: 'left', why });
            }
            return;
          }
          if (verdict.kind === 'working') {
            if (!exited && verdict.carryOn) {
              carryOnAccount = verdict.account;
              carryOn = createCarryOn({
                prompt: verdict.carryOn.prompt,
                movedAt: Date.now(),
                refusedAt,
                stalled: true,
                canRelaunch: verdict.carryOn.canRelaunch,
                keepsDraft: true,
                ...(options.carryOnTiming ? { timing: options.carryOnTiming } : {}),
              });
            }
            return;
          }
          const move: PendingMove = { reason: text, sidechain: false, login: verdict.finished ? 'finished' : 'unknown', refusedAt };
          // A child that exited meanwhile still counts: the exit waits for
          // this answer (see finalize), as it does for a limit check.
          if (exited || !options.onCapConfirmed) {
            settleUnmoved(move);
            if (!exited) setTimeout(safeKill, 150);
            return;
          }
          // After the same grace a limit gets, so a Claude that exits meanwhile
          // is relaunched rather than moved under (see attemptCapRelief).
          pendingCapRelief = move;
          setTimeout(attemptCapRelief, RELIEF_GRACE_MS);
        });
    };

    /**
     * What a move that cannot be made under the live child ends the session
     * as, for the swap loop to relaunch on another account: a confirmed limit,
     * a finished login (`needs-login`), or, when nothing could be learned
     * about the login, a hold that measured nothing and records nothing.
     */
    const settleUnmoved = (pending: PendingMove): void => {
      if (pending.login === 'finished') signedOut = pending.reason ?? '';
      else if (pending.login === 'unknown') cap.hold({ reason: pending.reason, resetAt: Date.now() + UNPROVEN_HOLD_MS });
      else cap.confirm(pending);
    };

    /** Whether a prompt can be typed into this child at all (see CapContext.canType). */
    const canType = (): boolean =>
      pasteMode.on() && !!child.pid && readLiveStatus(options.configDir, child.pid, startedAt) !== null;

    /**
     * Type the prompt a move in place left for this child, once that is safe,
     * or stop trying. The rule is carry-on's; this only looks and acts.
     */
    const stepCarryOn = (): void => {
      if (!carryOn || exited || !child.pid) return;
      // A limit, a refused login or a switch being decided owns what happens next.
      if (cap.isSet() || switching || pendingCapRelief || verifying || checkingLogin || noConversation) return;
      const now = Date.now();
      const status = readLiveStatus(options.configDir, child.pid, startedAt, now);
      const step = carryOn.step({
        now,
        status,
        lastKeyAt: keyboard.lastKeyAt(),
        endedOnEnter: keyboard.endedOnEnter(),
        promptAt: watch.promptAt(),
        answeredAt: watch.answeredAt(),
        readsPastes: pasteMode.on(),
        subagentWroteAt,
        // Drawn since Claude began waiting, a moment's slack either side: the
        // menu and the status that says it is open are written together.
        limitMenuOpen:
          status?.status === 'waiting' && limitMenuDrawnAt > 0 && limitMenuDrawnAt >= now - status.forMs - 2_000,
      });
      if (step.do === 'wait') return;
      if (step.do === 'dismiss') {
        // Esc, as a person closes it. Not through the keyboard watch: this is
        // not somebody at the keyboard.
        child.write(ESC);
        carryOn.dismissed(now);
        options.onCarryOn?.({ kind: 'dismissed' });
        return;
      }
      if (step.do === 'type') {
        child.write(pasteAndSend(carryOn.prompt));
        carryOn.typed(now);
        options.onCarryOn?.({ kind: 'typed' });
        return;
      }
      carryOn = null;
      if (step.do === 'done') {
        options.onCarryOn?.({ kind: 'done', outcome: step.outcome, why: step.why });
        return;
      }
      // Ended at its prompt or behind a dialog, never during a turn, and
      // relaunched on the account it is on now, with the prompt.
      options.onCarryOn?.({ kind: 'relaunch', why: step.why });
      switching = options.currentAccount?.() || carryOnAccount;
      setTimeout(safeKill, 80);
    };

    /**
     * Idle long enough to be a pause, not the gap between two tool calls: a
     * turn in progress is never ended for an update or a requested switch.
     */
    const RESTART_IDLE_MS = options.idleBeforeRestartMs ?? 20_000;
    /**
     * What ending Claude now would cut off, or null when nothing would. Its
     * own status covers a turn, a subagent (busy) and a background command or
     * monitor (shell), measured on 2.1.296; a subagent's record still growing
     * is checked as well, in case a status says idle with one at work. And a
     * person: a draft in the input box, however long ago it was typed, which
     * a restart throws away.
     */
    const restartBlocker = (): RestartBlocker | null => {
      if (!child.pid) return { kind: 'working', why: 'Claude has not started yet' };
      const idle = idleForMs(options.configDir, child.pid, startedAt);
      if (idle === null && readLiveStatus(options.configDir, child.pid, startedAt) === null) {
        return { kind: 'silent', why: 'Claude does not say whether it is idle' };
      }
      if (idle === null || idle < RESTART_IDLE_MS) return { kind: 'working', why: 'Claude is working' };
      // A person: anything in the box but a prompt Claude has recorded since
      // the last key. A key that sent a prompt started a turn, which the idle
      // time above already waited out, so only what is left in the box counts.
      if (
        !inputBoxEmpty({
          lastKeyAt: keyboard.lastKeyAt(),
          endedOnEnter: keyboard.endedOnEnter(),
          promptAt: watch.promptAt(),
        })
      ) {
        return { kind: 'draft', why: 'something is typed in its input box' };
      }
      // Measured up to the last read of the records, not to now: a write
      // since then has not been seen yet.
      if (subagentWroteAt > 0 && recordCheckedAt - subagentWroteAt < RESTART_IDLE_MS) {
        return { kind: 'subagent', why: 'a subagent is still working' };
      }
      if (watched.since === 0 || recordCheckedAt - watched.since < RESTART_IDLE_MS) {
        return { kind: 'subagent', why: 'its subagents have not been watched long enough to tell' };
      }
      return null;
    };
    let handover = false;
    const checkHandover = (): void => {
      if (handover || exited || cap.isSet() || switching || pendingCapRelief || !child.pid) return;
      // A session that has not yet been told to carry on is idle because it is
      // waiting for that, and the newer ccx would resume it with nothing said.
      if (carryOn) return;
      if (!options.handoverWhenIdle?.() || restartBlocker() !== null) return;
      handover = true;
      safeKill();
    };

    let weKilled = false;
    /**
     * End the child. On Windows the process tree is ended directly, never
     * through node-pty's kill(), which starts a helper that attaches to the
     * terminal to list its processes and tears the terminal down while the
     * next session's Claude starts. When Claude has already ended (ccx hears
     * of it a second or more later), that helper cannot attach, and five
     * seconds on node-pty kills Claude's old pid, whichever process Windows
     * has given it to by then. taskkill fails on an ended Claude as well, so
     * after it fails only a Claude still running is ended, by its pid. Either
     * way node-pty reports an ordinary exit.
     */
    const safeKill = (): void => {
      if (exited) return;
      // Last chance to learn the conversation: the record goes with the child.
      noteConversation();
      weKilled = true;
      if (process.platform === 'win32') {
        if (!child.pid) return;
        try {
          execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
          return;
        } catch {
          /* ended already, or taskkill could not end it */
        }
        try {
          if (childIsAlive()) process.kill(child.pid);
        } catch {
          /* ended meanwhile */
        }
        return;
      }
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    };

    /**
     * Decide a deferred cap: swap the account under the LIVE child (seamless), or
     * fall back to confirm-and-kill so the swap loop relaunches.
     *
     * Runs after RELIEF_GRACE_MS. If the child has since exited, switched, or the
     * cap was already confirmed by the exit path, there is nothing to do here and
     * the restart rotation owns it. Otherwise the child is genuinely still alive
     * (the stay-on-screen limit flavor), so onCapConfirmed swaps its account in
     * place and the next request goes to the new one, no restart.
     */
    const attemptCapRelief = (): void => {
      const pending = pendingCapRelief;
      pendingCapRelief = null;
      if (!pending || cap.isSet()) return;
      // Liveness is asked of the OS, not of the `exited` flag: node-pty's exit
      // EVENT lags the process by up to a second on Windows (measured), so the
      // flag can still read alive well after the child is gone. `kill(0)` reports
      // the truth within ~100ms. A dead child cannot be relieved in place (there
      // is nothing left to run on the new account), and a manual switch already
      // taking over owns the outcome, so neither may be relieved.
      const alive = childIsAlive();
      const relieve = !switching && alive;
      // One already held stays so once its Claude has gone: the exit, which can
      // take a second to be reported, is theirs to have made (see onExit).
      heldForTyping =
        pending.login !== undefined && !switching && (alive ? somebodyIsTyping() : heldForTyping);
      if (heldForTyping) {
        // Held as it was, like a move that waits for a lock.
        pendingCapRelief = pending;
        setTimeout(attemptCapRelief, TYPING_LOOK_MS);
        return;
      }
      // onCapConfirmed decides for itself whether to record, from what it actually
      // did (relieved, or a switch is taking over -> it records; otherwise the
      // cap.confirm below yields the `capped` outcome and the swap loop records).
      const decision: CapDecision = options.onCapConfirmed?.(pending, {
        relieve,
        switching: switching !== null,
        sidechain: pending.sidechain,
        canType: relieve && canType(),
        ...(pending.login ? { login: pending.login } : {}),
      }) ?? { kind: 'restart' };
      if (decision.kind === 'retry') {
        // Held as it was, so nothing else takes this limit up meanwhile.
        pendingCapRelief = pending;
        setTimeout(attemptCapRelief, decision.afterMs);
        return;
      }
      if (decision.kind === 'relieved') {
        // Swapped under the running child. Clear the watch so the banner still on
        // screen (and any replay) does not immediately re-trigger, and drop the
        // held match now that it has been acted on.
        window = '';
        mainBackoff.pause(Date.now());
        unprobed = null;
        blockedWatch.changed();
        carryOnAccount = decision.account;
        carryOn = decision.carryOn
          ? createCarryOn({
              prompt: decision.carryOn.prompt,
              movedAt: Date.now(),
              ...(pending.refusedAt !== undefined ? { refusedAt: pending.refusedAt } : {}),
              ...(decision.carryOn.keepsDraft ? { keepsDraft: true } : {}),
              // The main thread stopped on the limit unless only a subagent met
              // it: now, while the subagent's was checked, or at the move this
              // one follows.
              stalled: !pending.sidechain || mainRefusedMeanwhile || (carryOn?.isStalled() ?? false),
              canRelaunch: decision.carryOn.canRelaunch,
              ...(options.carryOnTiming ? { timing: options.carryOnTiming } : {}),
            })
          : null;
        // Settled by the move: it was refused on the account the session left.
        mainRefusedMeanwhile = false;
        return;
      }
      // A subagent met it and the session could not be moved in place. Nothing
      // ends on a subagent's word: the main thread meets the limit itself at its
      // next request, and that refusal takes the path below.
      if (decision.kind === 'left' || pending.sidechain) {
        sidechainBackoff.pause(Date.now());
        checkMainRefusedMeanwhile();
        return;
      }
      // Not relieved. A manual switch owns the teardown and relaunch, so leave it
      // be (the cap is already recorded). Otherwise confirm and end so the swap
      // loop relaunches on the next account.
      if (!switching) {
        settleUnmoved(pending);
        // Kill ONLY a child that is genuinely still alive. When it is already gone
        // (its exit event just lags, which is why we ask the OS and not `exited`),
        // there is nothing to end, and the lagging exit event will resolve the
        // confirmed cap. Liveness is re-checked INSIDE the timer, not reused from
        // `alive` above, because the child can exit during the 150ms wait.
        if (alive && !exited) {
          setTimeout(() => {
            if (childIsAlive() && !exited) safeKill();
          }, 150);
        }
      }
    };

    // The operator can pick a different account mid-session (dashboard Enter /
    // `ccx use`); poll for that and end the child so the swap loop relaunches
    // resume this conversation on the chosen account, in place.
    let ticks = 0;
    const switchPoll =
      options.switchWatch || options.onConversation
        ? setInterval(() => {
          // Housekeeping FIRST, and never behind the early return below. The
          // session's "I am still using this account" heartbeat used to ride
          // inside switchWatch, so the moment a cap or a pending switch short
          // circuited this poll the session went quiet and its protection could
          // lapse while it was still running.
          options.onTick?.();
          // Every third tick: the conversation changes at human speed, and a
          // swap reads it once more before ending the child anyway.
          if (ticks++ % 3 === 0) {
            noteConversation();
            checkRecord();
            checkHandover();
          }
          stepCarryOn();
          if (!options.switchWatch || cap.isSet() || switching || noConversation) return;
          const target = options.switchWatch(restartBlocker);
          if (target) {
            switching = target;
            setTimeout(safeKill, 80);
          }
        }, 400)
      : null;

    // Claimed BEFORE the child's output is subscribed to, because that
    // subscription reads it: the child can write the moment it starts, and a
    // relay that is not there yet would miss the very mode declarations it
    // exists to watch for.
    const ownsInput = options.input === undefined;
    const input = options.input ?? openTerminalInput();

    const dataSub = child.onData((data) => {
      process.stdout.write(data);
      // The child's own words are the only honest record of which mouse modes
      // it has asked the terminal for, and every byte of them passes here. The
      // input relay uses that to refuse reports this child cannot have wanted.
      input.observeChildOutput(data);
      pasteMode.observe(data);
      if (limitMenu.observe(data)) limitMenuDrawnAt = Date.now();
      if (options.debugLog) captured += data;
      // `pendingCapRelief` is part of this guard so a cap episode is handled
      // ONCE. Without it, more banner output during the relief grace could start
      // a SECOND verification; if that resolved after the swap, it would call
      // onCapConfirmed again with the account already moved to the healthy relief
      // target, record THAT account as capped, and rotate off it. A confirmed cap
      // being decided suppresses new matches until attemptCapRelief clears it,
      // the same way an already-set cap or a pending switch does.
      if (cap.isSet() || switching || pendingCapRelief) return;
      totalOutput += data.length;
      window = (window + data).slice(-4000);
      // A resume with nothing to resume: signal a fresh relaunch is needed.
      if (
        watchNoConversation &&
        totalOutput <= 6000 &&
        // `--continue` with nothing in the folder, or `--resume <id>` for a
        // conversation that was never written: a swap before the first message
        // has nothing on disk yet. Both exit at once, and treating the second
        // as an ordinary exit ended the operator's session on a swap. The
        // second is matched with the id this launch asked for, so a replayed
        // conversation that merely mentions the message cannot end it.
        (/No conversation found to continue/i.test(window) ||
          (resumedId !== null && window.includes(`No conversation found with session ID: ${resumedId}`)))
      ) {
        noConversation = true;
        setTimeout(() => safeKill(), 100);
        return;
      }
      // Cap-looking text is a TRIGGER, never a verdict. A resumed conversation and the
      // resume picker replay history (old cap messages included), and code on
      // screen can mention rate limits; acting on text alone falsely capped
      // every account in turn. Verify against the API and only act when the
      // account is confirmed limited. Refuted matches back off briefly so a
      // replay cannot spam probes.
      // The conversation's own record decides once it can be read (see
      // checkRecord): the screen only stands in for it until then.
      if (recordReadable) return;
      // Dropped, not kept for later: what is on screen while the gate holds
      // can be another account talking, and nothing on it says which.
      if (options.limitGate?.held()) {
        window = '';
        return;
      }
      const hit = matchesCapText(window);
      if (!hit) return;
      // Judged once: text left in the buffer would ask again on every chunk.
      if (limitsIgnored()) {
        window = '';
        return;
      }
      // Cleared HERE, before anything can return early. One message is one
      // episode, and leaving it in the rolling buffer means the next unrelated
      // output re-matches the same text: three checks of a single wall would
      // then look like three walls and raise a hold nobody hit.
      const snapshot = window;
      window = '';
      onLimitEvidence(hit, snapshot, false);
    });

    /**
     * What to make of a refused turn, however it was seen: in the
     * conversation's own record, or on screen while that cannot be read yet.
     *
     * `sidechain`: a subagent met it. That is the same account's limit, and it
     * starts the same check and the same move in place, so the main thread
     * and the other subagents carry on with their next request. It is never a
     * reason to end the child, which is what loses them: so it neither counts
     * toward "this session is stuck" nor is kept for the exit path, and when
     * nothing can confirm it, it is dropped.
     */
    const onLimitEvidence = (hit: Hit, snapshot: string, sidechain: boolean, refusal?: ReadRefusal): void => {
      if (sidechain) {
        if (sidechainBackoff.paused(Date.now())) return;
      } else {
        // The main thread stopped on a refusal. If a prompt was just typed
        // into it, that prompt is what was refused: Claude was still on the
        // login it had, or the account it moved to is out as well, which the
        // check below says.
        if (carryOn) {
          carryOn.refused(Date.now(), watch.promptAt());
          options.onCarryOn?.({ kind: 'refused' });
        }
        // Counted BEFORE the suppression below, and that ordering is the whole
        // point. A hit arriving inside the refute backoff, or while a probe was
        // in flight, used to return above this line and never be seen at all: the
        // one signal that says "this session is STILL stuck" was thrown away to
        // avoid re-probing. So the session could be walled off indefinitely while
        // every guard agreed there was nothing to act on. With the record read,
        // each of these is a turn the API really refused.
        if (blockedWatch.sawLimitText(Date.now()) && !switching) {
          cap.hold({
            reason: hit.reason ?? 'the same limit keeps coming back and nothing explains it',
            resetAt: Date.now() + UNPROVEN_HOLD_MS,
          });
          if (!exited) setTimeout(safeKill, 150);
          return;
        }
      }
      checkRefusal(hit, snapshot, sidechain, refusal);
    };

    /**
     * The main thread's refusal held while a subagent's was checked, now that
     * that check ended without moving the session: it gets its own check and
     * its own decision, as if it had come just now. Without this it waited
     * for Claude to exit, and the session sat on the spent account.
     */
    const checkMainRefusedMeanwhile = (): void => {
      if (!mainRefusedMeanwhile) return;
      mainRefusedMeanwhile = false;
      const held = unprobed;
      if (!held || exited || switching || cap.isSet()) return;
      checkRefusal(held.hit, held.text, false, held.refusal);
    };

    /** Ask the account about a refusal, or hold it while that cannot be done yet. */
    const checkRefusal = (hit: Hit, snapshot: string, sidechain: boolean, refusal?: ReadRefusal): void => {
      if (verifying || mainBackoff.paused(Date.now())) {
        if (!sidechain) {
          unprobed = { text: snapshot, hit, ...(refusal ? { refusal } : {}) };
          if (verifying && lastHit?.sidechain) mainRefusedMeanwhile = true;
        }
        return;
      }
      if (!sidechain) unprobed = null;
      if (!options.verifyCap) {
        if (sidechain) return;
        cap.confirm({ reason: hit.reason, resetAt: hit.resetAt });
        setTimeout(safeKill, 150);
        return;
      }
      /** Not confirmed: do not ask again for a while, about the same kind of refusal. */
      const backOff = (): void => {
        if (sidechain) sidechainBackoff.pause(Date.now());
        else mainBackoff.pause(Date.now());
      };
      verifying = true;
      lastHit = { reason: hit.reason, resetAt: hit.resetAt, sidechain };
      // Kept as a handle: if the child exits while this is in flight (claude
      // EXITS ITSELF on a session limit), the exit path awaits the verdict
      // instead of concluding "normal exit" and dropping the session.
      pendingVerify = options
        .verifyCap(snapshot, recordedOf(refusal))
        .then((confirmed) => {
          verifying = false;
          if (confirmed) {
            // ONLY on a confirmed cap. Clearing it on every probe result, as
            // this first did, hands the veto straight back to the guard this
            // watch exists to be independent of: a refuted probe backs off for
            // 20s, so any wall recurring more slowly than that gets probed,
            // refuted, and the count reset, for ever. It would have shipped
            // doing nothing at all in the case it was written for.
            if (!sidechain) blockedWatch.changed();
            // Overwrites whatever is there, and that matters when the thing
            // there is the unproven two-minute hold this watch sets. A probe
            // still in flight when the hold lands would otherwise have its
            // CONFIRMED reason and reset time thrown away, and the pairing
            // would come back into rotation minutes before the real limit
            // expires, straight into the same wall.
            if (!switching) {
              // Try to move the session to a healthy account IN PLACE rather than
              // ending it. But NOT here, inline: some limit flavors make Claude
              // exit ITSELF, and that exit races this verdict, so acting now would
              // swap the account under a child that is already gone and end the
              // session on it without ever running. Defer to a short grace: if the
              // child exits in that window this stays the restart path (the exit
              // handler confirms the cap and the loop relaunches, resuming the
              // conversation), and only a child still alive afterwards gets the
              // seamless swap. `unprobed` keeps the match recoverable so the exit
              // handler can still confirm it if the child dies first.
              if (options.onCapConfirmed && !exited) {
                pendingCapRelief = { reason: hit.reason, resetAt: hit.resetAt, sidechain };
                if (!sidechain) unprobed = { text: snapshot, hit, ...(refusal ? { refusal } : {}) };
                setTimeout(attemptCapRelief, RELIEF_GRACE_MS);
                return confirmed;
              }
              // Nothing here can move it in place, and a subagent's refusal
              // ends nothing.
              if (sidechain) {
                backOff();
                checkMainRefusedMeanwhile();
                return confirmed;
              }
              cap.confirm({ reason: hit.reason, resetAt: hit.resetAt });
              if (!exited) setTimeout(safeKill, 150);
            } else if (options.onCapConfirmed) {
              // A manual switch became active WHILE this verification was in
              // flight, so it owns the outcome (which will resolve as a plain
              // switch, recording nothing). The confirmed cap must still reach the
              // ledger, or the account re-enters rotation before its reset. Record
              // it here, the same way a switch preempting the relief grace does.
              options.onCapConfirmed({ reason: hit.reason, resetAt: hit.resetAt }, {
                relieve: false,
                switching: true,
                sidechain,
                canType: false,
              });
            }
          } else {
            backOff();
            if (sidechain) checkMainRefusedMeanwhile();
          }
          return confirmed;
        })
        .catch(() => {
          verifying = false;
          backOff();
          if (sidechain) checkMainRefusedMeanwhile();
          return false;
        });
    };

    // Borrow the keyboard from the run's owner (or the one claimed above when
    // running standalone, e.g. in tests). Attaching is what starts keystrokes
    // flowing to THIS child, and it resets anything held for the last one.
    const detachInput = input.attach((text) => {
      keyboard.saw(text, Date.now());
      child.write(text);
    });

    const onResize = (): void => {
      child.resize(process.stdout.columns ?? 80, process.stdout.rows ?? 24);
    };
    process.stdout.on('resize', onResize);

    const exitSub = child.onExit((report) => {
      // Taken here, when the child actually ended. Finalization can wait for a
      // trailing flush and an in-flight limit check, which would be counted as
      // session time it did not run for.
      const ranMs = Date.now() - startedAt;
      // Normalized here, at the only place a pty exit enters ccx: on Windows this
      // report can arrive with no code and no signal at all, and passing that
      // through told the shell "undefined", which reads as success.
      const exitCode = normalizeExitCode(report);
      exited = true;
      closedByHand = somebodyIsTyping();
      options.onExited?.();
      exitSub.dispose();
      if (switchPoll) clearInterval(switchPoll);
      // Stop routing keystrokes here, but leave OUR OWN terminal mode alone: the
      // run's owner holds it across sessions so a swap never toggles it.
      detachInput();
      if (ownsInput) input.close();
      process.stdout.off('resize', onResize);

      const finalize = (): void => {
        if (finalized) return;
        // A login check still in flight decides this exit as much as a limit
        // check does: Claude can exit, or be closed, after "Please run /login"
        // and before the answer comes back. Waited for once, and not for ever.
        const loginCheck = pendingLoginCheck;
        if (loginCheck && checkingLogin) {
          pendingLoginCheck = null;
          void new Promise<void>((settled) => {
            const giveUp = setTimeout(settled, 12_000);
            void loginCheck.finally(() => {
              clearTimeout(giveUp);
              settled();
            });
          }).then(finalize);
          return;
        }
        finalized = true;
        dataSub.dispose();
        // Nothing is killed here. The child has already exited; calling kill()
        // on a dead pseudo-terminal re-enters node-pty's async Windows teardown
        // for no benefit. Input/handle release is owned by the run (see
        // terminal-input), which is what keeps the process from hanging.
        void weKilled;
        if (options.debugLog) {
          // The debug log is a full transcript of a live session; write it
          // owner-only. CAS_DEBUG is opt-in and documented as sensitive.
          try {
            writeSecretFile(options.debugLog, captured);
          } catch {
            /* best effort */
          }
        }
        resolve(
          switching
            ? { kind: 'switch', exitCode, switchTo: switching, ranMs }
            : cap.get()
              ? {
                  kind: 'capped',
                  exitCode,
                  reason: cap.get()!.reason,
                  resetAt: cap.get()!.resetAt,
                  ranMs,
                  ...(cap.isConfirmed() ? {} : { unproven: true as const }),
                }
              : signedOut !== null
                ? { kind: 'needs-login', exitCode, reason: signedOut, ranMs, midSession: true as const }
                : noConversation
                  ? { kind: 'no-conversation', exitCode, ranMs }
                  : { kind: 'ok', exitCode, ranMs, ...(handover ? { handover: true as const } : {}) },
        );
      };

      // Claude EXITS ITSELF on a session limit, and ConPTY can flush the very
      // output containing that limit message AFTER the exit event. So: give the
      // trailing flush a moment, then settle any in-flight (or newly-triggered)
      // verification BEFORE deciding this was a normal exit. Without this, a
      // real cap raced the async verdict and the whole session ended instead of
      // rotating (the "my session completely terminated" bug).
      setTimeout(() => {
        // The CHILD's modes are put back HERE, after the trailing flush, and
        // nowhere earlier. We end sessions by killing them, which skips the
        // child's exit handler, so the mouse tracking and bracketed paste it
        // switched on stay on and every mouse movement types `;171;15M` into
        // whatever reads input next. Doing this in onExit looked right and was
        // not: the trailing flush arrives AFTER the exit event, and Claude's
        // last redraw re-enabled the very modes the reset had just turned off.
        // That is how the fix shipped and the garbage survived it.
        resetChildTerminalModes();
        // A cap was already CONFIRMED and was only waiting for the relief grace
        // when the child exited (some limit flavors make Claude exit itself). The
        // verdict is in hand, so trust it rather than re-probing: re-probing here
        // would spend a second verification and, when the API answer has moved on,
        // wrongly read the exit as clean. Record it always (relieve:false: the
        // child is gone, nothing to swap under), so the limit is on the ledger
        // even if a manual switch owns the outcome; and unless a switch does own
        // it, confirm so the swap loop relaunches on the next account, resuming.
        // Closed by the person it was being held for: an ordinary end, not one to carry on from.
        if (pendingCapRelief && (heldForTyping || (pendingCapRelief.login && closedByHand))) {
          pendingCapRelief = null;
          return finalize();
        }
        if (pendingCapRelief) {
          // The child is gone, so no relief. onCapConfirmed records only when a
          // manual switch owns the outcome (no `capped` outcome will follow);
          // otherwise the cap.confirm below produces the `capped` outcome and the
          // swap loop records it, so it must not double-write.
          options.onCapConfirmed?.(pendingCapRelief, {
            relieve: false,
            switching: switching !== null,
            sidechain: pendingCapRelief.sidechain,
            canType: false,
            ...(pendingCapRelief.login ? { login: pendingCapRelief.login } : {}),
          });
          // A session that ended is relaunched for a limit its main thread met,
          // never for one only a subagent did: it may simply have been closed.
          if (!switching && !pendingCapRelief.sidechain) settleUnmoved(pendingCapRelief);
          pendingCapRelief = null;
        }
        // A capped outcome waits for a probe that is still in flight. The
        // fallback hold schedules a kill 150ms later, so without this the exit
        // handler finalizes first and a probe resolving afterwards can never
        // replace the unproven two-minute hold with the confirmed window: the
        // outcome has already resolved. Bounded: the wait below is timeboxed at
        // 12s, and a check that takes longer is read as no limit, so the caller
        // keeps its checks shorter than that (ccx's session: 10 s, renewal included).
        if (switching || noConversation || (cap.isSet() && !verifying)) return finalize();
        const timeboxed = (p: Promise<boolean>): Promise<boolean> =>
          Promise.race([p, new Promise<boolean>((r) => setTimeout(() => r(false), 12_000))]);
        // Only while it is genuinely still running. A settled promise here is
        // a refusal that already happened, and awaiting it again would finalize
        // without ever looking at a match that arrived afterwards.
        /**
         * The last chance to catch a real limit: the match that was held
         * because something was in the way, else whatever is still in the
         * buffer. Deliberately ignores the refute backoff, since the child is
         * gone and there will be no other opportunity.
         */
        const verifyHeldThenFinalize = (): void => {
          // One last read of the record, for a refusal written just before the
          // exit; the screen only counts while the record could not be read. A
          // prompt read only now still comes after a refusal held before it.
          const final = watch.poll();
          const ignoring = limitsIgnored();
          if (final.readable && !ignoring) recordReadable = true;
          // A "Please run /login" written just before the exit is asked about
          // too; finalize waits for the answer.
          if (final.signedOut !== null) onSignedOut(final.signedOut, true);
          // The main thread's only, as above.
          const lastRefusal = ignoring
            ? undefined
            : final.refusals.filter((refusal) => !refusal.sidechain).pop();
          const recorded = lastRefusal ? hitOf(lastRefusal) : null;
          const live = recordReadable ? null : matchesCapText(window);
          const pending: Evidence | null = unprobed ?? recorded ?? (live ? { text: window, hit: live } : null);
          if (pending && options.verifyCap) {
            const asked = options.verifyCap(pending.text, recordedOf(pending.refusal));
            void timeboxed(asked.catch(() => false)).then((confirmed) => {
              if (confirmed) {
                cap.confirm({ reason: pending.hit.reason, resetAt: pending.hit.resetAt });
              }
              finalize();
            });
            return;
          }
          if (pending && !options.verifyCap) {
            cap.confirm({ reason: pending.hit.reason, resetAt: pending.hit.resetAt });
          }
          finalize();
        };

        if (pendingVerify && verifying) {
          void timeboxed(pendingVerify).then((confirmed) => {
            if (confirmed && !lastHit?.sidechain) {
              cap.confirm(lastHit ?? {});
              return finalize();
            }
            // Refuted, which settles that match and NOTHING ELSE. A genuine cap
            // can have arrived while this probe was running and been held
            // rather than probed; finalizing here threw it away and resolved a
            // real limit as a clean exit.
            verifyHeldThenFinalize();
          });
          return;
        }
        verifyHeldThenFinalize();
      }, 250);
    });
  });
}
