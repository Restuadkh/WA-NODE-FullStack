'use strict';
const { normalizeBaseUrl } = require('../src/services/autoreply/aiService');
const cases = [
  ['gemini', 'https://generativelanguage.googleapis.com/v1beta/interactions'],
  ['gemini', 'https://generativelanguage.googleapis.com/v1beta/'],
  ['gemini', 'https://generativelanguage.googleapis.com/v1beta/models'],
  ['gemini', 'https://generativelanguage.googleapis.com/v1beta'],
  ['openai', 'https://api.openai.com/v1/'],
  ['custom', 'https://proxy.contoh.com/v1/chat/completions'],
  ['custom', 'https://proxy.contoh.com'],
  ['custom', ''],
];
for (const [p, u] of cases) console.log(`${p} | ${u || '(kosong)'} -> ${normalizeBaseUrl(p, u) || '(default)'}`);
