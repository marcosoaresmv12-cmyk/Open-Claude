/**
 * Command semantics configuration for interpreting exit codes in PowerShell.
 *
 * PowerShell-native cmdlets do NOT need exit-code semantics:
 *   - Select-String (grep equivalent) exits 0 on no-match (returns $null)
 *   - Compare-Object (diff equivalent) exits 0 regardless
 *   - Test-Path exits 0 regardless (returns bool via pipeline)
 * Native cmdlets signal failure via terminating errors ($?), not exit codes.
 *
 * However, EXTERNAL executables invoked from PowerShell DO set $LASTEXITCODE,
 * and many use non-zero codes to convey information rather than failure:
 *   - grep.exe / rg.exe (Git for Windows, scoop, etc.): 1 = no match
 *   - findstr.exe (Windows native): 1 = no match
 *   - robocopy.exe (Windows native): 0-7 = success, 8+ = error (notorious!)
 *
 * Without this module, PowerShellTool throws ShellError on any non-zero exit,
 * so `robocopy` reporting "files copied successfully" (exit 1) shows as an error.
 */

export type CommandSemantic = (
  exitCode: number,
  stdout: string,
  stderr: string,
) => {
  isError: boolean
  message?: string
}

/**
 * Default semantic: treat only 0 as success, everything else as error
 */
const DEFAULT_SEMANTIC: CommandSemantic = (exitCode, _stdout, _stderr) => ({
  isError: exitCode !== 0,
  message:
    exitCode !== 0 ? `Command failed with exit code ${exitCode}` : undefined,
})

/**
 * grep / ripgrep: 0 = matches found, 1 = no matches, 2+ = error
 */
const GREP_SEMANTIC: CommandSemantic = (exitCode, _stdout, _stderr) => ({
  isError: exitCode >= 2,
  message: exitCode === 1 ? 'No matches found' : undefined,
})

/**
 * Linter / test-runner semantic: 0 = clean, 1 = violations or test failures
 * REPORTED (not a tool crash), 2+ = genuine tool error.
 *
 * Tools like ruff, eslint, pytest, jest, mypy, flake8 and prettier exit 1 to
 * signal "I ran fine and found problems". Treating that as a tool error makes
 * the model retry the identical command instead of reading the report. (tsc
 * inverts this shape — it exits 2 for type errors and 1 for bad usage — so it
 * uses TSC_SEMANTIC below.)
 */
const LINTER_TEST_SEMANTIC: CommandSemantic = (exitCode, _stdout, _stderr) => ({
  isError: exitCode >= 2,
  message:
    exitCode === 1
      ? 'Violations or test failures reported'
      : exitCode >= 2
        ? `Command failed with exit code ${exitCode}`
        : undefined,
})

/**
 * TypeScript compiler semantic. tsc does NOT follow the linter shape: a clean
 * run that finds type errors exits 2 (diagnostics to report, not a tool
 * failure), an invalid CLI option or bad config exits 1, and project-reference
 * problems exit 3+. So exit 2 is reported output while every other non-zero exit
 * is a genuine tool error — the inverse of LINTER_TEST_SEMANTIC's exit-1 case.
 */
const TSC_SEMANTIC: CommandSemantic = (exitCode, _stdout, _stderr) => ({
  isError: exitCode !== 0 && exitCode !== 2,
  message:
    exitCode === 2
      ? 'Type errors reported'
      : exitCode !== 0
        ? `Command failed with exit code ${exitCode}`
        : undefined,
})

/**
 * pylint semantic. pylint encodes its result as a BITFIELD: bit 0 (1) fatal,
 * bit 1 (2) error, bit 2 (4) warning, bit 3 (8) refactor, bit 4 (16) convention
 * — all reported diagnostics — and bit 5 (32) usage error (bad invocation). Only
 * the usage-error bit is a genuine tool failure; any diagnostic bits are output.
 */
const PYLINT_SEMANTIC: CommandSemantic = (exitCode, _stdout, _stderr) => ({
  isError: (exitCode & 32) !== 0,
  message:
    (exitCode & 32) !== 0
      ? `Command failed with exit code ${exitCode}`
      : exitCode !== 0
        ? 'Lint diagnostics reported'
        : undefined,
})

/**
 * Wrapper/runner commands that delegate to an underlying tool whose exit code
 * we actually care about. e.g. `uvx ruff check .` exits with ruff's code.
 * Lowercase, without .exe (extractBaseCommand normalizes before lookup).
 */
