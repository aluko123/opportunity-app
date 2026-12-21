/**
 * Command-line flags for a run, turned into the environment settings they stand for:
 *   --only <source>[,<source>]   run only these public sources (PUBLIC_ONLY)
 *   --state <ST>[,<ST>]          limit the run to these states (ONLY_STATES)
 * Anything else is an error, so a typo is not silently ignored.
 */
export function envFromArgs(argv: string[], env: NodeJS.ProcessEnv = process.env, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  const flags: Record<string, string> = { '--only': 'PUBLIC_ONLY', '--state': 'ONLY_STATES', ...extra };
  for (let i = 0; i < argv.length; i++) {
    const name = flags[argv[i]!];
    const value = argv[i + 1];
    if (!name) throw new Error(`Unknown option "${argv[i]}". Options: ${Object.keys(flags).join(', ')}`);
    if (!value || value.startsWith('--')) throw new Error(`${argv[i]} needs a value`);
    out[name] = value;
    i++;
  }
  return out;
}
