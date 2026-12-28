import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runPtySession, type CapContext, type CarryOnEvent, type SignedOutVerdict } from '../../src/launcher/pty-session.js';
import type { SessionOutcome } from '../../src/launcher/hot-swap.js';
import {
  FAKE_ENV,
  ID,
  PROMPT,
  PTY_AVAILABLE,
  QUICK,
  TYPEABLE,
  carryOnEnded,
  fakeClaude,
  keyboard,
  prompts,
  readLog,
  waitFor,
  type Entry,
} from './typeable-claude.js';

/**
 * Somebody at the keyboard when ccx is about to move a session whose login was
 * refused: they have just read "Please run /login" and are writing, or signing
 * in. One Claude in a pseudo-terminal, on A, refused for its login; the test
 * is its keyboard, and says what the check comes to and how a move is made.
 */

const HOLD_MS = 2_500;

function refusedAtTheKeyboard(
  /** Called when the login is asked about; the answer waits for it. */
  onAsked: (press: (text: string) => void) => unknown,
  verdict: SignedOutVerdict = { kind: 'move', finished: true },
  /** Set when the session turns out, at the move, to hold a login that works after all. */
  onMove: { keepsDraft?: true } = {},
  /** The refusal waits this long to be judged; `onWait` is called once it does. */
  wait: { ms: number; onWait: (press: (text: string) => void) => void } | null = null,
  env: Record<string, string> = {},
): {
  log: () => Entry[];
  events: CarryOnEvent[];
  moves: Array<{ at: number; context: CapContext }>;
  press: (text: string) => void;
  lastKeyAt: () => number;
  end: () => void;
  outcome: Promise<SessionOutcome>;
} {
  const dir = mkdtempSync(path.join(tmpdir(), 'cas-signed-out-typing-'));
  const runsLog = path.join(dir, 'runs.jsonl');
  const endNow = path.join(dir, 'end-now');
  const signIn = (name: string): void =>
    writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ account: name }), 'utf8');
  signIn('A');
  Object.assign(process.env, TYPEABLE, {
    FAKE_CLAUDE_RUNS_LOG: runsLog,
    FAKE_CLAUDE_EXIT_WHEN: endNow,
    FAKE_CLAUDE_IDLE_MS: '30000',
    FAKE_CLAUDE_REFUSE_AFTER_MS: '1500',
    FAKE_CLAUDE_REFUSE_AS: 'signed-out',
    ...env,
  });
  const events: CarryOnEvent[] = [];
  const moves: Array<{ at: number; context: CapContext }> = [];
  const keys = keyboard();
  let lastKeyAt = 0;
  const press = (text: string): void => {
    lastKeyAt = Date.now();
    keys.press(text);
  };
  let waits = false;
  const outcome = runPtySession({
    claude: { bin: process.execPath, prefixArgs: [fakeClaude] },
    args: ['--session-id', ID],
    configDir: dir,
    input: keys.input,
    onConversation: () => {},
    ...(wait
      ? {
          limitGate: {
            held: () => false,
            ignores: () => false,
            loginWait: () => {
              if (waits) return 0;
              waits = true;
              wait.onWait(press);
              return wait.ms;
            },
          },
        }
      : {}),
    verifySignedOut: async () => {
      await onAsked(press);
      return verdict;
    },
    onCapConfirmed: (_hit, context) => {
      moves.push({ at: Date.now(), context });
      if (!context.relieve) return { kind: 'restart' };
      signIn('B');
      return { kind: 'relieved', account: 'B', carryOn: { prompt: PROMPT, canRelaunch: true, ...onMove } };
    },
    onCarryOn: (event) => events.push(event),
    carryOnTiming: QUICK,
    typingHoldMs: HOLD_MS,
  });
  return {
    log: () => readLog(runsLog),
    events,
    moves,
    press,
    lastKeyAt: () => lastKeyAt,
    end: () => writeFileSync(endNow, '', 'utf8'),
    outcome,
  };
}

