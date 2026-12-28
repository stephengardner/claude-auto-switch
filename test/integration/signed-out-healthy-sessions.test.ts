import { describe, it, expect, afterEach, vi } from 'vitest';
import { runCommand } from '../../src/commands/run.js';
import { hasWorkingLogin } from '../../src/accounts/account-login.js';
import { sessionDirFor } from '../../src/session/session-dir.js';
import { setActive } from '../../src/state/active.js';
import type { CliContext } from '../../src/context.js';
import {
  EXPIRED,
  eventsOf,
  loginContext,
  loginIn,
  loginServer,
  newHome,
  signedInAccount,
  signIn,
  typeable,
} from './login-server.js';
import { FAKE_ENV, PTY_AVAILABLE, QUICK, freshUsage, launches, prompts, readLog } from './typeable-claude.js';

/**
 * What a turn refused for its login must never cost the session it is refused
 * in: being passed from account to account, moved off a login that was just
 * mended for a refusal older than the mending, or off one the person has just
 * signed in with. Real sessions in a pseudo-terminal against the fake claude,
 * as in signed-out-keeps-logins.test.ts, which is about the logins.
 */

const moves = (context: CliContext): unknown[] =>
  eventsOf(context, 'cap-relief').map((e) => [e.data?.from, e.data?.to]);
const outcomes = (context: CliContext): unknown[] => eventsOf(context, 'signed-out-check').map((e) => e.data?.outcome);
const stays = (context: CliContext): unknown[] =>
  eventsOf(context, 'signed-out-check').filter((e) => e.data?.stayed).map((e) => e.data?.account);

