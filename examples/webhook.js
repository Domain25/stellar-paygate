// Example of a service you could sell through PayGate: a small text analyzer.
// It knows nothing about Stellar. It only checks the bearer token that PayGate sends.
import { createServer } from 'node:http';

const STOP_WORDS = new Set('a an and are as at be by for from in is it of on or that the this to with'.split(' '));

export function analyze(text) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];
  const counts = new Map();
  for (const word of words) {
    if (!STOP_WORDS.has(word)) counts.set(word, (counts.get(word) || 0) + 1);
  }
  return {
    words: words.length,
    readingSeconds: Math.ceil((words.length / 200) * 60),
    keywords: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([word, count]) => ({ word, count })),
  };
}

export const createWebhook = (token) => createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: 'Unauthorized' });
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { input } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    send(200, analyze(input));
  } catch {
    send(400, { error: 'Expected JSON with a text input' });
  }
});
