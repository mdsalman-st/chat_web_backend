import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import AiKeyUsage from '../models/AiKeyUsage.js';
import { executeAiJsonWithFailover } from '../utils/aiClient.js';

const originalFetch = globalThis.fetch;
const originalUsageUpdate = AiKeyUsage.findOneAndUpdate;
const originalUsageFind = AiKeyUsage.find;
const originalKeys = Object.fromEntries(
  ['GROQ_KEY', 'GEMINI_KEY_1', 'GEMINI_KEY_2', 'GEMINI_KEY_3', 'GEMINI_KEY_4', 'CLOUDFLARE_API_KEY', 'CLOUDFLARE_ACCOUNT_ID', 'NVIDIA_NIM_API_KEY', 'ENABLE_NVIDIA']
    .map((key) => [key, process.env[key]]),
);

afterEach(() => {
  globalThis.fetch = originalFetch;
  AiKeyUsage.findOneAndUpdate = originalUsageUpdate;
  AiKeyUsage.find = originalUsageFind;
  for (const [key, value] of Object.entries(originalKeys)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('empty Gemini question results fail over and long fallback prompts retain their schema', async () => {
  process.env.GEMINI_KEY_1 = 'test-gemini-1';
  delete process.env.GEMINI_KEY_2;
  delete process.env.GEMINI_KEY_3;
  delete process.env.GEMINI_KEY_4;
  process.env.GROQ_KEY = 'test-groq';
  delete process.env.CLOUDFLARE_API_KEY;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.NVIDIA_NIM_API_KEY;
  delete process.env.ENABLE_NVIDIA;
  AiKeyUsage.findOneAndUpdate = async () => null;
  AiKeyUsage.find = () => ({
    select() {
      return this;
    },
    lean: async () => [],
  });

  let groqPrompt = '';
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: '{"questions":[]}' }] } }],
      }));
    }
    if (String(url).includes('groq.com')) {
      const request = JSON.parse(options.body);
      groqPrompt = request.messages[1].content;
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ questions: [{ questionText: 'Question' }] }) } }],
      }));
    }
    throw new Error(`Unexpected AI provider URL: ${url}`);
  };

  const response = await executeAiJsonWithFailover({
    prompt: `Generate questions.\n${'chapter text '.repeat(2_000)}\nSchema: { "questions": [] }\nReturn strict JSON format only.`,
    validateResult: (result) => Array.isArray(result?.questions) && result.questions.length > 0,
  });

  assert.equal(response.providerName, 'groq');
  assert.ok(groqPrompt.length <= 12_000);
  assert.match(groqPrompt, /Chapter text abbreviated/);
  assert.match(groqPrompt, /Schema: \{ "questions": \[\] \}/);
  assert.match(groqPrompt, /Return strict JSON format only\./);
});
