import { listAccounts } from '../accounts/registry.js';
import { probeAllRemembered } from '../health/login-checks.js';
import { accountEmail } from '../accounts/account-email.js';
import { getClaude, type CliContext } from '../context.js';

/** Print detailed health JSON for one account, or all of them. */
export async function statusCommand(context: CliContext, name?: string): Promise<number> {
  const accounts = listAccounts(context.ctx);
  const targets = name ? accounts.filter((a) => a.name === name) : accounts;
  if (name && targets.length === 0) {
    context.out(`account "${name}" not found`);
    return 1;
  }

  // Remembered for a cheap `ccx state` (health/login-checks), for all of them.
  const healths = await probeAllRemembered(targets, { claude: getClaude(context) }, context.ctx);
  // Each account named as `ccx state` names it (accounts/account-email): what
  // its check reports, else what is recorded for it. A blank reported address
  // with nothing recorded is none, so the field is left out rather than kept.
  const named = healths.map((h) => {
    const { email: reported, ...rest } = h;
    const email = accountEmail(targets.find((a) => a.name === h.name) ?? {}, reported);
    if (email === reported) return h;
    return email === undefined ? rest : { ...rest, email };
  });
  // Wrapped rather than bare, so every machine-readable output on this CLI has
  // the same envelope. Two of five carrying a schemaVersion was a trap for
  // whoever wrote against the other three.
  context.out(JSON.stringify({ schemaVersion: 1, accounts: named }, null, 2));
  return 0;
}
