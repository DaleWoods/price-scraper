import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';

/**
 * server/start.sh is what starts the app on the server. If it is wrong the
 * app does not start at all, so it is run here for every situation it has to
 * handle — with a stand-in for Node that only reports how it was called, and
 * with the two files a container's memory limit can be read from replaced by
 * ones the test controls.
 */
const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../start.sh');

describe('starting the app', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, () => {
  let work = '';

  before(() => {
    work = mkdtempSync(path.join(tmpdir(), 'start-script-'));
    mkdirSync(path.join(work, 'bin'));
    mkdirSync(path.join(work, 'app'));
    useNode('accepts-everything');
  });

  after(() => rmSync(work, { recursive: true, force: true }));

  /**
   * The stand-in for Node. The script first asks Node whether it accepts the
   * tuning settings (a run with "-e 0"); the stand-in answers that question
   * without printing, and otherwise reports how it was called.
   */
  function useNode(kind: 'accepts-everything' | 'refuses-tuning' | 'reports-folder'): void {
    const stub = path.join(work, 'bin', 'node');
    const body = {
      'accepts-everything': 'case " $* " in *" -e 0 "*) exit 0 ;; esac\necho "NODE $*"',
      'refuses-tuning': 'case " $* " in *" -e 0 "*) echo "bad option" >&2; exit 9 ;; esac\necho "NODE $*"',
      'reports-folder': 'case " $* " in *" -e 0 "*) exit 0 ;; esac\necho "NODE $(pwd)"',
    }[kind];
    writeFileSync(stub, `#!/bin/sh\n${body}\n`);
    chmodSync(stub, 0o755);
  }

  /** Run the script with these memory-limit files and environment; returns how Node was called. */
  function start(
    limits: { v2?: string; v1?: string },
    environment: Record<string, string> = {},
  ): { node: string; said: string } {
    const v2 = path.join(work, 'memory.max');
    const v1 = path.join(work, 'memory.limit_in_bytes');
    for (const [file, value] of [[v2, limits.v2], [v1, limits.v1]] as const) {
      rmSync(file, { force: true });
      if (value !== undefined) writeFileSync(file, `${value}\n`);
    }
    // The script as shipped, reading the limit from the test's files instead.
    const copy = path.join(work, 'app', 'start.sh');
    const original = readFileSync(script, 'utf8');
    const redirected = original
      .replace('/sys/fs/cgroup/memory.max', v2)
      .replace('/sys/fs/cgroup/memory/memory.limit_in_bytes', v1);
    assert.notEqual(redirected, original, 'the script no longer reads the files this test replaces');
    writeFileSync(copy, redirected);

    const output = execFileSync('sh', [copy], {
      env: { PATH: `${path.join(work, 'bin')}:/usr/bin:/bin`, ...environment },
      encoding: 'utf8',
    });
    const lines = output.trim().split('\n');
    const node = lines.find((line) => line.startsWith('NODE ')) ?? '';
    return { node: node.slice(5), said: lines.filter((line) => !line.startsWith('NODE ')).join('\n') };
  }

  it('fits Node to a 512 MB container: a lower heap limit, and the small-server settings', () => {
    const { node, said } = start({ v2: String(512 * 1024 * 1024) });
    assert.equal(node, '--max-old-space-size=179 --max-semi-space-size=32 --single-threaded-gc dist/index.js');
    assert.match(said, /512 MB/);
  });

  it('reads the older style of limit file too', () => {
    assert.equal(start({ v1: String(2048 * 1024 * 1024) }).node, '--max-old-space-size=1024 dist/index.js');
  });

  it('treats "max" and the kernel\'s enormous no-limit figure as no limit', () => {
    assert.equal(start({ v2: 'max', v1: '9223372036854771712' }).node, 'dist/index.js');
  });

  it('falls back to APP_MEMORY_MB, then to the smallest Render plan', () => {
    assert.equal(start({ v2: 'max' }, { APP_MEMORY_MB: '1024' }).node, '--max-old-space-size=512 dist/index.js');
    assert.equal(start({}, { RENDER: 'true' }).node, '--max-old-space-size=179 --max-semi-space-size=32 --single-threaded-gc dist/index.js');
    assert.equal(start({}, { RENDER: 'true', APP_MEMORY_MB: 'plenty' }).node, '--max-old-space-size=179 --max-semi-space-size=32 --single-threaded-gc dist/index.js');
    assert.equal(start({}, { RENDER: 'true', APP_MEMORY_MB: '0' }).node, '--max-old-space-size=179 --max-semi-space-size=32 --single-threaded-gc dist/index.js');
  });

  it('prefers the container\'s own limit to APP_MEMORY_MB, as lib/capacity.ts does', () => {
    assert.equal(start({ v2: String(512 * 1024 * 1024) }, { APP_MEMORY_MB: '4096' }).node, '--max-old-space-size=179 --max-semi-space-size=32 --single-threaded-gc dist/index.js');
  });

  it('leaves Node alone where nothing limits it, or the heap has been set by hand', () => {
    assert.equal(start({}).node, 'dist/index.js');
    assert.equal(
      start({ v2: String(512 * 1024 * 1024) }, { NODE_OPTIONS: '--max-old-space-size=400' }).node,
      'dist/index.js',
    );
  });

  it('adds the small-server tuning only where this Node accepts it, and only on a small server', () => {
    useNode('refuses-tuning');
    try {
      const refused = start({ v2: String(512 * 1024 * 1024) });
      assert.equal(refused.node, '--max-old-space-size=179 dist/index.js');
      assert.match(refused.said, /does not accept/);
    } finally {
      useNode('accepts-everything');
    }
    // 2 GB is not a small server: half of it as the heap limit, and nothing else.
    assert.equal(start({ v2: String(2048 * 1024 * 1024) }).node, '--max-old-space-size=1024 dist/index.js');
  });

  it('starts Node from the server folder, wherever it is called from', () => {
    const copy = path.join(work, 'app', 'start.sh');
    start({});
    useNode('reports-folder');
    const output = execFileSync('sh', [copy], {
      cwd: tmpdir(),
      env: { PATH: `${path.join(work, 'bin')}:/usr/bin:/bin` },
      encoding: 'utf8',
    });
    useNode('accepts-everything');
    assert.match(output, new RegExp(`NODE .*${path.join(work, 'app').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  });
});
