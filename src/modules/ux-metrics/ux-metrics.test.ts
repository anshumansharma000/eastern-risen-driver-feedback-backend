import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterEach, expect, it } from 'vitest';
import { buildApp } from '../../app.js';

let app: FastifyInstance | undefined;
const url = '/api/v1/ux-metrics';
const origin = 'https://feedback.example.test';
const payload = { event: 'feedback_submitted', durationBucket: '30_59s' };

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function createApp(enabled = true) {
  const logs: string[] = [];
  app = await buildApp({
    exposeDocs: false,
    uxMetricsEnabled: enabled,
    allowedOrigins: [origin],
    logger: {
      stream: new Writable({
        write(chunk, _encoding, callback) {
          logs.push(String(chunk));
          callback();
        },
      }),
    },
  });
  const post = (body: Record<string, unknown>, path = url, source = origin) =>
    app!.inject({ method: 'POST', url: path, payload: body, headers: { origin: source } });
  return { post, logs };
}

it('does not register the endpoint when disabled', async () => {
  const { post } = await createApp(false);
  expect((await post(payload)).statusCode).toBe(404);
});

it('logs only bounded values without a request identifier and returns an empty response', async () => {
  const { post, logs } = await createApp();
  const response = await post(payload);
  expect(response.statusCode).toBe(204);
  expect(response.body).toBe('');
  expect((await post({ event: 'feedback_opened' })).statusCode).toBe(204);
  const events = logs.filter((line) => line.includes('"uxMetric"'));
  expect(events).toHaveLength(2);
  expect(events[0]).toContain(JSON.stringify(payload));
  expect(events[1]).toContain('feedback_opened');
  expect(events.join('')).not.toMatch(/reqId|cookie|authorization|remoteAddress/);
});

it('rejects unsupported fields, coercion, queries, oversized bodies and cross-origin posts', async () => {
  const { post, logs } = await createApp();
  for (const invalid of [
    { ...payload, respondent: 'private' },
    { event: ['feedback_opened'] },
    { event: 'unknown' },
    { ...payload, durationBucket: 30 },
    { durationBucket: 'under_10s' },
  ]) {
    expect((await post(invalid)).statusCode).toBe(400);
  }
  expect((await post(payload, url + '?id=1')).statusCode).toBe(400);
  expect((await post({ event: 'x'.repeat(300) })).statusCode).toBe(413);
  expect((await post(payload, url, 'https://other.example.test')).statusCode).toBe(403);
  expect(logs.join('')).not.toContain('"uxMetric"');
});

it('limits the request rate', async () => {
  const { post } = await createApp();
  for (let i = 0; i < 60; i++) expect((await post(payload)).statusCode).toBe(204);
  expect((await post(payload)).statusCode).toBe(429);
});
