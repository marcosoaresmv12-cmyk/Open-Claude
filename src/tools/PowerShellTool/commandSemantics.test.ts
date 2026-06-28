import { describe, expect, test } from 'bun:test'
import { interpretCommandResult } from './commandSemantics.js'

// The PowerShell semantics mirror the Bash linter/test rules but add Windows
// token normalization: call operators (& / .), backslash path separators, a
// trailing `.exe`, and case-insensitive command names. These tests exercise
// those PowerShell-specific paths, which the Bash suite does not cover.
describe('interpretCommandResult (PowerShell)', () => {
  describe('linter / test-runner exit codes', () => {
    test('eslint exit 1 = violations (not error)', () => {
      expect(interpretCommandResult('eslint .', 1, 'no-undef', '').isError).toBe(false)
    })

    test('ruff exit 2 = genuine tool error', () => {
      expect(interpretCommandResult('ruff check .', 2, '', 'invalid config').isError).toBe(true)
    })

    test('tsc exit 2 = type errors reported (not error)', () => {
      expect(interpretCommandResult('tsc --noEmit', 2, 'error TS2322', '').isError).toBe(false)
    })

    test('tsc exit 1 = invalid CLI/config (error)', () => {
      expect(interpretCommandResult('tsc --bogus', 1, '', 'Unknown option').isError).toBe(true)
    })

    test('biome / pyright / black exit 1 = reported (not error)', () => {
      expect(interpretCommandResult('biome check .', 1, 'lint', '').isError).toBe(false)
      expect(interpretCommandResult('pyright', 1, '1 error', '').isError).toBe(false)
      expect(interpretCommandResult('black --check .', 1, 'would reformat', '').isError).toBe(false)
    })
  })

  describe('Windows token normalization', () => {
    test('command name is case-insensitive (ESLint exit 1 = not error)', () => {
      expect(interpretCommandResult('ESLint .', 1, 'no-undef', '').isError).toBe(false)
    })

    test('.exe suffix is stripped (Ruff.EXE exit 1 = not error)', () => {
      expect(interpretCommandResult('Ruff.EXE check .', 1, 'F401', '').isError).toBe(false)
    })

    test('backslash path + .exe (.\\node_modules\\.bin\\eslint.exe exit 1 = not error)', () => {
      expect(
        interpretCommandResult('.\\node_modules\\.bin\\eslint.exe .', 1, 'no-undef', '').isError,
      ).toBe(false)
    })

    test('absolute Windows path (C:\\tools\\ruff.exe exit 1 = not error)', () => {
      expect(interpretCommandResult('C:\\tools\\ruff.exe check .', 1, 'F401', '').isError).toBe(false)
    })

    test('call operator & "tsc" keeps the inverted semantic (exit 2 = not error)', () => {
      expect(interpretCommandResult('& "tsc" --noEmit', 2, 'error TS2322', '').isError).toBe(false)
    })

    test('dot call operator . eslint exit 1 = not error', () => {
      expect(interpretCommandResult('. eslint .', 1, 'no-undef', '').isError).toBe(false)
    })

    test('path-invoked non-linter still errors on exit 1 (basename unknown)', () => {
      expect(interpretCommandResult('C:\\Python\\python.exe a.py', 1, '', 'Traceback').isError).toBe(true)
    })
  })

  describe('wrapper / runner unwrapping', () => {
    test('npx eslint exit 1 = not error', () => {
      expect(interpretCommandResult('npx eslint .', 1, 'no-undef', '').isError).toBe(false)
    })

    test('uvx ruff check exit 1 = violations (not error)', () => {
      expect(interpretCommandResult('uvx ruff check .', 1, 'F401', '').isError).toBe(false)
    })

    test('bunx vitest run exit 1 = failing tests reported (not error)', () => {
      expect(interpretCommandResult('bunx vitest run', 1, '1 failed', '').isError).toBe(false)
    })

    test('npx --yes eslint skips the wrapper flag (exit 1 = not error)', () => {
      expect(interpretCommandResult('npx --yes eslint .', 1, 'no-undef', '').isError).toBe(false)
    })

    test('pnpm exec tsc exit 2 = type errors reported (not error)', () => {
      expect(interpretCommandResult('pnpm exec tsc --noEmit', 2, 'error TS2322', '').isError).toBe(false)
    })

    test('pipx run ruff check exit 1 = not error', () => {
      expect(interpretCommandResult('pipx run ruff check .', 1, 'F401', '').isError).toBe(false)
    })

    test('python -m pytest exit 1 = failing tests reported (not error)', () => {
      expect(interpretCommandResult('python -m pytest', 1, '1 failed', '').isError).toBe(false)
    })
  })

  describe('Windows-native command semantics', () => {
    test('findstr exit 1 = no match (not error)', () => {
      expect(interpretCommandResult('findstr foo file.txt', 1, '', '').isError).toBe(false)
    })

    test('findstr exit 2 = genuine error', () => {
      expect(interpretCommandResult('findstr foo missing.txt', 2, '', 'cannot open').isError).toBe(true)
    })

    test('robocopy exit 1 = files copied (success, not error)', () => {
      expect(interpretCommandResult('robocopy src dst', 1, '', '').isError).toBe(false)
    })

    test('robocopy exit 8 = genuine copy error', () => {
      expect(interpretCommandResult('robocopy src dst', 8, '', '').isError).toBe(true)
    })

    test('pipeline: Get-Content x | findstr foo exit 1 = no match (not error)', () => {
      expect(interpretCommandResult('Get-Content x | findstr foo', 1, '', '').isError).toBe(false)
    })
  })

  describe('pylint bitfield, value-taking wrapper flags, && / || chains', () => {
    test('pylint exit 16 (convention bit) = reported diagnostics (not error)', () => {
      expect(interpretCommandResult('pylint app.py', 16, 'C0114', '').isError).toBe(false)
    })

    test('pylint exit 32 (usage-error bit) = genuine tool error', () => {
      expect(interpretCommandResult('pylint --bogus', 32, '', 'usage error').isError).toBe(true)
    })

    test('npx -p typescript tsc skips the value-taking flag (exit 2 = not error)', () => {
      expect(
        interpretCommandResult('npx -p typescript tsc --noEmit', 2, 'error TS2322', '').isError,
      ).toBe(false)
    })

    test('uvx --python 3.12 ruff skips the value-taking flag (exit 1 = not error)', () => {
      expect(
        interpretCommandResult('uvx --python 3.12 ruff check .', 1, 'F401', '').isError,
      ).toBe(false)
    })

    test('uvx --env-file .env ruff skips the value-taking flag (exit 1 = not error)', () => {
      expect(
        interpretCommandResult('uvx --env-file .env ruff check .', 1, 'F401', '').isError,
      ).toBe(false)
    })

    test('uvx --cache-dir /tmp ruff skips the value-taking flag (exit 1 = not error)', () => {
      expect(
        interpretCommandResult('uvx --cache-dir /tmp ruff check .', 1, 'F401', '').isError,
      ).toBe(false)
    })

    test('pipx run --python 3.12 ruff skips the value-taking flag (exit 1 = not error)', () => {
      expect(
        interpretCommandResult('pipx run --python 3.12 ruff check .', 1, 'F401', '').isError,
      ).toBe(false)
    })

    test('Set-Location src && ruff check unwraps the last command (exit 1 = not error)', () => {
      expect(
        interpretCommandResult('Set-Location src && ruff check .', 1, 'F401', '').isError,
      ).toBe(false)
    })

    test('cd missing || ruff check unwraps the last command (exit 1 = not error)', () => {
      expect(
        interpretCommandResult('cd missing || ruff check .', 1, 'F401', '').isError,
      ).toBe(false)
    })
  })

  describe('Windows .cmd/.ps1 shims and newline-separated statements', () => {
    test('eslint.cmd shim resolves to eslint (exit 1 = violations, not error)', () => {
      expect(interpretCommandResult('eslint.cmd .', 1, 'no-undef', '').isError).toBe(false)
    })

    test('npx.cmd shim resolves the wrapper (npx.cmd eslint exit 1 = not error)', () => {
      expect(interpretCommandResult('npx.cmd eslint .', 1, 'no-undef', '').isError).toBe(false)
    })

    test('ruff.ps1 shim resolves to ruff (exit 1 = violations, not error)', () => {
      expect(interpretCommandResult('ruff.ps1 check .', 1, 'F401', '').isError).toBe(false)
    })

    test('newline-separated statements unwrap the last command (exit 1 = not error)', () => {
      // PowerShell treats a newline as a statement separator.
      expect(
        interpretCommandResult('Set-Location src\nruff check .', 1, 'F401', '').isError,
      ).toBe(false)
    })
  })

  // env-prefixes / the `env` utility are a POSIX form, reachable from PowerShell
  // via Git-for-Windows / WSL-style invocations. Mirrors the Bash suite.
  describe('environment-variable prefixes and the env utility', () => {
    test('PYTHONPATH=. pytest exit 1 = failing tests reported (not error)', () => {
      expect(interpretCommandResult('PYTHONPATH=. pytest tests/', 1, '1 failed', '').isError).toBe(false)
    })

    test('CI=1 eslint src/ exit 1 = violations reported (not error)', () => {
      expect(interpretCommandResult('CI=1 eslint src/', 1, 'no-unused-vars', '').isError).toBe(false)
    })

    test('env RUFF_CACHE_DIR=. ruff check . exit 1 = violations (not error)', () => {
      expect(interpretCommandResult('env RUFF_CACHE_DIR=. ruff check .', 1, 'F401', '').isError).toBe(false)
    })

    test('env -u FOO BAR=1 ruff exit 1 = violations (not error)', () => {
      expect(interpretCommandResult('env -u FOO BAR=1 ruff check .', 1, 'F401', '').isError).toBe(false)
    })

    test('env -i pytest exit 1 = failing tests reported (boolean flag, not error)', () => {
      expect(interpretCommandResult('env -i pytest', 1, '1 failed', '').isError).toBe(false)
    })

    test('env -- ruff check . exit 1 = violations (end-of-options marker, not error)', () => {
      expect(interpretCommandResult('env -- ruff check .', 1, 'F401', '').isError).toBe(false)
    })

    test('env then wrapper: env CI=1 uvx ruff exit 1 = violations (not error)', () => {
      expect(interpretCommandResult('env CI=1 uvx ruff check .', 1, 'F401', '').isError).toBe(false)
    })

    test('env-prefixed non-linter still errors on exit 1 (FOO=1 python script.py)', () => {
      expect(interpretCommandResult('FOO=1 python script.py', 1, '', 'Traceback').isError).toBe(true)
    })
  })
})