describe.skipIf(!PTY_AVAILABLE && !process.env.CI)('a login refused with somebody at the keyboard', () => {
  afterEach(() => {
    for (const name of [...FAKE_ENV, 'FAKE_CLAUDE_REFUSE_AS']) delete process.env[name];
  });

  it('moves the session only once they have stopped writing, and leaves what they wrote to them', { timeout: 60_000 }, async () => {
    let typing: NodeJS.Timeout | undefined;
    const claude = refusedAtTheKeyboard((press) => {
      let left = 8;
      press('w');
      typing = setInterval(() => {
        press('w');
        left -= 1;
        if (left === 0) clearInterval(typing);
      }, 400);
    });
    try {
      await waitFor('the move', () => claude.moves, (moves) => moves.length > 0);
      // Never under a key: a whole hold after the last one, and all of them pressed by then.
      expect(claude.moves[0]!.at - claude.lastKeyAt()).toBeGreaterThanOrEqual(HOLD_MS);
      expect(claude.moves).toHaveLength(1);
      await waitFor('the end of the prompt', () => claude.events, carryOnEnded);
      expect(claude.events).toEqual([expect.objectContaining({ kind: 'done', outcome: 'attended' })]);
      expect(prompts(claude.log())).toEqual([]);
    } finally {
      clearInterval(typing);
      claude.end();
    }
    expect((await claude.outcome).kind).toBe('ok');
  });

  it('is an ordinary end when they close Claude while the move is held for them, not a move to another account', { timeout: 60_000 }, async () => {
    const claude = refusedAtTheKeyboard((press) => {
      press('never mind');
      setTimeout(() => claude.end(), 800);
    });
    expect((await claude.outcome).kind).toBe('ok');
    expect(claude.moves).toEqual([]);
  });

  it('is one too when they close it while the login is still being asked about', { timeout: 60_000 }, async () => {
    const claude = refusedAtTheKeyboard((press) => {
      press('never mind');
      setTimeout(() => claude.end(), 300);
      return new Promise((resolve) => setTimeout(resolve, 3_000));
    });
    expect((await claude.outcome).kind).toBe('ok');
    expect(claude.moves).toEqual([]);
  });

  it('types nothing into a conversation that went on, and was answered, while the login was asked about', { timeout: 60_000 }, async () => {
    const claude = refusedAtTheKeyboard(
      (press) => {
        press('never mind, do this\r');
        // Asked about until ccx, which looks every 1.2 s, has had three looks at the answer.
        return waitFor('their prompt', () => prompts(claude.log()), (sent) => sent.length === 1).then(
          () => new Promise((resolve) => setTimeout(resolve, 4_500)),
        );
      },
      { kind: 'working', account: 'A', carryOn: { prompt: PROMPT, canRelaunch: true } },
      {},
      null,
      { FAKE_CLAUDE_REFUSE_ON: '' },
    );
    try {
      await waitFor('the end of the prompt', () => claude.events, (events) => events.length > 0);
      expect(claude.events).toEqual([expect.objectContaining({ kind: 'done', outcome: 'attended' })]);
      expect(prompts(claude.log())).toHaveLength(1);
    } finally {
      claude.end();
    }
    expect((await claude.outcome).kind).toBe('ok');
  });

  it('leaves what they wrote while a refusal waited to be judged where it is, as when it is judged at once', { timeout: 60_000 }, async () => {
    let asked = false;
    const claude = refusedAtTheKeyboard(() => (asked = true), undefined, {}, {
      ms: 1_500,
      onWait: (press) => setTimeout(() => press('half a thought'), 200),
    });
    try {
      const ended = (events: CarryOnEvent[]): boolean => carryOnEnded(events) || events.some((e) => e.kind === 'relaunch');
      await waitFor('the end of the prompt', () => claude.events, ended);
      expect(asked).toBe(true);
      expect(claude.events).toEqual([expect.objectContaining({ kind: 'done', outcome: 'attended' })]);
      expect(prompts(claude.log())).toEqual([]);
    } finally {
      claude.end();
    }
    expect((await claude.outcome).kind).toBe('ok');
  });

  for (const found of ['by the check', 'at the move'] as const) {
    it(`leaves a draft written before the refusal where it is once the login is found to work, ${found}`, { timeout: 60_000 }, async () => {
      const claude =
        found === 'by the check'
          ? refusedAtTheKeyboard(() => {}, { kind: 'working', account: 'A', carryOn: { prompt: PROMPT, canRelaunch: true } })
          : refusedAtTheKeyboard(() => {}, undefined, { keepsDraft: true });
      // Before the login is refused, 1.5 s in.
      setTimeout(() => claude.press('half a thought'), 700);
      try {
        const ended = (events: CarryOnEvent[]): boolean => carryOnEnded(events) || events.some((e) => e.kind === 'relaunch');
        await waitFor('the end of the prompt', () => claude.events, ended);
        expect(claude.events).toEqual([expect.objectContaining({ kind: 'done', outcome: 'left' })]);
        expect(claude.events[0]).toMatchObject({ why: expect.stringMatching(/the login works again/) });
        expect(prompts(claude.log())).toEqual([]);
      } finally {
        claude.end();
      }
      expect((await claude.outcome).kind).toBe('ok');
    });
  }
});
