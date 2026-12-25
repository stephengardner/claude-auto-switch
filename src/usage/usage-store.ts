import path from 'node:path';
import { z } from 'zod';
import { configHome, type PathCtx } from '../config/paths.js';
import { readJsonFile, writeJsonFile } from '../util/fs-json.js';
import { hasWorkingLogin } from '../accounts/account-login.js';
import { logCredentialEvent, needsLoginReason, type WrittenCredentialReason } from '../accounts/credential-log.js';
import { renewalWouldBreakOthers, carryTargets } from '../accounts/duplicate-guard.js';
import { sessionIdentityEmail } from '../accounts/credential-vault.js';
import { renewAndCarry } from '../accounts/shared-login.js';
import { liveLeases, type LeaseOptions, type SessionLease } from '../session/lease.js';
import { probeUsage, type LimitProbeResult } from './limit-probe.js';
import { learnWindowCost } from './runway.js';
import {
  refreshCredentialIfExpired,
  renewalIsDue,
  expiredLongerThan,
  takeUpRenewal,
  type RefreshOutcome,
} from './oauth-refresh.js';
import { hasKeptRenewal } from '../accounts/kept-renewal.js';
import { editorPointerAccount } from '../editor/junction.js';
import { takeUpEditorRenewal } from '../editor/folder.js';
import { retryEditorCarries } from '../editor/folder-login.js';
import { isOnHold, reportFinishedLogin } from '../accounts/login-check.js';

/**
 * Cached per-account subscription usage (5h/7d utilization + resets), fetched
 * from the unified rate-limit headers with one minimal request per account.
 * Cached with a TTL so the dashboard can render usage every tick while the
 * network is touched at most once per account per TTL window.
 */

// Every object here keeps fields this version does not know (see EntrySchema).
const ModelSchema = z
  .object({
    name: z.string(),
    utilization: z.number(),
    resetsAt: z.number().nullable().optional(),
  })
  .passthrough();
const EntrySchema = z.object({
  fiveHour: z.number().nullable(),
  /**
   * The account has no 5-hour limit, only weekly ones (a verified Ultra
   * account). Kept apart from `fiveHour: null`, which only says no number was
   * read: the one is a fact about the account, the other a gap in what ccx knows.
   */
  noFiveHourLimit: z.boolean().optional(),
  sevenDay: z.number().nullable(),
  fiveHourReset: z.number().nullable(),
  sevenDayReset: z.number().nullable(),
  /** Per-model weekly windows (Fable, ...). */
  models: z.array(ModelSchema).optional(),
  /** When this entry was last fetched or tried (epoch ms). */
  at: z.number(),
  /**
   * When these numbers were last read successfully (epoch ms). A failed read
   * keeps the old numbers and moves `at` on, so `at` cannot say how old they
   * are; this moves only with a reading. Absent until a reading by a ccx that
   * writes it.
   */
  readAt: z.number().optional(),
  /**
   * The numbers `readAt` belongs to (readingKey). 2.6.32 to 2.6.34 keep both as fields
   * they do not know while writing numbers of their own beside them, so a time
   * whose numbers no longer match is one nobody can vouch for, and reads as
   * unknown rather than as the time of numbers it never saw.
   */
  readFor: z.string().optional(),
  /**
   * What one full 5-hour window costs the week on this account, learned from
   * its own readings (see learnWindowCost). Absent until the first measurement.
   */
  windowCost: z.number().nullable().optional(),
  /** The reading the current window-cost measurement started from. */
  costAnchor: z
    .object({
      fiveHour: z.number(),
      sevenDay: z.number(),
      fiveHourReset: z.number().nullable(),
      sevenDayReset: z.number().nullable(),
    })
    .passthrough()
    .nullable()
    .optional(),
})
  // Kept through this version's writes when a newer ccx added it: an older
  // ccx dropping `noFiveHourLimit` on every rewrite is what kept 2.6.30's
  // "no limit" off the screen while sessions started before it ran.
  .passthrough();
const SnapshotSchema = z.object({ accounts: z.record(z.string(), EntrySchema) }).passthrough();

export type UsageEntry = z.infer<typeof EntrySchema>;

/** The fields of an entry this version writes itself. */
const KNOWN_FIELDS: ReadonlySet<string> = new Set(Object.keys(EntrySchema.shape));

