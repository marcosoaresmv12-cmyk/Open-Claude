/**
 * Command semantics configuration for interpreting exit codes in different contexts.
 *
 * Many commands use exit codes to convey information other than just success/failure.
 * For example, grep returns 1 when no matches are found, which is not an error condition.
 */

import { splitCommand_DEPRECATED } from '../../utils/bash/commands.js'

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
 * Linter / test-runner semantic: 0 = clean, 1 = violations or test failures
 * REPORTED (not a tool crash), 2+ = genuine tool error (bad config, internal
 * crash, file not found, etc.).
 *
 * Tools like ruff, eslint, pytest, jest, mypy, flake8 and prettier exit 1 to
 * signal "I ran fine and found problems" — the violations/failures are in the
 * output. Treating that as a tool error makes the model retry the identical
 * command instead of reading the report. (tsc inverts this shape — it exits 2
 * for type errors and 1 for bad usage — so it uses TSC_SEMANTIC below.)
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
 * pylint semantic. pylint encodes its result as a BITFIELD, not a plain code:
 * bit 0 (1) fatal, bit 1 (2) error, bit 2 (4) warning, bit 3 (8) refactor,
 * bit 4 (16) convention — all "I ran and found diagnostics" — and bit 5 (32)
 * usage error (bad invocation). So only the usage-error bit is a genuine tool
 * failure; any combination of the diagnostic bits is reported lint output.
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
 * Command-specific semantics
 */
const COMMAND_SEMANTICS: Map<string, CommandSemantic> = new Map([
  // grep: 0=matches found, 1=no matches, 2+=error
  [
    'grep',
    (exitCode, _stdout, _stderr) => ({
      isError: exitCode >= 2,
      message: exitCode === 1 ? 'No matches found' : undefined,
    }),
  ],

  // ripgrep has same semantics as grep
  [
    'rg',
    (exitCode, _stdout, _stderr) => ({
      isError: exitCode >= 2,
      message: exitCode === 1 ? 'No matches found' : undefined,
    }),
  ],

  // find: 0=success, 1=partial success (some dirs inaccessible), 2+=error
  [
    'find',
    (exitCode, _stdout, _stderr) => ({
      isError: exitCode >= 2,
      message:
        exitCode === 1 ? 'Some directories were inaccessible' : undefined,
    }),
  ],

  // diff: 0=no differences, 1=differences found, 2+=error
  [
    'diff',
    (exitCode, _stdout, _stderr) => ({
      isError: exitCode >= 2,
      message: exitCode === 1 ? 'Files differ' : undefined,
    }),
  ],

  // test/[: 0=condition true, 1=condition false, 2+=error
  [
    'test',
    (exitCode, _stdout, _stderr) => ({
      isError: exitCode >= 2,
      message: exitCode === 1 ? 'Condition is false' : undefined,
    }),
  ],

  // [ is an alias for test
  [
    '[',
    (exitCode, _stdout, _stderr) => ({
      isError: exitCode >= 2,
      message: exitCode === 1 ? 'Condition is false' : undefined,
    }),
  ],

  // Linters & test-runners: exit 1 = violations/test failures reported (not a
  // tool crash), exit 2+ = genuine tool error. See LINTER_TEST_SEMANTIC.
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
  // pylint uses a bitfield exit code (diagnostics vs usage error), not the
  // plain linter shape, so it gets its own semantic.
  ['pylint', PYLINT_SEMANTIC],
  ['flake8', LINTER_TEST_SEMANTIC],
  ['black', LINTER_TEST_SEMANTIC],
  ['biome', LINTER_TEST_SEMANTIC],
  ['prettier', LINTER_TEST_SEMANTIC],

  // wc, head, tail, cat, etc.: these typically only fail on real errors
  // so we use default semantics
])

/**
 * Wrapper/runner commands that delegate to an underlying tool whose exit code
 * we actually care about. e.g. `uvx ruff check .` exits with ruff's code, so we
 * must look past `uvx` to find `ruff` for semantics.
 *
 * Kept deliberately small and well-known to avoid mis-resolving. Anything not
 * listed here falls back to current behavior (the first token is the command).
 */
const WRAPPER_COMMANDS: Set<string> = new Set([
  'uvx',
  'npx',
  'bunx',
])

/**
 * Wrapper flags that consume the FOLLOWING token as their value (e.g.
 * `npx -p typescript tsc`, `uvx --from pkg ruff`, `pipx run --spec pkg tool`).
 * These must be skipped together with their value so the value is not mistaken
 * for the underlying tool. (Flags joined with `=`, like `--package=x`, are a
 * single token and are skipped by the generic flag check.)
 */
const WRAPPER_VALUE_FLAGS: Set<string> = new Set([
  '-p',
  '--package',
  '--from',
  '--with',
  '--spec',
  // uv/uvx and pipx runner options that take a value: e.g.
  // `uvx --python 3.12 ruff`, `uvx --env-file .env ruff`,
  // `uvx --cache-dir /tmp ruff`, `pipx run --python 3.12 ruff`.
  '--python',
  '--env-file',
  '--cache-dir',
])

