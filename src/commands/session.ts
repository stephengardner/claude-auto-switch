import { hasCredentialSteps, readCredentialSteps } from '../accounts/credential-storage.js';
import { thrownReason } from '../util/thrown-reason.js';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { newerToFollow } from '../update/follow.js';
import { resyncSession, returnSessionChanges } from '../session/write-back.js';
import { buildClaudeFolder, claudesLocksTaken, moveFolderLoginSteps, sessionLoginStore } from '../session/claude-folder.js';
import { configHome } from '../config/paths.js';
import { configStamp, fileStamp, loadConfig } from '../config/config.js';
import { sweepAbandonedTemps } from '../util/fs-json.js';
import { listAccounts, registryFilePath } from '../accounts/registry.js';
import { getActive, setActive } from '../state/active.js';
import {
  readSwitchRequest,
  clearSwitchRequest,
  decideSwitch,
  writeSwitchRequest,
  sweepDeadSwitchRequests,
} from '../state/switch-request.js';
import { startProactiveRotation } from '../usage/proactive.js';
import { buildProactiveDeps } from '../usage/proactive-deps.js';
import { moveEditorToActive, takeUpEditorRenewal } from '../editor/folder.js';
import { carryIntoEditor, editorFolderLogin, isEditorFolder, retryEditorCarries } from '../editor/folder-login.js';
import {
  loadLedger,
  updateLedger,
  updateLedgerAsync,
  flushPendingLedgerChanges,
  markCapped,
  cappedNames,
  modelOnlyLimit,
  activeModelCaps,
  accountCapEnd,
} from '../ledger/ledger.js';
import type { Ledger } from '../ledger/ledger.schema.js';
import { readToken } from '../daemon/token-store.js';
import { runHotSwapSession, type SessionOutcome } from '../launcher/hot-swap.js';
import { lastResortStart } from '../session/last-resort.js';
import {
  sessionDirFor,
  sweepDeadSessionDirs,
  retireLeftoverSessionDir,
} from '../session/session-dir.js';
import {
  runPtySession,
  type CapContext,
  type CapDecision,
  type CarryOnEvent,
  type RestartBlocker,
  type SignedOutVerdict,
} from '../launcher/pty-session.js';
import { runHeadlessSession } from '../launcher/headless-session.js';
import { openTerminalInput } from '../launcher/terminal-input.js';
import { CARRY_ON_TIMING } from '../launcher/carry-on.js';
import {
  notifyAccountSwitch,
  notifyTerminal,
  setTerminalOwnedElsewhere,
} from '../launcher/notify.js';
import {
  confirmSessionCap,
  refusalConfirmed,
  refusalLimitEnd,
  usageAnswer,
  type SessionCapDecision,
} from '../usage/confirm-cap.js';
import { judgeRefusal, type RecordedRefusal, type WriterLookup } from '../session/refused-turn.js';
import { resolveSessionIdentity, maskEmail } from '../session/session-identity.js';
import { createTerminalWriter } from '../ui/terminal-writer.js';
import {
  readUsageSnapshot,
  refreshUsage,
  renewIdleLogin,
  snapshotAgeMs,
  takeUpKeptRenewals,
} from '../usage/usage-store.js';
import { createHopController } from '../artifacts/hop.js';
import { openHops } from '../artifacts/hop-files.js';
import type { RefusalGate } from '../session/refusal-gate.js';
import { startUsageRefresher } from '../usage/usage-refresher.js';
import { planRotation, spentKey } from '../usage/rotation-plan.js';
import { orderComparator } from '../selector/selector.js';
import { preferredModel, roomOfFromSnapshot } from '../usage/account-room.js';
import { withModel, modelInArgs } from '../usage/model-args.js';
import {
  planConversation,
  relaunchArgs,
  freshStartArgs,
  withResumePrompt,
  forksConversation,
  startsByResuming,
  conversationIdIn,
} from '../launcher/conversation.js';
import {
  readResumePrompt,
  writeResumePrompt,
  checkResumePrompt,
  checkStartPrompt,
  resumePromptOff,
  START_PROMPT_MAX_CHARS,
  IN_PLACE_PROMPT,
  LOGIN_IN_PLACE_PROMPT,
} from '../session/resume-prompt.js';
import { DEFAULT_RESUME_PROMPT } from '../config/config.schema.js';
import { readConversation, readRunningModel, rememberReport } from '../session/claude-report.js';
import { usableCapacity } from '../usage/usable-capacity.js';
import {
  installCredentialSteps,
  isUsableCredentialSteps,
  identityKey,
  sessionIdentityEmail,
  credentialFingerprint,
  credentialFingerprintSteps,
  holdSameLoginSteps,
  hasUsableLogin,
  nudgeLoginReread,
} from '../accounts/credential-vault.js';
import { hasLogin, hasWorkingLogin, loginWasRejected } from '../accounts/account-login.js';
import { forgetKeptRenewal, keepRenewal, saveKeptRenewalSteps } from '../accounts/kept-renewal.js';
import {
  askAboutLogin,
  isOnHold,
  nothingToAsk,
  reportFinishedLogin,
  type LoginCheck,
  type LoginCheckDeps,
} from '../accounts/login-check.js';
import { renewHeldLogin } from '../accounts/held-login.js';
import { createRefusedLogins } from '../accounts/refused-logins.js';
import {
  propagateRenewal,
  renewAndCarry,
  snapshotSharing,
  writeAndCarrySteps,
  type SharingSnapshot,
} from '../accounts/shared-login.js';
import { carryTargets } from '../accounts/duplicate-guard.js';
import type { McpMode } from '../accounts/mcp-logins.js';
import { parkMcpLoginsSteps } from '../accounts/mcp-park.js';
import {
  loginNotHomeSteps,
  pullProfileIntoSessionAsync,
  recoverLoginFromLiveSession,
  savingWouldLoseSteps,
  type PullResult,
} from '../accounts/credential-sync.js';
import {
  keychainBlocking,
  keychainOnTimers,
  keychainViewOnTimers,
  watchKeychain,
  type KeychainIo,
  type KeychainWatch,
} from '../accounts/keychain-view.js';
import { call, runBlocking, runOnTimers, type Steps } from '../util/steps.js';
import { decideSaveBack, savesOnLeaving } from '../accounts/save-back.js';
import { readExpiresAtSteps } from '../usage/token-expiry.js';
import {
  freshMirrorState,
  shouldCheck,
  beginCheck,
  finishCheck,
  abandonCheck,
  type SaveOutcome,
} from '../session/mirror-state.js';
import { fetchTokenOwner } from '../accounts/identity-check.js';
import {
  takeLease,
  touchLease,
  releaseLease,
  liveLeases,
  processIsAlive,
} from '../session/lease.js';
import { claimedElsewhere, pickAndClaim, releaseClaim } from '../session/worker-claim.js';
import type { Interruption } from '../launcher/interruption.js';
import { spreadWorkers } from '../usage/spread.js';
import { HEALTHY_RUN, standingOf } from '../usage/runway.js';
import { holdBackOf } from '../dashboard/rotation-settings.js';
import { activateWithLease, finishWithLease } from '../session/handoff.js';
import { ensureLoginUsable, readinessMessage } from '../session/preflight.js';
import {
  renewalIsDue,
  refreshCredentialIfExpired,
  takeUpRenewal,
  type RefreshOutcome,
} from '../usage/oauth-refresh.js';
import { probeUsage, readOauthToken } from '../usage/limit-probe.js';
import { sha256Fingerprint } from '../util/fingerprint.js';
import { acquireLockDir, lockDirHeld, lockDirSteps, CREDENTIALS_LOCK_DIR } from '../claude/locks.js';
import { logCredentialEvent, needsLoginReason } from '../accounts/credential-log.js';
import { appendEvent, flushQueuedEvents, type EventDetail } from '../events/log.js';
import { switchDetail } from '../events/switch-events.js';
import { claudeForSession, type CliContext } from '../context.js';
import type { Account } from '../accounts/registry.schema.js';

const CREDS = '.credentials.json';
/** How long a confirmed usage limit keeps a visit to another account waiting, at most. */
const CAP_DECIDING_MS = 60_000;
/** How long a confirmed usage limit waits, at most, for the login it moves the session onto to be renewed. */
const RELIEF_RENEWAL_WAIT_MS = 5_000;
/**
 * The longest a limit check may take, the renewal it may add included. Under
 * the 12 s the pseudo-terminal session waits for a check once Claude has
 * exited, past which the limit is dropped and the session ends.
 */
const CHECK_BUDGET_MS = 10_000;
/** How soon a renewal that found its login being renewed elsewhere tries again, after a limit. */
const BUSY_RETRY_MS = 200;
/** How long a session start waits to hear whether its account's token is still accepted. */
const PREFLIGHT_PROBE_MS = 3_000;
/**
 * How often a running session looks for a renewal the editor's Claude made of
 * the login they share. The editor renews it once every few hours, so a minute
 * is soon enough for this session's next pull and the next start to take it up.
 */
const EDITOR_TAKE_UP_MS = 60_000;
/**
 * How long a move under the running Claude keeps looking for the locks its
 * Claude takes before it says the move is waiting for them, as the editor's
 * folder does (editor/folder). It goes on looking after that.
 */
const MOVE_LOCK_WAIT_MS = 10_000;
/** How soon a move a limit makes, which found the locks taken, is tried again. */
const RELIEF_RETRY_MS = 200;
/**
 * The longest a turn refused for the login waits to hear about that login,
 * leaving the rest of CHECK_BUDGET_MS to renew the login a move would go onto.
 */
const LOGIN_CHECK_MS = 7_000;
/**
 * When a login nothing could be learned about is asked about again, after the
 * session was moved off it: this long, then twice as long each time, at most
 * LOGIN_RECHECKS times.
 */
const LOGIN_RECHECK_MS = 5 * 60_000;
const LOGIN_RECHECKS = 5;
/** Claude saying the access token it was refused with had expired, in any of its wordings. */
const SAYS_EXPIRED = /\bexpired\b/i;
/** How long after Claude has gone ccx says what it still waits for. */
const SAY_WAITING_MS = 3_000;

/**
 * What a turn refused for the login came to (askAfterRefusal): the login under
 * Claude works again, carried in from the account, renewed, or accepted as it
 * was; or another login took its place while it was asked about (`replaced`);
 * or it is finished; or nothing could be learned, and why.
 */
type RefusedLoginAnswer = { state: 'carried' } | { state: 'replaced' } | LoginCheck;

/** The login an account holds was the one to keep, so a session's copy was not saved over it. */
class StoredLoginKept extends Error {}

/**
 * A move under the running Claude that was not made, because its Claude holds
 * one of the locks it takes around its login and its state, or because another
 * move of the session is under way: nothing was written, and the session is
 * still on the account it was on.
 */
class LoginBusy extends Error {
  readonly busy = true;
  constructor(readonly why: 'locks' | 'moving' = 'locks') {
    super(
      why === 'locks'
        ? 'Claude in this session is using its login (one of its locks is taken), so nothing was moved yet'
        : 'another move of this session is under way, so nothing was moved yet',
    );
  }
}

/**
 * How a session is moved: for one Artifact call (`temporary`), undone when its
 * Claude cannot be made to read the new login at once (`mustReread`), and
 * under a running Claude (`underClaude`).
 */
interface MoveHow {
  temporary?: boolean;
  mustReread?: boolean;
  underClaude?: boolean;
}

/** A move in place a limit started, where to, and whether it has finished, and why not when it was not made. */
interface ReliefMove {
  to: Account;
  anyway: string | null;
  /** Who the limit belonged to when it was met, when that was no registered account (capUnregisteredEmail). */
  unregistered: string | null;
  settled: boolean;
  failure: { error: unknown } | null;
}

/** What became of renewing an account's login so a session could be moved onto it in place. */
type MoveRenewal =
  | { ok: true }
  | { ok: false; why: 'in-use' | 'editor' | 'needs-login' | 'busy' | 'failed'; detail: string };

/**
 * What `start` comes to, or null once `ms` have passed first or when it fails.
 * Timed from before `start` runs, so the part of it that runs at once counts.
 */