/**
 * What a newer ccx put on an entry that this one does not know, to keep beside
 * a reading this one makes. Only unknown fields: a known one the new reading
 * leaves out (a cleared `noFiveHourLimit`) is meant to go.
 */
function unknownFields(entry: UsageEntry | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(entry ?? {}).filter(([key]) => !KNOWN_FIELDS.has(key)));
}
export type UsageSnapshot = z.infer<typeof SnapshotSchema>;

/**
 * The numbers one reading gave, as one string, kept beside its `readAt`
 * (`readFor`) so the time can be told apart from numbers it does not belong to.
 */
export function readingKey(entry: {
  fiveHour: number | null;
  sevenDay: number | null;
  fiveHourReset?: number | null;
  sevenDayReset?: number | null;
  models?: Array<{ name: string; utilization: number; resetsAt?: number | null }> | null;
}): string {
  return JSON.stringify([
    entry.fiveHour,
    entry.sevenDay,
    entry.fiveHourReset ?? null,
    entry.sevenDayReset ?? null,
    (entry.models ?? []).map((m) => [m.name, m.utilization, m.resetsAt ?? null]),
  ]);
}

/** When `entry`'s numbers were read, when its record can say so; null otherwise. */
export function lastReadAt(entry: UsageEntry): number | null {
  return typeof entry.readAt === 'number' && entry.readFor === readingKey(entry) ? entry.readAt : null;
}

const FILENAME = 'usage-snapshot.json';
export const USAGE_TTL_MS = 5 * 60_000;
/**
 * How long a login must have been expired before ccx will renew one that shares
 * its token with the profile the editor is pointed at. A running Claude
 * refreshes within minutes, so half an hour of nothing means nothing is holding it.
 */
const EDITOR_IDLE_GRACE_MS = 30 * 60_000;

function snapshotPath(c: PathCtx = {}): string {
  return path.join(configHome(c), FILENAME);
}

/** The cached snapshot; malformed or absent reads as empty (never throws). */
export function readUsageSnapshot(c: PathCtx = {}): UsageSnapshot {
  try {
    return readJsonFile(snapshotPath(c), SnapshotSchema) ?? { accounts: {} };
  } catch {
    return { accounts: {} };
  }
}

/**
 * Persist a snapshot. Exported so renaming an account can move its numbers with
 * it; without that, a rename looks like the usage history was thrown away.
 */
export function writeUsageSnapshot(snapshot: UsageSnapshot, c: PathCtx = {}): void {
  try {
    writeJsonFile(snapshotPath(c), snapshot);
  } catch {
    /* the cache is a convenience, never a hard failure */
  }
}

/**
 * Drop what is stored for an account name, when that name stops meaning the
 * login the numbers were read for: the account was removed, or a new one was
 * added under a name an old one left behind. Without it the new account starts
 * from the old one's numbers, and a recorded "no 5-hour limit" in particular
 * stands through every read that cannot tell.
 */
export function forgetUsage(name: string, c: PathCtx = {}): void {
  const snapshot = readUsageSnapshot(c);
  if (!snapshot.accounts[name]) return;
  delete snapshot.accounts[name];
  writeUsageSnapshot(snapshot, c);
}

/**
 * How old the stored snapshot is, judged by its NEWEST entry; Infinity when
 * there is nothing. The newest entry rather than the oldest, because one
 * account that could not be probed (signed out, rate-limited) must not make a
 * fresh snapshot read as ancient and trigger refreshes that cannot help it.
 */
export function snapshotAgeMs(c: PathCtx = {}, now: () => number = () => Date.now()): number {
  const stamps = Object.values(readUsageSnapshot(c).accounts)
    .map((entry) => entry.at)
    .filter((at): at is number => typeof at === 'number' && Number.isFinite(at));
  if (stamps.length === 0) return Infinity;
  return Math.max(0, now() - Math.max(...stamps));
}

/**
 * Whose stored login answers for this account's usage.
 *
 * A running Claude keeps its own copy of the login fresher than the profile's,
 * so a leased account is normally read from the session directory. That is only
 * right while the session is signed in AS this account.
 *
 * Sessions used to share one directory, so the login sitting in it belonged to
 * whichever account started last, and reading it filed THAT account's usage
 * under this one. Measured here: an account with 21% of its week used and 35%
 * of its Fable was recorded at 57% with Fable spent, and then routed around as
 * out of room while its own numbers said it was fine.
 *
 * Only falls back on positive evidence of a mismatch. An identity nobody has
 * recorded is not a mismatch, and refusing the session copy then would give a
 * staler answer for no reason.
 */