const WRAPPER_COMMANDS: Set<string> = new Set(['uvx', 'npx', 'bunx'])

/**
 * Wrapper flags that consume the FOLLOWING token as their value (e.g.
 * `npx -p typescript tsc`, `uvx --from pkg ruff`), skipped together with their
 * value so the value is not mistaken for the underlying tool. (`=`-joined flags
 * like `--package=x` are a single token and handled by the generic flag check.)
 */
const WRAPPER_VALUE_FLAGS: Set<string> = new Set([
  '-p',
  '--package',
  '--from',
  '--with',
  '--spec',
])

/**
 * Command-specific semantics for external executables.
 * Keys are lowercase command names WITHOUT .exe suffix.
 *
 * Deliberately omitted:
 *   - 'diff': Ambiguous. Windows PowerShell 5.1 aliases `diff` → Compare-Object
 *     (exit 0 on differ), but PS Core / Git for Windows may resolve to diff.exe
 *     (exit 1 on differ). Cannot reliably interpret.
 *   - 'fc': Ambiguous. PowerShell aliases `fc` → Format-Custom (a native cmdlet),
 *     but `fc.exe` is the Windows file compare utility (exit 1 = files differ).
 *     Same aliasing problem as `diff`.
 *   - 'find': Ambiguous. Windows find.exe (text search) vs Unix find.exe
 *     (file search via Git for Windows) have different semantics.
 *   - 'test', '[': Not PowerShell constructs.
 *   - 'select-string', 'compare-object', 'test-path': Native cmdlets exit 0.
 */
const COMMAND_SEMANTICS: Map<string, CommandSemantic> = new Map([
  // External grep/ripgrep (Git for Windows, scoop, choco)
  ['grep', GREP_SEMANTIC],
  ['rg', GREP_SEMANTIC],

  // findstr.exe: Windows native text search
  // 0 = match found, 1 = no match, 2 = error
  ['findstr', GREP_SEMANTIC],

  // robocopy.exe: Windows native robust file copy
  // Exit codes are a BITFIELD — 0-7 are success, 8+ indicates at least one failure:
  //   0 = no files copied, no mismatch, no failures (already in sync)
  //   1 = files copied successfully
  //   2 = extra files/dirs detected (no copy)
  //   4 = mismatched files/dirs detected
  //   8 = some files/dirs could not be copied (copy errors)
  //  16 = serious error (robocopy did not copy any files)
  // This is the single most common "CI failed but nothing's wrong" Windows gotcha.
  [
    'robocopy',
    (exitCode, _stdout, _stderr) => ({
      isError: exitCode >= 8,
      message:
        exitCode === 0
          ? 'No files copied (already in sync)'
          : exitCode >= 1 && exitCode < 8
            ? exitCode & 1
              ? 'Files copied successfully'
              : 'Robocopy completed (no errors)'
            : undefined,
    }),
  ],

  // Linters & test-runners: exit 1 = violations/test failures reported (not a
  // tool crash), exit 2+ = genuine tool error. See LINTER_TEST_SEMANTIC.
  // Resolved through wrapper unwrapping (uvx/npx/bunx) too.
  ['ruff', LINTER_TEST_SEMANTIC],
  ['eslint', LINTER_TEST_SEMANTIC],
  // tsc inverts the linter shape (exit 2 = type errors reported, exit 1/3+ =
  // genuine error), so it gets its own semantic.
  ['tsc', TSC_SEMANTIC],
  ['pytest', LINTER_TEST_SEMANTIC],
  ['jest', LINTER_TEST_SEMANTIC],
  ['vitest', LINTER_TEST_SEMANTIC],
  ['mypy', LINTER_TEST_SEMANTIC],
  ['pyright', LINTER_TEST_SEMANTIC],
  // pylint uses a bitfield exit code (diagnostics vs usage error).
  ['pylint', PYLINT_SEMANTIC],
  ['flake8', LINTER_TEST_SEMANTIC],
  ['black', LINTER_TEST_SEMANTIC],
  ['biome', LINTER_TEST_SEMANTIC],
  ['prettier', LINTER_TEST_SEMANTIC],
])

/**
 * Normalize a single token to a bare command name: strip surrounding quotes,
 * any directory path, and a trailing `.exe`, then lowercase.
 */
