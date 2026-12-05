/** Prompts and arbitrary config can contain credentials or change the launch target. Only persist reproducible options. */
export function terminalRecoveryArgs(args: readonly string[]): string[] | undefined {
  const flags: Readonly<Record<string, RegExp>> = {
    '--sandbox': /^(read-only|workspace-write|danger-full-access)$/, '-s': /^(read-only|workspace-write|danger-full-access)$/,
    '--ask-for-approval': /^(untrusted|on-request|never)$/, '-a': /^(untrusted|on-request|never)$/,
    '--model': /^[a-zA-Z0-9._-]+$/, '-m': /^[a-zA-Z0-9._-]+$/,
    '--profile': /^[a-zA-Z0-9._-]+$/, '-p': /^[a-zA-Z0-9._-]+$/,
    '-c': /^model_reasoning_effort=(["']?)(low|medium|high|xhigh|max|ultra)\1$/,
  };
  const options: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const argument = args[i]!;
    if (argument === '--no-alt-screen') {
      // Keep the display preference available when resuming with the thread's saved settings.
      if (options[0] !== argument) options.unshift(argument);
      continue;
    }
    const equals = argument.startsWith('--') ? argument.indexOf('=') : -1;
    const flag = equals < 0 ? argument : argument.slice(0, equals);
    const value = equals < 0 ? args[++i] : argument.slice(equals + 1);
    const option = flag === '--config' ? '-c' : flag;
    if (!value || !Object.hasOwn(flags, option) || !flags[option]!.test(value)) return;
    options.push(option, value);
  }
  return options;
}

/** A new manager gets the project's highest access; the client's own sandbox, approval or profile wins. */
export function managerCodexPermissions(options: string[]): string[] {
  const own = ['-s', '--sandbox', '-a', '--ask-for-approval', '-p', '--profile'];
  return own.some(flag => options.includes(flag)) ? options : [...options, '--sandbox', 'danger-full-access', '--ask-for-approval', 'never'];
}
