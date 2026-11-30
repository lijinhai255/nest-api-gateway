import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.RELAY_PLUGIN_DIST??'../../dist';
let chatSchema;
try{({chatSchema}=await import(`${root}/modules/relay/chat.schema.js`));}catch{}
test('SDK and Playground schema documents tool loop, legacy functions and structured formats without advertising tool execution',()=>{
 assert.ok(chatSchema);assert.ok(chatSchema.properties.tools);assert.ok(chatSchema.properties.functions);assert.ok(chatSchema.properties.tool_choice);assert.ok(chatSchema.properties.function_call);assert.ok(chatSchema.properties.response_format);assert.equal(chatSchema.properties.parallel_tool_calls.type,'boolean');assert.ok(chatSchema.properties.messages.items.properties.role.enum.includes('tool'));assert.ok(chatSchema.properties.messages.items.properties.role.enum.includes('function'));assert.ok(chatSchema.properties.messages.items.properties.content.oneOf.some(type=>type.type==='null'));assert.ok(chatSchema.properties.messages.items.properties.tool_call_id);assert.ok(!chatSchema.properties.messages.items.required.includes('content'));
});