describe.skipIf(!PTY_AVAILABLE && !process.env.CI)('a turn refused for its login, and the session it is refused in', () => {
  afterEach(() => {
    for (const name of [...FAKE_ENV, 'FAKE_CLAUDE_REFUSE_AS', 'FAKE_CLAUDE_SIGNED_OUT_SAYS']) delete process.env[name];
    vi.unstubAllGlobals();
  });

  /** A session on A, the first of `names`, with room on each. */
  const onA = async (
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

  it(
    'moves it to each account once when the token endpoint turns every renewal away without saying the login is finished',
    { timeout: 60_000 },
    async () => {
      const names = ['A', 'B', 'C'];
      const { context, dirs, log } = await onA('vague', names, loginServer({ vague: true }), (runsLog) => ({
        ...typeable(runsLog, 'A,B,C', EXPIRED),
        FAKE_CLAUDE_IDLE_MS: '16000',
      }));

      await runCommand(context, []);

      // Never back to one it has been refused on.
      expect(moves(context)).toEqual([
        ['A', 'B'],
        ['B', 'C'],
      ]);
      expect(launches(log()).map((l) => l.marker)).toEqual(['A']);
      expect(prompts(log()).map((p) => p.marker)).toEqual(['B', 'C']);
      expect(stays(context)).toEqual(['C']);
      // Nor are they called signed out, which nothing said they are.
      expect(eventsOf(context, 'signed-out')).toEqual([]);
      expect(names.map((name) => hasWorkingLogin(dirs[name]!, context.ctx))).toEqual([true, true, true]);
    },
  );

  it(
    'moves it no more often than there are other accounts, even with a login nobody has tried on one of them',
    { timeout: 60_000 },
    async () => {
      const { context, dirs, log } = await onA('fresh', ['A', 'B'], loginServer({ vague: true }), (runsLog) => ({
        ...typeable(runsLog, 'A,B', EXPIRED),
        FAKE_CLAUDE_IDLE_MS: '14000',
      }));
      let signedIn = false;
      const watching = setInterval(() => {
        if (signedIn || moves(context).length === 0) return;
        signedIn = true;
        signIn(dirs.A!, 'A', { login: 'A2', hours: 9 });
      }, 20);

      try {
        await runCommand(context, []);
      } finally {
        clearInterval(watching);
      }

      expect(signedIn).toBe(true);
      expect(moves(context)).toEqual([['A', 'B']]);
      expect(stays(context)).toEqual(['B']);
      expect(launches(log()).map((l) => l.marker)).toEqual(['A']);
    },
  );

  it(
    'moves it once when each renewal takes longer than the check, and Claude is refused with what it brings as well',
    { timeout: 120_000 },
    async () => {
      const server = loginServer({ renewalMs: 7_600 });
      server.rateLimit();
      const { context, log } = await onA(
        'slow',
        ['A', 'B'],
        server,
        (runsLog) => ({ ...typeable(runsLog, 'A,B', EXPIRED), FAKE_CLAUDE_IDLE_MS: '46000' }),
        // A prompt a busy machine takes a while over is still one Claude took.
        { carryOn: { ...QUICK, submitMs: 10_000 } },
      );

      await runCommand(context, []);

      expect(moves(context)).toEqual([['A', 'B']]);
      expect(stays(context)).toEqual(['B']);
      expect(launches(log()).map((l) => l.marker)).toEqual(['A']);
    },
  );

  for (const names of [['A', 'B'], ['A']]) {
    it(
      `neither renews again nor moves it for a second turn refused with the login just mended (${names.length} account${names.length > 1 ? 's' : ''})`,
      { timeout: 60_000 },
      async () => {
        const server = loginServer();
        const { context, log } = await onA(
          'staggered',
          names,
          server,
          (runsLog) => ({
            // Two turns sent with one login: its refusals come 4 s apart, and the prompt after them is answered.
            ...typeable(runsLog, '', EXPIRED),
            FAKE_CLAUDE_REFUSE_AGAIN_AFTER_MS: '6500',
            FAKE_CLAUDE_IDLE_MS: '16000',
          }),
          { carryOn: { ...QUICK, pickupMs: 5_000 } },
        );

        expect(await runCommand(context, [])).toBe(0);

        expect(server.renewals).toEqual(['r-A']);
        expect(outcomes(context)).toEqual(['renewed']);
        expect(moves(context)).toEqual([]);
        expect(prompts(log())).toEqual([expect.objectContaining({ marker: 'A', refused: false })]);
      },
    );
  }

  it('does nothing about a turn refused before this Claude was started', { timeout: 60_000 }, async () => {
    const server = loginServer();
    const { context, log } = await onA('old', ['A', 'B'], server, (runsLog) => ({
      ...typeable(runsLog, '', EXPIRED),
      FAKE_CLAUDE_REFUSAL_AGE_MS: String(24 * 3_600_000),
      FAKE_CLAUDE_IDLE_MS: '6000',
    }));

    expect(await runCommand(context, [])).toBe(0);

    expect(server.renewals).toEqual([]);
    expect(outcomes(context)).toEqual([]);
    expect(prompts(log())).toEqual([]);
  });

  it(
    'stays on a login the person signs in with after a second refusal, before the move is made',
    { timeout: 60_000 },
    async () => {
      const server = loginServer();
      server.rateLimit();
      const { context, dirs, log } = await onA('again', ['A', 'B'], server, (runsLog) => ({
        ...typeable(runsLog, 'A', EXPIRED),
        FAKE_CLAUDE_IDLE_MS: '12000',
      }));
      const session = sessionDirFor(process.pid, context.ctx);
      let signedIn = false;
      const watching = setInterval(() => {
        if (signedIn || !outcomes(context).includes('unknown')) return;
        signedIn = true;
        // As the fake tells logins apart: this one is served, the ones before it were not.
        signIn(session, 'A9', { hours: 9 });
      }, 20);

      try {
        await runCommand(context, []);
      } finally {
        clearInterval(watching);
      }

      expect(signedIn).toBe(true);
      expect(moves(context)).toEqual([]);
      expect(outcomes(context)).toEqual(['renewed', 'unknown', 'replaced']);
      expect(prompts(log()).map((p) => [p.marker, p.refused])).toEqual([
        ['A', true],
        ['A9', false],
      ]);
      expect([session, dirs.A!].map((dir) => loginIn(dir).claudeAiOauth.refreshToken)).toEqual(['r-A9', 'r-A9']);
    },
  );

  for (const how of ['renewed', 'found working'] as const) {
    it(
      `takes up a login the person signs in with while the one refused twice is being ${how}, with no other account to go to`,
      { timeout: 60_000 },
      async () => {
        const again: { signIn?: () => void } = {};
        const server = loginServer({
          renewalMs: 500,
          onRenewal: () => void setTimeout(() => again.signIn?.(), 100),
        });
        const asked = (...of: Parameters<typeof server.loginProbe>): ReturnType<typeof server.loginProbe> => {
          again.signIn?.();
          return server.loginProbe(...of);
        };
        const { context, log } = await onA(
          'during',
          ['A'],
          server,
          (runsLog) => ({
            ...typeable(runsLog, 'A', how === 'renewed' ? EXPIRED : 'Please run /login · API Error: 401'),
            FAKE_CLAUDE_IDLE_MS: '12000',
          }),
          { loginProbe: asked },
        );
        // Once the prompt typed after the first check has been refused as well.
        again.signIn = () => {
          if (prompts(log()).length === 1) signIn(sessionDirFor(process.pid, context.ctx), 'A9', { hours: 9 });
        };

        await runCommand(context, []);

        expect(outcomes(context)).toEqual([how === 'renewed' ? 'renewed' : 'works', 'replaced']);
        expect(prompts(log()).map((p) => [p.marker, p.refused])).toEqual([
          ['A', true],
          ['A9', false],
        ]);
      },
    );
  }

  it('says what it waits for when Claude is closed while a renewal is under way', { timeout: 60_000 }, async () => {
    const server = loginServer({ renewalMs: 9_000 });
    server.rateLimit();
    const said: string[] = [];
    const { context, dirs } = await onA(
      'closed',
      ['A'],
      server,
      (runsLog) => ({ ...typeable(runsLog, '', EXPIRED), FAKE_CLAUDE_IDLE_MS: '4500' }),
      { err: (line: string) => void said.push(line) },
    );

    await runCommand(context, []);

    expect(said.filter((line) => /waiting .* for Anthropic to answer about a login/.test(line))).toHaveLength(1);
    // Nor is a session that has ended said to stay anywhere, there or in the log.
    expect([...said, ...eventsOf(context, 'signed-out-check').map((e) => e.msg)].filter((line) => /stays on/.test(line))).toEqual([]);
    expect(loginIn(dirs.A!).claudeAiOauth.refreshToken).toBe('r-A-next');
  });
});
