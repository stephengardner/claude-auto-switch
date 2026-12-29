import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';
import { addCommand } from '../../src/commands/add.js';
import { loadConfig } from '../../src/config/config.js';
import { configHome } from '../../src/config/paths.js';
import type { CliContext } from '../../src/context.js';
import { readEvents } from '../../src/events/log.js';
import { setActive } from '../../src/state/active.js';
import { readOauthToken, type LimitProbeResult } from '../../src/usage/limit-probe.js';
import { sha256Fingerprint } from '../../src/util/fingerprint.js';
import { FAKE_ENV, QUICK, TYPEABLE, freshUsage, readLog } from './typeable-claude.js';

/**
 * Anthropic, as far as a login is concerned: the usage read that says whether
 * an access token is still accepted, and the token endpoint that renews a
 * login or refuses it. Nothing else is on the network while it is installed.
 *
 * Every account starts signed in. `signOut(name)` is that account being signed
 * out at claude.ai (or put on hold): from then on its token is turned away and
 * its login cannot be renewed. `rateLimit()` is the usage endpoint asking every
 * read to wait, as it does when the machine's sessions have spent its budget
 * (`rateLimit(false)` is it answering again), and `cutOff(name)` the token endpoint
 * out of reach for that account's login. As at Anthropic, a refresh token
 * works once: sent a second time it is refused.
 */
export interface LoginServer {
  /** Stands in for the usage read: give it to the context as `loginProbe`. */
  loginProbe: (credentialsFile: string) => Promise<LimitProbeResult>;
  signOut: (name: string) => void;
  rateLimit: (on?: boolean) => void;
  cutOff: (name: string) => void;
  /** The credential files the usage read was asked about, in order. */
  reads: string[];
  /** The refresh tokens the token endpoint was asked to renew, in order. */
  renewals: string[];
}

/**
 * Give account `name` in `dir` a real-shaped login with hours left on it.
 * `login`: which of the account's logins, when it is not its first; `hours`:
 * how long its access token has.
 */
export function signIn(dir: string, name: string, { login = name, hours = 8 }: { login?: string; hours?: number } = {}): void {
  writeFileSync(
    path.join(dir, '.credentials.json'),
    JSON.stringify({
      account: name,
      claudeAiOauth: { accessToken: `a-${login}`, refreshToken: `r-${login}`, expiresAt: Date.now() + hours * 3_600_000 },
    }),
    'utf8',
  );
}

const fakeClaude = fileURLToPath(new URL('../fake-claude/fake-claude.mjs', import.meta.url));

/** ccx in `home`, on the fake claude, asking `server` about logins. */
export function loginContext(home: string, server: LoginServer): CliContext {
  const ctx = { env: { CLAUDE_AUTO_SWITCH_HOME: home, HOME: home, USERPROFILE: home } };
  return {
    ctx,
    config: loadConfig(ctx),
    claude: { bin: process.execPath, prefixArgs: [fakeClaude] },
    verifyCap: () => Promise.resolve('allowed'),
    loginProbe: server.loginProbe,
    refuteBackoffMs: 500,
    out: () => {},
    err: () => {},
    json: false,
    quiet: false,
  };
}

/**
 * Register account `name` and sign it in; its folder. With an `email`, Claude's
 * own state in that folder names it too, so a session on the account can be
 * told to be on it, which saving a login home asks.
 */
export async function signedInAccount(context: CliContext, home: string, name: string, email?: string): Promise<string> {
  const dir = path.join(home, 'profiles', name);
  await addCommand(context, name, { dir, login: false, ...(email ? { email } : {}) });
  mkdirSync(dir, { recursive: true });
  signIn(dir, name);
  if (email) {
    writeFileSync(
      path.join(dir, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: email, accountUuid: `uuid-${name}` }, userID: `user-${name}` }),
      'utf8',
    );
  }
  return dir;
}

/**
 * Installed until `vi.unstubAllGlobals()`. `slowMs`: how long the usage read
 * takes to turn a signed-out account's token away, for a check still under way
 * when something else happens. `renewalMs`: how long the token endpoint takes
 * to answer, the renewal being made at once. `onRenewal`: called with each
 * refresh token as it arrives, for what happens elsewhere at that moment.
 * `vague`: the token endpoint turns every request away with a bare 401, which
 * says nothing about the refresh token sent.
 */