/**
 * Get the semantic interpretation for a command
 */
function getCommandSemantic(command: string): CommandSemantic {
  // Extract the base command (first word, handling pipes)
  const baseCommand = heuristicallyExtractBaseCommand(command)
  const semantic = COMMAND_SEMANTICS.get(baseCommand)
  return semantic !== undefined ? semantic : DEFAULT_SEMANTIC
}

/**
 * Strip leading well-known wrapper/runner tokens so the underlying tool name is
 * returned. e.g. ['uvx', 'ruff', 'check', '.'] -> 'ruff',
 * ['python', '-m', 'pytest'] -> 'pytest', ['pnpm', 'exec', 'tsc'] -> 'tsc'.
 *
 * Conservative by design: only unwraps recognized runners and falls back to the
 * first token otherwise.
 */
function normalizeToken(token: string): string {
  // Strip surrounding quotes and any leading directory path so a path-invoked
  // tool resolves to its basename: ./node_modules/.bin/eslint -> eslint,
  // /usr/local/bin/ruff -> ruff, "some/dir/tsc" -> tsc. Without this, local
  // project-bin linters are treated as unknown commands and their exit 1 is
  // surfaced as a tool error.
  const unquoted = token.replace(/^['"]|['"]$/g, '')
  return unquoted.split('/').pop() || unquoted
}

// `env` options that consume the FOLLOWING token as their value, so the value
// is not mistaken for the command being run (e.g. `env -u FOO ruff` — FOO is
// the var to unset, not the command). `-S`/`--split-string` and `-C`/`--chdir`
// are GNU coreutils extensions; `-P` overrides the PATH used to find the
// program. `-u`/`--unset` is POSIX.
const ENV_VALUE_FLAGS: Set<string> = new Set([
  '-u',
  '--unset',
  '-C',
  '--chdir',
  '-S',
  '--split-string',
  '-P',
])

function unwrapBaseCommand(tokens: string[]): string {
  // Normalize every token up front so wrappers and the underlying tool are both
  // matched whether invoked bare or by path (e.g. ./node_modules/.bin/eslint).
  const normalized = tokens.map(normalizeToken)
  let i = 0
  while (i < normalized.length) {
    const token = normalized[i]
    if (token === undefined) {
      break
    }

    // Leading `VAR=value` environment-assignment prefixes, e.g.
    // `PYTHONPATH=. pytest`, `CI=1 eslint src/`. The shell strips these before
    // exec'ing the command, so the real command is the first non-assignment
    // token. Match `NAME=` where NAME is a valid shell identifier so we don't
    // eat the tool's own `key=value` style argument (those come after the
    // command, never before it).
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      i += 1
      continue
    }

    // The `env` utility, e.g. `env RUFF_CACHE_DIR=. ruff check .` or
    // `env -u FOO BAR=1 ruff`. Skip `env` itself, then skip its own options and
    // any inline `VAR=value` assignments until the real command token. Value-
    // taking options (`-u FOO`, `-C dir`, `-S str`, `-P path`) consume the next
    // token too; boolean ones (`-i`/`--ignore-environment`) and `--` do not.
    if (token === 'env') {
      i += 1
      while (i < normalized.length) {
        const next = normalized[i]
        if (next === undefined) {
          break
        }
        if (next === '--') {
          // End-of-options marker: the command follows immediately.
          i += 1
          break
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(next)) {
          // Inline assignment passed to env, e.g. `env BAR=1 ruff`.
          i += 1
          continue
        }
        if (next.startsWith('-')) {
          i += ENV_VALUE_FLAGS.has(next) ? 2 : 1
          continue
        }
        // First non-option, non-assignment token = the command env will run.
        break
      }
      continue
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

    // `uvx ruff`, `npx eslint`, `bunx vitest`
    if (WRAPPER_COMMANDS.has(token)) {
      // Skip the wrapper, then skip any wrapper flags (e.g. `npx --yes eslint`,
      // `uvx --from pkg ruff`) which start with `-`. A flag may take a value;
      // we only skip the flag token itself and let the next loop iteration
      // re-evaluate, which is good enough for exit-code interpretation.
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
 * Extract just the command name (first word) from a single command string,
 * unwrapping well-known runners (uvx/npx/bunx/python -m/pnpm exec) to the
 * underlying tool name.
 */
function extractBaseCommand(command: string): string {
  const tokens = command.trim().split(/\s+/)
  return unwrapBaseCommand(tokens)
}

/**
 * Extract the primary command from a complex command line;
 * May get it super wrong - don't depend on this for security
 */
function heuristicallyExtractBaseCommand(command: string): string {
  const segments = splitCommand_DEPRECATED(command)

  // Take the last command as that's what determines the exit code
  const lastCommand = segments[segments.length - 1] || command

  return extractBaseCommand(lastCommand)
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
  const semantic = getCommandSemantic(command)
  const result = semantic(exitCode, stdout, stderr)

  return {
    isError: result.isError,
    message: result.message,
  }
}
