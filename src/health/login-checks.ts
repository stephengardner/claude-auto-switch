import path from 'node:path';
import { statSync } from 'node:fs';
import { z } from 'zod';
import { configHome, type PathCtx } from '../config/paths.js';
import { readJsonFile } from '../util/fs-json.js';
import { writeSecretFile } from '../util/secret-file.js';
import { credentialPath } from '../accounts/credential-vault.js';
import { listAccounts } from '../accounts/registry.js';
import { probe, type ProbeableAccount, type ProberDeps, type ProbeResult } from './prober.js';

/**
 * The login checks ccx made, remembered, so a read that can use one a little
 * old does not ask Claude about every account again.
 *
 * A check is `claude auth status` run on an account's folder, a whole Claude
 * start each time, and it is most of what one `ccx state` costs: 48.75 s of
 * wall time and 8 to 18 s of CPU for 17 accounts, measured on 2026-11-07, run
 * in parallel. A program reading the state every minute was paying that every
 * minute for answers that had not changed.
 *
 * So the reads a program or a person makes to look remember what they found
 * (the dashboard, which checks again every 20 s while it is open, `ccx state`,
 * `ccx list` and `ccx status`; a session start, the editor's launch,
 * `ccx rotate` and `ccx doctor` ask afresh and leave no record), and
 * `ccx state --cached-logins <seconds>` uses a remembered check no older than
 * that instead of asking again. A check is used only for
 * the same account in the same folder, never when its login file has changed,
 * appeared or gone since (a sign-in, a renewal, a sign-out), and never when it
 * failed to read. A login with no file to watch (one kept in the macOS
 * Keychain) is bounded by the age alone, so removing, adding or renaming an
 * account, or signing it in, forgets the check under its name (forgetCheck).
 * And a check still running as its account was purged and added again was made
 * of a folder that is gone, which the new one at its path is told from. Each account in the state says when its check was made, so a reader
 * always knows how old what it is reading is.
 *
 * What the check found is not the whole answer either way: a login the token
 * endpoint refused afterwards is still taken away (health/signed-in), from
 * ccx's own records, on every read.
 */

const FILENAME = 'login-checks.json';

const CheckSchema = z
  .object({
    dir: z.string(),
    checkedAt: z.number(),
    loggedIn: z.boolean(),
    email: z.string().optional(),
    orgName: z.string().optional(),
    plan: z.string().optional(),
    /** Whether the folder held a login file as the check began. */
    loginFile: z.boolean().optional(),
    /** Which folder it was as the check began (folderId), since a path can be given to another. */
    folder: z.string().optional(),
  })
  .passthrough();
const ChecksSchema = z.object({ checks: z.record(z.string(), CheckSchema) }).passthrough();
type Checks = z.infer<typeof ChecksSchema>;

function checksPath(c: PathCtx): string {
  return path.join(configHome(c), FILENAME);
}

function readChecks(c: PathCtx): Checks {
  try {
    return readJsonFile(checksPath(c), ChecksSchema) ?? { checks: {} };
  } catch {
    return { checks: {} };
  }
}

/**
 * Remember these checks of `accounts`, keeping what is remembered of every
 * other account still registered: `ccx status a` and `ccx list --tagged`
 * check only some, and forgetting the rest would cost the next cheap read a
 * check of each. An account no longer registered is forgotten. A check that
 * could not be read is not remembered: it says nothing about the login. Best
 * effort; owner-only, since a check names the account's email, as the account
 * registry does. `began` says, by account, what its folder was as its check
 * began, which is what tells a login file or a folder gone since.
 */
export function rememberChecks(
  results: readonly ProbeResult[],
  accounts: readonly ProbeableAccount[],
  c: PathCtx,
  began: ReadonlyMap<string, { loginFile: boolean; folder: string }> = new Map(),
): void {
  try {
    const known = readChecks(c).checks;
    const kept = new Set([...listAccounts(c).map((a) => a.name), ...accounts.map((a) => a.name)]);
    const checks: Checks['checks'] = {};
    for (const [name, check] of Object.entries(known)) if (kept.has(name)) checks[name] = check;
    for (const account of accounts) {
      const result = results.find((r) => r.name === account.name);
      if (result && result.error === undefined) {
        checks[account.name] = {
          dir: account.dir,
          checkedAt: result.checkedAt,
          loggedIn: result.loggedIn,
          ...(result.email !== undefined ? { email: result.email } : {}),
          ...(result.orgName !== undefined ? { orgName: result.orgName } : {}),
          ...(result.plan !== undefined ? { plan: result.plan } : {}),
          ...began.get(account.name),
        };
      }
    }
    writeSecretFile(checksPath(c), `${JSON.stringify({ checks }, null, 2)}\n`);
  } catch {
    /* a check not remembered is only asked again */
  }
}