function within<T>(start: () => Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    timer.unref?.();
    start().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** True when at least one account can run (hot-swap is possible). */
export function hasAnyUsableAccount(context: CliContext): boolean {
  // Deliberately the NARROW question. This decides whether to take the hot-swap
  // path at all, and that path is where a rejected login is skipped and named
  // with the command that fixes it. Asking the strict question here would send a
  // set of accounts whose logins are all finished DOWN THE OTHER PATH, which
  // probes each one slowly and never says what is actually wrong. Being signed
  // out is a reason to enter the swap loop, not to skip it.
  return listAccounts(context.ctx).some((a) => hasLogin(a.dir));
}

/**
 * The model this session is running, or null when nothing pins one.
 *
 * Read from the settings file the session dir uses, which holds the user's own
 * settings and is where /model saves, and from `--model` on the command line,
 * which wins because it is the more explicit of the two.
 */
function sessionModel(sessionDir: string, args: string[]): string | null {
  // Same parser the rewriting uses, so a spelling one accepts cannot be a
  // spelling the other misses.
  const fromArgs = modelInArgs(args);
  if (fromArgs) return fromArgs;
  const settings = readJsonSafe(path.join(sessionDir, 'settings.json'));
  const model = settings?.model;
  return typeof model === 'string' && model.length > 0 ? model : null;
}

function readJsonSafe(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Run an interactive session with transparent hot-swap. ONE session dir holds
 * the conversation (and the id to resume it by, so a swap comes back to THIS
 * conversation rather than the most recent one in the folder); each swap copies the
 * chosen account's credential file into that dir (and copies the live,
 * possibly-refreshed credential back out first, so nothing is lost). This uses
 * the logins you already have, with no tokens, on Windows and Linux.
 */
export interface HotSwapOptions {
  /**
   * Start armed (`ccx run --resume-prompt`): the session is born with the
   * prompt its swaps resume with, and a run that itself resumes a conversation
   * starts with it too, so nothing has to reach in from outside to arm it.
   */
  resumePrompt?: string;
  /**
   * Submitted once, on the first launch: a message held back from Claude
   * Desktop goes here, while `resumePrompt` stays the one later swaps resume
   * with. Any number of lines, up to START_PROMPT_MAX_CHARS. Delivered even
   * when the conversation it was meant for cannot be resumed, in the fresh
   * one started instead, because it is somebody's message and not an
   * instruction about that conversation.
   */
  startPrompt?: string;
  /** Start on this account rather than the active one (it must be usable). */
  account?: string;
  /**
   * Run as a WORKER (`ccx worker`): Claude headless, its output handed to the
   * hooks, no terminal taken, and nothing global moved: the active account,
   * the editor's link and the terminal stay as they are. Everything else is a
   * session's: its own folder, the account pick, logins kept safe, and moving
   * on to the next account when one runs out, resuming the same conversation.
   */
  worker?: WorkerHooks;
}

export interface WorkerHooks {
  /** The task, sent on the first launch only; by standard input when it is too long for a command line. */
  brief: string;
  /** Called as each launch starts, with the conversation it runs. */
  onLaunch: (conversation: string | null) => void;
  /**
   * Called whenever the worker is put on an account: before each launch, and
   * when it is moved under a running launch (a requested or early move).
   */
  onAccount: (account: string) => void;
  onStdout: (chunk: string) => void;
  onStderr: (chunk: string) => void;
  /** Ending the worker (a signal, its timeout): stops the launch running and starts no other. */
  interruption?: Interruption;
}

export async function runInteractiveHotSwap(
  context: CliContext,
  args: string[],
  options: HotSwapOptions = {},
): Promise<number> {
  // Checked before anything is set up, so a prompt that would be refused never
  // leaves a half-started session behind it.
  let startPrompt: string | null = null;
  if (options.resumePrompt !== undefined) {
    const checked = checkResumePrompt(options.resumePrompt);
    if (!checked.ok) {
      (context.err ?? ((m: string) => process.stderr.write(`${m}\n`)))(`resume prompt not armed: ${checked.reason}`);
      return 1;
    }
    startPrompt = checked.prompt;
  }
  const say = context.err ?? ((m: string) => process.stderr.write(`${m}\n`));
  const worker = options.worker ?? null;
  // Terminal notifications and titles are escape codes for a screen; a worker
  // has none, and whoever reads its error stream wants only words.
  if (worker) setTerminalOwnedElsewhere(true);
  if (options.startPrompt !== undefined) {
    const checked = checkStartPrompt(options.startPrompt);
    if (!checked.ok) {
      say(`start prompt not used: ${checked.reason}`);
      return 1;
    }
  }
  // Delivered once: on the first launch, or in the fresh conversation started
  // when that launch finds nothing to resume.
  let pendingStart: string | null = options.startPrompt ?? null;
  /**
   * The accounts as they are now. Read again whenever the registry changes,
   * at every decision that uses them (refreshAccounts, below): a session holds
   * them for hours, and one that read them only at start went on choosing an
   * account disabled after it began, and moved onto it.
   */
  let accounts = listAccounts(context.ctx);
  let accountsStamp = fileStamp(registryFilePath(context.ctx));
  /** While Claude runs, how this session reads the Keychain (accounts/keychain-view): set per launch. */
  let keychainWatch: KeychainWatch | null = null;
  /** The accounts another running session or worker is on now, or another worker has just picked. */
  const inUseElsewhere = (): Set<string> => {
    const busy = claimedElsewhere(context.ctx);
    for (const lease of liveLeases(context.ctx)) if (lease.pid !== process.pid) busy.add(lease.account);
    return busy;
  };
  /**
   * Whether an account is healthy by the pick order's own measure: worth a
   * move, its week not held back, and room for half a 5-hour window.
   */
  const healthyToStart = (name: string): boolean => {
    const rotation = context.config.rotation;
    const standing = standingOf(
      readUsageSnapshot(context.ctx).accounts[name],
      Date.now(),
      runningModel() ?? preferredModel(context),
      holdBackOf(rotation),
    );
    return standing.worthMoving && !standing.heldBack && standing.runway >= HEALTHY_RUN;
  };
  /** The folders whose logins this launch's watch has read, and a read of folders new to it under way. */
  let watchedDirs = new Set<string>();
  let arriving: Promise<void> | null = null;
  /**
   * False while an account added to the registry is left out of `accounts`
   * because its login, new to this launch's watch, is still being read off the
   * thread: until then no decision reads it, which would run `security` on the
   * thread, and a switch asked for meanwhile waits for it (switchWatch).
   */
  const refreshAccounts = (): boolean => {
    const stamp = fileStamp(registryFilePath(context.ctx));
    if (stamp === accountsStamp) return true;
    let listed: Account[];
    try {
      listed = listAccounts(context.ctx);
    } catch {
      return true; // keep the accounts it had, and try again next time
    }
    const watch = keychainWatch;
    const unread = watch ? listed.filter((a) => !watchedDirs.has(a.dir)).map((a) => a.dir) : [];
    if (watch && unread.length > 0) {
      accounts = listed.filter((a) => watchedDirs.has(a.dir));
      arriving ??= watch
        .watch(unread, { pinned: true })
        .then(() => {
          if (keychainWatch === watch) for (const dir of unread) watchedDirs.add(dir);
        })
        .finally(() => {
          arriving = null;
        });
      return false;
    }
    accounts = listed;
    // Only once read: a read that failed (the file caught mid-replace) is
    // tried again at the next decision, rather than leaving the session on
    // the list it had until the registry happens to change again.
    accountsStamp = stamp;
    return true;
  };
  // An account this run was told to start on that cannot take it now (disabled,
  // signed out, removed) is not a reason to end the run: it may have been
  // chosen minutes ago by an older session handing itself over, and refusing
  // here ended that session for good. The first pick says why and starts on
  // the account with the most room instead (nextAccount).
  let accountChoiceSettled = false;
  /** Set when a newer ccx is to take this session over once the run has ended. */
  let handoverPlan: {
    version: string;
    cli: string;
    account: string;
    claudeArgs: string[];
    startPrompt: string | null;
  } | null = null;
  const claude = claudeForSession(context, worker !== null);
  // A directory of this session's OWN, never one shared with other sessions.
  // Starting a session copies the chosen account's login into here, so while
  // this was shared the second session to start took the first one's account:
  // the first terminal carried on as somebody else, its limits were recorded
  // against the wrong account, and the save-back wrote the borrowed login into
  // the wrong profile. Swept first, because a session that is killed never gets
  // to clean up, and what it leaves behind is a credential.
  sweepDeadSessionDirs(context.ctx, { keepPid: process.pid });
  // And the temp files of writes that failed without cleaning up after
  // themselves, which ccx did until 1.51.1: hundreds of them, never used again.
  sweepAbandonedTemps(configHome(context.ctx));
  const sessionDir = sessionDirFor(process.pid, context.ctx);
  // The sweep above cannot see a directory left by a dead process that had
  // this pid, because the pid is alive again: it is this one. Taking it over as
  // found would hand this session that process's conversation and armed prompt.
  retireLeftoverSessionDir(sessionDir, context.ctx);
  // The user's own Claude but for the login, as every folder ccx runs Claude in.
  buildClaudeFolder(sessionDir, context.ctx);
  const sessionCreds = path.join(sessionDir, CREDS);
  /** Where nudgeLoginReread looks for the session's login when its file is gone. */
  const loginStore = context.loginInKeychain ? { keychainHolds: context.loginInKeychain } : {};
  // Drop any stale switch request so a fresh session starts on the active account
  // and only a NEW mid-session pick triggers an in-place swap. Both the broadcast
  // request AND this pid's own per-session request: pids are reused, and a
  // targeted request left behind by a previous session that shared this pid would
  // otherwise be read as ours and swap this brand-new session on startup. The
  // request carries no generation, so clearing it here is what bounds its age.
  clearSwitchRequest(context.ctx);
  clearSwitchRequest(context.ctx, process.pid);
  // And the requests of sessions that were killed before they could clear
  // their own, which nothing else removes.
  sweepDeadSwitchRequests(context.ctx, processIsAlive);
  // From here this session answers requests to be on another account for one
  // Artifact call (see artifacts/hop). Nothing asks unless page routing is on.
  openHops(sessionDir, process.pid);
  if (startPrompt !== null) writeResumePrompt(sessionDir, startPrompt);

  /**
   * The settings as they are on disk now, not as they were when this session
   * started: a change made in the dashboard or with `ccx config` applies from
   * this session's next decision that reads it (a move, a restart, an early-move
   * check, an update). Re-read only when the file has changed since the
   * session started, since some of those are asked every few seconds, and so
   * the settings it was started with stand until someone changes them. A
   * config that cannot be read keeps what the session had.
   */
  let settingsStamp = configStamp(context.ctx);
  const refreshSettings = (): void => {
    // The accounts too: every decision that reads the settings also reads
    // which accounts exist and which are enabled.
    refreshAccounts();
    const stamp = configStamp(context.ctx);
    if (stamp === settingsStamp) return;
    // Remembered whether or not it loads: a file that does not is read once
    // per change, not on every check (some run every second or so).
    settingsStamp = stamp;
    try {
      const fresh = loadConfig(context.ctx);
      context.config.rotation = fresh.rotation;
      context.config.resume = fresh.resume;
      context.config.update = fresh.update;
      context.config.desktop = fresh.desktop;
    } catch {
      /* keep the settings it had */
    }
  };

  /**
   * What a relaunch carries on with: the prompt this session armed, else the
   * default (config `resume`), unless that is off or this session was told to
   * resume without one (`ccx resume-prompt --clear`). Without it a restarted
   * session waits at its prompt, and an unattended one just stops.
   */
  const relaunchPrompt = (): { prompt: string; source: 'armed' | 'default' } | null => {
    refreshSettings();
    const armed = readResumePrompt(sessionDir);
    if (armed.armed) return { prompt: armed.prompt, source: 'armed' };
    if (armed.invalid) {
      logEvent(`resume prompt ignored: ${armed.invalid}`, {
        kind: 'resume-prompt',
        data: { applied: false },
      });
    }
    if (resumePromptOff(sessionDir) || !context.config.resume.auto) return null;
    const checked = checkResumePrompt(context.config.resume.prompt);
    if (!checked.ok) {
      logEvent(`default resume prompt not used: ${checked.reason}`, {
        kind: 'resume-prompt',
        data: { applied: false },
      });
      return null;
    }
    return { prompt: checked.prompt, source: 'default' };
  };
  const err = context.err ?? ((m: string) => process.stderr.write(`${m}\n`));
  const home = configHome(context.ctx);
  // Record events to the shared log so an open `ccx dashboard` shows swaps live.
  // The detail is the evidence a decision was based on, so the log can answer
  // "why did it do that" on its own.
  const logEvent = (m: string, detail: EventDetail = {}): void =>
    appendEvent(home, m, Date.now(), detail);
  const debugLog = process.env.CAS_DEBUG ? path.join(sessionDir, 'session-debug.log') : undefined;

  // Name this run's conversation before anything starts, so a swap resumes THIS
  // thread rather than whichever one in this directory was touched last. Two
  // sessions open on the same project used to be able to take each other's.
  const conversation = planConversation(args);
  args = conversation.args;
  // Not a constant: a resume that finds nothing starts a new conversation, and
  // the run has to carry the new id from then on.
  let plannedConversationId = conversation.id;
  /**
   * What Claude's own record last said the child is in. Read first: it is
   * Claude's word, rewritten on every switch, and kept here so that a status
   * line finishing late cannot write an older id over it in the shared file.
   */
  let liveConversationId: string | null = null;
  /** The conversation to resume, preferring what Claude itself reported. */
  const conversationId = (): string | null =>
    liveConversationId ?? readConversation(sessionDir) ?? plannedConversationId;
  /** A fork's own first launch, kept to copy it again if the copy was never saved. */
  const forkLaunch = forksConversation(args) && conversation.id !== null ? { args, id: conversation.id } : null;
  /**
   * The prompt that tells a session stopped on a refused turn to carry on in
   * place, when one is due, and whether a relaunch would hand it over instead
   * (a run launched with a prompt of its own keeps that one: withResumePrompt).
   * The default prompt says the session was restarted, which only a relaunch
   * does, so in place it gets the wording for that; a prompt the session armed,
   * or one the person set, is theirs and is typed as written.
   */
  const inPlaceCarryOn = (forLogin: boolean): { prompt: string; canRelaunch: boolean } | null => {
    const carryOn = relaunchPrompt();
    if (carryOn === null) return null;
    const unchangedDefault = carryOn.source === 'default' && carryOn.prompt === DEFAULT_RESUME_PROMPT;
    return {
      prompt: !unchangedDefault ? carryOn.prompt : forLogin ? LOGIN_IN_PLACE_PROMPT : IN_PLACE_PROMPT,
      canRelaunch: withResumePrompt(relaunchArgs(args, conversationId()), carryOn.prompt).applied,
    };
  };

  /**
   * True while Claude owns the screen. Anything ccx writes to stderr then lands
   * INSIDE Claude's interface, which is why those [ccx] lines appeared to insert
   * themselves into the UI at random: they were doing exactly that.
   */
  let claudeOwnsScreen = false;
  /**
   * The model rotation moved to, once the one in use ran out everywhere. Kept
   * for the rest of the run so later rotations start from the model actually in
   * use rather than the one that is already spent.
   */
  let chosenModel: string | null = null;
  /**
   * "account|model" pairs proven spent during THIS run.
   *
   * PER ACCOUNT, which is the whole point. Held as a bare list of models, one
   * account running out of Fable read as every account being out of Fable: the
   * run switched to Opus permanently and never went back, while another
   * account still had a quarter of its Fable week. It also bounds the loop,
   * since each confirmed limit removes exactly one pairing from the space.
   */
  const spentThisRun = new Set<string>();

  /**
   * Tell the operator something, by whichever channel does not wreck the screen.
   *
   * While a session runs that means the terminal's own notification and title,
   * which draw nothing, plus the event log that `ccx dashboard` and `ccx history`
   * read. Between sessions, when nothing owns the screen, plain stderr.
   */
  const notice = (message: string, detail: EventDetail = {}): void => {
    // While Claude owns the terminal this goes to the LOG and nowhere else.
    // Writing anything, even an escape sequence that renders nothing, pushes
    // bytes into a terminal that is mid-draw and corrupts what is on screen.
    // `ccx dashboard` and `ccx history` are where these are read.
    logEvent(message, detail);
    if (!claudeOwnsScreen) err(`[ccx] ${message}`);
  };

  /**
   * The one owner of what ccx writes to this terminal: closing messages are
   * held while Claude is drawing (last one wins) and said when the screen comes
   * back, the child's terminal modes are put back at the end of the run, and a
   * crash guard covers a wrapper that dies without its finally blocks.
   */
  const screen = createTerminalWriter({ line: err });

  /** Claude has the terminal from here; ccx stays off it until told otherwise. */
  const takeScreen = (owned: boolean): void => {
    claudeOwnsScreen = owned;
    setTerminalOwnedElsewhere(owned);
    // Handed back: anything held while Claude was drawing can be said now.
    if (owned) screen.childStarted();
    else screen.childEnded();
  };

  let current: Account | null = null;
  /**
   * The account name we announced as in use.
   *
   * Kept separately from `current` because that is only ever assigned inside
   * callbacks, so the compiler cannot see it change and narrows it away at the
   * end of the function.
   */
  let announced: string | null = null;

  // Which model was out, when the limit was about one model rather than the
  // whole account. Recorded with the limit so it never blocks other models.
  /** The probe's own words for the last refusal, so the log can repeat them. */
  let refusalReason: string | null = null;
  let limitedModel: string | undefined;
  /**
   * The next session start comes from a TARGETED restart switch, so it must not
   * write the global active account or move the editor pointer. Set when a
   * targeted `--now` (or a target needing a login refresh) returns to the swap
   * loop to relaunch, and consumed by the one runSession that follows. A
   * broadcast switch and an ordinary cap-rotation leave this false, so they keep
   * updating the global surfaces as before.
   */
  let nextStartTargeted = false;
  /**
   * The confirmed limit's own reset time. The PTY outcome only carries what
   * the screen text offered, which is usually nothing; the probe's answer is
   * the one worth recording, or the ledger falls back to a fixed backoff and
   * benches the account long after its window reopened.
   */
  let limitedResetAt: number | undefined;
  /**
   * Who a confirmed limit actually belongs to, when that is not the account
   * ccx believed. A session forced through /login comes back as whatever
   * account the browser picked, and from then on the limit banner on screen is
   * THAT account's. Recording the cap against the believed account would take
   * a healthy account out of rotation on somebody else's limit.
   */
  let capOwner: string | null = null;
  /**
   * Set when the session turned out to be signed in as an address nobody has
   * registered. There is no account to cap, and no account SHOULD be capped:
   * the session still rotates off it, and the log says why nothing was
   * recorded.
   */
  let capUnregisteredEmail: string | null = null;
  /**
   * When the login under the running Claude was last replaced (a move, or a
   * visit for an Artifact call), 0 before the first. A refusal Claude records
   * soon after can be the old login's (session/refused-turn).
   */
  let loginChangedAt = 0;
  /** When the login under the running Claude was last found working after a refusal, and that Claude's start. */
  let loginMendedAt = 0;
  /** Since when the move for a refused turn has found a lock taken. */
  let reliefWaitingSince: number | null = null;
  let launchedAt = 0;
  /**
   * When this Claude can be counted on to have read the login it holds: at its
   * start, or after that was replaced or mended, the wait before the carry-on prompt.
   */
  const loginReadBy = (): number => {
    const changed = Math.max(loginChangedAt, loginMendedAt);
    return changed > launchedAt ? changed + (context.carryOn?.pickupMs ?? CARRY_ON_TIMING.pickupMs) : launchedAt;
  };
  /** Where another live Claude on a refusal's conversation is looked for: this session's folder, and every account's. */
  const writers: WriterLookup = {
    sessionDir,
    configDirs: () => accounts.map((a) => a.dir),
    ctx: context.ctx,
    ...(context.isClaudeProcess ? { isClaude: context.isClaudeProcess } : {}),
  };

  /**
   * Tell the rotation how WIDE a limit was, so a spent model does not read as a
   * spent account.
   *
   * Without this the caller sees a bare "capped" and sets the account aside,
   * which empties the candidate list and skips the model switch that lives in
   * `nextAccount`, because that only runs while there are candidates left.
   */
  const withCapScope = (outcome: SessionOutcome): SessionOutcome =>
    outcome.kind === 'capped' && limitedModel ? { ...outcome, cappedModel: limitedModel } : outcome;

  /**
   * The model this session is ACTUALLY running.
   *
   * Claude reports it to the status line on every render, and that beats what
   * ccx asked for at launch: once the operator changes model with `/model`, the
   * two disagree and every check downstream is answering about the wrong model.
   * That is not theoretical. A session on Fable, believed to be on Opus, had
   * its real Fable limit dismissed as "a limit on a model you are not using",
   * over and over, and never rotated.
   */
  const runningModel = (): string | null =>
    readRunningModel(sessionDir) ?? chosenModel ?? sessionModel(sessionDir, args);

  // Ground-truth cap check: rendered text only TRIGGERS this; the API decides.
  //
  // Asked of the SESSION'S OWN login, because with one directory per session
  // that login is exactly the identity that rendered the banner on screen. The
  // profile is only the guess: after a mid-session /login the session can be a
  // different account than ccx believes, and asking the believed account about
  // the actual account's banner is how a session deadlocked for hours, probing
  // a healthy account and logging "no cap is confirmed" on every render.
  //
  // WHO the limit belongs to is resolved alongside, and the cap is recorded
  // against that account, never against the believed one on somebody else's
  // evidence.
  //
  // `recorded`: the refused turn itself, when Claude's record of the
  // conversation is where it was seen. When the usage check cannot answer
  // (its budget is shared by every session on the machine), that record is
  // the evidence the screen is not, if it proves the limit on its own.
  const askAccountAboutCap = async (renderedText: string, recorded?: RecordedRefusal): Promise<boolean> => {
    let verdict: string;
    let refusalData: EventDetail['data'];
    let decided: SessionCapDecision | null = null;
    if (context.verifyCap) {
      verdict = await context.verifyCap(renderedText);
      // The injected verifier answers yes or no and nothing else, so anything
      // held from an EARLIER verification must not survive into this one: a
      // stale model here scopes the new cap to a limit it did not come from.
      limitedModel = undefined;
      limitedResetAt = undefined;
    } else {
      const identity = resolveSessionIdentity({
        sessionDir,
        believed: current,
        accounts,
      });
      const decision = await confirmSessionCap(
        { sessionDir, believedDir: current?.dir ?? null },
        renderedText,
        // Scoped to what this session is actually running: a spent window for
        // a model it is not on is not a limit on it.
        {
          modelInUse: runningModel(),
          // Judged only once the usage check has no answer.
          ...(recorded
            ? { refusal: judgeRefusal(recorded, writers, () => loginChangedAt) }
            : {}),
          ...(context.capProbe ? { probe: context.capProbe } : {}),
        },
      );
      decided = decision;
      verdict = decision.limited ? 'limited' : 'allowed';
      limitedModel = decision.model;
      limitedResetAt = decision.resetAt;
      // Identities are logged by ACCOUNT NAME when they resolve to one, and as
      // a masked address when they do not: the event log is a rotating shared
      // file the dashboard renders, and a raw address is a stronger identifier
      // than it needs to carry.
      const identityLabel = identity.actual
        ? identity.actual.name
        : identity.email
          ? maskEmail(identity.email)
          : null;
      const running = runningModel();
      refusalData = {
        askedOf: decision.askedOf,
        ...(decision.detail ? { detail: decision.detail } : {}),
        ...(current ? { believed: current.name } : {}),
        ...(identityLabel ? { sessionIdentity: identityLabel } : {}),
        // The model as CLAIMED and as REPORTED, separately. When these two
        // disagree every downstream check is answering about the wrong model,
        // and the log has to make that visible rather than print one of them.
        ...(running ? { running } : {}),
        ...(chosenModel ? { ccxChose: chosenModel } : {}),
        seenIn: recorded ? 'record' : 'screen',
        ...(decision.byRefusal ? { confirmedBy: 'refusal' } : {}),
        ...(decision.asks !== undefined ? { asks: decision.asks } : {}),
      };

      // Recorded for the log only. Whether the session is STUCK is answered
      // upstream by blocked-watch, which counts walls at detection and cannot
      // be vetoed by any guard here; escalating from this side as well meant two
      // mechanisms for one invariant, and the harsher of the two fired on the
      // same evidence. See src/launcher/blocked-watch.ts.
      refusalReason = decision.detail ?? null;
      if (decision.limited && identity.mismatch) {
        if (identity.actual) {
          capOwner = identity.actual.name;
          logEvent(
            `this session is actually "${identity.actual.name}", not "${current?.name}"; ` +
              `the limit on screen belongs to "${identity.actual.name}" and is recorded there`,
            {
              kind: 'identity-mismatch',
              data: {
                believed: current?.name ?? null,
                actual: identity.actual.name,
                askedOf: decision.askedOf,
                ...(decision.model ? { model: decision.model } : {}),
              },
            },
          );
        } else {
          capUnregisteredEmail = identity.email ? maskEmail(identity.email) : 'an unknown login';
          logEvent(
            `this session is signed in as ${capUnregisteredEmail}, which is not a registered ` +
              'account; rotating off it without recording a cap against anyone',
            {
              kind: 'identity-mismatch',
              data: { believed: current?.name ?? null, actual: null, email: capUnregisteredEmail },
            },
          );
        }
      }
      if (decision.byRefusal) {
        const owner = capOwner ?? current?.name ?? '';
        limitedResetAt = refusalLimitEnd(decision, () => accountCapEnd(loadLedger(context.ctx), owner, Date.now()));
        notice(refusalConfirmed(decision), { kind: 'cap-verify', data: refusalData });
      }
    }
    if (verdict !== 'limited') {
      // This fires whenever limit-looking text renders and the API refutes it,
      // which includes a conversation that merely TALKS about rate limits. Far
      // too noisy for the screen; the log is where it belongs, and it carries
      // the probe's answer so the refusal can be judged later.
      // Carries the probe's OWN reason. The old wording claimed no window was
      // spent, which was frequently untrue: the common case is a window that IS
      // spent on a model ccx does not believe this session is running, and that
      // reads as "the account is fine" to anyone watching. It sent the operator,
      // and me, looking in the wrong place for an hour.
      // An unanswered check says what would settle it.
      notice(
        `${recorded ? 'Claude recorded a refused turn' : 'limit text on screen'}, but not switching` +
          (decided?.unanswered
            ? ` yet: the usage check could not answer (${usageAnswer(decided)}), ` +
              `and ${decided.refusalWhy ?? 'Claude has not recorded the turn as refused'}`
            : `: ${refusalReason ?? 'the API reported room'}`),
        { kind: 'cap-verify', ...(refusalData ? { data: refusalData } : {}) },
      );
    }
    return verdict === 'limited';
  };

  /**
   * What happened to a save-back, from the caller's point of view.
   *
   * 'settled' means there is nothing more to do for THIS credential: it was
   * written, or it was refused, and a refusal cannot change until the file does.
   * 'retry' means the attempt failed for a reason that might not repeat, so the
   * next poll should try again rather than skip it.
   *
   * Written once, as steps (util/steps): the mirror runs it on timers, while
   * Claude runs; a move and the session's end run it blocking. `lockWaitMs`:
   * how long a profile sharing the login is waited for; a move under the
   * running Claude passes 0, since it runs on the thread that relays it.
   * `mcp`: the account keeps its own MCP logins, unless the session is ending
   * and parks its own in the account.
   */
  const saveBack = (
    account: Account,
    confirmedOwner?: string | null,
    lockWaitMs?: number,
    mcp?: McpMode,
  ): SaveOutcome =>
    runBlocking(saveBackSteps(account, confirmedOwner, keychainBlocking, lockWaitMs, mcp, true));
  /**
   * A session that is ending parks its MCP sign-ins in `account`'s saved login
   * even when its Claude login is not one to save home (signed out, or not the
   * account's): they are the person's own, and a refresh of one lives only in
   * this folder. Never throws, so the session still ends.
   */
  const parkSessionMcpLogins = function* (account: Account, io: KeychainIo): Steps<void> {
    try {
      const ending = yield* readCredentialSteps(sessionCreds, io);
      if (yield* parkMcpLoginsSteps(account.dir, ending, io)) {
        logEvent(`kept this session's MCP sign-ins in "${account.name}"'s saved login`, {
          kind: 'credential-sync',
        });
      }
    } catch (error) {
      logEvent(
        `could not keep this session's MCP sign-ins in "${account.name}"'s saved login: ${thrownReason(error)}`,
        { kind: 'credential-sync' },
      );
    }
  };
  const mayGoHome = (account: Account, confirmedOwner?: string | null) =>
    decideSaveBack({
      ...(confirmedOwner !== undefined ? { confirmedOwner } : {}),
      sessionEmail: sessionIdentityEmail(sessionDir),
      ...(account.email ? { accountEmail: account.email } : {}),
      sessionIdentity: identityKey(sessionDir),
      accountIdentity: identityKey(account.dir),
      accountName: account.name,
    });
  const saveBackSteps = function* (
    account: Account,
    confirmedOwner: string | null | undefined,
    io: KeychainIo,
    lockWaitMs?: number,
    mcp: McpMode = 'keep-target',
    /** Nothing saves this copy later: written even when the account's lock stays taken, as the only one there is. */
    lastChance = false,
  ): Steps<SaveOutcome> {
    // Nothing there to copy. A later tick may find one.
    try {
      if (!(yield* hasCredentialSteps(sessionCreds, io))) return 'retry';
    } catch (error) {
      logEvent(`could not read the session login to save it back: ${thrownReason(error)}`);
      return 'retry';
    }
    // Never propagate a corrupt credential: a killed or partial OAuth refresh
    // can leave the session credential empty or malformed, and overwriting a
    // good login with that is the worst outcome (installCredential re-checks).
    if (!(yield* isUsableCredentialSteps(sessionCreds, io))) {
      // The session is signed out. Recording this is how "why was I asked to
      // sign in again?" becomes answerable later.
      logCredentialEvent(
        {
          account: account.name,
          kind: 'signed-out',
          reason: 'session-had-no-login',
          detail: 'session had no login; left the stored one alone',
        },
        context.ctx,
      );
      if (mcp === 'park') yield* parkSessionMcpLogins(account, io);
      // The session is signed out. Nothing to write, and nothing that a later
      // poll would write either, until the file changes.
      return 'settled';
    }
    // The account holds this very login: nothing to save, whoever has its lock.
    if (yield* holdSameLoginSteps(sessionDir, account.dir, io)) {
      if (mcp === 'park') yield* parkSessionMcpLogins(account, io);
      return 'settled';
    }
    // Identity guard. The session's config tracks whoever it is logged in as
    // right now, so if that is not this profile's account, writing the
    // credential back would put someone else's login into this profile. That is
    // how profiles end up scrambled or sharing one login, so it is refused.
    //
    // Checked against the address recorded when the account was registered,
    // which does not drift, rather than against the profile's own config file,
    // which can already be wrong by the time we look at it.
    // The decision itself lives in decideSaveBack, where it can be tested. It
    // was inline here, untested, and a gap in it went unnoticed for that reason.
    const decision = mayGoHome(account, confirmedOwner);
    if (!decision.save) {
      // Log ONLY, never the screen, whoever owns it. This is ccx explaining an
      // internal decision the operator cannot act on mid-session, it can fire on
      // every credential change, and it was landing in Claude's interface. If it
      // matters, `ccx doctor` reports the same mismatch properly.
      logEvent(decision.reason);
      if (mcp === 'park') yield* parkSessionMcpLogins(account, io);
      // A refusal is a settled answer about this credential: asking again can
      // only produce the same refusal, and re-asking is what froze the machine.
      return 'settled';
    }
    // Whose it is says nothing about whether it works. The account's login may
    // have been renewed or signed in again while this session was on its own
    // copy, and that copy may be the very one just refused.
    const keepStored = function* (why: string): Steps<SaveOutcome> {
      logCredentialEvent(
        {
          account: account.name,
          kind: 'refused',
          reason: 'stored-login-kept',
          detail: `${why}, so the stored one was left as it is`,
        },
        context.ctx,
      );
      if (mcp === 'park') yield* parkSessionMcpLogins(account, io);
      return 'settled';
    };
    const wouldLose = (): Steps<string | null> => savingWouldLoseSteps(account, sessionDir, context.ctx, io);
    const lost = yield* wouldLose();
    if (lost !== null) return yield* keepStored(lost);
    const waitForLock = lockWaitMs !== undefined ? { waitMs: lockWaitMs } : {};
    // The save and the carry are ONE call, so the snapshot cannot drift below
    // the write. This path matters more than the session-start one: it fires
    // every time a RUNNING Claude refreshes its own token, which is every few
    // hours, where the other only fires at launch. Carrying it across here is
    // what stops a duplicate profile rotting while its twin is in use.
    let carried: string[];
    try {
      carried = yield* writeAndCarrySteps(
        account,
        accounts,
        carryTargets(account, accounts),
        // Keeps the account's previous credential as a rollback cushion.
        function* () {
          // Asked again under the lock a renewal of the stored login is made
          // under, since one may have finished since the look above.
          const stored = yield* lockDirSteps(path.join(account.dir, CREDENTIALS_LOCK_DIR), waitForLock);
          if (!stored.held && !stored.unusable && !lastChance) throw new LoginBusy();
          try {
            const now = yield* wouldLose();
            if (now !== null) throw new StoredLoginKept(now);
            yield* installCredentialSteps(account.dir, sessionCreds, io, { mcp });
          } finally {
            stored.release();
          }
        },
        io,
        {
          // The editor's folder too, when it held the login this session's Claude just replaced.
          alsoInto: carryIntoEditor(context.ctx, account.dir),
          ...(lockWaitMs !== undefined
            ? { lock: (dir: string) => lockDirSteps(path.join(dir, CREDENTIALS_LOCK_DIR), waitForLock) }
            : {}),
        },
      );
    } catch (error) {
      if (error instanceof StoredLoginKept) return yield* keepStored(error.message);
      if (error instanceof LoginBusy) return 'busy';
      // A local write failure, not a decision. It might not repeat, and giving
      // up here would leave a refreshed token unsaved until the process exits.
      return 'retry';
    }
    announceCarried(account, carried);
    return 'settled';
  };

  /**
   * Give the profiles that shared this login the one that replaced it.
   *
   * Separate from the write so a failure to carry it across can never turn a
   * successful save into a retry: the account itself is already up to date, and
   * repeating the save would not help the siblings either.
   */
  const carryToSharedProfiles = (account: Account, sharing: SharingSnapshot): void => {
    announceCarried(
      account,
      propagateRenewal({
        renewedDir: account.dir,
        siblings: sharing.sharedWith,
        retired: sharing.fingerprint,
        renewed: credentialFingerprint(account.dir),
      }),
    );
  };

  /** Say which profiles were brought along, in the log for the right account. */
  const announceCarried = (account: Account, carried: string[]): void => {
    for (const name of carried) {
      logCredentialEvent(
        {
          account: name,
          kind: 'installed',
          reason: 'carried-shared-login',
          detail: `shares a login with "${account.name}", which was just renewed; carried across so this one keeps working`,
        },
        context.ctx,
      );
    }
  };

  /**
   * Identifies the login stored in the session folder, by its CONTENT.
   *
   * Was modification time and size, which is not identity: a replacement of the
   * same size written within the filesystem's timestamp resolution looks
   * identical, and the mirror would then skip the ownership check and treat a
   * different login as one it had already settled. A hash of the token cannot
   * collide that way, and never exposes the token itself.
   */
  const credStamp = (): string => credentialFingerprint(sessionDir) ?? '';
  /**
   * Which credential has already been dealt with, and which is being looked up.
   * The rules live in mirror-state.ts, where they are tested on their own: this
   * bookkeeping has been got wrong in both directions and each mistake was
   * expensive.
   */
  let mirror = freshMirrorState();

  /** The login in the session's folder came from the account, so it is not a change to mirror back. */
  const settleMirror = (): void => {
    const stamp = credStamp();
    mirror = finishCheck(beginCheck(mirror, stamp), stamp, 'settled');
  };

  /**
   * Copy a login Claude just refreshed back to the account's own folder.
   *
   * Needed because a refresh REPLACES the login: once Claude renews the copy in
   * the session folder, the copy still sitting in the profile is dead. Saving back
   * only when the session ends leaves that dead login in place for as long as the
   * session runs, so the next terminal starts on it and is told to sign in again.
   *
   * Runs on the ordinary poll tick, and does nothing unless the file actually
   * changed. saveBack does the checking: a signed-out or someone-else's login is
   * never written over a good one.
   */
  const mirrorSessionLoginToProfile = (account: Account): void => {
    // Cheap pre-check, on the login as this session last read it, which runs
    // no `security`; the same rule is applied again under the lock, on the
    // login as it is there.
    if (!shouldCheck(mirror, credStamp())) return;
    void runOnTimers(mirrorSteps(account)).catch(() => undefined);
  };
  const sessionLock = path.join(sessionDir, CREDENTIALS_LOCK_DIR);
  /** The mirror's work, on timers: the lock, the owner lookup and the Keychain alike never hold up the thread. */
  const mirrorSteps = function* (account: Account): Steps<void> {
    // Under the same lock that serializes credential refreshes, so this copy
    // cannot run against a refresh that is part-way through writing. Try-only:
    // a busy lock means someone else is writing, which is precisely when
    // skipping is right; the next tick picks it up, and the final save catches
    // anything left.
    const first = yield* lockDirSteps(sessionLock, { waitMs: 0 });
    if (!first.held) return;
    let nowStamp = '';
    try {
      // Read again inside the lock: the login may have changed again since the
      // check above, and the stamp has to describe what is actually copied or a
      // later change would be treated as already mirrored.
      nowStamp = (yield* credentialFingerprintSteps(sessionDir, keychainOnTimers)) ?? '';
      if (!shouldCheck(mirror, nowStamp)) return;
      // Claimed as IN FLIGHT rather than done, so the same credential is not
      // looked up twice while one answer is still coming back.
      mirror = beginCheck(mirror, nowStamp);
    } finally {
      first.release();
    }
    try {
      // Ask who this login actually belongs to before copying it anywhere. The
      // local identity file lags a mid-session /login, so it still names the OLD
      // account at this moment and would wave the new account's login straight
      // into the wrong profile. Only the API can answer without lagging.
      // Affordable because it runs on a CHANGED credential, not on every tick: a
      // refresh every few hours, or a sign-in.
      const owner = yield* call(() => fetchTokenOwner(sessionDir));
      // The answer belongs to the credential that was READ, and the login can
      // change while the API is being asked. So the lock is taken AGAIN here and
      // the check is repeated inside it: checking outside the lock leaves a
      // window between "still the same" and the copy, and a login that arrived
      // in that window would be written under someone else's confirmed identity.
      const again = yield* lockDirSteps(sessionLock, { waitMs: 0 });
      if (!again.held) {
        mirror = abandonCheck(mirror, nowStamp);
        return;
      }
      try {
        if (((yield* credentialFingerprintSteps(sessionDir, keychainOnTimers)) ?? '') !== nowStamp) {
          // Superseded. Not settled: whatever replaced it still needs a look.
          mirror = abandonCheck(mirror, nowStamp);
          return;
        }
        const saved = yield* saveBackSteps(account, owner, keychainOnTimers);
        mirror = finishCheck(mirror, nowStamp, saved);
      } finally {
        again.release();
      }
    } catch {
      // Could not reach the API, or something failed on the way, so nothing was
      // decided and the credential stays eligible for another try. A network
      // blip must not mean a refreshed token is never written back for the rest
      // of the session.
      mirror = abandonCheck(mirror, nowStamp);
    }
  };

  /**
   * Carry a renewal that happened ELSEWHERE into this running session.
   *
   * The mirror above is the other direction (this session renews, the profile
   * receives). Without this one, a renewal by any OTHER holder of the login (a
   * sibling session, a session start, the dashboard) retires the lineage this
   * session is holding, and its next refresh dies with "please run /login" in
   * the middle of working. Throttled: the common case is "same login on both
   * sides" and it needs checking, not checking every 400ms.
   */
  let lastPullCheck = 0;
  /** Whether a look for a renewal the editor made is under way, so one tick does not start another, and when the last began. */
  let lookingAtEditor = false;
  let lastEditorLook = 0;
  /** Whether a pull is under way, on timers, so one tick does not start another. */
  let pulling = false;
  /** The last pull, settled or not: the session's end waits for it before saving its login home. */
  let lastPull: Promise<unknown> = Promise.resolve();
  /** What was said of a login its own account's folder did not take, until it does. */
  let notHome = '';
  /** Whether `account`'s own folder holds what this session has of its login, read back. What it does not is kept there. */
  const isHomeSteps = function* (account: Account, io: KeychainIo): Steps<boolean> {
    const left = mayGoHome(account).save ? yield* loginNotHomeSteps(account, sessionDir, context.ctx, io) : null;
    const kept = left !== null && keepRenewal(account.dir, left.login, left.retired);
    const said =
      left && `this session's login could not be taken home to "${account.name}": its folder ` +
      (kept ? 'keeps it beside its own, to be saved from there' : 'took no file either, so it may ask for a sign-in');
    const data = { account: account.name, direction: 'home', kept };
    if (said && said !== notHome) logEvent(said, { kind: 'credential-sync', data });
    notHome = said ?? '';
    return left === null;
  };
  const saidKeptSaved = (account: Account): void =>
    logEvent("saved this session's renewed login, kept when its save failed", {
      kind: 'credential-sync',
      data: { account: account.name, direction: 'kept-renewal' },
    });
  const pullRenewedLogin = (account: Account): void => {
    const now = Date.now();
    if (now - lastPullCheck < 5_000) return;
    lastPullCheck = now;
    // A renewal of this session's login whose save failed, kept beside the
    // login it retired: saved, and Claude told to read its login again.
    void takeUpRenewal(sessionDir, { ctx: context.ctx, lockWaitMs: 0 }).then((kept) => {
      if (kept.state !== 'saved') return;
      nudgeLoginReread(sessionDir, new Date(), loginStore);
      saidKeptSaved(account);
    });
    // A renewal, this session's or another ccx's, still to be carried into the editor's folder.
    void retryEditorCarries(context.ctx);
    // The editor's folder holds its own copy of its account's login, with no
    // ccx process beside it to bring a renewal home: this session, on the same
    // account, does, and a later pull takes it up from the profile. Less often
    // than the pull, since the editor renews it once every few hours.
    if (!lookingAtEditor && now - lastEditorLook >= (context.editorTakeUpMs ?? EDITOR_TAKE_UP_MS)) {
      lastEditorLook = now;
      lookingAtEditor = true;
      void takeUpEditorRenewal(context.ctx, {
        account: account.name,
        ...(context.lookupOwner ? { lookupOwner: context.lookupOwner } : {}),
        lockWaitMs: 0,
      }).finally(() => {
        lookingAtEditor = false;
      });
    }
    if (pulling) return;
    pulling = true;
    // One kept in its account's folder is saved there first, for the pull to bring in.
    lastPull = takeUpKeptRenewals(accounts, context.ctx, { lockWaitMs: 0, only: account.name })
      .catch(() => [])
      .then(() => pullProfileIntoSessionAsync(account, sessionDir, context.ctx))
      .then((result) => {
        if (result !== 'pulled') return;
        // What was just installed came FROM the profile; settling it here
        // saves an identity lookup per pull.
        settleMirror();
        logEvent(`the "${account.name}" login was renewed elsewhere; this session picked it up`, {
          kind: 'credential-sync',
          data: { account: account.name, direction: 'pull' },
        });
      })
      .catch(() => undefined)
      .finally(() => {
        pulling = false;
      });
  };

  /**
   * Point the shared session at `account`, transactionally. The whole swap runs
   * under Claude's own credential lock so it cannot collide with a background
   * token refresh, and a failure part-way rolls the session credential back
   * instead of leaving the session on a half-applied account.
   *
   * `underClaude`, for a move while Claude runs: made only while holding both
   * locks its Claude takes, tried once and never waited for. When either is
   * taken nothing is written, the session stays where it was, and LoginBusy is
   * thrown for the caller to try again on its own timer.
   *
   * Written once, as steps: run blocking while no Claude runs (activate), and
   * on timers under a running one (moveUnderClaude), with the Keychain reached
   * through `io` either way.
   */
  const moveSteps = function* (account: Account, how: MoveHow, io: KeychainIo): Steps<void> {
    // While its Claude plainly holds a lock, nothing is announced either: each
    // look would otherwise put the session on the next account for a moment,
    // where another session deciding whether to renew that login can see it.
    if (how.underClaude && claudesLocksTaken(sessionDir)) throw new LoginBusy();
    // The ORDER of announce / copy / release is the safety property, so it lives
    // in activateWithLease where tests pin it: announce first, copy second,
    // release the old one last. Any gap between a login being in use and being
    // announced is a gap where a renewer can retire it.
    announced = yield* activateWithLease(account.name, announced, {
      takeLease: (name) => takeLease(name, sessionDir, context.ctx),
      releaseLease: (name) => releaseLease(name, context.ctx),
      // This account's own login is in now, so whatever identity drift the
      // previous one had is gone and the cap attribution starts clean. Not
      // before: when the copy fails, the session is still on the old login,
      // and a limit it met still belongs to whoever the check found.
      installed: () => {
        capOwner = null;
        capUnregisteredEmail = null;
      },
      install: function* () {
        const store = sessionLoginStore(sessionDir, io, context.loginInKeychain);
        const moved = yield* moveFolderLoginSteps(sessionDir, account.dir, context.ctx, store, {
          leaving: function* () {
            const leaving = current;
            if (!leaving || leaving.name === account.name) return;
            // A renewal kept when its save failed goes home with this account's login. Left here, the next
            // look would put it in the place of the login this move brings, and the session's end save it as
            // that account's. So its file goes last, once that account's own folder holds it.
            const kept = yield* saveKeptRenewalSteps(sessionDir, io, true);
            if (kept.state === 'saved') saidKeptSaved(leaving);
            const temporary = how.temporary === true;
            // Both read only for a visit, the one case savesOnLeaving compares them.
            const sessionAt = temporary ? yield* readExpiresAtSteps(sessionCreds, io) : 0;
            const storedAt = temporary ? yield* readExpiresAtSteps(path.join(leaving.dir, CREDS), io) : 0;
            if (kept.state !== 'later' && savesOnLeaving({ temporary }, () => sessionAt, () => storedAt)) {
              const wait = how.underClaude ? 0 : undefined;
              // Half the time a refused turn's move waits, and it saves without the account's lock: a relaunch costs more.
              const longEnough = Date.now() - (reliefWaitingSince ?? Infinity) >= (context.moveLockWaitMs ?? MOVE_LOCK_WAIT_MS) / 2;
              const saved = yield* saveBackSteps(leaving, undefined, io, wait, 'keep-target', !how.underClaude || longEnough);
              // Not left behind unsaved: the move is tried again, as for Claude's own locks.
              if (saved === 'busy') throw new LoginBusy();
            }
            // Nor when a save failed, home or here, where the next login would not be taken either. A relaunch does
            // not wait: what its account's folder keeps is saved from there.
            const home = yield* isHomeSteps(leaving, io);
            if (how.underClaude && (!home || kept.state === 'later')) throw new LoginBusy();
            forgetKeptRenewal(sessionDir);
          },
          // What we just put there is by definition already in the profile, so it
          // is not a change to mirror back.
          installed: function* () {
            const stamp = (yield* credentialFingerprintSteps(sessionDir, io)) ?? '';
            mirror = finishCheck(beginCheck(mirror, stamp), stamp, 'settled');
          },
          ...(how.mustReread ? { mustReread: true } : {}),
          ...(how.underClaude ? { onlyUnderClaudesLocks: true } : {}),
        });
        if (!moved) throw new LoginBusy();
      },
    });
    current = account;
    loginChangedAt = Date.now();
    // Every account a worker works on goes in its report, including one it
    // was moved to under a running launch, where no new launch says so. Not
    // one it only visits for an Artifact call: no work is done there.
    if (!how.temporary) worker?.onAccount(account.name);
  };

  /**
   * The move under the running Claude that is under way, settled once it has
   * finished or failed. While it is, no other move starts (LoginBusy), nothing
   * decides on the session's account (accountBeingDecided, limitGate), and the
   * launch does not end (runChild): what the session is on changes only as it
   * finishes, and a move that fails leaves it on its account, announced as before.
   */
  let moving: Promise<void> | null = null;
  const moveUnderWay = (): boolean => moving !== null;

  /** A move with no Claude running in this session: blocking, since nothing is relayed. */
  const activate = (account: Account, how: MoveHow = {}): void => {
    if (moving) throw new LoginBusy('moving');
    runBlocking(moveSteps(account, how, keychainBlocking));
  };

  /**
   * A move under the running Claude, made on timers: its Keychain work holds
   * up neither the thread that relays Claude's terminal nor the keys typed
   * into it. It has finished when the promise returned settles, which the
   * caller acts on: rejected with LoginBusy when nothing was written, and with
   * what failed once it has been rolled back. While another is under way it
   * throws LoginBusy at once. With no Claude running, made blocking.
   */
  const moveUnderClaude = (account: Account, how: Omit<MoveHow, 'underClaude'> = {}): Promise<void> | undefined => {
    if (moving) throw new LoginBusy('moving');
    if (!keychainWatch) {
      activate(account, { ...how, underClaude: true });
      return undefined;
    }
    const made = runOnTimers(moveSteps(account, { ...how, underClaude: true }, keychainViewOnTimers));
    const settled: Promise<void> = made.then(
      () => {
        if (moving === settled) moving = null;
      },
      () => {
        if (moving === settled) moving = null;
      },
    );
    moving = settled;
    return made;
  };
  /** A move under way, or a limit being acted on: the session's account is being decided, so nothing else moves it. */
  const accountBeingDecided = (): boolean => moveUnderWay() || limitBeingDecided();

  /**
   * The account whose long-lived token (`ccx token`) this Claude was started
   * with, if any. It signs in with that whatever login is in the session's
   * folder, so an in-place move changes nothing for it.
   */
  let tokenAccount: string | null = null;
  /**
   * Usage limit checks in flight, and when the last confirmed one came back
   * (null once acted on). A visit waits for both: acting on a limit moves the
   * session, and must not find it away.
   */
  let capChecks = 0;
  let capConfirmedAt: number | null = null;
  /**
   * The account a confirmed limit was met on, kept until the limit has been
   * acted on: a move made meanwhile changes `current`, and the limit must not
   * then be put down to the account the session was moved to.
   */
  let limitMetOn: string | null = null;
  /**
   * Whether a usage limit is being checked, or has been confirmed and not yet
   * acted on. Bounded, so a confirmed limit nothing acts on cannot hold every
   * other move back for the rest of the run. Nothing else moves the session
   * meanwhile: acting on the limit moves it, and must not find it moved.
   */
  const limitBeingDecided = (): boolean =>
    capChecks > 0 || (capConfirmedAt !== null && Date.now() - capConfirmedAt < CAP_DECIDING_MS);

  /**
   * A renewal this session makes while Claude runs: a move, a visit for an
   * Artifact call, the usage refresher. It only tries the login's lock and
   * never waits for it, because the wait is synchronous and Claude's output and
   * keys are relayed on this same thread; a login something else is renewing
   * comes back `busy`, and is tried again later. One at a time per login (see
   * oauth-refresh).
   */
  const renewLogin = (dir: string) => refreshCredentialIfExpired(dir, { ctx: context.ctx, lockWaitMs: 0 });

  /**
   * Renew `account`'s login so this session can be moved onto it in place, by
   * the rule for renewing a login no session here is on (renewIdleLogin):
   * never one another session may be using, nor one that shares its token
   * with the profile the editor is on, because renewing replaces it and
   * whatever is using it is signed out.
   */
  const renewBeforeMove = async (account: Account): Promise<MoveRenewal> => {
    const { refusal, renewal, lease } = await renewIdleLogin(account, accounts, context.ctx, {
      renew: renewLogin,
      ...(context.lookupOwner ? { lookupOwner: context.lookupOwner } : {}),
    });
    if (refusal !== null) return { ok: false, why: lease ? 'in-use' : 'editor', detail: refusal };
    if (renewal.status === 'refreshed' || renewal.status === 'not-needed') return { ok: true };
    return {
      ok: false,
      why: renewal.status === 'needs-login' ? 'needs-login' : renewal.status === 'busy' ? 'busy' : 'failed',
      detail: renewal.detail ?? 'no answer',
    };
  };

  /**
   * A renewal of the login in `dirs`, tried again while something else is
   * renewing that login right now, until `deadline`: a second session that met
   * the same limit, or Claude itself, is often renewing it, and is done within
   * a second. Meanwhile only the locks are looked at, every BUSY_RETRY_MS, and
   * the whole renewal is tried again once they are let go: the whole one reads
   * every profile's login, through a `security` process on macOS, on the
   * thread that relays the terminal.
   */
  const whileBusy = async <T>(
    dirs: string[],
    deadline: number,
    attempt: () => Promise<T>,
    busy: (result: T) => boolean,
  ): Promise<T> => {
    const locks = dirs.map((dir) => path.join(dir, CREDENTIALS_LOCK_DIR));
    for (;;) {
      const result = await attempt();
      if (!busy(result)) return result;
      do {
        if (Date.now() + BUSY_RETRY_MS >= deadline) return result;
        await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
      } while (locks.some((lock) => lockDirHeld(lock)));
    }
  };
  /** `renewBeforeMove`, tried again while something else is renewing that login (see whileBusy). */
  const renewWhileBusy = (account: Account, deadline: number): Promise<MoveRenewal> =>
    whileBusy(
      [account.dir],
      deadline,
      () =>
        renewBeforeMove(account).catch(
          (error: unknown): MoveRenewal => ({ ok: false, why: 'failed', detail: thrownReason(error) }),
        ),
      (result) => !result.ok && result.why === 'busy',
    );

  /** Why a renewal for a move did not happen, as the end of a sentence. */
  const renewalWithheld = (account: Account, result: Exclude<MoveRenewal, { ok: true }>): string =>
    result.why === 'in-use'
      ? 'another session is using it, so ccx does not renew it from here'
      : result.why === 'editor'
        ? 'it shares its login with the profile your editor is on, so ccx does not renew it from here'
        : result.why === 'needs-login'
          ? `it needs signing in again (ccx login ${account.name})`
          : result.why === 'busy'
            ? 'something else is renewing it right now'
            : `it could not be renewed just now (${result.detail})`;

  /**
   * Whether the login under a running Claude can be replaced with `target`'s:
   * 'ready' as it is, 'renew' once its login, due for renewal, has been
   * renewed, or the reason only a relaunch can put the session there. The one
   * rule for every move in place: the one a limit makes and the one somebody
   * asks for (`ccx use`, `/ccx`, an early move).
   *
   * A replaced login is only used by a Claude that reads the one in its
   * folder, and one started with a long-lived token (`launchedWithToken`)
   * reads the token instead. The target has to have a login to put there: a
   * long-lived token alone reaches Claude only through a new launch's
   * environment, and installing nothing empties the folder under the running
   * Claude.
   */
  const inPlaceReadiness = (target: Account, launchedWithToken: boolean): 'ready' | 'renew' | { restart: string } => {
    if (launchedWithToken) {
      return { restart: 'this session was started with a long-lived token, which Claude uses instead of the login in its folder' };
    }
    if (!hasUsableLogin(target.dir)) {
      return { restart: `"${target.name}" has only a long-lived token, which reaches Claude only when it starts` };
    }
    return renewalIsDue(target.dir) ? 'renew' : 'ready';
  };

  /**
   * A login being renewed so that a requested switch can go under the running
   * Claude: whose, for which request, how it came out once it has, and when,
   * and whether a look has acted on that yet.
   */
  let switchRenewal: {
    account: string;
    requestAt: number;
    result: MoveRenewal | null;
    endedAt: number;
    actedOn: boolean;
  } | null = null;
  /**
   * How long a renewal that did not happen is left before the same request
   * tries it again: a session using the login can end, an outage can pass.
   * One that found something else renewing the login right now is tried again
   * sooner, since that is over in seconds. Never before a look has acted on
   * the result, so the reason is said, however short the wait.
   */
  const moveRenewalRetryMs = (): number => context.moveRenewalRetryMs ?? 20_000;
  const switchRenewalDue = (renewing: NonNullable<typeof switchRenewal>, now: number): boolean =>
    renewing.actedOn &&
    renewing.result !== null &&
    !renewing.result.ok &&
    now - renewing.endedAt >= (renewing.result.why === 'busy' ? 2_000 : moveRenewalRetryMs());
  const startSwitchRenewal = (target: Account, requestAt: number, again: boolean): void => {
    const renewing = { account: target.name, requestAt, result: null as MoveRenewal | null, endedAt: 0, actedOn: false };
    switchRenewal = renewing;
    if (!again) {
      notice(`renewing the "${target.name}" login first, to move this session onto it in place`, {
        kind: 'renewal',
        data: { account: target.name, for: 'switch' },
      });
    }
    const settle = (result: MoveRenewal): void => {
      renewing.result = result;
      renewing.endedAt = Date.now();
    };
    void renewBeforeMove(target).then(settle, (error: unknown) =>
      settle({ ok: false, why: 'failed', detail: thrownReason(error) }),
    );
  };

  /**
   * This session on another account for one Artifact call, and back (see
   * artifacts/hop). Made with `activate`, so every rule of an in-place move
   * holds: the login it leaves is saved home first, the account it visits is
   * announced before its login is copied in, and nothing is copied any other
   * way. It does not touch the active account, the editor's link or what new
   * sessions start on, and it never ends Claude.
   */
  const hop = createHopController<Account>({
    dir: sessionDir,
    current: () => current,
    account: (name) => {
      refreshAccounts();
      return accounts.find((a) => a.name === name) ?? null;
    },
    // A login that only exists as a long-lived token cannot be put in the
    // session's folder, so it does not count here.
    readiness: (account) =>
      !hasUsableLogin(account.dir) ? 'no-login' : renewalIsDue(account.dir) ? 'renewal-due' : 'ready',
    renew: async (account) => {
      const result = await renewBeforeMove(account);
      if (result.ok) return { ok: true };
      return {
        ok: false,
        reason:
          result.why === 'in-use' || result.why === 'editor'
            ? `the "${account.name}" login is due for renewal, and something else is using it, so the call was ` +
              'not sent. Try again in a minute'
            : result.why === 'needs-login'
              ? `"${account.name}" needs signing in again, so the call was not sent. Ask the person to run: ccx login ${account.name}`
              : `the "${account.name}" login could not be renewed just now (${result.detail}), so the call was not sent. Try again in a minute`,
      };
    },
    // Only a move away has a call counting on Claude reading the new login at
    // once. Going back is better done unconfirmed than not done.
    activate: (account, trip) => moveUnderClaude(account, { temporary: true, mustReread: trip === 'away' }),
    // A call that counts on the login already here: Claude reads it again
    // before the call, in case it was still on the one before it.
    pin: () => {
      if (!nudgeLoginReread(sessionDir, new Date(), loginStore)) {
        throw new Error('the time of its login file could not be changed');
      }
    },
    standing: (to) => {
      if (tokenAccount !== null && to.name !== tokenAccount) {
        return {
          refuse:
            `this session signs in with the long-lived token of "${tokenAccount}" (ccx token), which cannot be ` +
            `changed under a running Claude, so it cannot send a call as "${to.name}" and nothing was sent`,
        };
      }
      // Signed in as somebody else from inside (/login): ccx cannot vouch for
      // the login in this folder, and a move away would be the end of it.
      if (resolveSessionIdentity({ sessionDir, believed: current, accounts }).mismatch) {
        return {
          refuse:
            `this session was signed in as a different account from inside (/login) than "${current?.name ?? ''}", ` +
            'the one ccx started it on, so ccx cannot vouch for which account a call goes out as, and nothing was sent',
        };
      }
      return accountBeingDecided() ? 'busy' : 'free';
    },
    log: (message, data) =>
      logEvent(message, { kind: 'artifact-hop', data }),
    ...(context.artifactHop ?? {}),
  });
  /** The account this session is on for its own work: the one it comes back to, while it is away. */
  const ownAccount = (): Account | null => hop.away()?.from ?? current;
  /**
   * No limit is read while a call holds the session, so nothing moves it
   * under the call. Refused turns while the session is away were refused by
   * the account it is visiting, and those recorded during a visit are passed
   * over afterwards: nothing about them is this session's own account running
   * out, so they cap nothing and move nothing. One recorded while a call held
   * the session on its own account is read once the hold is over. Nor while
   * a move is under way: the login in the folder is changing.
   */
  const limitGate: RefusalGate = {
    held: () => hop.holding() || moveUnderWay(),
    ignores: (refusal) => hop.duringHop(refusal.at),
    loginWait: (at) => {
      const passed = hop.duringHop(at) || at < launchedAt;
      const left = passed ? null : at < loginReadBy() ? Math.max(0, loginReadBy() - Date.now()) : 0;
      if (left === 0) return 0;
      const what =
        left === null
          ? 'before this Claude held the one it has now, so nothing is done about it'
          : `just after ccx replaced or renewed it: looked at again in ${Math.ceil(left / 1000)} s, unless a prompt is taken or another conversation opened first`;
      const data = { account: current?.name, outcome: passed ? 'passed-over' : 'waits' };
      logEvent(`a turn was refused for its login ${what}`, { kind: 'signed-out-check', data });
      return left;
    },
    // Not one from before the login was replaced or mended, which a visit to another account does too.
    answered: (at) => {
      if (at <= Math.max(loginChangedAt, loginMendedAt, launchedAt)) return;
      refusedLogins.answered();
      saidStayingOn = null;
    },
    unanswered: () => {
      if (!saidUnanswered) logEvent("prompts are taken, but no answer can be seen in Claude's record of them", { kind: 'record-unread' });
      saidUnanswered = true;
    },
  };
  /** Ask Anthropic about the login in `dir` (accounts/login-check), the way every check here does. */
  const askLogin = (dir: string, deps: LoginCheckDeps = {}): Promise<LoginCheck> =>
    askAboutLogin(dir, { ctx: context.ctx, ...(context.loginProbe ? { probe: context.loginProbe } : {}), ...deps });

  /**
   * Renewals a refused turn started, each until it has finished. One may still
   * be waiting on the token endpoint when the session has moved on, or ended,
   * and what it brings back is then the only copy of that login that works:
   * ccx does not end before it is saved.
   */
  const renewalsUnderWay = new Set<Promise<unknown>>();
  /** Those among them that write into this session's folder, which nothing else writes into meanwhile. */
  const renewalsHere = new Set<Promise<unknown>>();
  const underWay = <T>(work: Promise<T>, ...sets: Array<Set<Promise<unknown>>>): Promise<T> => {
    for (const set of [renewalsUnderWay, ...sets]) {
      set.add(work);
      const done = (): void => void set.delete(work);
      work.then(done, done);
    }
    return work;
  };
  const allFinished = async (set: Set<Promise<unknown>>): Promise<void> => {
    if (set.size > 0) sayIfStillWaiting();
    while (set.size > 0) await Promise.allSettled([...set]);
  };
  /** Claude has gone: said once, a moment later, if ccx is then still there for a login's sake. */
  let waitingLine: NodeJS.Timeout | null = null;
  const sayIfStillWaiting = (): void => {
    waitingLine ??= setTimeout(() => {
      if (renewalsUnderWay.size === 0) return;
      const message = 'Claude has closed; waiting up to half a minute for Anthropic to answer about a login, so a renewed one is saved';
      logEvent(message, { kind: 'renewal' });
      err(`[ccx] ${message}`);
    }, SAY_WAITING_MS);
  };
  const stopSaying = (): void => {
    if (waitingLine) clearTimeout(waitingLine);
    waitingLine = null;
  };

  /** What was refused for its login in this run (accounts/refused-logins). */
  const refusedLogins = createRefusedLogins();
  /** The accounts refused here that hold no login Claude has not been turned away with. */
  const refusedHere = (): Set<string> =>
    new Set(
      accounts.filter((a) => refusedLogins.leavesOut(a.name, () => credentialFingerprint(a.dir))).map((a) => a.name),
    );
  const noteRenewed = (account: Account, outcome: { status: string }, dir = account.dir): void => {
    if (outcome.status === 'refreshed') refusedLogins.renewed(account.name, credentialFingerprint(dir));
  };

  /**
   * Renew the login `account` holds, for an access token just turned away, and
   * carry it to the profiles that share it. Under the account's own lock,
   * where every session on the account renews it.
   */
  const renewStored = async (account: Account, rejected: string): Promise<RefreshOutcome> => {
    const { result, carried } = await underWay(
      renewAndCarry(account, accounts, carryTargets(account, accounts), () =>
        refreshCredentialIfExpired(account.dir, { ctx: context.ctx, lockWaitMs: 0, renewRejected: rejected }),
      ),
    );
    noteRenewed(account, result);
    if (result.status === 'refreshed' && !result.alreadyKnown) {
      logCredentialEvent({ account: account.name, kind: 'renewed', reason: 'renewed-after-refusal' }, context.ctx);
    } else if (result.status === 'needs-login' && !result.alreadyKnown) {
      const detail = result.detail ?? 'renewal refused';
      logCredentialEvent(
        { account: account.name, kind: 'needs-login', detail, reason: needsLoginReason(detail, true) },
        context.ctx,
      );
    }
    announceCarried(account, carried);
    return result;
  };
  /** Renew the login this session and `on` both hold, once for every session on that account (accounts/held-login). */
  const renewHeld = async (on: Account, rejected: string) => {
    const outcome = await underWay(
      renewHeldLogin(on, sessionDir, {
        ctx: context.ctx,
        rejected,
        renewStored: () => renewStored(on, rejected),
        stillOn: () => current === on,
      }),
      renewalsHere,
    );
    // Not for a renewal of this copy alone, which its account has yet to get.
    if (outcome.status === 'refreshed' && credentialFingerprint(on.dir) === credentialFingerprint(sessionDir)) {
      settleMirror();
    }
    return outcome;
  };

  /**
   * What a turn refused for this session's login comes to, asked of Anthropic
   * by `deadline`. In this order, since each is cheaper and keeps more of the
   * session than the next:
   *
   * 1. The account's stored login is newer than this session's copy (another
   *    holder renewed it): carried in, renewed first when it is due.
   * 2. The login Claude was refused with, renewed for the token it holds
   *    (login-check's `refused`): where the account holds the same one, there,
   *    once for every session on it.
   * 3. This session's copy is finished, and the account's stored login is a
   *    different one: asked about too, and carried in when it works, since
   *    then only this copy was stale.
   *
   * `refused.login`: the fingerprint of the copy Claude was refused with, null
   * when there was none left (Claude empties a login whose own renewal was
   * refused); the account's is then put in its place here, and is the one this
   * is about. Never throws: what went wrong is the reason it could not tell.
   */
  const askAfterRefusal = async (
    on: Account,
    said: { expired: boolean; late: boolean },
    refused: { login: string | null },
    deadline: number,
  ): Promise<RefusedLoginAnswer> => {
    // Past the deadline the session may be moving, or moved, onto another
    // account, and a login put into its folder would be the old one's.
    const inTime = (): boolean => Date.now() < deadline && current === on;
    let carriedIn = false;
    const carry = async (over: string | null): Promise<PullResult> => {
      if (!inTime()) return 'skipped';
      const result = await underWay(
        pullProfileIntoSessionAsync(on, sessionDir, context.ctx, { refused: over }),
        renewalsHere,
      );
      if (result === 'pulled') {
        settleMirror();
        carriedIn = true;
      }
      return result;
    };
    /** Renew the login in this session, for the access token Claude was refused with. */
    const renewHere = (rejected: string): Promise<RefreshOutcome> =>
      whileBusy(
        [sessionDir, on.dir],
        deadline,
        async (): Promise<RefreshOutcome> => {
          const shared = await renewHeld(on, rejected);
          if (shared.status !== 'apart') return shared;
          // The account holds another login: one that replaced this one
          // meanwhile is carried in. Otherwise this copy is the only one of
          // its kind, and is renewed where it is.
          const carried = await carry(null);
          if (carried === 'pulled') return { status: 'refreshed' };
          if (carried === 'busy') return { status: 'busy', detail: 'something else is renewing this login' };
          if (!inTime()) return { status: 'unavailable', detail: 'there was no time left to renew it' };
          const alone = await underWay(
            refreshCredentialIfExpired(sessionDir, { ctx: context.ctx, lockWaitMs: 0, renewRejected: rejected }),
            renewalsHere,
          );
          noteRenewed(on, alone, sessionDir);
          return alone;
        },
        (outcome) => outcome.status === 'busy',
      );
    // Its Claude was refused the long-lived token it was started with, which
    // nothing here can renew, and the login in its folder is not what it uses.
    if (tokenAccount !== null) {
      return { state: 'unknown', detail: 'this session signs in with a long-lived token (ccx token), which ccx cannot check' };
    }
    try {
      const newer = (await carry(null)) === 'pulled';
      if (newer && refused.login === null) {
        // Nothing said this one is newer than the login Claude emptied, and
        // most likely it is that very one: asked about like it, below.
        refused.login = credentialFingerprint(sessionDir);
      } else if (newer) {
        if (!renewalIsDue(sessionDir)) return { state: 'carried' };
        const held = readOauthToken(sessionCreds);
        const renewal = held ? await renewHere(sha256Fingerprint(held)) : null;
        if (renewal?.status === 'needs-login' && !renewal.unproven) {
          const detail = renewal.detail ?? 'the token endpoint refused it';
          return { state: 'finished', detail, onHold: isOnHold(detail) };
        }
        // Not renewed here, for a reason the next renewal can get past: Claude
        // renews a due login itself once it reads it.
        return { state: 'carried' };
      }
      carriedIn = false;
      const own = await askLogin(sessionDir, {
        renew: (_dir, rejected) => renewHere(rejected),
        refused: said,
      });
      if (carriedIn && own.state === 'renewed') return { state: 'carried' };
      if (own.state !== 'finished') return own;
      // The account's copy of the very login just refused (the same refresh
      // token, or with none, the same access token): both are written down.
      const here = credentialFingerprint(sessionDir);
      if (here !== null && here === credentialFingerprint(on.dir)) return own;
      const stored = await askLogin(on.dir, { renew: (_dir, rejected) => renewStored(on, rejected) });
      if (stored.state === 'finished') return stored;
      if (stored.state === 'unknown') {
        return {
          state: 'unknown',
          detail: `this session's copy was refused, and the account's stored login could not be asked about (${stored.detail})`,
        };
      }
      const carried = await carry(refused.login);
      if (carried === 'pulled') return { state: 'carried' };
      return {
        state: 'unknown',
        detail:
          carried === 'busy'
            ? "the account's stored login works, but Claude held this session's login, so it could not be carried in"
            : "the account's stored login works, but it could not be carried into this session",
      };
    } catch (error) {
      return { state: 'unknown', detail: `the check failed: ${thrownReason(error)}` };
    }
  };

  /**
   * Accounts whose login nothing could be learned about, each asked about
   * again on a timer while the session runs, until there is an answer.
   */
  const loginRechecks = new Map<string, NodeJS.Timeout>();
  /**
   * Renew the login of an account asked about again, for the token its usage
   * read turned away. The session has usually left the account, so the rule is
   * the one for a login no session here is on (renewIdleLogin): not while
   * another session, or the editor, may be using it. One the session is still
   * on is its own to renew.
   */
  const renewLater = async (account: Account, rejected: string): Promise<RefreshOutcome> => {
    const on = current;
    if (on?.name === account.name) {
      const outcome = await renewHeld(on, rejected);
      if (outcome.status === 'refreshed') nudgeLoginReread(sessionDir, new Date(), loginStore);
      return outcome.status === 'apart'
        ? { status: 'unavailable', detail: 'this session holds another login of that account' }
        : outcome;
    }
    const { refusal, renewal } = await underWay(
      renewIdleLogin(account, accounts, context.ctx, {
        renew: (dir) => refreshCredentialIfExpired(dir, { ctx: context.ctx, lockWaitMs: 0, renewRejected: rejected }),
        ...(context.lookupOwner ? { lookupOwner: context.lookupOwner } : {}),
      }),
    );
    if (refusal !== null) return { status: 'unavailable', detail: refusal };
    noteRenewed(account, renewal);
    return renewal;
  };
  const foundFinished = (detail: string): string =>
    `${nothingToAsk(detail) ? 'nothing can renew it' : 'the token endpoint refused it'} (${detail})`;
  const recheckLoginLater = (account: Account, attempt = 0): void => {
    if (attempt === 0 && loginRechecks.has(account.name)) return;
    const waitMs = (context.loginRecheckMs ?? LOGIN_RECHECK_MS) * 2 ** attempt;
    const timer = setTimeout(() => {
      const known = loginWasRejected(account.dir, context.ctx);
      void askLogin(account.dir, { renew: (_dir, rejected) => renewLater(account, rejected) }).then((check) => {
        const said = `asked about the "${account.name}" login again (${attempt + 1} of ${LOGIN_RECHECKS})`;
        const data = { account: account.name, outcome: check.state, attempt: attempt + 1 };
        if (check.state === 'unknown') {
          if (attempt + 1 < LOGIN_RECHECKS) {
            logEvent(`${said}, and still could not tell (${check.detail}); asking once more later`, {
              kind: 'signed-out-check',
              data,
            });
            recheckLoginLater(account, attempt + 1);
            return;
          }
          loginRechecks.delete(account.name);
          logEvent(
            `${said}, and still could not tell (${check.detail}); stopped asking, so ` +
              (known ? 'it stays out of rotation' : 'its next renewal or the next session start on it decides'),
            { kind: 'signed-out-check', data },
          );
          return;
        }
        loginRechecks.delete(account.name);
        if (check.state === 'finished') {
          if (!known) reportFinishedLogin(account.name, check, context.ctx);
          logEvent(`${said}: ${foundFinished(check.detail)}`, { kind: 'signed-out-check', data });
          return;
        }
        logEvent(`${said}: ${check.state === 'renewed' ? 'renewing it worked' : 'it works'}`, {
          kind: 'signed-out-check',
          data,
        });
      });
    }, waitMs);
    timer.unref?.();
    loginRechecks.set(account.name, timer);
  };

  /**
   * A turn refused because the session's login no longer works ("Please run
   * /login"), decided within one bounded check (askAfterRefusal): the session
   * carries on where it is once its login works again, and is otherwise moved
   * in place to another account, as a limit moves it. Claude's word alone does
   * not take the account out of rotation; only the token endpoint's refusal
   * does. When nothing can be learned in time the session is moved all the
   * same, the account is left in rotation, and its login is asked about again
   * later. A login found working a moment ago that Claude is refused with once
   * more is moved off, whatever Anthropic says of it now, so a prompt is never
   * typed into a refusal, nor a worker relaunched into one, over and over.
   * Until a turn is answered, a session moves off logins nothing could be
   * learned about at most once for every other account.
   * Never while away, for the reason given at `verifyCap`.
   */
  /** The refusal a move off its account is being made for: the login, by its fingerprint, and whether it followed a mend. */
  let loginMovedFor: { login: string | null; again: boolean } | null = null;
  /** The account the session was last said to stay on, refused as it is. */
  let saidStayingOn: string | null = null;
  let saidUnanswered = false;
  /**
   * Whether the session's folder now holds a login that may work in place of
   * the `refused` one: the person signed in again, its Claude or another
   * session renewed it, or a renewal came back late. Refused `again` after a
   * mend, one this run renewed itself does not count: that is what was mended.
   */
  const loginReplacedSince = (on: Account, refused: { login: string | null; again: boolean }): boolean => {
    const now = credentialFingerprint(sessionDir);
    if (now === null || now === refused.login || (refused.again && !refusedLogins.isNews(on.name, now))) return false;
    return hasUsableLogin(sessionDir) && !loginWasRejected(sessionDir, context.ctx);
  };
  /** The session carries on where it is, on a login just found working: its Claude is told to read it again. */
  const carryOnWhereItIs = (on: Account): { prompt: string; canRelaunch: boolean; keepsDraft: true } | null => {
    nudgeLoginReread(sessionDir, new Date(), loginStore);
    loginMendedAt = Date.now();
    refusedLogins.carriesOn(on.name);
    saidStayingOn = null;
    const carryOn = inPlaceCarryOn(true);
    return carryOn && { ...carryOn, keepsDraft: true };
  };
  const checkSignedOut = async (text: string, at: number | null): Promise<SignedOutVerdict> => {
    const on = current;
    if (hop.away() || !on) return { kind: 'left' };
    const refusedLogin = { login: credentialFingerprint(sessionDir), again: false };
    /** It may be about the login before this one: what Claude said of it proves nothing, and Anthropic is asked. */
    const late = at !== null && at < loginReadBy();
    // With none left in the session, it was most likely the account's (see askAfterRefusal).
    refusedLogin.again = refusedLogins.refused(on.name, refusedLogin.login ?? credentialFingerprint(on.dir), late);
    const startedAt = Date.now();
    const deadline = startedAt + LOGIN_CHECK_MS;
    // Counted as a limit check is: nothing else moves the session meanwhile.
    capChecks += 1;
    let answer: RefusedLoginAnswer;
    try {
      answer = (await within(() => askAfterRefusal(on, { expired: !late && SAYS_EXPIRED.test(text), late }, refusedLogin, deadline), LOGIN_CHECK_MS)) ?? {
        state: 'unknown',
        detail: `no answer came within ${LOGIN_CHECK_MS / 1000} s`,
      };
    } finally {
      capChecks -= 1;
    }
    const works = answer.state !== 'finished' && answer.state !== 'unknown';
    if ((!works || refusedLogin.again) && loginReplacedSince(on, refusedLogin)) {
      answer = { state: 'replaced' };
    } else if (works && refusedLogin.again) {
      answer = { state: 'unknown', detail: 'Claude was refused again with the login just found working' };
    }
    const refused = `a turn on "${on.name}" was refused for its login`;
    if (answer.state !== 'finished' && answer.state !== 'unknown') {
      const handOver = carryOnWhereItIs(on);
      const how =
        answer.state === 'carried'
          ? "; carried the account's newer login into this session"
          : answer.state === 'renewed'
            ? "; renewed this session's copy of it"
            : answer.state === 'replaced'
              ? ', but this session has held another login since'
              : ', but Anthropic accepts the login this session holds, and Claude was told to read it again';
      logEvent(`${refused}${how}, so it carries on on "${on.name}" in place`, {
        kind: 'signed-out-check',
        data: { account: on.name, outcome: answer.state },
      });
      return { kind: 'working', account: on.name, ...(handOver ? { carryOn: handOver } : {}) };
    }
    if (answer.state === 'finished') reportFinishedLogin(on.name, answer, context.ctx);
    if (answer.state === 'unknown' || nothingToAsk(answer.detail)) recheckLoginLater(on);
    const later = `asking about it again in ${Math.max(1, Math.round((context.loginRecheckMs ?? LOGIN_RECHECK_MS) / 60_000))} min`;
    const why =
      answer.state === 'finished'
        ? `${refused}, and ${foundFinished(answer.detail)}`
        : `${refused}, and ccx could not tell whether that login works, because ${answer.detail}`;
    const data = { account: on.name, outcome: answer.state, detail: answer.detail };
    // A login nothing could be learned about may well work: with no other
    // account to carry the session on, ending it would only lose it. And one
    // moved once for each of its other accounts is not one a move will help.
    const moved = refusedLogins.moves();
    const staying =
      answer.state === 'finished'
        ? null
        : moved > 0 && moved >= accounts.length - 1
          ? `it has moved ${moved === 1 ? 'once' : `${moved} times`} for a refused login since a turn was answered`
          : otherAccountFor(on.name)
            ? null
            : 'no other account can take this session';
    if (staying !== null) {
      if (saidStayingOn !== on.name) {
        const stays = `so it stays on "${on.name}", ${later}`;
        // With Claude closed meanwhile, there is no session left to stay anywhere.
        notice(`${why}; ${staying}, ${waitingLine === null ? stays : 'and Claude has closed'}`, {
          kind: 'signed-out-check',
          data: { ...data, stayed: true },
        });
      }
      saidStayingOn = on.name;
      return { kind: 'left', stuck: true };
    }
    logEvent(
      answer.state === 'finished'
        ? `${why}; moving this session to another account`
        : `${why}; moving this session to another account without marking "${on.name}" signed out, ${later}`,
      { kind: 'signed-out-check', data },
    );
    refusedLogins.moves(1);
    // Moved as a limit moves it (onCapConfirmed), off this account, onto one
    // whose login can go under Claude: renewed first when that is all it needs.
    limitMetOn = on.name;
    limitedModel = undefined;
    limitedResetAt = undefined;
    capConfirmedAt = Date.now();
    loginMovedFor = refusedLogin;
    try {
      await renewForRelief(CHECK_BUDGET_MS - (Date.now() - startedAt));
    } catch (error) {
      logEvent(`could not prepare this session's move after its login was refused: ${thrownReason(error)}`, {
        kind: 'renewal',
        data: { for: 'signed-out', ok: false },
      });
    }
    return { kind: 'move', finished: answer.state === 'finished' };
  };
  /**
   * The check every limit goes through. Never while away: the login in the
   * folder is the visited account's, and its answer would be recorded against
   * this session. Counted, so a visit does not start while one is in flight
   * or a confirmed limit is still being acted on.
   */
  const verifyCap = async (renderedText: string, recorded?: RecordedRefusal): Promise<boolean> => {
    if (hop.away()) return false;
    const startedAt = Date.now();
    capChecks += 1;
    try {
      const limited = await askAccountAboutCap(renderedText, recorded);
      if (limited) {
        capConfirmedAt = Date.now();
        limitMetOn = capOwner ?? current?.name ?? null;
        // Only a help to the move: a failure here must not unsay the limit,
        // since a check that throws is read as one that found none.
        try {
          await renewForRelief(CHECK_BUDGET_MS - (Date.now() - startedAt));
        } catch (error) {
          logEvent(`could not prepare this session's move after a limit: ${thrownReason(error)}`, {
            kind: 'renewal',
            data: { for: 'limit', ok: false },
          });
        }
      }
      return limited;
    } finally {
      capChecks -= 1;
    }
  };

  /**
   * When the account a confirmed limit would move this session onto in place
   * has a login due for renewal, renew it now, so that the move, which is made
   * without waiting (onCapConfirmed), can go there rather than be left to a
   * relaunch. Done here because this check is the step a limit may wait on.
   * Bounded by `leftMs`, what is left of the check's time: a renewal still
   * running then finishes by itself, and the move goes wherever it can without
   * it.
   */
  const renewForRelief = async (leftMs: number): Promise<void> => {
    // A worker's limit ends its launch, and a limit on one model is not moved
    // in place either (see onCapConfirmed).
    if (worker || limitedModel !== undefined) return;
    const capName = limitMetOn;
    if (!capName) return;
    const launchedWithToken = tokenAccount !== null;
    const plan = reliefPlan(capName, launchedWithToken, true);
    if (!plan || inPlaceReadiness(plan.account, launchedWithToken) !== 'renew') return;
    const to = plan.account;
    const waitMs = Math.min(RELIEF_RENEWAL_WAIT_MS, leftMs);
    const result = waitMs > 0 ? await within(() => renewWhileBusy(to, Date.now() + waitMs), waitMs) : null;
    logEvent(
      result?.ok
        ? `renewed the "${to.name}" login first, to move this session onto it in place`
        : `could not renew the "${to.name}" login to move this session onto it in place: ${
            result ? renewalWithheld(to, result) : 'there was no time left for it'
          }`,
      { kind: 'renewal', data: { account: to.name, for: 'limit', ok: result?.ok ?? false } },
    );
  };

  /**
   * The accounts this session has itself seen run out, each with when that
   * limit ends (null: no end known). The rest of the ledger can be another
   * session's record or an old reading; these are this session's own, just
   * confirmed by the account itself.
   */
  const seenOut = new Map<string, number | null>();
  const seenOutNow = (now: number): string[] =>
    [...seenOut].filter(([, until]) => until === null || until > now).map(([name]) => name);

  /**
   * Write a confirmed cap to the ledger, honestly attributed.
   *
   * One function for BOTH callers: the swap loop's markCapped, and the
   * in-session model fallback. The fallback used to skip this entirely: when
   * switching model in place succeeded, the capped outcome never reached the
   * swap loop, the spent model went unrecorded, and every other session kept
   * choosing it.
   */
  const recordCap = (
    accountName: string,
    reason: string,
    resetAt: number | undefined,
    { blocking = true }: { blocking?: boolean } = {},
  ): void => {
    if (capUnregisteredEmail) {
      // There is no registered account to record this against, and the
      // believed account must NOT take it: nothing of its is spent. The
      // rotation still moves off the session; this only skips the ledger.
      logEvent(
        `"${accountName}" was not capped: the limit belonged to ${capUnregisteredEmail}, ` +
          'which is not a registered account',
        { kind: 'cap-skipped', data: { email: capUnregisteredEmail, believed: accountName } },
      );
      capUnregisteredEmail = null;
      return;
    }
    refreshSettings(); // how long to skip it, as set now
    // Read now: the change can be written later, when limitedModel and the
    // rest describe something else.
    const cap = {
      account: accountName,
      now: Date.now(),
      resetAt: resetAt ?? limitedResetAt ?? null,
      backoffMinutes: context.config.rotation.defaultBackoffMinutes,
      reason,
      ...(limitedModel ? { model: limitedModel } : {}),
    };
    const change = (current: Ledger): Ledger => markCapped(current, cap);
    let ledger: Ledger;
    if (!blocking) {
      // Not waiting for the ledger's lock on this thread, which relays
      // Claude's terminal. Until the change is written, this process reads the
      // ledger with it in (see updateLedgerAsync).
      void updateLedgerAsync(context.ctx, change).catch((error: unknown) =>
        logEvent(`could not record that "${accountName}" hit its limit on the ledger: ${thrownReason(error)}`, {
          kind: 'ledger-write-failed',
          data: { account: accountName },
        }),
      );
      ledger = loadLedger(context.ctx);
    } else {
      ledger = updateLedger(context.ctx, change);
    }
    if (!limitedModel) {
      seenOut.set(accountName, ledger.caps.find((c) => c.account === accountName && !c.model)?.capUntil ?? null);
    }
    logEvent(`${accountName} hit its limit`, {
      kind: 'capped',
      data: {
        account: accountName,
        reason,
        resetAt: resetAt ?? limitedResetAt ?? null,
        ...(limitedModel ? { model: limitedModel } : {}),
      },
    });
  };

  /**
   * Turn a set of accounts into planRotation candidates, reading each one's
   * CURRENT usable capacity plus any limits the ledger has already confirmed.
   * One definition, shared by the swap loop's account choice and the in-place
   * cap relief below, so the two cannot disagree about what an account has left.
   */
  const planCandidates = (list: Account[], now: number) => {
    const snapshot = readUsageSnapshot(context.ctx);
    const knownSpent = activeModelCaps(loadLedger(context.ctx), now);
    return list.map((a) => {
      const capacity = usableCapacity(snapshot.accounts[a.name], now);
      const spentByLedger = Object.fromEntries(
        knownSpent.filter((c) => c.account === a.name).map((c) => [c.model, 1]),
      );
      return {
        name: a.name,
        models: { ...capacity.models, ...spentByLedger },
        ...(capacity.accountWideOut ? { accountWideOut: true } : {}),
      };
    });
  };

  /**
   * The first of `healthy`, which is in the pick order, with room on the model
   * this session is running; null when none has.
   *
   * Only a candidate that serves the model the session is actually running, with
   * NO model change, qualifies: a model change needs a relaunch to pass `--model`,
   * which is the restart this is trying to avoid, so those fall back to the swap
   * loop.
   */
  const withRoomOnRunningModel = (healthy: Account[], now: number): Account | null => {
    if (healthy.length === 0) return null;
    const running = runningModel();
    // No KNOWN running model: Claude is on its own default and ccx cannot read
    // which. The best it can require is account-wide room, which excluding the
    // account-wide-capped already guarantees, so the top healthy account by
    // priority is a valid in-place destination. (This is the same honest limit
    // planRotation itself hits with a null model.)
    if (!running) return healthy[0] ?? null;
    // A KNOWN running model: relief cannot change it (a model change needs a
    // relaunch to pass `--model`), so the destination MUST have room on THAT
    // model, regardless of the preferSameModel setting. model-first here means
    // planRotation tries the running model on every account before any other, so
    // it returns changedModel:false whenever ANY healthy account still has that
    // model; a changedModel or exhausted result means no same-model home, which
    // is exactly when the restart path (which can change model) should take over.
    const plan = planRotation({
      candidates: planCandidates(healthy, now),
      modelInUse: running,
      preference: context.config.rotation.modelPreference,
      strategy: 'model-first',
      spentThisRun,
    });
    if (plan.kind !== 'run' || plan.changedModel) return null;
    return healthy.find((a) => a.name === plan.account) ?? null;
  };

  /**
   * Where THIS session moves, WITHOUT restarting, when `capName` hits an
   * account-wide limit; null when only a relaunch can move it.
   *
   * An account with room on the model the session is running comes first. When
   * there is none because every account looks out of room, judged by the pick
   * the relaunch path would make (pickAccount, leaving out what the swap loop
   * sets aside at that moment), the session goes where that path would
   * start it anyway (startAnyway), moved there in place, and `anyway` says so.
   * Never onto an account this session has itself seen run out while that
   * limit lasts: that is not a guess, and two accounts that are both out would
   * pass the session back and forth.
   *
   * `renewable` counts an account whose login is due for renewal as one the
   * session can be moved onto, its login renewed first; without it, only one
   * whose login can go under Claude as it is.
   */
  const reliefPlan = (
    capName: string,
    launchedWithToken: boolean,
    renewable: boolean,
  ): { account: Account; anyway: string | null } | null => {
    refreshSettings();
    const now = Date.now();
    const canTake = (a: Account): boolean => {
      const readiness = inPlaceReadiness(a, launchedWithToken);
      return readiness === 'ready' || (renewable && readiness === 'renew');
    };
    const capped = cappedNames(loadLedger(context.ctx), now);
    const healthy = accounts
      .filter(
        (a) =>
          a.enabled &&
          a.name !== capName &&
          !capped.has(a.name) &&
          hasWorkingLogin(a.dir, context.ctx) &&
          // `hasWorkingLogin` says the login is not rejected; this says it can
          // go under the running Claude, by the rule switchWatch uses too.
          canTake(a),
      )
      // Same account order as everywhere else, judged for the model this
      // session is running (a model with a weekly window of its own counts it).
      .sort(
        orderComparator(
          context.config.rotation.accountOrder,
          roomOfFromSnapshot(context.ctx, now, context.config.rotation, runningModel()),
        ),
      );
    // One whose login was refused here comes after every other, but before ending the session.
    const refused = refusedHere();
    const roomy = withRoomOnRunningModel(healthy.filter((a) => !refused.has(a.name)), now);
    if (roomy) return { account: roomy, anyway: null };
    const setAside = [capName, ...setAsideNow(), ...refused];
    if (pickAccount(new Set([...setAside, ...deadLogins()]), { quiet: true }) !== null) return null;
    const guess = startAnyway(new Set([...setAside, ...seenOutNow(now)]), canTake);
    const account = guess ? accounts.find((a) => a.name === guess.account.name) : undefined;
    if (guess && account) return { account, anyway: guess.message };
    const last = otherAccountFor(capName) ? null : withRoomOnRunningModel(healthy, now);
    return last && { account: last, anyway: null };
  };

  /**
   * The active account, which the account choice prefers. None for a worker,
   * which is not the session others start from and starts where it was told
   * or where the pick order says. None as well when the file naming it cannot
   * be read: it only says which account to prefer, and failing on it ended
   * the session.
   */
  const activeToStartOn = (): string | null => {
    if (worker) return null;
    try {
      return getActive(context.ctx);
    } catch {
      return null;
    }
  };

  /** What the swap loop sets aside at this moment (see HotSwapDeps.setAsideNow); none until it says. */
  let setAsideNow: () => Set<string> = () => new Set();

  /** Accounts whose stored login the token endpoint has refused, which no wait repairs. */
  const deadLogins = (): string[] =>
    accounts.filter((a) => hasLogin(a.dir) && !hasWorkingLogin(a.dir, context.ctx)).map((a) => a.name);

  /**
   * Where a session goes when every account looks out of room (see
   * session/last-resort): the relaunch path starts it there, and a limit met
   * under a running Claude moves it there in place. From the enabled accounts
   * with a working login that are not in `excluding`, and for a move in place
   * only those `inPlace` says it can take.
   */
  const startAnyway = (excluding: Set<string>, inPlace?: (account: Account) => boolean) =>
    lastResortStart({
      usable: accounts
        .filter(
          (a) =>
            a.enabled &&
            !excluding.has(a.name) &&
            hasWorkingLogin(a.dir, context.ctx) &&
            (inPlace?.(a) ?? true),
        )
        .map((a) => ({ name: a.name, dir: a.dir })),
      active: activeToStartOn(),
      // A move in place answers a limit on the whole account, so "only one
      // model is out" is not what happened.
      modelOnly: inPlace ? null : modelOnlyLimit(loadLedger(context.ctx), Date.now()),
      ...(inPlace ? { inPlace: true } : {}),
    });

  /**
   * Whether a relaunch could carry this session on anywhere but `name`, whose
   * login nothing could be learned about, as the swap loop would choose. Not
   * onto another refused here, nor onto one this session has seen run out:
   * those would only send it back.
   */
  const otherAccountFor = (name: string): boolean => {
    const excluding = new Set([name, ...refusedHere(), ...setAsideNow(), ...deadLogins()]);
    return (
      pickAccount(excluding, { quiet: true }) !== null ||
      startAnyway(new Set([...excluding, ...seenOutNow(Date.now())])) !== null
    );
  };

  // Claim the operator's keyboard once for the whole run; every session in the
  // swap loop borrows it, so terminal mode is never toggled mid-swap.
  const terminalInput = worker ? null : openTerminalInput(process.stdin, {
    onUnrequestedReports: ({ dropped, toldTerminalToStop }) => {
      logEvent(
        'this terminal is reporting mouse activity nothing asked for; dropping those ' +
          `reports so they cannot appear as typed text${
            toldTerminalToStop ? ', and telling it to stop' : ''
          }`,
        { kind: 'mouse-reports-dropped', data: { dropped, toldTerminalToStop } },
      );
    },
  });

  // Keep the usage snapshot alive for the whole run, whatever the proactive
  // setting is. Refreshing was coupled to proactive rotation (a feature, off
  // by default), so with no dashboard open NOTHING refreshed: rotation chose
  // targets from hours-old numbers and idle profiles' logins quietly rotted.
  const usageWatch = startUsageRefresher(
    {
      // The session's own list, which admits an account added meanwhile once its login has been read off the thread.
      refresh: () => {
        refreshAccounts();
        return refreshUsage(accounts, context.ctx, { renew: renewLogin });
      },
      snapshotAgeMs: () => snapshotAgeMs(context.ctx),
      tryLock: () => acquireLockDir(path.join(home, 'usage-refresh.lock'), { waitMs: 0 }),
      onOutcome: (outcome, detail) => {
        if (outcome === 'error') {
          const minutes = Number.isFinite(detail.ageMs) ? Math.round(detail.ageMs / 60_000) : null;
          logEvent(
            'usage refresh failed; rotation is choosing from ' +
              (minutes === null ? 'no data at all' : `data ${minutes} minutes old`),
            { kind: 'usage-refresh', data: { outcome, ...detail } },
          );
        }
      },
    },
    Math.max(30, context.config.rotation.usageCheckSeconds) * 1000,
  );

  // Watch our own headroom and hand the session to a roomier account before the
  // current one runs out. The switch goes through the normal request path, so
  // the conversation moves in place rather than restarting.
  const proactive = startProactiveRotation(
    buildProactiveDeps(context, {
      // Its own account, not one it is on for the length of an Artifact call.
      current: () => ownAccount()?.name ?? null,
      // Turning early moves on or off in the dashboard reaches this session
      // at its next check, not only the sessions started after.
      refresh: refreshSettings,
      accounts: () => {
        refreshAccounts();
        return accounts;
      },
      requestSwitch: (account, reason) => {
        notice(
          `${reason}; moving to "${account}" before this account runs out`,
          switchDetail.asked(current?.name ?? null, account, 'proactive'),
        );
        if (!worker) {
          setActive(account, context.ctx);
          void moveEditorToActive(context, { session: true });
        }
        // Addressed to THIS session. A shared request is taken by whichever
        // session looks first, so this one's early move could move another.
        writeSwitchRequest(account, Date.now(), 'seamless', context.ctx, process.pid, 'proactive');
      },
    }),
    Math.max(30, context.config.rotation.usageCheckSeconds) * 1000,
  );

  /**
   * The next account to run on, by the pick order; null when none can.
   * `quiet` only asks: nothing is said and no model change is taken up.
   */
  const pickAccount = (
    excluding: Set<string>,
    { quiet = false }: { quiet?: boolean } = {},
  ): { name: string; dir: string } | null => {
    refreshSettings();
    const capped = cappedNames(loadLedger(context.ctx), Date.now());
    // An account this run was told to start on outranks the active one.
    const pinned = options.account ?? activeToStartOn();
    // Ordered by the operator's policy: `most-room` reaches for the least-used
    // account first (the one with the most headroom), `priority` keeps the
    // classic order. Same comparator the `select`/`rotate`/dashboard paths use,
    // so every surface agrees on which account is "next".
    const roomOf = roomOfFromSnapshot(
      context.ctx,
      Date.now(),
      context.config.rotation,
      runningModel() ?? limitedModel ?? preferredModel(context),
    );
    const eligible = accounts
      .filter(
        (a) => a.enabled && !excluding.has(a.name) && !capped.has(a.name) && hasLogin(a.dir),
      )
      .sort(orderComparator(context.config.rotation.accountOrder, roomOf));
    // A run told to start on an account that cannot take it is not put
    // somewhere else in silence. Said once, at the start; moving off it later
    // is ordinary rotation and says so itself.
    if (options.account !== undefined && !accountChoiceSettled && !quiet) {
      accountChoiceSettled = true;
      if (!eligible.some((a) => a.name === options.account)) {
        const asked = accounts.find((a) => a.name === options.account);
        const why = !asked
          ? 'there is no account by that name'
          : !asked.enabled
            ? 'it is disabled'
            : capped.has(asked.name)
              ? 'it is out of usage'
              : !hasLogin(asked.dir)
                ? 'it is not signed in'
                : 'it cannot be used right now';
        notice(`"${options.account}" cannot take this run (${why}); starting on the account with the most room instead`);
      }
    }
    // Start on the pinned account if it is still eligible, else the chosen
    // order. A worker's order is spread first, so once its pinned account
    // runs out it moves where no other worker is, not where they all would.
    const busy = worker ? inUseElsewhere() : null;
    const spread = busy ? spreadWorkers(eligible, (name) => busy.has(name), healthyToStart) : eligible;
    const ordered = pinned
      ? [...spread.filter((a) => a.name === pinned), ...spread.filter((a) => a.name !== pinned)]
      : spread;

    // ONE decision, made by the planner: which account, on which model. The
    // model half used to be decided separately, inside the session, and it
    // fired first: one account running out of Fable moved the whole run to
    // Opus even though another account had most of its Fable week left, and
    // it was never reconsidered afterwards. See usage/rotation-plan.ts.
    const rotation = context.config.rotation;
    if (!rotation.preferSameModel || ordered.length === 0) {
      const pick = ordered[0];
      return pick ? { name: pick.name, dir: pick.dir } : null;
    }

    const now = Date.now();
    // Candidates read as CURRENT capacity, not history (a cached number past
    // its own reset says "spent" about a limit that has lifted), plus limits
    // the ledger has confirmed. Same builder the in-place cap relief uses.
    const plan = planRotation({
      candidates: planCandidates(ordered, now),
      // The model in use, or the one a confirmed cap just told us was in
      // use. Without that second source the first rotation is blind: nothing
      // pins a model, so ccx could not tell it was on Fable and rotated by
      // priority alone, straight through two accounts whose Fable was also
      // spent before reaching the one with room.
      modelInUse: runningModel() ?? limitedModel ?? null,
      preference: rotation.modelPreference,
      strategy: rotation.modelStrategy,
      spentThisRun,
    });

    if (plan.kind === 'exhausted') return null;
    const picked = ordered.find((a) => a.name === plan.account);
    if (!picked) return null;
    // ONLY on a change. Remembering it is what makes the session actually
    // start on it, but writing it down when nothing moved would impose
    // `--model` on a session that never asked for one, overriding the
    // operator's own pin with a value ccx picked.
    if (plan.changedModel && plan.model && !quiet) {
      notice(plan.reason, { kind: 'model-change', data: { to: plan.model } });
      chosenModel = plan.model;
    }
    return { name: picked.name, dir: picked.dir };
  };

  /**
   * Whether a limit met now has nowhere to go: no account besides the one the
   * session is on that rotation would start on. A run started anyway, because
   * every account looked out of room, lets its limits be only while this holds.
   * It used to let them be for the whole run, so a session started that way
   * and moved to a healthy account a minute later sat on that account's next
   * limit for good, with nothing in the log. Asked when a limit turns up, from
   * the ledger as it is then, so a reset or an account enabled meanwhile counts.
   * What the swap loop sets aside is left out too: an account it would not
   * move to is not somewhere to go, and acting on the limit then would end the
   * session with nowhere to start it.
   */
  const nowhereToGo = (): boolean => {
    const on = current?.name;
    return pickAccount(new Set([...(on ? [on] : []), ...deadLogins(), ...setAsideNow()]), { quiet: true }) === null;
  };

  // Ending a worker reaches it between launches too, so it stops Claude and
  // still lets the run below clean up.
  const interruption = worker?.interruption ?? null;
  const exitCode = await runHotSwapSession({
    // Skipped up front rather than launched and rejected. These go into the same
    // set a runtime rejection goes into, so the closing message still says to
    // sign in instead of telling the operator to wait for a reset.
    knownDeadAccounts: deadLogins,
    // Never selectable, so this is only for the ending: an account nobody has
    // signed into is otherwise silently absent, and the operator gets told to
    // wait for a reset that cannot produce a login.
    accountsNeverSignedIn: () =>
      accounts.filter((a) => a.enabled && !hasLogin(a.dir)).map((a) => a.name),
    // A worker picks and says so in one step, so workers started together see
    // each other's picks and spread out, rather than each reading the leases
    // before any has written one and all picking the same account.
    setAsideNow: (read) => {
      setAsideNow = read;
    },
    nextAccount: (excluding) => {
      // An ended worker picks and claims nothing more: the start that follows
      // ends the run, whatever account it is handed.
      if (interruption?.exitCode != null) return { name: current?.name ?? '', dir: current?.dir ?? '' };
      // As reliefPlan: one whose login was refused here after every other.
      const left = otherAccountFor(current?.name ?? '') ? new Set([...excluding, ...refusedHere()]) : excluding;
      const pick = (): ReturnType<typeof pickAccount> => pickAccount(left);
      return worker ? pickAndClaim(pick, context.ctx) : pick();
    },
    resolveAccount: (name) => {
      const a = accounts.find((x) => x.name === name);
      return a && hasLogin(a.dir) ? { name: a.name, dir: a.dir } : null;
    },
    // The account the session is ACTUALLY on right now: a seamless swap may
    // have moved it, and a verified limit may have turned out to belong to the
    // account the session was really signed in as. Caps are attributed here.
    currentAccount: () => limitMetOn ?? capOwner ?? current?.name ?? '',
    // Every account has hit a limit. If those limits are about ONE MODEL, the
    // session still works on another model, so start it and say which model is
    // out. Refusing here is what made a Fable limit look like being signed out.
    // Never a refusal to launch: see src/session/last-resort.ts. ccx is not the
    // authority on whether the server will serve a request, and being wrong
    // here costs the operator the whole session.
    lastResort: (excluding) => startAnyway(new Set([...excluding, ...refusedHere()])) ?? startAnyway(excluding),
    runSession: async (hotAccount, isContinue, runOptions) => {
      // A worker ended between launches starts nothing more.
      if (interruption?.exitCode != null) return { kind: 'ok', exitCode: interruption.exitCode };
      const account = accounts.find((a) => a.name === hotAccount.name);
      if (!account) return { kind: 'ok', exitCode: 1 };
      // The swap loop has recorded the last launch's limit by now.
      limitMetOn = null;
      // A new child on a new account. Whatever refusals were adding up belonged
      // to the last one, and carrying them over would escalate here on evidence
      // gathered somewhere else.
      // A renewal the editor's Claude made of this login comes home first, or
      // the readiness check below would renew a token that renewal retired.
      // One whose owner cannot be asked yet stays in the editor's folder, and
      // the start then goes ahead on the login it has, neither renewing nor
      // asking about it: that token is spent, and the answer would mark a
      // working account dead.
      const editorCopy = await takeUpEditorRenewal(context.ctx, {
        account: account.name,
        ...(context.lookupOwner ? { lookupOwner: context.lookupOwner } : {}),
      });
      const editorHoldsNewer = editorCopy === 'unconfirmed';
      // Read BEFORE the renewal: it rotates the token, so afterwards there is
      // no shared value left to identify who was sharing it.
      const sharing = snapshotSharing(account, accounts, carryTargets(account, accounts));
      // Check the login BEFORE copying it into the session. A login that merely
      // expired is renewed here, which is safe precisely because nothing is using
      // this account yet, and a login that is genuinely finished is named, with
      // the command that fixes it, rather than turning into Claude saying you are
      // logged out for no visible reason.
      /** Whether the last check's usage read was answered, which says the token in it is accepted. */
      const lastRead = { answered: false };
      const checkReadiness = () => {
        lastRead.answered = false;
        return ensureLoginUsable({
          hasLogin: () => hasLogin(account.dir),
          renewalDue: () => !editorHoldsNewer && renewalIsDue(account.dir),
          // Before Claude starts, nothing is relayed, so this one may wait for the lock.
          renew: (rejected) =>
            refreshCredentialIfExpired(account.dir, {
              ctx: context.ctx,
              ...(rejected ? { renewRejected: rejected } : {}),
            }),
          // One usage request, which costs no tokens, kept short: a slow answer
          // must not hold up a session start, and no answer starts as before.
          turnedAway: async () => {
            if (editorHoldsNewer) return null;
            const probe =
              context.loginProbe ?? ((file: string) => probeUsage(file, fetch, PREFLIGHT_PROBE_MS));
            const read = await probe(path.join(account.dir, CREDS));
            lastRead.answered = read.verdict !== 'unknown';
            return read.rejected?.token ?? null;
          },
        });
      };
      let readiness = await checkReadiness();
      if (readiness.state === 'needs-login') {
        // The stored login is dead, but a LIVE session of this account may be
        // running on a renewed one the hub never heard about: its Claude
        // refreshed, the mirror had not landed yet, and the profile kept the
        // retired copy. Adopting the live one is the difference between
        // starting normally and demanding a sign-in the operator does not owe.
        const recovered = recoverLoginFromLiveSession(account, sessionDir, context.ctx);
        if (recovered.recovered) {
          readiness = await checkReadiness();
          // Said as the check found it: an idle session's copy can be as dead as the stored one.
          const from = `its live session (pid ${recovered.fromPid})`;
          const checked = readiness.state === 'renewed' || (readiness.state === 'ready' && lastRead.answered);
          logEvent(
            readiness.state === 'needs-login'
              ? `the stored "${account.name}" login was dead, and so was the copy ${from} holds (${readiness.detail})`
              : checked
                ? `the stored "${account.name}" login was dead; adopted the working one from ${from}`
                : `the stored "${account.name}" login was dead; took the copy ${from} holds, which could not be ` +
                  `checked (${readiness.state === 'unknown' ? readiness.detail : 'its usage could not be read'})`,
            {
              kind: 'credential-sync',
              data: {
                account: account.name,
                direction: 'recover',
                fromPid: recovered.fromPid,
                checked: readiness.state === 'needs-login' ? 'dead' : checked ? 'works' : 'unchecked',
              },
            },
          );
        }
      }
      if (readiness.state === 'renewed') {
        logCredentialEvent(
          {
            account: account.name,
            kind: 'renewed',
            reason: 'renewed-before-start',
            detail: 'expired login renewed before starting',
          },
          context.ctx,
        );
        // Renewing retires the token it replaced, so any profile still holding
        // that token is finished from this moment. Those profiles are the SAME
        // account, so they are brought along rather than left to die: this is
        // how an account here actually died, renewed at a session start while a
        // duplicate profile kept the retired copy.
        //
        // The siblings were read BEFORE the renewal, because afterwards the
        // shared token is gone and there is nothing left to match on.
        carryToSharedProfiles(account, sharing);
      } else if (readiness.state === 'needs-login') {
        logCredentialEvent(
          {
            account: account.name,
            kind: 'needs-login',
            detail: readiness.detail,
            reason: needsLoginReason(readiness.detail, hasLogin(account.dir)),
          },
          context.ctx,
        );
        // Said where the dashboard shows it too, unless there was simply no login to check.
        if (hasLogin(account.dir)) {
          reportFinishedLogin(account.name, { detail: readiness.detail, onHold: isOnHold(readiness.detail) }, context.ctx);
        }
      }
      // A finished login means this account cannot work at all. Starting here
      // would hand Claude a dead token, which shows up as "Login expired" with
      // nothing to act on, so the account is reported as needing a sign-in and
      // the swap loop moves to the next one. Rotating past a broken account is
      // the whole point of the tool; blocking on it is not.
      if (readiness.state === 'needs-login') {
        return { kind: 'needs-login', exitCode: 1, reason: readiness.detail };
      }
      // Printed plainly: this happens BEFORE the session starts, so nothing owns
      // the screen yet and it is the one moment a sign-in problem is worth
      // interrupting for.
      const readinessNote = readinessMessage(account.name, readiness);
      if (readinessNote) err(readinessNote);
      // Ended while the login was being checked: the account is never put
      // to use, so it is not one the worker ran on.
      if (interruption?.exitCode != null) return { kind: 'ok', exitCode: interruption.exitCode };
      activate(account);
      // Track the account we are actually on so the editor follows it, and its
      // folder, which never ends, is brought into step with the user's files: a
      // session's first start is always one of these. Skipped for a session
      // started by a TARGETED restart switch: that move was aimed at this one
      // session and must leave the global active account and the editor where
      // they were. Consumed once, so the next ordinary start updates them again.
      if (!nextStartTargeted && !worker) {
        setActive(account.name, context.ctx);
        void moveEditorToActive(context, { session: true });
      }
      nextStartTargeted = false;
      const token = readToken(account.dir);
      tokenAccount = token !== null ? account.name : null;
      const env: Record<string, string> = token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {};
      // Watch for an operator-requested switch to a DIFFERENT, usable account.
      // Seamless (default) swaps credentials under the running process; 'restart'
      // returns the name so the child is ended and the loop resumes this conversation.
      /**
       * Two jobs that must keep running for as long as the session is alive,
       * both about not losing a login: say we are still using this account (so
       * the no-renew protection stays in force), and copy a token Claude just
       * refreshed back to the profile. Without the copy, the profile keeps the
       * token Claude's refresh already retired, and the NEXT `claude` starts on
       * a dead login and asks you to sign in.
       *
       * Deliberately separate from switchWatch: these ran inside it, and the
       * poll skips switchWatch once a cap or a switch is pending, so the session
       * went quiet exactly when it was still finishing up.
       */
      const onTick = (): void => {
        // On every tick, whatever else is going on: a visit to another account
        // ends by this clock when nothing reports it over.
        hop.tick();
        if (!current) return;
        if (touchLease(current.name, sessionDir, context.ctx)) {
          // Nothing else records that an announcement went missing, and
          // without a record the next report of an unlisted session starts
          // from a guess again.
          logEvent(`this session's announcement that it is on "${current.name}" was gone; written again`, {
            kind: 'lease-restored',
            data: { account: current.name },
          });
        }
        // The logins whose folders say they may have changed are read again
        // first, off the thread, so what these two read is the login as it is.
        void (keychainWatch?.look() ?? Promise.resolve()).then(() => {
          if (!current) return;
          mirrorSessionLoginToProfile(current);
          pullRenewedLogin(current);
        });
      };
      /** The switch this launch is waiting to make by a restart, once said. */
      let restartAwaited: string | null = null;
      /** A move in place this launch is waiting to make while its Claude holds its locks, since when, and whether that has been said. */
      let moveWaiting: { account: string; since: number; said: boolean } | null = null;
      /** Since when the move a limit makes has found its Claude's locks taken. */
      reliefWaitingSince = null;
      /** The move a limit started under the running Claude, until the limit is acted on. */
      let reliefMove: ReliefMove | null = null;
      const switchWatch = (restartBlocker: () => RestartBlocker | null): string | null => {
        // A visit to another account for one Artifact call comes first, and
        // while one is held or being prepared every other move waits for the
        // session to be back: the request stays where it is.
        if (hop.poll()) return null;
        // So does a usage limit being decided, or a move under way: the request waits for it.
        if (accountBeingDecided()) return null;
        // A request can name an account added since this session started, whose login is read first.
        if (!refreshAccounts()) return null;
        // This session's OWN request (written by `ccx use --session <pid>` or
        // `--here`) wins over the broadcast one, so a targeted switch moves
        // exactly this session and leaves the others alone. Falls back to the
        // broadcast request when there is no per-session one.
        const mineReq = readSwitchRequest(context.ctx, process.pid);
        const request = mineReq ?? readSwitchRequest(context.ctx);
        const targeted = mineReq !== null;
        const onNow = current?.name ?? account.name;
        const decision = decideSwitch(request, onNow, (name) => {
          const t = accounts.find((a) => a.name === name);
          return !!t && hasLogin(t.dir);
        });
        const consume = (): void => clearSwitchRequest(context.ctx, targeted ? process.pid : undefined);
        const target = decision.switchTo ? accounts.find((a) => a.name === decision.switchTo) : undefined;
        if (!target) {
          if (decision.consume) consume();
          return null;
        }
        if (request?.mode === 'restart') {
          consume();
          if (targeted) nextStartTargeted = true; // relaunch this one without moving global state
          return target.name; // end child, resume this conversation
        }
        // In place only by the same rule a limit's move follows. Otherwise
        // relaunch: resuming by id keeps the same conversation, and the start
        // path renews a login, or passes a token, before handing it over.
        // Asked for in place, so not at the cost of a turn, a subagent, a
        // background command or a prompt somebody is writing: the request
        // stays until nothing would be cut off (or is replaced by another),
        // which an early move and `/ccx`, asked in the middle of a turn, rely
        // on. `--now` is the way to restart at once.
        const readiness = inPlaceReadiness(target, token !== null);
        let refusal = typeof readiness === 'object' ? readiness.restart : null;
        if (readiness === 'renew') {
          // Renewed first, while this look returns at once: a later look
          // makes the move. The request stays where it is until then, so it
          // is acted on once, and the renewal is started once for it, and
          // again after a while when it did not happen.
          const renewing = switchRenewal;
          const requestAt = request?.at ?? 0;
          const forThisRequest = renewing !== null && renewing.account === target.name && renewing.requestAt === requestAt;
          if (!forThisRequest || switchRenewalDue(renewing, Date.now())) {
            startSwitchRenewal(target, requestAt, forThisRequest);
            return null;
          }
          if (renewing.result === null) return null;
          renewing.actedOn = true;
          // Something else is renewing it this moment: waited out, not restarted for.
          if (!renewing.result.ok && renewing.result.why === 'busy') return null;
          refusal =
            `"${target.name}" needs its login renewed before it can go under a running Claude, and ` +
            (renewing.result.ok ? 'it was still due after renewing it' : renewalWithheld(target, renewing.result));
        }
        if (refusal !== null) {
          const blocker = restartBlocker();
          if (blocker !== null) {
            if (restartAwaited !== target.name) {
              restartAwaited = target.name;
              notice(
                blocker.kind === 'silent' || blocker.kind === 'headless'
                  ? `${refusal}; ${blocker.why}, so it is not restarted for this (\`ccx use ${target.name} --now\` restarts it)`
                  : `${refusal}; moving it to "${target.name}" by a restart once nothing in it would be cut off (now: ${blocker.why})`,
              );
            }
            return null;
          }
          consume();
          notice(`restarting this session on "${target.name}": nothing in it is running or being typed`);
          if (targeted) nextStartTargeted = true; // relaunch this one without moving global state
          return target.name;
        }
        // Made on timers, and acted on once it has finished: the request stays
        // until then, and is taken only if it is still the one moved for.
        const from = current?.name ?? account.name;
        const consumeMovedFor = (): void => {
          const still = readSwitchRequest(context.ctx, targeted ? process.pid : undefined);
          if (still && request && still.account === request.account && still.at === request.at) consume();
        };
        const moved = (): void => {
          moveWaiting = null;
          consumeMovedFor();
          switchRenewal = null;
          // A TARGETED switch (`ccx use --here/--session`) moves only this session:
          // it must not touch the global active account or the editor pointer, which
          // belong to the default session. A broadcast switch is the old behaviour
          // and still sets both. The move swaps the login under THIS session
          // either way; only the global surfaces are gated.
          if (!targeted && !worker) {
            setActive(target.name, context.ctx);
            void moveEditorToActive(context, { session: true });
          }
          notice(
            `switching to "${target.name}" (no restart; takes effect within ~30s)`,
            switchDetail.moved(from, target.name, request?.reason ?? 'asked', targeted ? { targeted: true } : {}),
          );
          notifyAccountSwitch(target.name, 'switched in place');
        };
        const notMoved = (error: unknown): void => {
          if (!(error instanceof LoginBusy)) {
            // Rolled back: still on its account, and the request is taken, as one that cannot be honoured.
            moveWaiting = null;
            consumeMovedFor();
            logEvent(
              `could not move this session to "${target.name}" in place, so it stays on "${from}": ${thrownReason(error)}`,
              switchDetail.failed(from, target.name, request?.reason ?? 'asked'),
            );
            return;
          }
          if (error.why !== 'locks') return;
          // Its Claude is using its login: nothing was written, and the request
          // stays, for the next look to try again. Said once it has waited a while.
          const waiting = moveWaiting?.account === target.name ? moveWaiting : { account: target.name, since: Date.now(), said: false };
          moveWaiting = waiting;
          if (!waiting.said && Date.now() - waiting.since >= (context.moveLockWaitMs ?? MOVE_LOCK_WAIT_MS)) {
            waiting.said = true;
            notice(
              `the move to "${target.name}" is waiting: ` +
                (notHome ? `"${from}" did not take this session's login` : 'Claude in this session is using its login') +
                `, so this session stays on "${from}" until it ${notHome ? 'does' : 'lets go'}, and ccx moves it then`,
              switchDetail.waiting(from, target.name, request?.reason ?? 'asked'),
            );
          }
        };
        let made: Promise<void> | undefined;
        try {
          made = moveUnderClaude(target);
        } catch (error) {
          notMoved(error);
          return null;
        }
        if (made) {
          made.then(moved, notMoved).catch((error: unknown) =>
            logEvent(`could not finish switching this session to "${target.name}": ${thrownReason(error)}`),
          );
        } else {
          moved();
        }
        return null;
      };
      /**
       * A confirmed account limit, handled WITHOUT ending the session when it
       * can be. Real Claude stays on screen after a usage limit, so the account
       * under the live child is swapped to a healthy one in place and the next
       * request goes there, with no restart and no lost sub-agents. Falls back to
       * 'restart' (end and relaunch, resuming the conversation) when a model-only
       * limit is in play, when there is nowhere to move it in place, or when the
       * only move would need a model change. When every account looks out of
       * room, it is moved in place to where a relaunch would have started it
       * anyway (see reliefPlan).
       *
       * The turn the limit refused has ended, so a moved session sits at its
       * prompt until it is told to carry on. That prompt is typed into the live
       * child (see launcher/carry-on) rather than handed over by a relaunch,
       * which ends every subagent, background command and scheduled loop the
       * session has running.
       */
      const onCapConfirmed = (hit: { reason?: string; resetAt?: number }, opts: CapContext): CapDecision => {
        // Whose limit it is was settled when it was confirmed (see limitMetOn).
        // For a turn refused for the login, the account whose login it was.
        const capName = limitMetOn ?? capOwner ?? current?.name ?? account.name;
        const confirmedAt = capConfirmedAt;
        capConfirmedAt = null;

        // The login it was to move for has been replaced meanwhile: somebody
        // signed in again, or a renewal came back after the check had given up
        // on it. There is nothing left to move away from.
        const movedFor = opts.login ? loginMovedFor : null;
        if (opts.relieve && movedFor !== null && !reliefMove && current && loginReplacedSince(current, movedFor)) {
          const on = current;
          refusedLogins.moves(-1);
          limitMetOn = null;
          loginMovedFor = null;
          reliefWaitingSince = null;
          logEvent(`this session holds another login than the one just refused, so it carries on on "${on.name}" in place`, {
            kind: 'signed-out-check',
            data: { account: on.name, outcome: 'replaced' },
          });
          const prompt = carryOnWhereItIs(on);
          return { kind: 'relieved', account: on.name, ...(prompt ? { carryOn: prompt } : {}) };
        }

        const carryOn = inPlaceCarryOn(opts.login !== undefined);
        const relaunchDelivers = carryOn?.canRelaunch ?? false;
        // A session stopped on the limit, with a prompt due that cannot be typed
        // into this Claude, is relaunched as before: left in place it would sit
        // idle, exactly the stall the prompt exists to end. One whose subagent
        // met the limit has not stopped, so that is never a reason to end it.
        const relaunchForPrompt = relaunchDelivers && !opts.canType && !opts.sidechain;

        // Decide (and perform) the in-place move FIRST, so recording can key off
        // what actually happened rather than a caller's guess. Relief is possible
        // only when the caller allows it, the limit is account-wide (a model-only
        // limit leaves the account usable on other models, so the planner handles
        // it), there is a same-model destination whose login can go under
        // Claude now (renewForRelief renewed it first when it was due), and the
        // swap applies cleanly (see inPlaceReadiness for what can go under it).
        let relievedTo: Account | null = null;
        /** What to say when the move is a guess, made because every account looked out of room. */
        let anyway: string | null = null;
        // Whose limit this is, as the check found. A move starts the new
        // login's attribution afresh, but this limit was met before it, and
        // before the move it started, which has reset it by the time it is acted on.
        const unregistered = reliefMove ? reliefMove.unregistered : capUnregisteredEmail;
        if (opts.relieve && limitedModel === undefined && !relaunchForPrompt) {
          const started = reliefMove;
          if (started && !started.settled) {
            // Its move is under way: the limit is acted on once that has finished.
            capConfirmedAt = confirmedAt;
            return { kind: 'retry', afterMs: RELIEF_RETRY_MS };
          }
          reliefMove = null;
          let failure: { error: unknown } | null = started?.failure ?? null;
          if (started && !failure) {
            relievedTo = started.to;
            anyway = started.anyway;
            reliefWaitingSince = null;
          }
          let next: ReturnType<typeof reliefPlan> = null;
          if (!started) {
            try {
              next = reliefPlan(capName, token !== null, false);
            } catch (error) {
              // Relaunched instead, as when there is nowhere to move it in place.
              logEvent(`could not work out where to move this session in place: ${thrownReason(error)}`, {
                kind: 'cap-relief-failed',
                data: { from: capName },
              });
            }
          }
          if (next) {
            const mine: ReliefMove = { to: next.account, anyway: next.anyway, unregistered, settled: false, failure: null };
            try {
              // A seamless swap under the live child, which updates `current` once it has finished.
              const made = moveUnderClaude(next.account);
              if (made) {
                reliefMove = mine;
                made.then(
                  () => {
                    mine.settled = true;
                  },
                  (error: unknown) => {
                    mine.failure = { error };
                    mine.settled = true;
                  },
                );
                capConfirmedAt = confirmedAt;
                // Asked again at once: with no Keychain to wait on (Linux, Windows) it has finished by then.
                return { kind: 'retry', afterMs: 0 };
              }
              relievedTo = next.account;
              anyway = next.anyway;
              reliefWaitingSince = null;
            } catch (error) {
              failure = { error };
            }
          }
          if (failure) {
            // A swap that could not be applied must not strand the child on a
            // half-changed account: fall through to the restart path.
            relievedTo = null;
            if (failure.error instanceof LoginBusy) {
              // Its Claude holds a lock the move waits for, as while it renews
              // its login: asked again shortly, still undecided meanwhile, and
              // relaunched instead once that has gone on too long.
              const now = Date.now();
              reliefWaitingSince ??= now;
              // Or ccx holds it itself, renewing the login: waited out, since the
              // session either stays with what that brings or leaves it saved.
              if (renewalsHere.size > 0 || now - reliefWaitingSince < (context.moveLockWaitMs ?? MOVE_LOCK_WAIT_MS)) {
                capConfirmedAt = confirmedAt;
                return { kind: 'retry', afterMs: RELIEF_RETRY_MS };
              }
            }
            reliefWaitingSince = null;
          }
        } else {
          reliefMove = null;
        }

        // ONE path records each cap. Record HERE only when there will be no
        // `capped` outcome to record it: a completed in-place relief (the child
        // keeps running), or a manual switch that preempted relief (the outcome
        // resolves as a plain switch). Otherwise the caller confirms the cap and
        // the swap loop's markCapped records it, so recording here too would fire
        // recordCap twice (a duplicate event, and worse, a second call can cap the
        // believed account after the first cleared the unregistered-identity
        // guard). limitedModel/limitedResetAt scope it to a model when model-only.
        // A login refused is no limit: the token endpoint's refusal is already
        // written down where rotation looks, and an unanswered one is not to be.
        if (!opts.login && (relievedTo !== null || opts.switching)) {
          capUnregisteredEmail = unregistered;
          // From the session's poll, which relays Claude's terminal.
          recordCap(capName, hit.reason ?? 'usage cap', hit.resetAt, { blocking: false });
          // Said about the login the session had; the one it has now is new.
          if (relievedTo !== null) capUnregisteredEmail = null;
        }

        if (relievedTo === null) {
          if (opts.sidechain) {
            // Nothing is done on a subagent's refusal but the move in place.
            // Unless a switch already under way owns what happens next (it was
            // recorded above), nothing is recorded either: the main thread
            // meets the same limit at its next request, and that refusal is the
            // one acted on and written down, once. What this check learned
            // about a model belongs to the subagent, which may not be on the
            // main thread's.
            limitedModel = undefined;
            limitedResetAt = undefined;
            limitMetOn = null;
            return { kind: 'left' };
          }
          if (opts.relieve && limitedModel === undefined && relaunchForPrompt) {
            logEvent(
              'relaunching instead of relieving in place: the carry-on prompt cannot be typed into this Claude',
              { kind: 'resume-prompt', data: { from: capName, relaunch: true } },
            );
          }
          return { kind: 'restart' };
        }

        // Acted on, here: what the session is on from now is its own.
        limitMetOn = null;
        // Auto-rotation, not a targeted user switch: the global active account
        // and the editor pointer SHOULD follow, same as the swap loop's own moves.
        if (!worker) {
          setActive(relievedTo.name, context.ctx);
          void moveEditorToActive(context, { session: true });
        }
        const why =
          opts.login === 'finished'
            ? `"${capName}" was signed out`
            : opts.login === 'unknown'
              ? `ccx could not tell whether the "${capName}" login works`
              : `"${capName}" hit its limit`;
        notice(
          anyway !== null
            ? `${why}, and ${anyway}`
            : `${why}; moved this session to "${relievedTo.name}" in place (no restart)`,
        );
        notifyAccountSwitch(relievedTo.name, 'switched in place');
        logEvent(
          opts.login
            ? `moved this session in place after a turn refused for its login: ${capName} -> ${relievedTo.name}`
            : `seamless cap relief: ${capName} -> ${relievedTo.name}`,
          {
            kind: 'cap-relief',
            data: {
              from: capName,
              to: relievedTo.name,
              ...(opts.login ? { login: opts.login } : {}),
              ...(anyway !== null ? { everyAccountLookedOut: true } : {}),
              ...(opts.sidechain ? { metBy: 'subagent' } : {}),
            },
          },
        );
        // Handed over even when this Claude cannot be typed into. A session
        // moved on a subagent's refusal has not stopped, but its main thread
        // can still be refused by a request already on its way, and then it is
        // stalled with nothing to tell it so: the prompt is what gets it
        // relaunched in that case.
        if (carryOn === null) return { kind: 'relieved', account: relievedTo.name };
        return { kind: 'relieved', account: relievedTo.name, carryOn };
      };
      /** What became of a prompt typed into the live session, for `ccx history`. */
      const onCarryOn = (event: CarryOnEvent): void => {
        const on = current?.name ?? account.name;
        const message =
          event.kind === 'typed'
            ? 'typed the carry-on prompt into the live session'
            : event.kind === 'dismissed'
              ? "closed Claude's usage-limit menu, which the move made moot, so the carry-on prompt can be typed"
              : event.kind === 'refused'
              ? 'the turn was refused again after the move; Claude may still be on the login it had'
              : event.kind === 'relaunch'
                ? `relaunching to hand the carry-on prompt over: ${event.why}`
                : event.outcome === 'delivered'
                  ? 'the session took the carry-on prompt in place and carried on'
                  : `carry-on prompt dropped: ${event.why}`;
        logEvent(message, {
          kind: 'carry-on',
          data: { step: event.kind === 'done' ? event.outcome : event.kind, account: on },
        });
      };
      const base = {
        claude,
        configDir: sessionDir,
        env,
        switchWatch,
        onTick,
        verifyCap,
        verifySignedOut: checkSignedOut,
        limitGate,
        onCapConfirmed,
        onCarryOn,
        onExited: sayIfStillWaiting,
        currentAccount: () => current?.name ?? account.name,
        ...(context.blockedWatch ? { blockedWatch: context.blockedWatch } : {}),
        ...(context.carryOn ? { carryOnTiming: context.carryOn } : {}),
        ...(context.idleBeforeRestartMs !== undefined ? { idleBeforeRestartMs: context.idleBeforeRestartMs } : {}),
        ...(context.refuteBackoffMs !== undefined ? { refuteBackoffMs: context.refuteBackoffMs } : {}),
        ...(terminalInput ? { input: terminalInput } : {}),
        ...(runOptions?.ignoreLimits ? { ignoreLimits: nowhereToGo } : {}),
        ...(debugLog ? { debugLog } : {}),
        // Claude's own record of which conversation the child is in, kept
        // where `conversationId()` reads first. It is what keeps a swap in the
        // conversation actually on screen after `/clear` or `/resume`, and for
        // a run started with `--continue` or the picker, where ccx never knew.
        // A newer ccx installed meanwhile takes over once Claude is idle.
        handoverWhenIdle: () => {
          refreshSettings();
          return newerToFollow(context) !== null;
        },
        onConversation: (id: string) => {
          liveConversationId = id;
          rememberReport(sessionDir, { id });
        },
      };
      /**
       * One run of Claude on this account: in a terminal, or headless for a
       * worker, whose output goes to the caller and whose brief, when it is too
       * long for a command line, goes in by standard input.
       */
      const launchChild = (childArgs: string[], stdin?: string): Promise<SessionOutcome> => {
        // Which conversation this launch is in, kept in this session's own
        // folder for another session deciding a limit on it (session/other-writers);
        // Claude's own word replaces it as it comes. A fork's is not known
        // until Claude says it.
        const launched = forksConversation(childArgs) ? null : conversationIdIn(childArgs);
        if (launched) rememberReport(sessionDir, { id: launched });
        launchedAt = Date.now();
        if (!worker) return runPtySession({ ...base, args: childArgs });
        // Ended: nothing starts, and what the last launch printed stays as it was.
        if (interruption?.exitCode != null) {
          return Promise.resolve({ kind: 'ok', exitCode: interruption.exitCode });
        }
        worker.onLaunch(conversationIdIn(childArgs));
        return runHeadlessSession({
          claude,
          args: childArgs,
          configDir: sessionDir,
          env,
          switchWatch,
          onTick,
          verifyCap,
          verifySignedOut: checkSignedOut,
          limitGate,
          ...(runOptions?.ignoreLimits ? { ignoreLimits: nowhereToGo } : {}),
          ...(stdin !== undefined ? { stdin } : {}),
          ...(interruption ? { interruption } : {}),
          onStdout: worker.onStdout,
          onStderr: worker.onStderr,
        });
      };
      /**
       * One run of Claude, and the session back on its own account when it
       * ends, before anything reads which account that is: what the run ended
       * on must never be put down to an account it was only visiting.
       */
      /** Every name the editor's Claude knows its folder's Keychain item by, or none when it has no folder. */
      const editorSpellings = (): string[] => {
        try {
          return isEditorFolder(context.ctx) ? editorFolderLogin(context.ctx).spellings : [];
        } catch {
          return [];
        }
      };
      const runChild = async (childArgs: string[], stdin?: string): Promise<SessionOutcome> => {
        // While Claude runs, ccx reads the Keychain only off this thread, which
        // relays its terminal, and only where a folder says a login may have
        // changed (accounts/keychain-view): every login this session reads is
        // read first, before Claude starts.
        const watch = watchKeychain();
        try {
          // Kept however long nothing asks about one, so a decision made later never reads one on this thread.
          const dirs = [sessionDir, ...accounts.map((a) => a.dir), ...editorSpellings()];
          await watch.watch(dirs, { pinned: true });
          watchedDirs = new Set(dirs);
          keychainWatch = watch;
          return await launchChild(childArgs, stdin);
        } finally {
          // A move under way finishes before anything after Claude acts on the account.
          while (moving) await moving;
          // So does a renewal that writes into this session's folder: the next
          // launch may put another account's login there.
          await allFinished(renewalsHere);
          stopSaying();
          watch.stop();
          if (keychainWatch === watch) keychainWatch = null;
          capConfirmedAt = null;
          hop.childEnded();
        }
      };
      /** A worker's brief on a launch: as Claude's prompt, or by standard input when too long. */
      const withBrief = (launch: string[]): { args: string[]; stdin?: string } => {
        if (!worker) return { args: launch };
        const placed = worker.brief.length <= START_PROMPT_MAX_CHARS ? withResumePrompt(launch, worker.brief) : null;
        return placed?.applied ? { args: placed.args } : { args: launch, stdin: worker.brief };
      };
      // A relaunch after a swap resumes this run's own conversation by id.
      // `--continue` was "the most recent one in this directory", which is a
      // different conversation entirely whenever two sessions share a project.
      const launchArgs = isContinue ? relaunchArgs(args, conversationId()) : args;
      // Between two runs of Claude, nothing is writing either file: hand back
      // what the last one changed now, rather than only when the session ends,
      // and start the next one from the user's settings as they are now.
      if (isContinue) resyncSession(sessionDir, context.ctx);

      // A newer ccx installed while this one ran takes the session over HERE,
      // where Claude is being relaunched anyway: the same conversation, on the
      // account this relaunch chose, saying what this relaunch would have said.
      // The run ends normally and the newer ccx is started after it (below).
      refreshSettings();
      const newer = isContinue && !worker ? newerToFollow(context) : null;
      if (newer) {
        handoverPlan = {
          ...newer,
          account: account.name,
          claudeArgs: chosenModel ? withModel(launchArgs, chosenModel) : launchArgs,
          startPrompt: relaunchPrompt()?.prompt ?? null,
        };
        return { kind: 'ok', exitCode: 0 };
      }

      // Not printed: which account you are on shows in Claude's status line
      // (`ccx statusline`) and in the terminal title, and a line per session
      // start was the most frequent of the [ccx] messages cluttering the screen.
      logEvent(`session on ${account.name}`, switchDetail.sessionStart(account.name, isContinue));
      // Claude owns the screen from here, so tell the operator through the
      // terminal itself (a notification / title change draws nothing).
      notifyAccountSwitch(account.name, isContinue ? 'continued here' : 'session start');
      // From here until it returns, the screen belongs to Claude, so anything
      // ccx has to say goes through `notice` rather than onto the screen.
      if (!worker) takeScreen(true);
      try {
        // The chosen model is applied here, and stays applied for later
        // rotations in this run: once Fable is gone it does not come back
        // within a session, so re-checking it every time would only churn.
        const modelArgs = chosenModel ? withModel(launchArgs, chosenModel) : launchArgs;
        // The prompt this session armed for coming back, read fresh at every
        // relaunch so arming it mid-run counts. Added LAST, after the model, and
        // to this resume only: `modelArgs` stays prompt-free because the fresh
        // start below reuses it, and a brand-new conversation must not be handed
        // an instruction written for the one that could not be resumed.
        let runArgs = modelArgs;
        /** The prompt this launch was given, so a copy made again below gets it too. */
        let appliedPrompt: string | null = null;
        /** A worker's brief by standard input, on its first launch only. */
        let firstStdin: string | undefined;
        if (worker && !isContinue) {
          const briefed = withBrief(modelArgs);
          runArgs = briefed.args;
          firstStdin = briefed.stdin;
        } else if (isContinue) {
          const carryOn = relaunchPrompt();
          if (carryOn) {
            const placed = withResumePrompt(modelArgs, carryOn.prompt);
            runArgs = placed.args;
            if (placed.applied) appliedPrompt = carryOn.prompt;
            logEvent(
              placed.applied
                ? carryOn.source === 'armed'
                  ? 'relaunched with the resume prompt this session armed'
                  : 'relaunched with the default resume prompt, so it carries on'
                : `resume prompt not used: ${placed.reason}`,
              {
                kind: 'resume-prompt',
                data: { applied: placed.applied, chars: carryOn.prompt.length, source: carryOn.source },
              },
            );
          }
        } else if (pendingStart !== null || (startPrompt !== null && startsByResuming(modelArgs))) {
          // A start prompt of its own (a message held back from Desktop) goes
          // on the first launch, whatever it starts. The armed one only when
          // that launch picks a conversation up, which is exactly the moment it
          // is for; after that it is for the swaps.
          const first = pendingStart ?? (startPrompt as string);
          const placed = withResumePrompt(modelArgs, first);
          runArgs = placed.args;
          if (placed.applied) appliedPrompt = first;
          logEvent(
            placed.applied
              ? 'started with the prompt this run was given'
              : `start prompt not used: ${placed.reason}`,
            { kind: 'resume-prompt', data: { applied: placed.applied, chars: first.length, atStart: true } },
          );
        }
        let outcome = await runChild(runArgs, firstStdin);
        // Ended idle for a newer ccx: it resumes the conversation as it was,
        // with nothing to say, since nothing was interrupted.
        if (outcome.handover) {
          const ready = newerToFollow(context);
          if (ready) {
            handoverPlan = {
              ...ready,
              account: (current ?? account).name,
              claudeArgs: chosenModel
                ? withModel(relaunchArgs(args, conversationId()), chosenModel)
                : relaunchArgs(args, conversationId()),
              startPrompt: null,
            };
            return outcome;
          }
          // Gone again between the check and now: carry on here as if relaunched.
          return { kind: 'switch', exitCode: 0, switchTo: (current ?? account).name };
        }
        // Taken by this launch, unless it found nothing to resume (below).
        const carried = pendingStart;
        pendingStart = null;
        // A fork swapped before its first message: the copy is only saved with
        // that message, so there is nothing under its name to resume yet. Copy
        // it again under the same name rather than starting empty, which would
        // throw away the whole conversation it was copied from.
        if (outcome.kind === 'no-conversation' && isContinue && forkLaunch && conversationId() === forkLaunch.id) {
          notice('the copy of this conversation was never saved; copying it again');
          const again = chosenModel ? withModel(forkLaunch.args, chosenModel) : forkLaunch.args;
          outcome = await runChild(appliedPrompt !== null ? withResumePrompt(again, appliedPrompt).args : again);
        }
        // If we tried to resume but the new account has no saved conversation,
        // start a fresh session on it instead of dead-ending.
        if (outcome.kind === 'no-conversation') {
          notice('no conversation to resume on this account; starting fresh');
          // modelArgs, not args: this account was chosen for its room on the
          // CHOSEN model, so a fresh start on the old one would walk straight
          // back into the limit we just rotated away from. And drop the resume
          // flag the operator may have typed, or "fresh" would just repeat the
          // resume that found nothing.
          // The new conversation is NAMED, not just started. The id this run was
          // carrying has just been shown to lead nowhere, so leaving it in place
          // would have every later swap resume that same dead id, fail, and
          // start over, losing the conversation on every single swap.
          const fresh = freshStartArgs(modelArgs);
          plannedConversationId = fresh.id;
          // And the live one, which is read before both and still names the id
          // that has just been shown to lead nowhere.
          liveConversationId = fresh.id;
          // Overwrite the RECORDED id as well, not just the planned one. The
          // recording is read first (it is normally the more accurate of the
          // two), and it still holds the id that just failed to resume, so a
          // swap arriving before the new session's first status line would
          // resume that dead id all over again.
          rememberReport(sessionDir, { id: fresh.id });
          // The armed prompt was written for the conversation that is gone; a
          // held message was not, and dropping it here would lose it outright.
          // A worker's task starts over in the new conversation, brief and all.
          if (worker) {
            const briefed = withBrief(fresh.args);
            return await runChild(briefed.args, briefed.stdin);
          }
          return await runChild(carried !== null ? withResumePrompt(fresh.args, carried).args : fresh.args);
        }
        // A model-scoped limit is remembered against THIS ACCOUNT and handed
        // back to the swap loop, which asks the planner what to do next. It
        // used to be answered here instead, by switching model on the spot,
        // and that answer fired before rotation ever got to choose: running
        // out of Fable on one account moved the whole run to Opus while
        // another account still had Fable. One decision, one place.
        // A hold measured NOTHING, so it must not leave a model claim behind.
        // Inheriting whatever `limitedModel` happened to hold would scope the
        // hold to a model no probe confirmed, leaving the account selectable
        // for everything else and the session parked exactly where it was
        // stuck; and `spentThisRun` would tell the planner that pairing is
        // spent on evidence nobody gathered.
        if (outcome.kind === 'capped' && outcome.unproven) {
          limitedModel = undefined;
          return outcome;
        }
        if (outcome.kind === 'capped' && limitedModel) {
          spentThisRun.add(spentKey(capOwner ?? current?.name ?? account.name, limitedModel));
        }
        return withCapScope(outcome);
      } finally {
        if (!worker) takeScreen(false);
      }
    },
    markCapped: (accountName, reason, resetAt) => recordCap(accountName, reason, resetAt),
    notify: (m) => {
      // NOT stderr: Claude owns the screen while a session runs, so writing
      // there scribbles over the interface. The terminal notification draws
      // nothing, and `ccx history` keeps the record.
      notifyTerminal(`ccx: ${m}`);
      logEvent(m);
    },
    // The ending, which is the opposite situation: no session is running, so
    // the screen is ours and staying quiet tells the operator nothing.
    report: (m) => {
      logEvent(m);
      // Never onto a screen Claude is drawing on: the words land inside its
      // input box looking like something the operator typed, which reads as a
      // live refusal of a session that is in fact running. Held rather than
      // dropped, so it still gets said the moment the terminal comes back.
      screen.say(`ccx: ${m}`);
    },
    knownCappedAccounts: () => [...cappedNames(loadLedger(context.ctx), Date.now())],
  });

  // No more sessions will run: stop watching usage and restore the terminal.
  proactive.stop();
  usageWatch.stop();
  for (const timer of loginRechecks.values()) clearTimeout(timer);
  // Drop this session's own per-session switch request so it cannot outlive the
  // run and be read by a later session that reuses this pid. Startup clears it
  // too; this just keeps the folder from collecting files between runs.
  clearSwitchRequest(context.ctx, process.pid);
  if (worker) releaseClaim(context.ctx);
  terminalInput?.close();
  // Claude has stopped: what it changed in this session's settings and state
  // goes back to the user's own files, where plain `claude` reads them. What
  // cannot go back yet stays in the session folder, and the next ccx start
  // tries again, or keeps it in rescued/ before the folder goes (sweep).
  if (!returnSessionChanges(sessionDir, context.ctx)) {
    const m =
      "this session's changes to your Claude settings could not be saved into ~/.claude yet " +
      `(is settings.json valid JSON?). They are kept in ${sessionDir}, and the next ccx start saves them, ` +
      'or keeps them in ~/.claude-auto-switch/rescued/.';
    logEvent(m, { kind: 'write-back-failed' });
    screen.say(`ccx: ${m}`);
  }
  // The last write of the run: put the child's terminal modes back once more
  // (a flush that landed after the per-session reset can have switched them
  // back on) and say anything still held. After this the shell has the
  // terminal, and it must not be receiving mouse reports as typed text.
  screen.runEnding();
  // On exit, save any refreshed credential back to its account. The session's
  // copy is deliberately LEFT in place: removing it makes anything that looks at
  // this session afterwards report "not logged in", which sends you chasing a
  // sign-in problem that does not exist. The same token already lives in the
  // account folder with the same permissions, so removing it protected nothing.
  // Save the login back, THEN stop protecting it. The other order leaves a window
  // where a renewer rotates the profile and the save then overwrites it with the
  // session's older token, destroying the login it just renewed.
  // The save writes this session's login over its account's, so a renewal
  // kept when its save failed goes in first, this session's own and its
  // account's, and a renewal its account's folder holds that this session's
  // login lacks is pulled in, as a tick would: a usage refresh may have saved
  // one there since the last. A signed-out session saves nothing over it.
  await lastPull;
  await allFinished(renewalsUnderWay);
  stopSaying();
  await takeUpRenewal(sessionDir, { ctx: context.ctx });
  // Set only inside callbacks, which the compiler does not see, so it would
  // take `current` for the null it started as.
  const endingOn = current as Account | null;
  if (endingOn) {
    await takeUpKeptRenewals(accounts, context.ctx, { only: endingOn.name });
    if (hasUsableLogin(sessionDir)) {
      await pullProfileIntoSessionAsync(endingOn, sessionDir, context.ctx).catch(() => undefined);
    }
  }
  finishWithLease(announced, {
    saveBack: () => {
      if (!current) return;
      saveBack(current, undefined, undefined, 'park');
      runBlocking(isHomeSteps(current, keychainBlocking));
    },
    releaseLease: (name) => releaseLease(name, context.ctx),
  });
  if (handoverPlan) {
    const armed = readResumePrompt(sessionDir);
    return handOverTo(handoverPlan, armed.armed ? armed.prompt : null, logEvent, err);
  }
  return exitCode;
}

/**
 * Start the newer ccx in this terminal, on this conversation, and wait for it.
 * Everything here has been let go already (the terminal, the lease, the login
 * saved back), so the newer one owns the session from its first line. It is
 * handed the prompt this session armed, and what this relaunch would have said.
 */
function handOverTo(
  plan: { version: string; cli: string; account: string; claudeArgs: string[]; startPrompt: string | null },
  armed: string | null,
  logEvent: (m: string, detail?: EventDetail) => void,
  err: (m: string) => void,
): number {
  logEvent(`moving this session to ccx ${plan.version}, installed while it ran`, {
    kind: 'update',
    data: { to: plan.version, account: plan.account },
  });
  // spawnSync holds this thread until the newer ccx ends, hours from now, so
  // nothing still waiting for a lock would be written meanwhile.
  flushPendingLedgerChanges();
  flushQueuedEvents();
  const result = spawnSync(
    process.execPath,
    [
      plan.cli,
      'run',
      '--account',
      plan.account,
      ...(armed ? ['--resume-prompt', armed] : []),
      ...(plan.startPrompt ? ['--start-prompt', plan.startPrompt] : []),
      '--',
      ...plan.claudeArgs,
    ],
    { stdio: 'inherit' },
  );
  if (result.error) {
    err(`ccx: could not start ccx ${plan.version} (${result.error.message}); claude --resume picks this conversation up`);
    return 1;
  }
  return result.status ?? 1;
}