function normalizeToken(token: string): string {
  // Strip surrounding quotes if command was invoked as & "grep.exe"
  const unquoted = token.replace(/^["']|["']$/g, '')
  // Strip path: C:\bin\grep.exe → grep.exe, .\rg.exe → rg.exe
  const basename = unquoted.split(/[\\/]/).pop() || unquoted
  // Strip the common Windows executable/shim suffixes (case-insensitive). npm,
  // pnpm, and yarn install CLIs as `.cmd`/`.ps1` shims, so `eslint.cmd` and
  // `npx.cmd` must resolve to `eslint`/`npx`, not be treated as unknown commands.
  return basename.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '')
}

/**
 * Strip leading well-known wrapper/runner tokens so the underlying tool name is
 * returned. e.g. `uvx ruff check .` → ruff, `python -m pytest` → pytest,
 * `pnpm exec tsc` → tsc. Conservative: only unwraps recognized runners.
 */
function unwrapBaseCommand(tokens: string[]): string {
  const normalized = tokens.map(normalizeToken)
  let i = 0
  while (i < normalized.length) {
    const token = normalized[i]
    if (token === undefined) {
      break
    }

    // `python -m pytest`, `python3 -m pytest`, `py -m pytest`
    if (
      (token === 'python' || token === 'python3' || token === 'py') &&
      normalized[i + 1] === '-m'
    ) {
      i += 2
      continue
    }

    // `pnpm exec tsc`, `yarn exec eslint`, `bun x vitest`
    if (
      (token === 'pnpm' || token === 'yarn' || token === 'bun') &&
      (normalized[i + 1] === 'exec' || normalized[i + 1] === 'x')
    ) {
      i += 2
      continue
    }

    // `pipx run ruff check .`, `pipx run black .`
    if (token === 'pipx' && normalized[i + 1] === 'run') {
      i += 2
      while (normalized[i]?.startsWith('-')) {
        i += WRAPPER_VALUE_FLAGS.has(normalized[i] as string) ? 2 : 1
      }
      continue
    }

    // `uvx ruff`, `npx eslint`, `bunx vitest` (and wrapper flags like `npx --yes`)
    if (WRAPPER_COMMANDS.has(token)) {
      i += 1
      while (normalized[i]?.startsWith('-')) {
        i += WRAPPER_VALUE_FLAGS.has(normalized[i] as string) ? 2 : 1
      }
      continue
    }

    break
  }

  return normalized[i] || normalized[0] || ''
}

/**
 * Extract the command name from a single pipeline segment.
 * Strips leading `&` / `.` call operators, unwraps well-known runners
 * (uvx/npx/bunx/python -m/pnpm exec), and normalizes the resulting token.
 */
function extractBaseCommand(segment: string): string {
  // Strip PowerShell call operators: & "cmd", . "cmd"
  // (& and . at segment start followed by whitespace invoke the next token)
  const stripped = segment.trim().replace(/^[&.]\s+/, '')
  const tokens = stripped.split(/\s+/).filter(t => t.length > 0)
  return unwrapBaseCommand(tokens)
}

/**
 * Extract the primary command from a PowerShell command line.
 * Takes the LAST pipeline segment since that determines the exit code.
 *
 * Heuristic split on `;`, `|`, newlines (PowerShell treats a newline as a
 * statement separator), and the PowerShell 7 pipeline-chain operators `&&` /
 * `||` (so `Set-Location src && ruff check .` — or the same across two lines —
 * resolves to ruff, not the cd). May get it wrong for quoted strings or complex
 * constructs. Do NOT depend on this for security; it's only used for exit-code
 * interpretation (false negatives just fall back to default). `&&`/`||` are
 * matched before a bare `|` so `||` is not split as two empty pipes.
 */
function heuristicallyExtractBaseCommand(command: string): string {
  const segments = command.split(/&&|\|\||[;|\r\n]/).filter(s => s.trim())
  const last = segments[segments.length - 1] || command
  return extractBaseCommand(last)
}

/**
 * Interpret command result based on semantic rules
 */
export function interpretCommandResult(
  command: string,
  exitCode: number,
  stdout: string,
  stderr: string,
): {
  isError: boolean
  message?: string
} {
  const baseCommand = heuristicallyExtractBaseCommand(command)
  const semantic = COMMAND_SEMANTICS.get(baseCommand) ?? DEFAULT_SEMANTIC
  return semantic(exitCode, stdout, stderr)
}
