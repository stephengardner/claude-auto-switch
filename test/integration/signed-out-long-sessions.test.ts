import { describe, it, expect, afterEach } from 'vitest';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runCommand } from '../../src/commands/run.js';
import { hasWorkingLogin } from '../../src/accounts/account-login.js';
import { previousCredentialPath } from '../../src/accounts/credential-vault.js';
import { KEPT_RENEWAL_FILE } from '../../src/accounts/kept-renewal.js';
import { saveConfig } from '../../src/config/config.js';
import { configHome } from '../../src/config/paths.js';
import { readEventRecords } from '../../src/events/log.js';
import { markCapped, updateLedger } from '../../src/ledger/ledger.js';
import { LOGIN_IN_PLACE_PROMPT } from '../../src/session/resume-prompt.js';
import { sessionDirFor } from '../../src/session/session-dir.js';
import { writeSwitchRequest } from '../../src/state/switch-request.js';
import type { CliContext } from '../../src/context.js';
import { sha256Fingerprint } from '../../src/util/fingerprint.js';
import {
  EXPIRED,
  eventsOf,
  forgetTheFake,
  loginIn,
  loginServer,
  moves,
  onA,
  outcomes,
  signIn,
  stays,
  typeable,
} from './login-server.js';
import { PTY_AVAILABLE, QUICK, launches, prompts, waitFor, type Entry } from './typeable-claude.js';

/**
 * What a run remembers of turns refused for their login, over its whole life:
 * it holds until a turn is answered and no longer, and a refusal it cannot
 * judge yet is judged later, never lost. A session open for days meets both
 * again and again.
 */

const answered = (log: Entry[]): Entry[] => prompts(log).filter((p) => !p.refused);
const switched = (context: CliContext, to: string): number =>
  eventsOf(context, 'switch').filter((e) => e.msg.startsWith(`switching to "${to}"`)).length;
const askToMoveTo = (context: CliContext, name: string, reason?: 'proactive'): void =>
  writeSwitchRequest(name, Date.now(), 'seamless', context.ctx, process.pid, reason);

/** The session's record of its conversation. */
const recordOf = (context: CliContext): string => {
  const projects = path.join(sessionDirFor(process.pid, context.ctx), 'projects', 'fake-project');
  return path.join(projects, readdirSync(projects).find((f) => f.endsWith('.jsonl'))!);
};

/** Write an entry into it, as Claude does. */
const write = (context: CliContext, entry: Record<string, unknown>, minutesAgo: number): void => {
  const record = recordOf(context);
  const timestamp = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  appendFileSync(record, `${JSON.stringify({ ...entry, isSidechain: false, timestamp })}\n`);
};