export function usageCredentialDir(
  account: { dir: string; email?: string },
  leaseConfigDir: string | undefined,
): string {
  if (!leaseConfigDir) return account.dir;
  const runningAs = sessionIdentityEmail(leaseConfigDir);
  const shouldBe = sessionIdentityEmail(account.dir) ?? account.email ?? null;
  if (runningAs === null || shouldBe === null) return leaseConfigDir;
  return runningAs.toLowerCase() === shouldBe.toLowerCase() ? leaseConfigDir : account.dir;
}

export interface RefreshableAccount {
  name: string;
  dir: string;
  /**
   * Who this profile is registered for. Carried so the sibling check can tell a
   * genuine duplicate of ONE account from two different accounts that have
   * ended up holding the same token, and only copy a renewal across the first.
   */
  email?: string;
}

export interface RefreshUsageOptions {
  maxAgeMs?: number;
  now?: () => number;
  /** Injected in tests; defaults to the real API probe. */
  probe?: (credentialsFile: string) => Promise<LimitProbeResult>;
  /** Delay between account fetches, to stay inside the endpoint's budget. */
  gapMs?: number;
  /** Injected in tests: how "is a session using this account" is answered. */
  leaseOptions?: LeaseOptions;
  /**
   * Renew an account's token before reading its usage. An account you are not
   * using goes stale within hours, and a stale token cannot report usage, which
   * would hide exactly the accounts rotation wants to move to.
   *
   * `rejected`: the fingerprint of an access token the usage endpoint just
   * turned away, for a renewal made because of that rather than its expiry.
   */
  renew?: (accountDir: string, rejected?: string) => Promise<RefreshOutcome>;
}

/**
 * Sleep between fetches. Deliberately NOT unref'd: this runs inside an awaited
 * refresh, and an unref'd timer lets the process exit mid-refresh (which shows
 * up as a command that prints nothing at all).
 */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** How one account's login fared when ccx tried to renew it as an idle one. */
export interface IdleRenewal {
  /** Why it was left alone, when renewing it would have ended a login something is using. */
  refusal: string | null;
  renewal: RefreshOutcome;
  /** The profiles sharing the login that were given the renewed one. */
  carried: string[];
  /** The running session holding this login, or one that shares it, when there is one. */
  lease: SessionLease | undefined;
}

export interface IdleRenewalOptions {
  leaseOptions?: LeaseOptions;
  renew?: (accountDir: string) => Promise<RefreshOutcome>;
  /** The account the editor points at, when the caller has already looked. */
  editorAccount?: string | null;
  /** Injected in tests: the API lookup of who a login belongs to (editor/folder takeUpEditorRenewal). */
  lookupOwner?: (dir: string) => Promise<string | null>;
}

/**
 * Renew one account's login if it is due and nothing is using it, carry the
 * renewal to the profiles that share it, and write down what happened. The
 * one way ccx renews a login no session of its own is on: the usage refresh
 * goes through here for every account, and so does a session about to visit
 * an account for one call.
 */
