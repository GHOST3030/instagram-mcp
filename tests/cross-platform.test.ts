import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');

async function walkFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(fullPath)));
    } else {
      files.push(fullPath);
    }
  }
  return files;
}

describe('Cross-platform & repository hygiene checks', () => {
  it('contains zero Python files anywhere in the repository', async () => {
    const allFiles = await walkFiles(REPO_ROOT);
    const pythonFiles = allFiles.filter(
      (file) =>
        file.endsWith('.py') ||
        file.endsWith('.pyc') ||
        path.basename(file) === 'requirements.txt' ||
        path.basename(file) === 'pyproject.toml',
    );
    expect(pythonFiles).toEqual([]);
  });

  it('has executable shell scripts that pass bash -n syntax validation', async () => {
    const shellScripts = [
      'scripts/setup-termux.sh',
      'scripts/setup-zorin.sh',
      'scripts/start.sh',
      'scripts/stop.sh',
    ];

    for (const relPath of shellScripts) {
      const fullPath = path.join(REPO_ROOT, relPath);
      const stat = await fs.stat(fullPath);
      // Executable bit set for owner
      expect(stat.mode & 0o100).toBe(0o100);

      const { stderr } = await execFileAsync('bash', ['-n', fullPath]);
      expect(stderr).toBe('');
    }
  });

  it('scripts/health-check.mjs exists and passes node --check syntax validation', async () => {
    const healthScript = path.join(REPO_ROOT, 'scripts/health-check.mjs');
    await expect(fs.access(healthScript)).resolves.toBeUndefined();

    const { stderr } = await execFileAsync('node', ['--check', healthScript]);
    expect(stderr).toBe('');
  });

  it('.gitignore protects .env, keys, and encrypted token files', async () => {
    const gitignore = await fs.readFile(path.join(REPO_ROOT, '.gitignore'), 'utf8');
    const lines = gitignore
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    expect(lines).toContain('.env');
    expect(lines).toContain('*.key');
    expect(lines).toContain('*.enc.json');
    expect(lines).toContain('tokens.json');
  });
});