describe.skipIf(!PTY_AVAILABLE && !process.env.CI)('turns refused for their login over a long session', () => {
  /**
   * What ends each session a test started. One a failed test leaves running
   * starts its next Claude in the test after it, and is counted there.
   */
  const started: Array<() => Promise<unknown>> = [];
  afterEach(async () => {
    await Promise.allSettled(started.splice(0).map((end) => end()));
    forgetTheFake();
  }, 60_000);

  /** A session on A that refuses a turn whenever `refuse` is called, and runs until `end` is. */
  const open = async (
    what: string,
    names: string[],
    server: ReturnType<typeof loginServer>,
    env: Record<string, string> = {},
    over: Partial<CliContext> = {},
  ) => {
    let dir = '';
    const session = await onA(
      what,
      names,
      server,
      (runsLog) => {
        dir = path.dirname(runsLog);
        return {
          ...typeable(runsLog, '', EXPIRED),
          FAKE_CLAUDE_REFUSE_AFTER_MS: '',
          FAKE_CLAUDE_EXIT_AFTER_PROMPTS: '99',
          FAKE_CLAUDE_REFUSE_WHEN: path.join(dir, 'refuse-now'),
          FAKE_CLAUDE_EXIT_WHEN: path.join(dir, 'end-now'),
          FAKE_CLAUDE_IDLE_MS: '150000',
          ...env,
        };
      },
      over,
    );
    const running = runCommand(session.context, []);
    const end = (): Promise<number> => {
      writeFileSync(path.join(dir, 'end-now'), '');
      return running;
    };
    started.push(end);
    await waitFor('the launch', session.log, (log) => launches(log).length === 1);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    return { ...session, refuse: () => writeFileSync(path.join(dir, 'refuse-now'), ''), end };
  };
  /**
   * The `count`th answer, in the record: the fake's log has a prompt once it is
   * taken, and a turn refused before its answer is written is one it settles.
   */
  const answers = async (s: { log: () => Entry[]; context: CliContext }, count: number): Promise<void> => {
    await waitFor(`answer ${count}`, s.log, (log) => answered(log).length >= count, 30_000);
    const last = (): string => readFileSync(recordOf(s.context), 'utf8').trimEnd().split('\n').at(-1)!;
    await waitFor(`answer ${count} in the record`, last, (line) => line.includes('"carrying on"'));
  };

  it('goes back to an account that was refused once and has served the session since', { timeout: 90_000 }, async () => {
    const server = loginServer();
    const s = await open('served', ['A', 'B'], server);
    s.refuse();
    await answers(s, 1);
    // Moved by the person, and B ends there.
    askToMoveTo(s.context, 'B');
    await waitFor('the switch', () => switched(s.context, 'B'), (n) => n === 1);
    server.signOut('B');
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    s.refuse();
    await answers(s, 2);

    expect(await s.end()).toBe(0);
    expect(outcomes(s.context)).toEqual(['renewed', 'finished']);
    expect(moves(s.context)).toEqual([['B', 'A']]);
    expect(answered(s.log()).map((p) => p.marker)).toEqual(['A', 'A']);
    // Told what is true of a refused login, whether it was mended or left.
    expect(prompts(s.log()).map((p) => p.text)).toEqual([LOGIN_IN_PLACE_PROMPT, LOGIN_IN_PLACE_PROMPT]);
    expect(launches(s.log())).toHaveLength(1);
  });

  it('leaves the second account that ends in a run for the first, once somebody has signed in there again', { timeout: 90_000 }, async () => {
    const server = loginServer();
    const s = await open('second', ['A', 'B'], server);
    server.signOut('A');
    s.refuse();
    await answers(s, 1);
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    signIn(s.dirs.A!, 'A2', { hours: 9 });
    server.signOut('B');
    s.refuse();
    await answers(s, 2);

    expect(await s.end()).toBe(0);
    expect(moves(s.context)).toEqual([
      ['A', 'B'],
      ['B', 'A'],
    ]);
    expect(answered(s.log()).map((p) => p.marker)).toEqual(['B', 'A2']);
    expect(stays(s.context)).toEqual([]);
    expect(launches(s.log())).toHaveLength(1);
  });

  for (const works of [true, false]) {
    it(
      `judges a turn refused just after a move ccx was asked for, onto an account ${works ? 'that works' : 'signed out since'}, and never leaves the session idle`,
      { timeout: 60_000 },
      async () => {
        const server = loginServer();
        const s = await open(works ? 'early' : 'early-out', ['A', 'B'], server, {}, { carryOn: { ...QUICK, pickupMs: 2_000 } });
        if (!works) server.signOut('B');
        askToMoveTo(s.context, 'B', 'proactive');
        await waitFor('the switch', () => switched(s.context, 'B'), (n) => n === 1);
        s.refuse();
        await answers(s, 1);

        expect(await s.end()).toBe(0);
        expect(answered(s.log()).map((p) => p.marker)).toEqual([works ? 'B' : 'A']);
        expect(moves(s.context)).toEqual(works ? [] : [['B', 'A']]);
        // The refusal may be about A's login, so a B that works is not renewed for it.
        if (works) expect(loginIn(s.dirs.B!).claudeAiOauth.refreshToken).toBe('r-B');
        // It waited, and said so.
        expect(eventsOf(s.context, 'signed-out-check')[0]?.msg).toMatch(/looked at again/);
        expect(launches(s.log())).toHaveLength(1);
      },
    );
  }

  it('neither renews again nor moves for a turn refused while Claude may still be on the login just renewed', { timeout: 60_000 }, async () => {
    const server = loginServer();
    const s = await open('late', ['A', 'B'], server, {}, { carryOn: { ...QUICK, pickupMs: 3_000 } });
    // With no prompt typed to carry on, nothing else says what became of it.
    saveConfig({ resume: { auto: false } }, s.context.ctx);
    s.refuse();
    await waitFor('the renewal', () => outcomes(s.context), (o) => o.length === 1);
    s.refuse();
    await waitFor('the second answer', () => outcomes(s.context), (o) => o.length === 3);

    expect(await s.end()).toBe(0);
    expect(outcomes(s.context)).toEqual(['renewed', 'waits', 'works']);
    expect(server.renewals).toEqual(['r-A']);
    expect(moves(s.context)).toEqual([]);
  });

  it('asks nothing about a turn refused then while a prompt to carry on is still due: its answer says more', { timeout: 60_000 }, async () => {
    const server = loginServer();
    // The prompt waits for Claude to have been idle for longer than the refusal has to wait.
    const s = await open('due', ['A', 'B'], server, {}, { carryOn: { ...QUICK, pickupMs: 2_000, settleMs: 10_000 } });
    s.refuse();
    await waitFor('the renewal', () => outcomes(s.context), (o) => o.length === 1);
    s.refuse();
    await answers(s, 1);

    expect(await s.end()).toBe(0);
    expect(outcomes(s.context)).toEqual(['renewed', 'waits']);
    expect(server.renewals).toEqual(['r-A']);
    expect(prompts(s.log())).toHaveLength(1);
  });

  for (const [how, what] of [
    ['in place', 'dead'],
    ['by relaunch, its Claude gone', 'dead-gone'],
    ['as the last one there is, though it looks full', 'dead-full'],
  ] as const) {
    it(`goes back to an account it could learn nothing about rather than stay on one that is finished: ${how}`, { timeout: 60_000 }, async () => {
      const server = loginServer();
      const s = await open(what, ['A', 'B'], server, {
        FAKE_CLAUDE_REFUSE_ON: 'A,B',
        // Gone after a prompt that was refused, with none answered.
        ...(what === 'dead-gone' ? { FAKE_CLAUDE_EXIT_AFTER_PROMPTS: '0' } : {}),
      });
      server.cutOff('A');
      server.signOut('B');
      const now = Date.now();
      if (what === 'dead-full') {
        updateLedger(s.context.ctx, (ledger) => markCapped(ledger, { account: 'A', now, resetAt: now + 3_600_000 }));
      }
      s.refuse();
      const inPlace = what === 'dead';
      await waitFor(
        'the way back',
        () => (inPlace ? moves(s.context) : launches(s.log())),
        (made) => made.length === 2,
        30_000,
      );

      expect(await s.end()).toBe(0);
      expect(outcomes(s.context).slice(0, 2)).toEqual(['unknown', 'finished']);
      expect(moves(s.context)).toEqual([['A', 'B'], ...(inPlace ? [['B', 'A']] : [])]);
      expect(launches(s.log()).map((l) => l.marker)).toEqual(inPlace ? ['A'] : ['A', 'A']);
      // Started as any account with room is, or as a last resort.
      const last = readEventRecords(configHome(s.context.ctx)).filter((e) => e.msg.includes('letting the server decide'));
      expect(last).toHaveLength(what === 'dead-full' ? 1 : 0);
    });
  }

  it('goes back to the first account when nothing can be learned about the second either, once a turn was answered there', { timeout: 60_000 }, async () => {
    const server = loginServer();
    const s = await open('both', ['A', 'B'], server);
    server.cutOff('A');
    server.cutOff('B');
    s.refuse();
    await answers(s, 1);
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    s.refuse();
    await answers(s, 2);

    expect(await s.end()).toBe(0);
    expect(outcomes(s.context)).toEqual(['unknown', 'unknown']);
    expect(stays(s.context)).toEqual([]);
    expect(answered(s.log()).map((p) => p.marker)).toEqual(['B', 'A']);
    expect(launches(s.log())).toHaveLength(1);
  });

  /**
   * A subagent's turn is refused for the login; while that is asked about, the
   * main thread is answered, and then its next request is refused as well.
   */
  for (const [how, refusedToo] of [
    ['renewed', true],
    ['moved', true],
    ['renewed', false],
  ] as const) {
    it(`${refusedToo ? 'tells the main thread to carry on' : 'types nothing into a main thread that went on'} when a subagent was refused first, with the session ${how}`, { timeout: 60_000 }, async () => {
      // The endpoint takes long enough for all of it to be read meanwhile.
      const server = loginServer({ renewalMs: 5_500 });
      const s = await open(`subagent-first-${how}`, ['A', 'B'], server);
      if (how === 'moved') server.signOut('A');
      const refused = {
        type: 'assistant',
        isApiErrorMessage: true,
        error: 'authentication_failed',
        message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: EXPIRED }] },
      };
      const main = recordOf(s.context);
      const subagent = path.join(path.dirname(main), path.basename(main, '.jsonl'), 'subagents', 'agent-a1.jsonl');
      mkdirSync(path.dirname(subagent), { recursive: true });
      writeFileSync(subagent, `${JSON.stringify({ ...refused, isSidechain: true, timestamp: new Date().toISOString() })}\n`);
      await waitFor('the check', () => server.renewals, (sent) => sent.length === 1);
      write(s.context, { type: 'assistant', message: { model: 'claude-opus-5-5', role: 'assistant', content: [] } }, 0);
      await new Promise((resolve) => setTimeout(resolve, 1_300));
      if (refusedToo) write(s.context, refused, 0);

      if (refusedToo) {
        await answers(s, 1);
      } else {
        const over = (): unknown[] => eventsOf(s.context, 'carry-on').filter((e) => /a turn was answered since/.test(e.msg));
        await waitFor('the end of the prompt', over, (said) => said.length === 1);
      }
      expect(await s.end()).toBe(0);
      expect(prompts(s.log()).map((p) => p.marker)).toEqual(!refusedToo ? [] : [how === 'moved' ? 'B' : 'A']);
      expect(moves(s.context)).toEqual(how === 'moved' ? [['A', 'B']] : []);
      expect(outcomes(s.context)).toEqual([how === 'moved' ? 'finished' : 'renewed']);
      expect(launches(s.log())).toHaveLength(1);
    });
  }

  it('takes an account back into rotation when a usage read accepts the login it was called finished for', { timeout: 60_000 }, async () => {
    const server = loginServer();
    server.rateLimit();
    const s = await open('wrong-word', ['A', 'B'], server, {}, { loginRecheckMs: 4_000 });
    // With no refresh token, Claude's refusal is all there is to go by.
    const only = JSON.stringify({ account: 'A', claudeAiOauth: { accessToken: 'a-A', expiresAt: Date.now() + 8 * 3_600_000 } });
    for (const dir of [s.dirs.A!, sessionDirFor(process.pid, s.context.ctx)]) writeFileSync(path.join(dir, '.credentials.json'), only);
    s.refuse();
    await answers(s, 1);
    expect(moves(s.context)).toEqual([['A', 'B']]);
    expect(hasWorkingLogin(s.dirs.A!, s.context.ctx)).toBe(false);
    expect(eventsOf(s.context, 'signed-out-check')[0]?.msg).not.toMatch(/token endpoint/);
    server.rateLimit(false);
    await waitFor('A to count again', () => hasWorkingLogin(s.dirs.A!, s.context.ctx), Boolean);
    expect(await s.end()).toBe(0);
    expect(server.renewals).toEqual([]);
  });

  /** B runs out of room, as Claude records it. */
  const noRoom = (context: CliContext): void => {
    const message = { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'No room for now.' }] };
    write(context, { type: 'assistant', isApiErrorMessage: true, error: 'rate_limi' + 't', apiErrorStatus: 429, message }, 0);
  };

  /**
   * With no pause after a move (20 s in real use), so ccx acts on the refusal
   * whenever it next looks. That such a pause holds one back is not covered
   * here, but by the test after this one.
   */
  it('goes back in place to the account refused before when the one after it runs out before it answers', { timeout: 60_000 }, async () => {
    const s = await open(
      'out-of-room',
      ['A', 'B'],
      loginServer(),
      { FAKE_CLAUDE_REFUSE_ON: 'A' },
      { refuteBackoffMs: 0, carryOn: { ...QUICK, pickupMs: 2_500 }, verifyCap: () => Promise.resolve(('limi' + 'ted') as 'allowed') },
    );
    // Renewed, and refused again with what that brought: it may work, and Claude is not served with it.
    s.refuse();
    await waitFor('the move', () => moves(s.context), (made) => made.length === 1);
    noRoom(s.context);
    await waitFor('the way back', () => moves(s.context), (made) => made.length === 2);

    expect(await s.end()).toBe(0);
    expect(moves(s.context)).toEqual([
      ['A', 'B'],
      ['B', 'A'],
    ]);
    expect(launches(s.log())).toHaveLength(1);
  });

  it('puts a usage refusal read in the pause after a move aside, and asks about it when Claude ends', { timeout: 60_000 }, async () => {
    let asked = 0;
    const server = loginServer();
    server.cutOff('A');
    const s = await open(
      'put-aside',
      ['A', 'B'],
      server,
      {},
      {
        // Neither the pause nor the wait before the prompt is over before the test is.
        refuteBackoffMs: 120_000,
        carryOn: { ...QUICK, pickupMs: 120_000 },
        verifyCap: () => {
          asked += 1;
          return Promise.resolve(('limi' + 'ted') as 'allowed');
        },
      },
    );
    s.refuse();
    await waitFor('the move', () => moves(s.context), (made) => made.length === 1);
    noRoom(s.context);
    const read = (): number => eventsOf(s.context, 'carry-on').filter((e) => /refused again/.test(e.msg)).length;
    await waitFor('ccx to have read it', read, (n) => n === 1);
    expect(asked).toBe(0);

    expect(await s.end()).toBe(0);
    expect(asked).toBe(1);
    expect(moves(s.context)).toEqual([['A', 'B']]);
    expect(launches(s.log()).map((l) => l.marker)).toEqual(['A', 'A']);
  });

  it('renews nothing of the account it has moved to when the usage read of the one it left answers at last', { timeout: 60_000 }, async () => {
    const server = loginServer();
    /** The usage read of the session's own login, which gets no answer until the test gives it one. */
    let answer: (() => void) | null = null;
    const own = path.sep + 'sessions' + path.sep;
    const s = await open('late-read', ['A', 'B'], server, { FAKE_CLAUDE_SIGNED_OUT_SAYS: 'Please run /login' }, {
      loginProbe: (file) =>
        answer === null && file.includes(own)
          ? new Promise((resolve) => (answer = () => resolve({ verdict: 'unknown', detail: 'status 429' })))
          : server.loginProbe(file),
    });
    s.refuse();
    await answers(s, 1);
    expect(moves(s.context)).toEqual([['A', 'B']]);
    answer!();
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    expect(server.renewals).toEqual([]);
    expect(loginIn(sessionDirFor(process.pid, s.context.ctx)).claudeAiOauth.refreshToken).toBe('r-B');
    expect(await s.end()).toBe(0);
    expect(hasWorkingLogin(s.dirs.B!, s.context.ctx)).toBe(true);
  });

  it('does not call an account signed out when neither its login nor the session\'s can be read after the refusal', { timeout: 60_000 }, async () => {
    let folders: string[] = [];
    const server = loginServer({
      onRenewal: () => folders.forEach((dir) => rmSync(path.join(dir, '.credentials.json'), { force: true })),
    });
    const s = await open('unread', ['A', 'B'], server);
    folders = [s.dirs.A!, sessionDirFor(process.pid, s.context.ctx)];
    server.signOut('A');
    s.refuse();
    await answers(s, 1);

    expect(await s.end()).toBe(0);
    expect(outcomes(s.context)).toEqual(['unknown']);
    expect(moves(s.context)).toEqual([['A', 'B']]);
  });

  it('says again that a session stays where it is when that happens again after a turn was answered', { timeout: 60_000 }, async () => {
    const s = await open('again', ['A'], loginServer({ vague: true }));
    // Two lines alike are shown as one, so counted as they were written.
    const said = (): number => readEventRecords(configHome(s.context.ctx)).filter((e) => e.data?.stayed).length;
    const stayed = (count: number): Promise<unknown> => waitFor(`stay ${count}`, said, (n) => n === count);
    s.refuse();
    await stayed(1);
    write(s.context, { type: 'assistant', message: { model: 'claude-opus-5-5', role: 'assistant', content: [] } }, 0);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    s.refuse();
    await stayed(2);
    expect(await s.end()).toBe(0);
  });

  it(
    'ends on an account that works after ten expired tokens on two accounts, with one of them signed out on the way',
    { timeout: 180_000 },
    async () => {
      const server = loginServer();
      const s = await open('days', ['A', 'B'], server);
      let on = 'A';
      const stored = (): string => String(loginIn(s.dirs[on]!).claudeAiOauth.refreshToken).slice(2);
      for (let round = 1; round <= 10; round += 1) {
        if (round === 6) {
          server.signOut(stored());
          s.refuse();
          on = on === 'A' ? 'B' : 'A';
        } else {
          s.refuse();
        }
        await answers(s, round);
        expect(answered(s.log()).at(-1)?.marker).toBe(on);
        // In turn, while there are two.
        if (round < 5) {
          on = on === 'A' ? 'B' : 'A';
          const before = switched(s.context, on);
          // An answer counts for the login in use while ccx reads it, and it reads every 1.2 s.
          await new Promise((resolve) => setTimeout(resolve, 1_500));
          askToMoveTo(s.context, on);
          await waitFor('the switch', () => switched(s.context, on), (n) => n > before);
        }
      }

      expect(await s.end()).toBe(0);
      expect(hasWorkingLogin(s.dirs[on]!, s.context.ctx)).toBe(true);
      expect(moves(s.context)).toHaveLength(1);
      expect(stays(s.context)).toEqual([]);
      expect(launches(s.log())).toHaveLength(1);
    },
  );

  for (const kind of ['old', 'subagent', 'synthetic']) {
    it(`takes no ${kind} entry for an answer of the account the session is on, so it is not passed back and forth`, { timeout: 60_000 }, async () => {
      const { context, log } = await onA(`no-${kind}`, ['A', 'B'], loginServer({ vague: true }), (runsLog) => ({
        ...typeable(runsLog, 'A,B', EXPIRED),
        FAKE_CLAUDE_BEFORE_REFUSAL: kind,
        FAKE_CLAUDE_IDLE_MS: '14000',
      }));

      await runCommand(context, []);

      expect(moves(context)).toEqual([['A', 'B']]);
      expect(prompts(log())).toHaveLength(1);
      expect(stays(context)).toEqual(['B']);
    });
  }

  it('moves at most once more for each turn answered in its first step and refused in the next', { timeout: 60_000 }, async () => {
    const { context, log } = await onA('steps', ['A', 'B'], loginServer({ vague: true }), (runsLog) => ({
      ...typeable(runsLog, 'A,B', EXPIRED),
      FAKE_CLAUDE_BEFORE_REFUSAL: 'step',
      FAKE_CLAUDE_IDLE_MS: '14000',
    }));

    await runCommand(context, []);

    const turns = prompts(log()).length;
    expect(turns).toBeGreaterThan(1);
    expect(moves(context).length).toBeGreaterThan(1);
    expect(moves(context).length).toBeLessThanOrEqual(turns + 1);
  });

  it('says once a run that no answer can be seen, when prompts go on being taken without one', { timeout: 60_000 }, async () => {
    const s = await open('unseen', ['A'], loginServer());
    const prompt = (minutesAgo: number): void =>
      write(s.context, { type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: 'go on' } }, minutesAgo);
    const said = (): number => readEventRecords(configHome(s.context.ctx)).filter((e) => e.kind === 'record-unread').length;
    // One after another, the oldest first, until the line comes: it is counted
    // from the first look, and nothing outside says when ccx has looked.
    let minutesAgo = 100;
    const next = (): number => {
      minutesAgo -= 0.25;
      prompt(minutesAgo);
      return said();
    };
    await waitFor('the line', next, (n) => n > 0);
    // Not before half an hour of them.
    expect(minutesAgo).toBeLessThanOrEqual(70);
    prompt(0);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(await s.end()).toBe(0);
    expect(said()).toBe(1);
  });

  it('moves in place at a wall, however long something else holds the lock of the account it leaves', { timeout: 60_000 }, async () => {
    const { context, dirs, log } = await onA(
      'wall',
      ['A', 'B'],
      loginServer(),
      (runsLog) => ({ ...typeable(runsLog, 'A'), FAKE_CLAUDE_REFUSE_AS: '', FAKE_CLAUDE_IDLE_MS: '30000' }),
      { verifyCap: () => Promise.resolve(('limi' + 'ted') as 'allowed') },
    );
    const lock = path.join(dirs.A!, '.oauth_refresh.lock');
    const running = runCommand(context, []);
    started.push(() => running);
    await waitFor('the launch', log, (l) => launches(l).length === 1);
    // Its Claude renewed the login, which only the session holds now.
    signIn(sessionDirFor(process.pid, context.ctx), 'A', { login: 'A7', hours: 9 });
    mkdirSync(lock);
    // Held as a renewal under way holds it: touched, so nobody takes it for an abandoned one.
    try {
      await waitFor('the move', () => moves(context), (made) => made.length > 0, 25_000);
      expect(existsSync(lock)).toBe(true);
    } finally {
      rmdirSync(lock);
    }
    expect(await running).toBe(0);
    expect(launches(log()).map((l) => l.marker)).toEqual(['A']);
    expect(loginIn(dirs.A!).claudeAiOauth.refreshToken).toBe('r-A7');
  });

  it('saves the login its Claude renewed, though the refresh token stayed the same', { timeout: 60_000 }, async () => {
    const s = await open('same-refresh', ['A'], loginServer());
    const dir = sessionDirFor(process.pid, s.context.ctx);
    const login = loginIn(dir);
    const renewed = { ...login.claudeAiOauth, accessToken: 'a-newer', expiresAt: Date.now() + 9 * 3_600_000 };
    writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ ...login, claudeAiOauth: renewed }));
    expect(await s.end()).toBe(0);
    expect(loginIn(s.dirs.A!).claudeAiOauth).toEqual(renewed);
  });

  it('takes a renewal kept when its save failed home with its account, and never puts it in the next one', { timeout: 60_000 }, async () => {
    const s = await open('kept-renewal', ['A', 'B'], loginServer());
    signIn(s.dirs.B!, 'B', { hours: 2 });
    // The session's login, renewed, with the renewal kept beside the login it retired.
    const session = sessionDirFor(process.pid, s.context.ctx);
    signIn(session, 'A', { login: 'A2' });
    const login = JSON.stringify({ account: 'A', claudeAiOauth: { accessToken: 'a-A3', refreshToken: 'r-A3', expiresAt: Date.now() + 8 * 3_600_000 } });
    writeFileSync(path.join(session, KEPT_RENEWAL_FILE), JSON.stringify({ retired: sha256Fingerprint('r-A2'), login }));
    askToMoveTo(s.context, 'B');
    await waitFor('the switch', () => switched(s.context, 'B'), (n) => n === 1);
    // A session looks for a kept renewal every 5 seconds.
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    expect(loginIn(session).claudeAiOauth.accessToken).toBe('a-B');
    expect(await s.end()).toBe(0);
    expect(loginIn(s.dirs.A!).claudeAiOauth.accessToken).toBe('a-A3');
    expect(loginIn(s.dirs.B!).claudeAiOauth.accessToken).toBe('a-B');
  });

  it('leaves a login another session renewed alone, though the refresh token stayed the same', { timeout: 60_000 }, async () => {
    const s = await open('same-refresh-older', ['A'], loginServer());
    const login = loginIn(s.dirs.A!);
    const newer = { ...login.claudeAiOauth, accessToken: 'a-newer', expiresAt: Date.now() + 20 * 3_600_000 };
    writeFileSync(path.join(s.dirs.A!, '.credentials.json'), JSON.stringify({ ...login, claudeAiOauth: newer }));
    expect(await s.end()).toBe(0);
    expect(loginIn(s.dirs.A!).claudeAiOauth).toEqual(newer);
  });

  it('writes nothing over its account at the end when the account holds that very login', { timeout: 60_000 }, async () => {
    const s = await open('end', ['A'], loginServer());
    expect(await s.end()).toBe(0);
    expect(existsSync(previousCredentialPath(s.dirs.A!))).toBe(false);
    expect(loginIn(s.dirs.A!).claudeAiOauth.refreshToken).toBe('r-A');
  });
});