export async function renewIdleLogin(
  account: RefreshableAccount,
  accounts: RefreshableAccount[],
  c: PathCtx = {},
  options: IdleRenewalOptions = {},
): Promise<IdleRenewal> {
  const renew = options.renew ?? ((accountDir: string) => refreshCredentialIfExpired(accountDir, { ctx: c }));
  const editorAccount =
    options.editorAccount !== undefined ? options.editorAccount : editorPointerAccount(accounts, c);
  // The editor's own folder may hold a newer copy of this login than the
  // profile, renewed there by its Claude: it comes home first, since renewing
  // the profile's would spend a token that renewal has already retired.
  const editorCopy = await takeUpEditorRenewal(c, {
    account: account.name,
    ...(options.lookupOwner ? { lookupOwner: options.lookupOwner } : {}),
  });

  // Two reasons never to renew, both of which END a login rather than
  // refreshing it. In both cases only the RENEWAL is skipped, not the
  // account: reading usage does not need us to renew anything, so the
  // numbers still update and the entry still gets stamped. The reason is
  // recorded only when a renewal was actually due, otherwise every refresh
  // would append the same line forever.

  const siblings = renewalWouldBreakOthers(account, accounts);
  // A profile sharing this login is only a reason to refuse when a SESSION
  // is using it. Refusing whenever a sibling existed was symmetric, so for
  // a duplicated account neither half was ever renewed here: both tokens
  // expired, their usage became unreadable, and the rotation policy went
  // blind on exactly the accounts it was meant to choose between. The
  // renewal is carried across to them instead.
  // The profile the editor is pointed at may be renewed here. The editor's
  // Claude renews its login under <pointer>/.oauth_refresh.lock, which is in
  // that profile's folder, the lock this renewal takes, and reads the login
  // again under it, sending nothing when it changed meanwhile (read from
  // Claude Code 2.1.294 to 2.1.299). Where it reads that login from: on
  // Linux and Windows the profile's own .credentials.json, through the
  // pointer, so it takes up a renewal made here. On macOS a Keychain item of
  // its own comes first, named after the pointer's path, which ccx never
  // writes; until it has saved a login there it reads the profile's file as
  // elsewhere. Its first save goes into that item and deletes the profile's
  // file, and from then on it keeps that login whatever the pointer points
  // at, so the profile no longer holds a copy a renewal here could spend
  // under it. A profile that SHARES that login is another matter: it has a lock of
  // its own, so renewing it spends the token the editor holds with nothing to
  // keep the two apart, and then carries the result into the editor's folder
  // mid-session. That is still refused while the editor may be using it, the
  // grace period measured against the EDITOR's copy, which is the one that
  // says whether anything still is.
  const editor = accounts.find((a) => a.name === editorAccount);
  const editorMayBeUsingIt =
    editor !== undefined &&
    editor.name !== account.name &&
    siblings.includes(editor.name) &&
    !expiredLongerThan(editor.dir, EDITOR_IDLE_GRACE_MS);
  // Read FRESH, at the moment of the decision, rather than from the map
  // built before the loop. This loop makes a network call per account and
  // sleeps between them, so seconds pass and a session can start in that
  // window; renewing then rotates the token out from under a session that
  // had just claimed it. One read covers this account AND the profiles that
  // share its login, because renewing breaks a session on any of them.
  //
  // This NARROWS that window to milliseconds, it does not close it. The
  // rotation happens at the server when the request is made, so a lease
  // taken during the request is already too late, and the lock this path
  // holds is Claude's own advisory one, which is best effort by design and
  // therefore cannot provide mutual exclusion. Closing it needs a ccx-owned
  // reservation that session start also takes: issue #37.
  const busy = leasedAccounts(c, options.leaseOptions ?? {});
  const inSessionNow = [account.name, ...siblings].filter((name) => busy.has(name));
  // The SAME fresh answer decides which credential to probe. A session that
  // started mid-refresh holds a newer copy than the profile does, and reading
  // the profile would report usage for a credential nobody is using.
  const lease = [account.name, ...siblings]
    .map((name) => busy.get(name))
    .find((candidate): candidate is SessionLease => candidate !== undefined);
  // Why not: the words for a person, and the reason the log records beside them.
  const refused: { detail: string; reason: WrittenCredentialReason } | null =
    inSessionNow.length > 0
      ? {
          detail: `not renewed: a session is using ${inSessionNow.join(', ')}; renewing would sign it out`,
          reason: 'session-using-it',
        }
      : editorMayBeUsingIt
        ? {
            detail: 'not renewed: your editor is pointed at a profile that shares this login and may be using it',
            reason: 'editor-may-be-using-it',
          }
        : editorCopy === 'unconfirmed'
          ? {
              detail:
                "not renewed: your editor holds a newer copy of this login, which ccx could not yet confirm is this account's",
              reason: 'editor-copy-unconfirmed',
            }
          : null;
  const refusal = refused?.detail ?? null;
  const mayRenew = refused === null;
  if (refused && renewalIsDue(account.dir)) {
    logCredentialEvent({ account: account.name, kind: 'refused', detail: refused.detail, reason: refused.reason }, c);
  }
  // Renewal rotates the token, so it is the single most likely reason a
  // login stops working. Record what happened, with the reason.
  // The carry list is NARROWER than the protection cohort above: siblings
  // holding this token are all protected from an unsafe renewal, but only
  // the ones registered for the SAME account receive the renewed login.
  // Carrying into a contaminated holder is what made contamination
  // permanent.
  const { result: renewal, carried } = mayRenew
    ? await renewAndCarry(account, accounts, carryTargets(account, accounts), () => renew(account.dir))
    : { result: { status: 'not-needed' as const }, carried: [] as string[] };
  // A renewal another caller started is logged by that caller.
  if (renewal.status === 'refreshed' && !renewal.alreadyKnown) {
    logCredentialEvent({ account: account.name, kind: 'renewed', reason: 'idle-renewal' }, c);
    for (const name of carried) {
      logCredentialEvent(
        {
          account: name,
          kind: 'installed',
          reason: 'carried-shared-login',
          detail: `shares a login with "${account.name}", which was just renewed; carried across so this one keeps working`,
        },
        c,
      );
    }
  } else if (renewal.status === 'needs-login' && !renewal.alreadyKnown) {
    // Only the FIRST refusal for a given login is recorded. The answer
    // cannot change until the credential does, so repeating it every few
    // minutes buries the log that is read to work out why a login broke.
    logCredentialEvent(
      {
        account: account.name,
        kind: 'needs-login',
        detail: renewal.detail ?? 'renewal refused',
        reason: needsLoginReason(renewal.detail, true),
      },
      c,
    );
  } else if (renewal.status === 'unavailable') {
    logCredentialEvent(
      {
        account: account.name,
        kind: 'renew-failed',
        detail: renewal.detail ?? 'renewal unavailable',
        reason: 'renewal-unavailable',
      },
      c,
    );
  }
  return { refusal, renewal, carried, lease };
}

