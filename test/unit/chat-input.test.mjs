import assert from 'node:assert/strict';
import { test } from 'node:test';
let parseChat;
try { ({ parseChat } = await import('../../dist/modules/relay/chat.input.js')); } catch { /* TDD 红灯阶段尚未实现。 */ }
test('text chat has an explicit output budget and rejects unsupported billable modalities', () => {
  assert.equal(typeof parseChat, 'function');
  const parsed = parseChat({ model: 'example', messages: [{ role: 'user', content: '你好' }], stream: true });
  assert.equal(parsed.body.max_tokens, 1024); assert.ok(parsed.inputBudget >= Buffer.byteLength('你好'));
  assert.throws(() => parseChat({ model: 'example', messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/private.png' } }] }] }));
  assert.throws(() => parseChat({ model: 'example', messages: [], max_tokens: -1 }));
  assert.throws(() => parseChat({ model: 'example', messages: [{ role: 'user', content: 'hello' }], tools: [{ type: 'function' }] }));
});
