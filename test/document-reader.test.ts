import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';
import { readDocuments } from '../src/rag/document-reader.js';

describe('readDocuments', () => {
  it('recursively reads supported files and skips hidden, linked, and unsupported paths', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-reader-'));
    try {
      await mkdir(join(directory, 'nested'));
      await mkdir(join(directory, '.hidden'));
      await writeFile(join(directory, 'nested', 'Guide.MD'), 'markdown');
      await writeFile(join(directory, '.hidden', 'secret.txt'), 'hidden');
      await writeFile(join(directory, 'ignored.json'), '{}');
      await writeFile(join(directory, 'linked.txt'), 'linked');
      await symlink(join(directory, 'linked.txt'), join(directory, 'linked-copy.txt'));

      await expect(Effect.runPromise(readDocuments(directory))).resolves.toEqual([
        { relativePath: 'linked.txt', text: 'linked' },
        { relativePath: 'nested/Guide.MD', text: 'markdown' },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects invalid UTF-8 with the relative file path', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-reader-'));
    try {
      await writeFile(join(directory, 'broken.txt'), Buffer.from([0xc3, 0x28]));

      const failure = await Effect.runPromise(readDocuments(directory).pipe(Effect.flip));
      expect(failure.reason).toBe('invalid_utf8');
      expect(failure.relativePath).toBe('broken.txt');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects a symbolic-link root instead of reading through it', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'terminal-rag-reader-'));
    const directory = join(parent, 'source');
    const linkPath = join(parent, 'linked-source');
    try {
      await mkdir(directory);
      await symlink(directory, linkPath);

      const failure = await Effect.runPromise(readDocuments(linkPath).pipe(Effect.flip));
      expect(failure.reason).toBe('invalid_root');
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});