/**
 * Drop the check remembered under an account name, when that name stops
 * meaning the login it was made of: the account was removed, renamed or signed
 * in again, or a new one was added under a name an old one left behind. An
 * account added again takes the same path, and one whose login is in the macOS
 * Keychain has no file there to show that the login went.
 */
export function forgetCheck(name: string, c: PathCtx = {}): void {
  try {
    const { checks } = readChecks(c);
    if (!checks[name]) return;
    delete checks[name];
    writeSecretFile(checksPath(c), `${JSON.stringify({ checks }, null, 2)}\n`);
  } catch {
    /* best effort, as remembering is */
  }
}

/** When the account's login file last changed, or null when it has none here (a Keychain login, say). */
function loginChangedAt(dir: string): number | null {
  try {
    return statSync(credentialPath(dir)).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Which folder is at `dir`, whatever has been at that path before; empty when
 * none is. Its creation time as well as its file id, because Linux gives the
 * id of a folder just deleted to the next one made.
 */
function folderId(dir: string): string {
  try {
    const { ino, birthtimeNs } = statSync(dir, { bigint: true });
    return `${ino}:${birthtimeNs}`;
  } catch {
    return '';
  }
}

/** The remembered check for `account`, when it can still stand for one made now. */
function usableCheck(
  account: ProbeableAccount,
  check: Checks['checks'][string] | undefined,
  now: number,
  maxAgeMs: number,
): ProbeResult | null {
  if (!check || path.resolve(check.dir) !== path.resolve(account.dir)) return null;
  const age = now - check.checkedAt;
  if (age < 0 || age > maxAgeMs) return null;
  const changed = loginChangedAt(account.dir);
  if (changed !== null && changed > check.checkedAt) return null;
  // Appeared or gone since: a sign-out deletes the file, which leaves no time to compare.
  if (check.loginFile !== undefined && check.loginFile !== (changed !== null)) return null;
  if (check.folder !== undefined && check.folder !== folderId(account.dir)) return null;
  return {
    name: account.name,
    checkedAt: check.checkedAt,
    loggedIn: check.loggedIn,
    ...(check.email !== undefined ? { email: check.email } : {}),
    ...(check.orgName !== undefined ? { orgName: check.orgName } : {}),
    ...(check.plan !== undefined ? { plan: check.plan } : {}),
  };
}

/**
 * Check every account's login, in parallel, and remember what was found.
 *
 * With `maxAgeMs`, a remembered check at most that old is used instead of
 * asking again, where it can stand for one made now (see above), and only
 * the rest are asked. Null asks about every account, as before.
 */
export async function probeAllRemembered(
  accounts: ProbeableAccount[],
  deps: ProberDeps,
  c: PathCtx,
  maxAgeMs: number | null = null,
): Promise<ProbeResult[]> {
  const now = (deps.now ?? (() => Date.now()))();
  const known = maxAgeMs === null ? {} : readChecks(c).checks;
  const reused = new Map<string, ProbeResult>();
  if (maxAgeMs !== null) {
    for (const account of accounts) {
      const check = usableCheck(account, known[account.name], now, maxAgeMs);
      if (check) reused.set(account.name, check);
    }
  }
  const toAsk = accounts.filter((a) => !reused.has(a.name));
  // Looked at before asking, so what goes while its check runs is seen to have gone.
  const began = new Map(
    toAsk.map((a) => [a.name, { loginFile: loginChangedAt(a.dir) !== null, folder: folderId(a.dir) }] as const),
  );
  const asked = await Promise.all(toAsk.map((a) => probe(a, deps)));
  if (asked.length > 0) rememberChecks(asked, accounts, c, began);
  return accounts.map(
    (a) => reused.get(a.name) ?? (asked.find((r) => r.name === a.name) as ProbeResult),
  );
}

/**
 * The number of seconds `--cached-logins` was given, in milliseconds, or why
 * it is not one. Zero is allowed and means a check made this very moment,
 * which in practice asks again.
 */
export function parseCachedLogins(raw: string): { ms: number } | { error: string } {
  // Plain decimal seconds only: Number() would also take `0x10`, `1e3`, and
  // `1e400`, which is Infinity and would reuse a check forever.
  const text = raw.trim();
  const ms = /^\d+(\.\d+)?$/.test(text) ? Math.round(Number(text) * 1000) : NaN;
  if (!Number.isSafeInteger(ms)) {
    return { error: `--cached-logins takes a number of seconds (0 or more), got "${raw}"` };
  }
  return { ms };
}
