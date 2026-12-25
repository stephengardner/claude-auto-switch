import { listAccounts } from '../accounts/registry.js';
import { accountEmail } from '../accounts/account-email.js';
import { getActive } from '../state/active.js';
import { probeAll } from '../health/prober.js';
import { probeAllRemembered } from '../health/login-checks.js';
import { loadLedger } from '../ledger/ledger.js';
import { renderTable } from '../util/table.js';
import { signedInAndNotRejected } from '../health/signed-in.js';
import { getClaude, type CliContext } from '../context.js';
import { tagNote } from '../accounts/tags.js';
import { selectAccounts } from './tags.js';

/**
 * Injected in tests so the table can be checked without spawning a probe per
 * account. Driving the real prober makes an assertion depend on a subprocess
 * finishing, which passed on one platform and failed on another once already.
 */
export interface ListCommandDeps {
  probe?: typeof probeAll;
}

/** Show every account with its live health in a table (or JSON with --json). */
export async function listCommand(
  context: CliContext,
  deps: ListCommandDeps = {},
  options: { tagged?: readonly string[] } = {},
): Promise<number> {
  let accounts = listAccounts(context.ctx);
  if ((options.tagged ?? []).length > 0) {
    const selected = selectAccounts(context, { tagged: options.tagged });
    if ('refusal' in selected) {
      // Asked for JSON, the refusal comes in the same envelope: prose would be
      // a parse error for whoever reads it.
      context.out(
        context.json
          ? JSON.stringify({ schemaVersion: 1, accounts: [], error: selected.refusal }, null, 2)
          : selected.refusal,
      );
      return 1;
    }
    accounts = selected.accounts;
  }
  if (accounts.length === 0) {
    // A reader asking for JSON gets JSON, even when the answer is "nothing".
    // Prose here is a parse error at the worst possible moment: first run,
    // before any account exists.
    if (context.json) {
      context.out(JSON.stringify({ schemaVersion: 1, accounts: [] }, null, 2));
      return 0;
    }
    context.out('no accounts registered (run: ccx add <name>)');
    return 0;
  }

  const active = getActive(context.ctx);
  const ledger = loadLedger(context.ctx);
  const now = Date.now();
  // Remembered for a cheap `ccx state` (health/login-checks).
  const healths = await (deps.probe ?? ((a, d) => probeAllRemembered(a, d, context.ctx)))(accounts, {
    claude: getClaude(context),
  });
  const byName = new Map(healths.map((h) => [h.name, h]));
  // The probe reports a refused login as signed in, because the file still
  // looks like one. This table is where someone looks to find out which
  // accounts they can use, so showing yes for a login ccx already knows is
  // finished is the most misleading place to say it.
  const usable = signedInAndNotRejected(healths, accounts, context.ctx);

  const rows = accounts.map((a) => {
    const h = byName.get(a.name);
    const cap = ledger.caps.find((c) => c.account === a.name && (c.capUntil === null || c.capUntil > now));
    return {
      active: a.name === active ? '*' : '',
      name: a.name,
      email: accountEmail(a, h?.email) ?? '',
      plan: h?.plan ?? a.plan ?? '',
      loggedIn: usable.has(a.name) ? 'yes' : 'no',
      cappedUntil: cap ? (cap.capUntil ? new Date(cap.capUntil).toLocaleTimeString() : 'indefinite') : '',
      tags: a.tags ?? [],
    };
  });

  if (context.json) {
  // Wrapped rather than bare, so every machine-readable output on this CLI has
  // the same envelope. Two of five carrying a schemaVersion was a trap for
  // whoever wrote against the other three.
    context.out(JSON.stringify({ schemaVersion: 1, accounts: rows }, null, 2));
    return 0;
  }

  context.out(
    renderTable(rows.map((r) => ({ ...r, tags: tagNote(r.tags) })), [
      { key: 'active', header: '' },
      { key: 'name', header: 'ACCOUNT' },
      { key: 'email', header: 'EMAIL' },
      { key: 'plan', header: 'PLAN' },
      { key: 'loggedIn', header: 'LOGGED IN' },
      { key: 'cappedUntil', header: 'CAPPED UNTIL' },
      { key: 'tags', header: 'TAGS' },
    ]),
  );
  return 0;
}