/**
 * Save each renewal kept when its save failed (accounts/kept-renewal), and
 * carry it to the profiles that shared the login it renewed, as the renewal
 * would have. With `only`, that account's alone. The names saved.
 */
export async function takeUpKeptRenewals(
  accounts: RefreshableAccount[],
  c: PathCtx = {},
  options: { lockWaitMs?: number; only?: string } = {},
): Promise<string[]> {
  const saved: string[] = [];
  for (const account of accounts) {
    if (options.only !== undefined && account.name !== options.only) continue;
    if (!hasKeptRenewal(account.dir)) continue;
    const { result, carried } = await renewAndCarry(account, accounts, carryTargets(account, accounts), () =>
      takeUpRenewal(account.dir, {
        ctx: c,
        ...(options.lockWaitMs !== undefined ? { lockWaitMs: options.lockWaitMs } : {}),
      }),
    );
    if (result.state !== 'saved') continue;
    saved.push(account.name);
    logCredentialEvent(
      {
        account: account.name,
        kind: 'installed',
        detail: 'a renewal kept when its save failed, saved now',
        reason: 'kept-renewal-saved',
      },
      c,
    );
    for (const name of carried) {
      logCredentialEvent(
        {
          account: name,
          kind: 'installed',
          reason: 'carried-shared-login',
          detail: `shares a login with "${account.name}", whose kept renewal was just saved; carried across so this one keeps working`,
        },
        c,
      );
    }
  }
  return saved;
}

/**
 * Refresh stale entries (older than the TTL) with one minimal probe each, in
 * parallel, and persist the merged snapshot. Fresh entries are not refetched.
 * A failed probe stores nulls WITH a timestamp so a broken network is retried
 * once per TTL, not every tick.
 */
