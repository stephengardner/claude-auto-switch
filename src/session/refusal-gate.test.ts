import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gateRefusals, type RefusalGate } from './refusal-gate.js';
import { createRefusalFollower, type RecordNews, type Refusal, type RefusalFollower } from './transcript.js';

const refusal = (at: number | null): Refusal => ({
  error: 'rate_limit',
  apiError: null,
  status: 429,
  text: 'Out of room for now.',
  at,
  sidechain: false,
});

/** A record that hands over, on each look, whatever was written since the last one. */
function recordOf(): { follower: RefusalFollower; write: (r: Refusal) => void; looks: () => number } {
  let waiting: Refusal[] = [];
  let looks = 0;
  return {
    follower: {
      poll: () => {
        looks += 1;
        const refusals = waiting;
        waiting = [];
        return { readable: true, refusals, promptAt: null, answeredAt: null, refusedAt: null, subagentsWrote: false, signedOut: null };
      },
    },
    write: (r) => waiting.push(r),
    looks: () => looks,
  };
}

describe('holding refused turns back', () => {
  it('changes nothing with no gate', () => {
    const record = recordOf();
    expect(gateRefusals(record.follower, undefined)).toBe(record.follower);
  });

  it('does not read the record at all while held, so what was written waits', () => {
    const record = recordOf();
    let held = true;
    const gate: RefusalGate = { held: () => held, ignores: () => false };
    const gated = gateRefusals(record.follower, gate);
    record.write(refusal(1_000));
    expect(gated.poll('id')).toEqual({ readable: false, refusals: [], promptAt: null, answeredAt: null, refusedAt: null, subagentsWrote: false, signedOut: null });
    expect(record.looks()).toBe(0);
    held = false;
    expect(gated.poll('id').refusals).toEqual([refusal(1_000)]);
  });

  it('says the record is as readable as it last was while held, so nothing else stands in for it', () => {
    const record = recordOf();
    let held = false;
    const gated = gateRefusals(record.follower, { held: () => held, ignores: () => false });
    expect(gated.poll('id').readable).toBe(true);
    held = true;
    // Nor a prompt or a subagent's writing: those are read on the first look after it.
    expect(gated.poll('id')).toEqual({ readable: true, refusals: [], promptAt: null, answeredAt: null, refusedAt: null, subagentsWrote: false, signedOut: null });
  });

  it('drops the turns the gate says to pass over, and keeps the rest in order', () => {
    const record = recordOf();
    const gate: RefusalGate = { held: () => false, ignores: (r) => r.at !== null && r.at >= 2_000 && r.at <= 3_000 };
    const gated = gateRefusals(record.follower, gate);
    for (const at of [1_999, 2_000, 2_500, 3_000, 3_001, null]) record.write(refusal(at));
    expect(gated.poll('id').refusals.map((r) => r.at)).toEqual([1_999, 3_001, null]);
  });

  /** A record whose next look brings what `write` was given, behind a gate that says how long a refused login waits. */
  const withLogin = (waits: (at: number) => number | null, promptDue?: () => boolean) => {
    let next: Partial<RecordNews> = {};
    const told: number[] = [];
    const follower: RefusalFollower = {
      poll: () => {
        const news = { readable: true, refusals: [], promptAt: null, answeredAt: null, refusedAt: null, subagentsWrote: false, signedOut: null, ...next };
        next = {};
        return news;
      },
    };
    const gated = gateRefusals(
      follower,
      { held: () => false, ignores: () => false, loginWait: waits, answered: (at) => told.push(at), unanswered: () => told.push(-1), ...(promptDue ? { promptDue } : {}) },
    );
    return { look: (news: Partial<RecordNews> = {}, id = 'id') => ((next = news), gated.poll(id).signedOut), told };
  };
  const out = (at: number | null) => ({ text: 'Login expired', at });
  afterEach(() => vi.useRealTimers());

  it('hands on a refused login at once, after its wait, or never, as the gate says', () => {
    vi.useFakeTimers({ now: 10_000 });
    let wait: number | null = 0;
    const { look } = withLogin(() => wait);
    expect(look({ signedOut: out(9_000) })).toEqual(out(9_000));
    expect(look()).toBeNull();
    // With no time of its own it was read now.
    expect(look({ signedOut: out(null) })).toEqual(out(10_000));
    wait = null;
    expect(look({ signedOut: out(9_500) })).toBeNull();
    wait = 5_000;
    expect(look({ signedOut: out(9_900) })).toBeNull();
    vi.setSystemTime(14_999);
    wait = 0;
    expect(look()).toBeNull();
    vi.setSystemTime(15_000);
    expect(look()).toEqual(out(9_900));
    expect(look()).toBeNull();
  });

  it('lets a refused login that waits go once a later prompt or answer is seen, and holds it while a prompt is due', () => {
    vi.useFakeTimers({ now: 10_000 });
    let due = false;
    const { look } = withLogin((at) => (Date.now() < 15_000 ? 15_000 - at : 0), () => due);
    for (const later of [{ promptAt: 10_001 }, { answeredAt: 10_001 }]) {
      vi.setSystemTime(10_000);
      expect(look({ signedOut: out(10_000) })).toBeNull();
      look(later);
      vi.setSystemTime(20_000);
      expect(look()).toBeNull();
    }
    vi.setSystemTime(10_000);
    expect(look({ signedOut: out(10_000), promptAt: 9_999 })).toBeNull();
    vi.setSystemTime(20_000);
    due = true;
    expect(look()).toBeNull();
    due = false;
    expect(look()).toEqual(out(10_000));
  });

  it('keeps the newest refused login waiting, whichever is read last', () => {
    vi.useFakeTimers({ now: 10_000 });
    // One from before 9 s says nothing about the login held now.
    const { look } = withLogin((at) => (at < 9_000 ? null : Math.max(0, 15_000 - Date.now())));
    expect(look({ signedOut: out(9_500) })).toBeNull();
    // A subagent's record that could not be read before.
    expect(look({ signedOut: out(8_000) })).toBeNull();
    vi.setSystemTime(15_000);
    expect(look()).toEqual(out(9_500));
  });

  it('takes a refused login read together with a later prompt or answer for settled, and one after both for news', () => {
    const { look } = withLogin(() => 0);
    expect(look({ signedOut: out(5), promptAt: 6 })).toBeNull();
    expect(look({ signedOut: out(5), answeredAt: 6 })).toBeNull();
    expect(look({ signedOut: out(5), promptAt: 6, answeredAt: 7 })).toBeNull();
    // Nor does it come up at a later look.
    expect(look()).toBeNull();
    expect(look({ signedOut: out(8), promptAt: 6, answeredAt: 7 })).toEqual(out(8));
  });

  it('lets a refused login that waits go once Claude is in another conversation', () => {
    vi.useFakeTimers({ now: 10_000 });
    const { look } = withLogin((at) => (Date.now() < 15_000 ? 15_000 - at : 0));
    expect(look({ signedOut: out(10_000) })).toBeNull();
    vi.setSystemTime(20_000);
    expect(look({}, 'another')).toBeNull();
    expect(look({}, 'id')).toBeNull();
  });

  it('tells of an answer once, though the record it is in is read again from the start', () => {
    const { look, told } = withLogin(() => 0);
    look({ answeredAt: 20 });
    expect(look({ signedOut: out(30) })).toEqual(out(30));
    look({ answeredAt: 20, signedOut: out(30) });
    expect(told).toEqual([20]);
    look({ answeredAt: 40 });
    expect(told).toEqual([20, 40]);
  });

  it('judges a refused login once, though the record is written anew, shorter, with the answer after it', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cas-refusal-gate-'));
    const file = path.join(dir, 'projects', 'p', 'talk.jsonl');
    mkdirSync(path.dirname(file), { recursive: true });
    const entry = (second: number, message: Record<string, unknown>, more: Record<string, unknown> = {}): string =>
      `${JSON.stringify({ type: 'assistant', isSidechain: false, timestamp: new Date(second * 1_000).toISOString(), message: { role: 'assistant', ...message }, ...more })}\n`;
    const said = (text: string) => [{ type: 'text', text }];
    const refused = entry(
      10,
      { model: '<synthetic>', content: said('Please run /login') },
      { isApiErrorMessage: true, error: 'authentication_failed', apiErrorStatus: 401 },
    );
    const answer = entry(20, { model: 'claude-opus-5-5', content: said('done') });
    const gated = gateRefusals(createRefusalFollower(dir, true), { held: () => false, ignores: () => false, loginWait: () => 0 });

    writeFileSync(file, entry(5, { model: 'claude-opus-5-5', content: said('a long answer '.repeat(50)) }) + refused);
    expect(gated.poll('talk').signedOut?.at).toBe(10_000);
    writeFileSync(file, refused + answer);
    expect(gated.poll('talk')).toMatchObject({ readable: true, answeredAt: 20_000, signedOut: null });
  });

  it('tells of an answer before a refusal read with it, and of half an hour of prompts with neither', () => {
    const { look, told } = withLogin((at) => (told.length > 0 ? 0 : at));
    expect(look({ answeredAt: 5, signedOut: out(6) })).toEqual(out(6));
    const min = 60_000;
    for (const promptAt of [min, 30 * min]) look({ promptAt });
    // Answered in between, so counted from the next one on.
    look({ answeredAt: 30 * min + 1 });
    for (const promptAt of [40 * min, 69 * min]) look({ promptAt });
    expect(told).toEqual([5, 30 * min + 1]);
    look({ promptAt: 70 * min });
    expect(told.at(-1)).toBe(-1);
  });
});
