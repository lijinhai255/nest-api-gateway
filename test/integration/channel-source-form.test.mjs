import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Pool } from 'pg';
import { DataSource } from 'typeorm';
// dist与PG连接仅指向独立编译和合成数据库，绝不改业务schema。
const dist = process.env.CHANNEL_SOURCE_FORM_DIST ?? '../../dist';
test('029 is a nullable private additive migration', async () => {
  const migration = await readFile(new URL('../../database/migrations/029-channel-source-forms.sql', import.meta.url), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  assert.match(migration, /ADD\s+COLUMN\s+go_form_ciphertext\s+TEXT\s+NULL/iu);
  assert.doesNotMatch(migration, /UPDATE\s+channels|DEFAULT\s+''|DROP\s|DELETE\s/iu);
});
if (process.env.DATABASE_URL) test('private channel forms remain atomic, recover no guessed legacy values, and stay outside existing GET projection', async suite => {
  const schema = `source_form_${randomUUID().replaceAll('-', '')}`, pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(process.env.DATABASE_URL); url.searchParams.set('options', `-c search_path=${schema}`);
  const scoped = new Pool({ connectionString: url.href });
  process.env.ENCRYPTION_KEY = 'a'.repeat(64);
  const api = await import(`${dist}/common/channel-source-form.js`), { SecretsService } = await import(`${dist}/common/secrets.service.js`), { ChannelEntity } = await import(`${dist}/infrastructure/database/entities/channel.entities.js`), { ChannelService } = await import(`${dist}/modules/channels/channel.service.js`);
  const cipher = new SecretsService();
  let orm;
  try {
    await scoped.query(await readFile(new URL('../../database/migrations/003-channels.sql', import.meta.url), 'utf8'));
    const legacy = (await scoped.query("INSERT INTO channels(name,base_url,models,key_ciphertext)VALUES('legacy','https://example.invalid',ARRAY['fixture'],'synthetic-key-ciphertext')RETURNING *")).rows[0];
    await scoped.query(await readFile(new URL('../../database/migrations/029-channel-source-forms.sql', import.meta.url), 'utf8'));
    orm = new DataSource({ type: 'postgres', url: url.href, entities: [ChannelEntity], synchronize: false }); await orm.initialize();
    const identity = row => ({ channelId: Number(row.id), createdTime: Number(row.created_time) });
    const one = async id => (await scoped.query('SELECT * FROM channels WHERE id=$1', [id])).rows[0];
    await suite.test('existing row remains NULL/unknown and actual ORM metadata is private', async () => {
      const row = await one(legacy.id); assert.equal(row.go_form_ciphertext, null);
      assert.equal(api.decodeChannelSourceForm(row.go_form_ciphertext, identity(row), api.projectChannelSource(row), cipher).setting.state, 'unknown');
      const column = orm.getMetadata(ChannelEntity).findColumnWithPropertyName('go_form_ciphertext'); assert.equal(column.type, 'text'); assert.equal(column.isNullable, true); assert.equal(column.isSelect, false);
    });
    /** @param mode 合成触发器故障种类。 @returns 同Tx canonical+private写入；不改真实服务方法。 */
    const transaction = async (mode, mutateCanonical = false) => {
      const client = await scoped.connect();
      try {
        await client.query('BEGIN');
        const before = (await client.query('SELECT * FROM channels WHERE id=$1 FOR UPDATE', [legacy.id])).rows[0], old = api.projectChannelSource(before);
        const expected = api.projectChannelSource({ ...before, payload: { ...before.payload, setting: { system_prompt: 'public-safe' } } });
        const previous = api.decodeChannelSourceForm(before.go_form_ciphertext, identity(before), old, cipher);
        const returned = await client.query('UPDATE channels SET payload=$2::jsonb WHERE id=$1 RETURNING *', [legacy.id, JSON.stringify({ ...before.payload, setting: { system_prompt: 'public-safe' } })]);
        assert.equal(returned.rowCount, 1);
        if (mutateCanonical) await client.query("UPDATE channels SET payload=jsonb_set(payload,'{setting}', '{\"system_prompt\":\"trigger-modified\"}') WHERE id=$1", [legacy.id]);
        const after = (await client.query('SELECT * FROM channels WHERE id=$1', [legacy.id])).rows[0];
        const known = api.resolveChannelSourceUpdate({ previous, submitted: api.captureChannelSourcePatch({ setting: '{"system_prompt":"public-safe"}' }), before: old, expectedAfter: expected, storedAfter: api.projectChannelSource(after) });
        const text = api.encodeChannelSourceForm(identity(after), expected, known, cipher);
        const written = await client.query('UPDATE channels SET go_form_ciphertext=$2 WHERE id=$1 RETURNING go_form_ciphertext', [legacy.id, text]);
        assert.equal(written.rowCount, 1, mode);
        const stored = (await client.query('SELECT * FROM channels WHERE id=$1', [legacy.id])).rows[0];
        assert.equal(stored.go_form_ciphertext, text, mode);
        assert.equal(api.decodeChannelSourceForm(stored.go_form_ciphertext, identity(stored), api.projectChannelSource(stored), cipher).setting.state, 'known');
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    };
    await suite.test('metadata suppressed or rewritten by PG trigger rolls back earlier canonical writes', async () => {
      const original = await one(legacy.id);
      for (const mode of ['suppress', 'rewrite']) {
        await scoped.query(`CREATE OR REPLACE FUNCTION form_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.go_form_ciphertext IS DISTINCT FROM OLD.go_form_ciphertext THEN ${mode === 'suppress' ? 'RETURN NULL;' : "NEW.go_form_ciphertext:='invalid-marker';"} END IF; RETURN NEW; END $$`);
        await scoped.query('CREATE TRIGGER form_fault BEFORE UPDATE ON channels FOR EACH ROW EXECUTE FUNCTION form_fault()');
        await assert.rejects(transaction(mode));
        assert.deepEqual(await one(legacy.id), original);
        await scoped.query('DROP TRIGGER form_fault ON channels');
      }
    });
    await suite.test('actual canonical drift is rejected before baseline is sealed and rolls back', async () => {
      const original = await one(legacy.id);
      await assert.rejects(transaction('canonical', true), /Channel source form is unavailable/);
      assert.deepEqual(await one(legacy.id), original);
    });
    await suite.test('successful sameTx write is trusted and unrelated health/priority updates retain it', async () => {
      await transaction('success');
      const before = await one(legacy.id);
      await scoped.query('UPDATE channels SET status=2,priority=4,test_time=123,response_time=9 WHERE id=$1', [legacy.id]);
      const after = await one(legacy.id); assert.equal(after.go_form_ciphertext, before.go_form_ciphertext);
      assert.equal(api.decodeChannelSourceForm(after.go_form_ciphertext, identity(after), api.projectChannelSource(after), cipher).setting.state, 'known');
    });
    await suite.test('copy must reseal for new id; existing GET never decodes raw or reveals private column', async () => {
      const source = await one(legacy.id), projection = api.projectChannelSource(source), marker = 'server-only-secret-marker-029';
      const privateText = api.encodeChannelSourceForm(identity(source), projection, { header_override: { value: `{"Authorization":"${marker}"}` }, setting: { value: '{"privateMarker":"server-only-secret-marker-029"}' } }, cipher);
      await scoped.query('UPDATE channels SET go_form_ciphertext=$2 WHERE id=$1', [legacy.id, privateText]);
      const copied = (await scoped.query('INSERT INTO channels(name,base_url,models,key_ciphertext,payload)SELECT name,base_url,models,key_ciphertext,payload FROM channels WHERE id=$1 RETURNING *', [legacy.id])).rows[0];
      assert.throws(() => api.decodeChannelSourceForm(privateText, identity(copied), api.projectChannelSource(copied), cipher), /Channel source form is unavailable/);
      const resealed = api.encodeChannelSourceForm(identity(copied), api.projectChannelSource(copied), { header_override: { value: `{"Authorization":"${marker}"}` } }, cipher);
      assert.equal(api.decodeChannelSourceForm(resealed, identity(copied), api.projectChannelSource(copied), cipher).header_override.state, 'known');
      // 真实既有serializer，只由Repository读实体；没有伪造新GET或接入raw decoder。
      const service = new ChannelService({ repository: () => orm.getRepository(ChannelEntity) }, cipher, {});
      for (const raw of [privateText, 'deliberately-broken-private-ciphertext']) {
        await scoped.query('UPDATE channels SET go_form_ciphertext=$2 WHERE id=$1', [legacy.id, raw]);
        const response = JSON.stringify(await service.get(Number(legacy.id)));
        assert.equal(response.includes(marker), false); assert.equal(response.includes('go_form_ciphertext'), false); assert.equal(response.includes(raw), false);
        const row = await one(legacy.id);
        if (raw !== privateText) assert.throws(() => api.decodeChannelSourceForm(row.go_form_ciphertext, identity(row), api.projectChannelSource(row), cipher), /Channel source form is unavailable/);
      }
    });
  } finally { if (orm?.isInitialized) await orm.destroy(); await scoped.end(); await pool.query(`DROP SCHEMA "${schema}" CASCADE`); await pool.end(); }
});
