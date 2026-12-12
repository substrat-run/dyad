/**
 * Keeps the agent from passing a person's approval to the `substrat` CLI:
 * `substrat plan --approve` (a design) and any `--ack-*` flag (a permission,
 * migration or export-break acknowledgement on promote).
 *
 * Ported from the Substrat plugin's approvals mod (`hooks/approvals-parse.ts`:
 * `segments`, `substratCalls`, `approvalFlags`, `refusalFor`). Like there, it
 * is a tripwire, not a security boundary: it reads a command the way a shell
 * roughly would, so a determined workaround (a script file, `eval`) gets
 * past it. What actually holds is that Substrat checks the approved digest,
 * and that the user's own button is the one place in Dyad meant to approve.
 */

/** One `substrat` invocation inside a shell command. */
export interface SubstratCall {
  readonly launcher: readonly string[];
  readonly args: readonly string[];
}

const SEPARATORS = new Set(["&&", "||", ";", "|", "\n"]);

/**
 * A shell command as its simple commands, each a list of words: quotes
 * joined and removed, split at `&&`, `||`, `;`, `|` and newlines. Not a shell
 * parser: enough to find a `substrat` call and its flags.
 */
export function segments(command: string): string[][] {
  const out: string[][] = [[]];
  let word = "";
  let inWord = false;
  let quote: '"' | "'" | null = null;
  const end = () => {
    if (inWord) out[out.length - 1]!.push(word);
    word = "";
    inWord = false;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < command.length)
        word += command[++i];
      else word += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (c === "\\" && i + 1 < command.length) {
      word += command[++i];
      inWord = true;
    } else if (c === " " || c === "\t") {
      end();
    } else if (SEPARATORS.has(c) || (c === "&" && command[i + 1] === "&")) {
      end();
      if (c === "&" || (c === "|" && command[i + 1] === "|")) i++;
      out.push([]);
    } else {
      word += c;
      inWord = true;
    }
  }
  end();
  return out.filter((s) => s.length > 0);
}

/** `substrat`, `./node_modules/.bin/substrat`, `@substrat-run/cli[@version]`. */
function isCli(word: string): boolean {
  const base = word.slice(word.lastIndexOf("/") + 1);
  return base === "substrat" || /^@substrat-run\/cli(@.*)?$/.test(word);
}

/** Words that may precede the CLI: a package runner, its flags, `env` and assignments. */
const LAUNCHER_WORD =
  /^(npx|pnpm|npm|yarn|bunx|bun|exec|dlx|x|env|-{1,2}[\w-]+(=.*)?|[A-Za-z_][A-Za-z0-9_]*=.*)$/;

/**
 * Every `substrat` call in a shell command, in order. The CLI must start its
 * segment after nothing but launcher words (`npx`, `pnpm exec`, `env X=1`),
 * so an `echo` or a commit message that mentions a flag is not a call.
 */
export function substratCalls(command: string): SubstratCall[] {
  const calls: SubstratCall[] = [];
  for (const words of segments(command)) {
    const at = words.findIndex(isCli);
    if (at === -1 || !words.slice(0, at).every((w) => LAUNCHER_WORD.test(w)))
      continue;
    calls.push({
      launcher: words.slice(0, at + 1),
      args: words.slice(at + 1),
    });
  }
  return calls;
}

/** The approval flags in one call's arguments: every `--ack-*`, and `--approve` on `plan`. */
export function approvalFlags(args: readonly string[]): string[] {
  const flags = args
    .filter((a) => a.startsWith("--ack-"))
    .map((a) => a.split("=")[0]!);
  if (
    args[0] === "plan" &&
    args.some((a) => a === "--approve" || a.startsWith("--approve="))
  )
    flags.unshift("--approve");
  return [...new Set(flags)];
}

/** Why the agent may not run this command, or undefined when it may. */
export function substratApprovalRefusal(command: string): string | undefined {
  const flags = substratCalls(command).flatMap((c) => approvalFlags(c.args));
  if (flags.length === 0) return undefined;
  return (
    `${flags.join(", ")} ${flags.length === 1 ? "is" : "are"} the user's approval, not yours. ` +
    "Run the same command without the approval flags, show the user what it prints, " +
    "and ask them to approve it themselves."
  );
}
