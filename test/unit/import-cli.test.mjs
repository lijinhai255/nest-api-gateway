import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

/** 参数/文件错误应在连库前脱敏退出，不能让JSON.parse或URL异常泄露行内容。 */
test('import CLI never echoes malformed private JSON, connection strings or unsafe files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-import-cli-'));
  const file = join(directory, 'private.json');
  const marker = 'fixture-private-key-never-print';
  try {
    await writeFile(file, `{"key":"${marker}", invalid}`, { mode: 0o600 });
    for (const [url, target] of [['postgres://not-a-real-host:1/gateway_go_compare_cli', 'gateway_go_compare_cli'], [`invalid-${marker}`, 'gateway_go_compare_cli'], ['postgres://not-a-real-host:1/gateway', 'gateway']]) {
      const result = spawnSync(process.execPath, ['scripts/migrate-go-snapshot.mjs', 'import', file, target], { encoding: 'utf8', env: { ...process.env, DATABASE_URL: url }, timeout: 10000 });
      assert.equal(result.status, 1); assert.equal(result.stdout, ''); assert.equal(result.stderr.includes(marker), false, result.stderr); assert.match(result.stderr, /Go snapshot operation failed/u);
    }
    await writeFile(file, '{}', { mode: 0o600 });
    await chmod(file, 0o644);
    const unsafe = spawnSync(process.execPath, ['scripts/migrate-go-snapshot.mjs', 'import', file, 'gateway_go_compare_cli'], { encoding: 'utf8', env: { ...process.env, DATABASE_URL: 'postgres://not-a-real-host:1/gateway_go_compare_cli' }, timeout: 10000 });
    assert.equal(unsafe.status, 1); assert.equal(unsafe.stdout, ''); assert.match(unsafe.stderr, /Go snapshot operation failed/u);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
