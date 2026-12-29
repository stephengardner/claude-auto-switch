import { laterRefusal, type LoginRefusal, type Refusal, type RefusalFollower } from './transcript.js';

/**
 * A say in which refused turns a session's ccx acts on.
 *
 * A refused turn normally means the session's account is out. While the
 * session is on another account for a moment (a page published as its home
 * account), a turn that account refuses says nothing about the session's own,
 * and acting on it would cap the wrong account or move a session that has
 * room.
 */
export interface RefusalGate {
  /** While true, refused turns are not read: they stay in the record until it is not. */
  held(): boolean;
  /** A turn to pass over, by what the record says of it. */
  ignores(refusal: Refusal): boolean;
  /**
   * How long a turn refused for its login at `at` waits to be judged, in
   * milliseconds, while it may be about the login before the one Claude holds;
   * null when it says nothing about that one. Asked again after the wait, unless
   * a prompt or an answer has been seen since: what became of that turn says more.
   * Nor once Claude is in another conversation, whose next turn says it anew.
   */
  loginWait?(at: number): number | null;
  /** Whether a prompt to carry on is under way, whose outcome a waiting refusal waits for too. */
  promptDue?(): boolean;
  /** A turn was answered at `at`; told once, before a refusal read with it is handed on. */
  answered?(at: number): void;
  /** Prompts were taken over UNANSWERED_MS, and neither an answer nor a refusal was seen. */
  unanswered?(): void;
}

const UNANSWERED_MS = 30 * 60_000;

/** `follower`, behind `gate`. */
export function gateRefusals(follower: RefusalFollower, gate: RefusalGate | undefined): RefusalFollower {
  if (!gate) return follower;
  let readable = false;
  let waiting: { text: string; at: number; until: number } | null = null;
  let conversation: string | null = null;
  /** The newest answer told of: a record written anew is read again from the start. */
  let told = 0;
  let promptedSince: number | null = null;
  return {
    poll(id) {
      // Nothing is read while held, so the next look after it still has all of it.
      if (gate.held()) {
        return { readable, refusals: [], promptAt: null, answeredAt: null, refusedAt: null, subagentsWrote: false, signedOut: null };
      }
      const news = follower.poll(id);
      readable = news.readable;
      const { promptAt, answeredAt } = news;
      if (answeredAt !== null && answeredAt > told) gate.answered?.((told = answeredAt));
      if (id !== conversation) waiting = null;
      conversation = id;
      if (promptAt !== null && promptAt - (promptedSince ??= promptAt) >= UNANSWERED_MS) gate.unanswered?.();
      if (answeredAt !== null || news.refusals.length > 0 || news.signedOut) promptedSince = null;

      if (news.signedOut && laterRefusal(waiting, news.signedOut) !== waiting) {
        waiting = { text: news.signedOut.text, at: news.signedOut.at ?? Date.now(), until: 0 };
      }
      // One read can bring the refusal and what came after it.
      if (waiting && Math.max(promptAt ?? 0, answeredAt ?? 0) > waiting.at) waiting = null;
      let signedOut: LoginRefusal | null = null;
      if (waiting && Date.now() >= waiting.until && (waiting.until === 0 || !gate.promptDue?.())) {
        const wait = gate.loginWait?.(waiting.at);
        if (wait) {
          waiting.until = Date.now() + wait;
        } else {
          signedOut = wait === null ? null : { text: waiting.text, at: waiting.at };
          waiting = null;
        }
      }
      return { ...news, refusals: news.refusals.filter((refusal) => !gate.ignores(refusal)), signedOut };
    },
  };
}