export async function refreshUsage(
  accounts: RefreshableAccount[],
  c: PathCtx = {},
  options: RefreshUsageOptions = {},
): Promise<UsageSnapshot> {
  const maxAge = options.maxAgeMs ?? USAGE_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const gapMs = options.gapMs ?? 400;
  const probe =
    options.probe ?? ((file: string) => probeUsage(file));
  const renew =
    options.renew ??
    ((accountDir: string, rejected?: string) =>
      refreshCredentialIfExpired(accountDir, { ctx: c, ...(rejected ? { renewRejected: rejected } : {}) }));

  // A renewal whose save failed, and one that could not be written into the
  // editor's folder: every tick looks, fresh entries or not, since what is
  // stored is the login each retired.
  await takeUpKeptRenewals(accounts, c, { lockWaitMs: 0 });
  await retryEditorCarries(c);
  const snapshot = readUsageSnapshot(c);
  const aged = accounts.filter((a) => {
    const entry = snapshot.accounts[a.name];
    return !entry || now() - entry.at > maxAge;
  });
  if (aged.length === 0) return snapshot;

  // Accounts a running session is using right now. Renewing one of those would
  // rotate the token out from under the live session, which is what produces a
  // sudden "Login expired" mid-work. Their live copy is read instead: it is the
  // one Claude keeps fresh, so usage still updates without touching anything.
  // Looked up only once there is something to refresh, so the common no-op call
  // does not pay for a directory listing and a parse per file.
  const inUse = new Map(
    liveLeases(c, options.leaseOptions ?? {}).map((l) => [l.account, l] as const),
  );

  // Skip the logins there is no point probing, but only AFTER the leases are
  // known. A running session holds its own copy of the credential and keeps it
  // fresh, so the profile copy can be an older one that has since been refused
  // while the session's copy works. Judging by the profile copy alone would stop
  // refreshing usage for an account that is being used right now, and stale
  // usage is what the rotation policy reads to decide where to move next.
  const stale = aged.filter((a) => inUse.has(a.name) || hasWorkingLogin(a.dir, c));
  if (stale.length === 0) return snapshot;

  // The editor reads an account's login DIRECTLY through its pointer, so ccx is
  // not in the loop for those sessions and cannot tell whether one is running.
  // Renewing that login can sign the editor out exactly as it used to sign
  // terminal sessions out, so it is left alone. The exception keeps usage
  // readable: a live Claude refreshes its own token within minutes of expiry, so
  // a token that has been dead far longer than that is held by nothing, and
  // renewing it is safe. Without that exception, an idle editor account's usage
  // would go stale for good.
  const editorAccount = editorPointerAccount(accounts, c);

  // What each entry was when this refresh read it, to tell at the end whether
  // anyone else wrote it meanwhile; which accounts were actually measured; and
  // which of those readings could not tell about the 5-hour window.
  const started = new Map(stale.map((a) => [a.name, snapshot.accounts[a.name]] as const));
  const measured = new Set<string>();
  const undecided = new Set<string>();

  // Sequential, with a small gap: the usage endpoint has a small budget and
  // asking for several accounts at once gets most of them turned away.
  for (const account of stale) {
    let result: LimitProbeResult;
    try {
      const { lease } = await renewIdleLogin(account, accounts, c, {
        ...(options.leaseOptions ? { leaseOptions: options.leaseOptions } : {}),
        renew: (accountDir) => renew(accountDir),
        editorAccount,
      });
      // The live session's copy is the one being kept fresh, so for a leased
      // account that is the file to read, PROVIDED the session is actually
      // signed in as this account. See usageCredentialDir.
      const file = path.join(usageCredentialDir(account, lease?.configDir), '.credentials.json');
      result = await probe(file);
      // Turned away: revoked, or signed out at claude.ai, however long its
      // stored expiry says it has. Only the token endpoint can say whether the
      // login is finished, so it is renewed now, for that token, through the
      // same guards as any idle renewal: never under a session or an editor
      // that may be using it. A session's own copy is that session's to find
      // out about, so only the profile's is taken up here.
      const rejected = result.rejected;
      if (rejected && !lease) {
        const { renewal } = await renewIdleLogin(account, accounts, c, {
          ...(options.leaseOptions ? { leaseOptions: options.leaseOptions } : {}),
          renew: (accountDir) => renew(accountDir, rejected.token),
          editorAccount,
        });
        if (renewal.status === 'refreshed') result = await probe(file);
        else if (renewal.status === 'needs-login' && !renewal.alreadyKnown) {
          const detail = renewal.detail ?? rejected.message;
          reportFinishedLogin(account.name, { detail, onHold: isOnHold(detail) }, c);
        }
      }
    } catch {
      result = { verdict: 'unknown' };
    }

    const known = result.fiveHour !== undefined || result.sevenDay !== undefined;
    if (known) {
      const previous = snapshot.accounts[account.name];
      measured.add(account.name);
      // No 5-hour limit is claimed only on positive evidence, so an answer
      // without it either says the account has a 5-hour window (a reading,
      // which ends the fact) or cannot tell, which leaves it as the newest
      // entry has it: decided when writing back, below.
      if (result.noFiveHourLimit !== true && result.fiveHour === undefined) undecided.add(account.name);
      const readAt = now();
      const fresh = {
        fiveHour: result.fiveHour ?? null,
        ...(result.noFiveHourLimit === true ? { noFiveHourLimit: true } : {}),
        sevenDay: result.sevenDay ?? null,
        fiveHourReset: result.fiveHourReset ?? null,
        sevenDayReset: result.sevenDayReset ?? null,
        ...(result.models
          ? { models: result.models.map((m) => ({ name: m.name, utilization: m.utilization, resetsAt: m.resetsAt ?? null })) }
          : {}),
        at: readAt,
        readAt,
      };
      const readFor = readingKey(fresh);
      const learned = learnWindowCost(previous, fresh);
      snapshot.accounts[account.name] = {
        ...fresh,
        readFor,
        ...(learned.windowCost !== null ? { windowCost: learned.windowCost } : {}),
        // A plain CostAnchor is a stored anchor with nothing extra on it.
        ...(learned.costAnchor ? { costAnchor: { ...learned.costAnchor } as NonNullable<UsageEntry['costAnchor']> } : {}),
      };
    } else {
      // Could not read it (offline, or the endpoint asked us to slow down).
      // KEEP the last known numbers rather than replacing them with blanks, and
      // just mark the attempt so the next refresh is due after the TTL.
      const previous = snapshot.accounts[account.name];
      snapshot.accounts[account.name] = previous
        ? { ...previous, at: now() }
        : { fiveHour: null, sevenDay: null, fiveHourReset: null, sevenDayReset: null, at: now() };
      if (result.retryAfterMs) await pause(Math.min(result.retryAfterMs, 5_000));
    }
    if (stale.length > 1) await pause(gapMs);
  }
  // Only this refresh's own entries go back, over the file as it is NOW. The
  // loop above takes seconds, and in that time a rename can move an entry, a
  // removal drop one, and another session's refresh write its own; writing the
  // snapshot read at the start undid all of them. This narrows the window to
  // the read and the write below, which is what the rest of this file settles
  // for too. Per account, against what it was when this refresh read it:
  // - gone since (removed, or renamed away): not put back;
  // - not measured here (the read failed): written only if nobody else wrote
  //   it, since it is the old numbers with a new time on them;
  // - measured: written unless a newer reading landed meanwhile, with "no
  //   5-hour limit" kept, for a reading that could not tell, from the newest
  //   entry rather than the one this refresh started from.
  const current = readUsageSnapshot(c);
  for (const account of stale) {
    const ours = snapshot.accounts[account.name];
    if (!ours) continue;
    const start = started.get(account.name);
    const disk = current.accounts[account.name];
    if (start && !disk) continue;
    const touched = (disk?.at ?? null) !== (start?.at ?? null);
    if (!measured.has(account.name)) {
      if (!touched) current.accounts[account.name] = ours;
      continue;
    }
    if (touched && disk && disk.at > ours.at) continue;
    const newest = touched ? disk : start;
    const keep = undecided.has(account.name) && newest?.noFiveHourLimit === true;
    // The models and the cost anchor in `ours` are rebuilt from this reading,
    // so what is kept from the entry before is only the fields it cannot know.
    current.accounts[account.name] = {
      ...unknownFields(newest),
      ...ours,
      ...(keep ? { noFiveHourLimit: true } : {}),
    } as UsageEntry;
  }
  try {
    writeJsonFile(snapshotPath(c), current);
  } catch {
    /* cache write is best effort */
  }
  return current;
}

/**
 * Which accounts a session holds RIGHT NOW, with the lease records.
 *
 * Deliberately a fresh read rather than a cached map: it is asked immediately
 * before a renewal, and the point is to see claims made since the refresh
 * started. The whole RECORD is kept, not just the name, because the same answer
 * decides which credential to probe: a session started mid-refresh holds a
 * newer copy than the profile, and reading the profile instead would report
 * usage for a credential nobody is using.
 */
function leasedAccounts(c: PathCtx, options: LeaseOptions): Map<string, SessionLease> {
  return new Map(liveLeases(c, options).map((lease) => [lease.account, lease] as const));
}