export function loginServer(
  options: { slowMs?: number; renewalMs?: number; onRenewal?: (refresh: string) => void; vague?: true } = {},
): LoginServer {
  const revoked = new Set<string>();
  const refused = new Set<string>();
  const unreachable = new Set<string>();
  let limited = false;
  const reads: string[] = [];
  const renewals: string[] = [];
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.endsWith('/v1/oauth/token')) return Promise.reject(new Error(`no network in tests: ${url}`));
    const { refresh_token: refresh } = JSON.parse(String(init?.body)) as { refresh_token: string };
    renewals.push(refresh);
    options.onRenewal?.(refresh);
    if ([...unreachable].some((name) => refresh.startsWith(`r-${name}`))) {
      return Promise.reject(new Error('the token endpoint could not be reached'));
    }
    if (options.vague) {
      const body = { error: { type: 'authentication_error', message: 'unavailable' } };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 401 }));
    }
    const spent = refused.has(refresh);
    refused.add(refresh);
    const answer = spent
      ? { status: 400, body: { error: 'invalid_grant', error_description: 'Refresh token not found or invalid' } }
      : { status: 200, body: { access_token: `${refresh}-renewed`, refresh_token: `${refresh}-next`, expires_in: 28_800 } };
    const response = new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'content-type': 'application/json' },
    });
    return new Promise((resolve) => setTimeout(() => resolve(response), options.renewalMs ?? 0));
  });
  return {
    loginProbe: (file) => {
      reads.push(file);
      if (limited) return Promise.resolve({ verdict: 'unknown', detail: 'status 429', retryAfterMs: 60_000 });
      const token = readOauthToken(file);
      if (!token || !revoked.has(token)) return Promise.resolve({ verdict: 'allowed', fiveHour: 0.1, sevenDay: 0.1 });
      const turnedAway: LimitProbeResult = {
        verdict: 'unknown',
        detail: 'status 401',
        rejected: { message: 'OAuth access token has been revoked.', token: sha256Fingerprint(token) },
      };
      return new Promise((resolve) => setTimeout(() => resolve(turnedAway), options.slowMs ?? 0));
    },
    signOut: (name) => {
      revoked.add(`a-${name}`);
      refused.add(`r-${name}`);
    },
    rateLimit: (on = true) => {
      limited = on;
    },
    cutOff: (name) => {
      unreachable.add(name);
    },
    reads,
    renewals,
  };
}

/** What Claude says when its access token had expired. */
export const EXPIRED = 'Please run /login · API Error: 401 OAuth access token has expired';

interface LoggedEvent {
  msg: string;
  kind?: string;
  data?: Record<string, unknown>;
}
export const eventsOf = (context: CliContext, kind: string): LoggedEvent[] =>
  (readEvents(configHome(context.ctx), 300) as LoggedEvent[]).filter((e) => e.kind === kind);

interface StoredLogin {
  account: string;
  claudeAiOauth: { accessToken: string; refreshToken: string };
}
export const loginIn = (dir: string): StoredLogin =>
  JSON.parse(readFileSync(path.join(dir, '.credentials.json'), 'utf8')) as StoredLogin;

/** A session refused for its login 2.5 s in, on the accounts `refuseOn` names, or on whichever it is on when empty. */
export const refusedForLogin = (runsLog: string, refuseOn: string, says?: string): Record<string, string> => ({
  FAKE_CLAUDE_RUNS_LOG: runsLog,
  FAKE_CLAUDE_IDLE_MS: '20000',
  FAKE_CLAUDE_SESSION_RECORD: '1',
  FAKE_CLAUDE_TRANSCRIPT: '1',
  FAKE_CLAUDE_REFUSE_AFTER_MS: '2500',
  FAKE_CLAUDE_REFUSE_AS: 'signed-out',
  FAKE_CLAUDE_REFUSE_ON: refuseOn,
  ...(says ? { FAKE_CLAUDE_SIGNED_OUT_SAYS: says } : {}),
});

/** The same, in a Claude that can be typed into and is done once it has answered one prompt. */
export const typeable = (runsLog: string, refuseOn: string, says?: string): Record<string, string> => ({
  ...TYPEABLE,
  ...refusedForLogin(runsLog, refuseOn, says),
  FAKE_CLAUDE_EXIT_AFTER_PROMPTS: '1',
});

export const newHome = (what: string): { home: string; runsLog: string } => {
  const home = mkdtempSync(path.join(tmpdir(), `cas-signed-out-${what}-`));
  return { home, runsLog: path.join(home, 'runs.jsonl') };
};

/** Where a session was moved for a refused turn, what each check of its login found, and where it was said to stay. */
export const moves = (context: CliContext): unknown[] =>
  eventsOf(context, 'cap-relief').map((e) => [e.data?.from, e.data?.to]);
export const outcomes = (context: CliContext): unknown[] => eventsOf(context, 'signed-out-check').map((e) => e.data?.outcome);
export const stays = (context: CliContext): unknown[] =>
  eventsOf(context, 'signed-out-check').filter((e) => e.data?.stayed).map((e) => e.data?.account);

/** A session on A, the first of `names`, with room on each. */
export const onA = async (
  what: string,
  names: string[],
  server: ReturnType<typeof loginServer>,
  env: (runsLog: string) => Record<string, string>,
  over: Partial<CliContext> = {},
) => {
  const { home, runsLog } = newHome(what);
  Object.assign(process.env, env(runsLog));
  const context = { ...loginContext(home, server), carryOn: QUICK, ...over };
  const dirs: Record<string, string> = {};
  for (const name of names) dirs[name] = await signedInAccount(context, home, name, `${name.toLowerCase()}@example.com`);
  freshUsage(home, names);
  setActive('A', context.ctx);
  return { context, dirs, log: () => readLog(runsLog) };
};

/** What a test told the fake, and the token endpoint it stood in for, are undone. */
export const forgetTheFake = (): void => {
  for (const name of [...FAKE_ENV, 'FAKE_CLAUDE_REFUSE_AS', 'FAKE_CLAUDE_SIGNED_OUT_SAYS']) delete process.env[name];
  vi.unstubAllGlobals();
};
