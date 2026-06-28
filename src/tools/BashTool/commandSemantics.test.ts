import { describe, expect, test } from 'bun:test'
import { interpretCommandResult } from './commandSemantics.js'

// =============================================================================
// interpretCommandResult — exit code semantics per command
// =============================================================================

describe('interpretCommandResult', () => {
  // --- Default semantics (most commands) ---
  describe('default semantics', () => {
    test('exit code 0 = success, no error', () => {
      const result = interpretCommandResult('python script.py', 0, '', '')
      expect(result.isError).toBe(false)
      expect(result.message).toBeUndefined()
    })

    test('exit code 1 = error', () => {
      const result = interpretCommandResult('python script.py', 1, '', '')
      expect(result.isError).toBe(true)
      expect(result.message).toContain('exit code 1')
    })

    test('exit code 127 = command not found', () => {
      const result = interpretCommandResult('foobar', 127, '', '')
      expect(result.isError).toBe(true)
      expect(result.message).toContain('127')
    })

    test('exit code 126 = permission denied', () => {
      const result = interpretCommandResult('./script.sh', 126, '', '')
      expect(result.isError).toBe(true)
      expect(result.message).toContain('126')
    })

    test('exit code 130 = SIGINT (but not treated as interrupted here)', () => {
      const result = interpretCommandResult('long-command', 130, '', '')
      expect(result.isError).toBe(true)
    })
  })

  // --- grep: 0=matches, 1=no matches, 2+=error ---
  describe('grep', () => {
    test('exit code 0 = matches found (not error)', () => {
      const result = interpretCommandResult('grep foo file.txt', 0, 'foo\n', '')
      expect(result.isError).toBe(false)
    })

    test('exit code 1 = no matches (not error)', () => {
      const result = interpretCommandResult('grep foo file.txt', 1, '', '')
      expect(result.isError).toBe(false)
      expect(result.message).toContain('No matches found')
    })

    test('exit code 2 = real error', () => {
      const result = interpretCommandResult('grep foo file.txt', 2, '', 'No such file')
      expect(result.isError).toBe(true)
    })
  })

  // --- ripgrep: same as grep ---
  describe('rg', () => {
    test('exit code 1 = no matches (not error)', () => {
      const result = interpretCommandResult('rg pattern', 1, '', '')
      expect(result.isError).toBe(false)
    })

    test('exit code 2 = error', () => {
      const result = interpretCommandResult('rg pattern', 2, '', '')
      expect(result.isError).toBe(true)
    })
  })

  // --- find: 0=success, 1=partial, 2+=error ---
  describe('find', () => {
    test('exit code 0 = success', () => {
      const result = interpretCommandResult('find . -name "*.ts"', 0, 'file.ts\n', '')
      expect(result.isError).toBe(false)
    })

    test('exit code 1 = partial success (not error)', () => {
      const result = interpretCommandResult('find . -name "*.ts"', 1, 'file.ts\n', '')
      expect(result.isError).toBe(false)
      expect(result.message).toContain('inaccessible')
    })

    test('exit code 2 = error', () => {
      const result = interpretCommandResult('find . -name "*.ts"', 2, '', 'Permission denied')
      expect(result.isError).toBe(true)
    })
  })

  // --- diff: 0=same, 1=different, 2+=error ---
  describe('diff', () => {
    test('exit code 0 = files identical', () => {
      const result = interpretCommandResult('diff a.txt b.txt', 0, '', '')
      expect(result.isError).toBe(false)
    })

    test('exit code 1 = files differ (not error)', () => {
      const result = interpretCommandResult('diff a.txt b.txt', 1, '< line1\n> line2', '')
      expect(result.isError).toBe(false)
      expect(result.message).toContain('differ')
    })

    test('exit code 2 = error', () => {
      const result = interpretCommandResult('diff a.txt b.txt', 2, '', 'No such file')
      expect(result.isError).toBe(true)
    })
  })

  // --- test/[: 0=true, 1=false, 2+=error ---
  describe('test and [', () => {
    test('test exit code 0 = condition true', () => {
      const result = interpretCommandResult('test -f file.txt', 0, '', '')
      expect(result.isError).toBe(false)
    })

    test('test exit code 1 = condition false (not error)', () => {
      const result = interpretCommandResult('test -f file.txt', 1, '', '')
      expect(result.isError).toBe(false)
      expect(result.message).toContain('false')
    })

    test('[ exit code 1 = condition false (not error)', () => {
      const result = interpretCommandResult('[ -f file.txt ]', 1, '', '')
      expect(result.isError).toBe(false)
    })
  })

  // --- Compound commands ---
  describe('compound commands', () => {
    test('last command determines semantics: grep last', () => {
      const result = interpretCommandResult('cd /tmp && grep foo file.txt', 1, '', '')
      // grep exit code 1 = no matches, not error
      expect(result.isError).toBe(false)
    })

    test('last command determines semantics: python last', () => {
      const result = interpretCommandResult('cd /tmp && python script.py', 1, '', '')
      // python exit code 1 = error
      expect(result.isError).toBe(true)
    })
  })

  // --- linters & test-runners: 0=clean, 1=violations/failures, 2+=error ---
  describe('linters and test-runners', () => {
    test('ruff check . exit 1 = violations reported (not error)', () => {
      const result = interpretCommandResult(
        'ruff check .',
        1,
        'app.py:1:1: F401 unused import\n',
        '',
      )
      expect(result.isError).toBe(false)
      expect(result.message).toContain('Violations or test failures reported')
    })

    test('eslint exit 1 = lint violations (not error)', () => {
      const result = interpretCommandResult('eslint src/', 1, 'error  no-unused-vars', '')
      expect(result.isError).toBe(false)
    })

    test('tsc exit 2 = type errors reported (not error)', () => {
      // tsc inverts the linter shape: a clean run that finds type errors exits 2.
      const result = interpretCommandResult('tsc --noEmit', 2, 'error TS2322', '')
      expect(result.isError).toBe(false)
      expect(result.message).toContain('Type errors reported')
    })

    test('tsc exit 1 = invalid CLI option / config (genuine error)', () => {
      const result = interpretCommandResult(
        'tsc --bogus',
        1,
        '',
        "error TS5023: Unknown compiler option '--bogus'.",
      )
      expect(result.isError).toBe(true)
    })

    test('pytest exit 1 = failing tests are reported output (not error)', () => {
      const result = interpretCommandResult('pytest', 1, '1 failed, 3 passed', '')
      expect(result.isError).toBe(false)
    })

    test('jest exit 1 = failing tests (not error)', () => {
      const result = interpretCommandResult('jest', 1, 'Tests: 1 failed', '')
      expect(result.isError).toBe(false)
    })

    test('mypy exit 1 = type violations (not error)', () => {
      const result = interpretCommandResult('mypy .', 1, 'error: incompatible type', '')
      expect(result.isError).toBe(false)
    })

    test('ruff exit 0 = clean (not error)', () => {
      const result = interpretCommandResult('ruff check .', 0, '', '')
      expect(result.isError).toBe(false)
      expect(result.message).toBeUndefined()
    })

    test('ruff exit 2 = genuine tool error', () => {
      const result = interpretCommandResult('ruff check .', 2, '', 'error: invalid config')
      expect(result.isError).toBe(true)
    })

    test('pytest exit 127 = command not found, still an error', () => {
      const result = interpretCommandResult('pytest', 127, '', 'pytest: not found')
      expect(result.isError).toBe(true)
      if (result.message !== undefined) {
        expect(result.message).toContain('127')
      }
    })
  })

  // --- wrapper unwrapping: uvx/npx/bunx/python -m/pnpm exec resolve to tool ---
  describe('wrapper unwrapping', () => {
    test('npx eslint . exit 1 = lint violations (not error)', () => {
      const result = interpretCommandResult('npx eslint .', 1, 'error  no-undef', '')
      expect(result.isError).toBe(false)
    })

    test('uvx ruff check . exit 1 = violations (not error)', () => {
      const result = interpretCommandResult('uvx ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('npx --yes eslint . exit 1 skips wrapper flags (not error)', () => {
      const result = interpretCommandResult('npx --yes eslint .', 1, 'error', '')
      expect(result.isError).toBe(false)
    })

    test('python -m pytest exit 1 = failing tests reported (not error)', () => {
      const result = interpretCommandResult('python -m pytest', 1, '1 failed', '')
      expect(result.isError).toBe(false)
    })

    test('python3 -m pytest exit 1 = failing tests reported (not error)', () => {
      const result = interpretCommandResult('python3 -m pytest', 1, '1 failed', '')
      expect(result.isError).toBe(false)
    })

    test('pnpm exec tsc exit 2 = type errors reported (not error)', () => {
      const result = interpretCommandResult('pnpm exec tsc --noEmit', 2, 'error TS2322', '')
      expect(result.isError).toBe(false)
    })

    test('bunx vitest exit 1 = failing tests reported (not error)', () => {
      const result = interpretCommandResult('bunx vitest run', 1, '1 failed', '')
      expect(result.isError).toBe(false)
    })

    test('wrapped tool exit 2 = genuine error', () => {
      const result = interpretCommandResult('npx eslint .', 2, '', 'config error')
      expect(result.isError).toBe(true)
    })

    test('compound: cd && uvx ruff exit 1 unwraps last command (not error)', () => {
      const result = interpretCommandResult('cd src && uvx ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('unknown wrapped command falls back to default (python -m unknownmod exit 1 = error)', () => {
      const result = interpretCommandResult('python -m unknown_module', 1, '', 'boom')
      expect(result.isError).toBe(true)
    })

    test('plain python exit 1 is still an error (no -m unwrap)', () => {
      const result = interpretCommandResult('python script.py', 1, '', 'Traceback')
      expect(result.isError).toBe(true)
    })
  })

  // --- path-invoked tools & additional issue-scoped linters (#1436) ---
  describe('path-invoked commands and additional linters', () => {
    test('./node_modules/.bin/eslint exit 1 = violations (not error)', () => {
      const result = interpretCommandResult('./node_modules/.bin/eslint .', 1, 'error  no-undef', '')
      expect(result.isError).toBe(false)
    })

    test('/usr/local/bin/ruff exit 1 = violations (not error)', () => {
      const result = interpretCommandResult('/usr/local/bin/ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('path-invoked tsc keeps its inverted semantic (exit 2 = type errors, not error)', () => {
      const result = interpretCommandResult('./node_modules/.bin/tsc --noEmit', 2, 'error TS2322', '')
      expect(result.isError).toBe(false)
    })

    test('biome check exit 1 = violations (not error)', () => {
      const result = interpretCommandResult('biome check .', 1, 'lint/style', '')
      expect(result.isError).toBe(false)
    })

    test('pyright exit 1 = type errors reported (not error)', () => {
      const result = interpretCommandResult('pyright', 1, '1 error', '')
      expect(result.isError).toBe(false)
    })

    test('black --check exit 1 = would reformat (not error)', () => {
      const result = interpretCommandResult('black --check .', 1, 'would reformat', '')
      expect(result.isError).toBe(false)
    })

    test('pipx run ruff check exit 1 = violations (not error)', () => {
      const result = interpretCommandResult('pipx run ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('pipx run black exit 1 = would reformat (not error)', () => {
      const result = interpretCommandResult('pipx run black .', 1, 'would reformat', '')
      expect(result.isError).toBe(false)
    })

    test('path-invoked non-linter still errors on exit 1 (basename unknown)', () => {
      const result = interpretCommandResult('/usr/bin/python script.py', 1, '', 'Traceback')
      expect(result.isError).toBe(true)
    })

    test('pylint exit 4 (warning bit) = reported diagnostics (not error)', () => {
      const result = interpretCommandResult('pylint app.py', 4, 'W0613 unused', '')
      expect(result.isError).toBe(false)
    })

    test('pylint exit 16 (convention bit) = reported diagnostics (not error)', () => {
      const result = interpretCommandResult('pylint app.py', 16, 'C0114 missing docstring', '')
      expect(result.isError).toBe(false)
    })

    test('pylint exit 30 (combined diagnostic bits) = reported (not error)', () => {
      const result = interpretCommandResult('pylint app.py', 30, 'E/W/R/C', '')
      expect(result.isError).toBe(false)
    })

    test('pylint exit 32 (usage-error bit) = genuine tool error', () => {
      const result = interpretCommandResult('pylint --bogus', 32, '', 'usage error')
      expect(result.isError).toBe(true)
    })

    test('npx -p typescript tsc skips the value-taking flag (exit 2 = type errors, not error)', () => {
      const result = interpretCommandResult('npx -p typescript tsc --noEmit', 2, 'error TS2322', '')
      expect(result.isError).toBe(false)
    })

    test('uvx --from pkg ruff skips the value-taking flag (exit 1 = violations, not error)', () => {
      const result = interpretCommandResult('uvx --from pkg ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('pipx run --spec pkg ruff skips the value-taking flag (exit 1 = violations, not error)', () => {
      const result = interpretCommandResult('pipx run --spec ruff ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('uvx --python 3.12 ruff skips the value-taking flag (exit 1 = violations, not error)', () => {
      const result = interpretCommandResult('uvx --python 3.12 ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('uvx --env-file .env ruff skips the value-taking flag (exit 1 = violations, not error)', () => {
      const result = interpretCommandResult('uvx --env-file .env ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('uvx --cache-dir /tmp ruff skips the value-taking flag (exit 1 = violations, not error)', () => {
      const result = interpretCommandResult('uvx --cache-dir /tmp ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('pipx run --python 3.12 ruff skips the value-taking flag (exit 1 = violations, not error)', () => {
      const result = interpretCommandResult('pipx run --python 3.12 ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })
  })

  // --- leading env-var prefixes and the `env` utility (#1436) ---
  describe('environment-variable prefixes and the env utility', () => {
    test('PYTHONPATH=. pytest exit 1 = failing tests reported (not error)', () => {
      const result = interpretCommandResult('PYTHONPATH=. pytest tests/', 1, '1 failed', '')
      expect(result.isError).toBe(false)
    })

    test('CI=1 eslint src/ exit 1 = violations reported (not error)', () => {
      const result = interpretCommandResult('CI=1 eslint src/', 1, 'error  no-unused-vars', '')
      expect(result.isError).toBe(false)
    })

    test('multiple assignments FOO=a BAR=b ruff exit 1 = violations (not error)', () => {
      const result = interpretCommandResult('FOO=a BAR=b ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('env RUFF_CACHE_DIR=. ruff check . exit 1 = violations (not error)', () => {
      const result = interpretCommandResult('env RUFF_CACHE_DIR=. ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('env -u FOO BAR=1 ruff exit 1 = violations (not error)', () => {
      const result = interpretCommandResult('env -u FOO BAR=1 ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('env -i pytest exit 1 = failing tests reported (boolean flag, not error)', () => {
      const result = interpretCommandResult('env -i pytest', 1, '1 failed', '')
      expect(result.isError).toBe(false)
    })

    test('env -- ruff check . exit 1 = violations (end-of-options marker, not error)', () => {
      const result = interpretCommandResult('env -- ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('env -C /src ruff check . exit 1 = violations (value-taking --chdir, not error)', () => {
      const result = interpretCommandResult('env -C /src ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('env then wrapper: env CI=1 uvx ruff exit 1 = violations (not error)', () => {
      const result = interpretCommandResult('env CI=1 uvx ruff check .', 1, 'F401', '')
      expect(result.isError).toBe(false)
    })

    test('env-prefixed non-linter still errors on exit 1 (FOO=1 python script.py)', () => {
      const result = interpretCommandResult('FOO=1 python script.py', 1, '', 'Traceback')
      expect(result.isError).toBe(true)
    })

    test('compound: cd && CI=1 eslint unwraps env prefix on last command (not error)', () => {
      const result = interpretCommandResult('cd src && CI=1 eslint .', 1, 'error', '')
      expect(result.isError).toBe(false)
    })
  })

  // --- systemctl, apt, docker (real-world commands) ---
  describe('system/service commands', () => {
    test('systemctl failure = error', () => {
      const result = interpretCommandResult('systemctl start nginx', 1, '', 'Job for nginx.service failed')
      expect(result.isError).toBe(true)
      expect(result.message).toContain('exit code 1')
    })

    test('apt failure = error', () => {
      const result = interpretCommandResult('apt install foo', 100, '', 'Unable to locate package')
      expect(result.isError).toBe(true)
    })

    test('docker failure = error', () => {
      const result = interpretCommandResult('docker run ubuntu', 1, '', 'Unable to find image')
      expect(result.isError).toBe(true)
    })
  })
})
