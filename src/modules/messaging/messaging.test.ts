import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import type { ApplicationServices } from '../../container.js';
import { messagingRoutes } from './routes.js';
import { callbackPath, canAdvance, sendTemplate, twilioConfig } from './twilio.js';
const config = {
  account: 'AC' + '1'.repeat(32),
  token: 'secret',
  origin: 'https://api.example.org',
  single: 'HX' + '2'.repeat(32),
  group: 'HX' + '3'.repeat(32),
  from: '+12025550100',
};
const phone = '+12025550101';
const id = randomUUID();
afterEach(() => vi.unstubAllGlobals());
it('fails closed and never regresses delivery states', () => {
  expect(twilioConfig({})).toBeNull();
  expect(canAdvance('read', 'delivered')).toBe(false);
  expect(canAdvance('delivered', 'failed')).toBe(false);
  expect(canAdvance('unknown', 'sent')).toBe(true);
  expect(canAdvance('sent', 'undelivered')).toBe(true);
});
it('uses the group template, handles timeouts and distinguishes definitive rejection', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ sid: 'SM1' }))
    .mockRejectedValueOnce(Error('timeout'))
    .mockResolvedValueOnce(Response.json({ code: 63016 }, { status: 400 }));
  vi.stubGlobal('fetch', request);
  const send = () => sendTemplate(config, id, phone, 'Test', true, 'opaque');
  expect((await send()).status).toBe('queued');
  const body = request.mock.calls[0]![1]!.body as URLSearchParams;
  expect(body.get('From')).toBe('whatsapp:' + config.from);
  expect(body.get('To')).toBe('whatsapp:' + phone);
  expect(body.get('ContentSid')).toBe(config.group);
  expect(body.get('ContentVariables')).toBe('{"1":"Test","2":"opaque"}');
  expect((await send()).status).toBe('unknown');
  expect((await send()).status).toBe('failed');
  expect(request).toHaveBeenCalledTimes(3);
});
it('guards sends, validates consent, checks the booking and authenticates callbacks', async () => {
  const app = Fastify();
  const send = vi.fn(async () => ({ status: 'queued', duplicate: false }));
  const update = vi.fn();
  let enabled = false;
  const services = {
    guards: {
      admin: async (
        req: { headers: { cookie?: string }; auth: unknown },
        reply: { code: (n: number) => { send: () => void } },
      ) => {
        if (!req.headers.cookie) return reply.code(403).send();
        req.auth = { accountId: id };
      },
    },
    messagingService: { config, send, update, settings: async () => ({ enabled }) },
    engagementService: { get: async () => ({ id, bookingId: id }) },
    bookingService: { get: async () => ({ passengerPhone: phone, passengerName: 'Test' }) },
    feedbackService: {
      issueHandoff: async () => ({ allowMultipleSubmissions: false, token: 'opaque' }),
    },
  } as unknown as ApplicationServices;
  await app.register(messagingRoutes, { services });
  const payload = { requestId: id, phone, passengerPhone: phone, group: false, consent: true };
  const url = '/api/v1/admin/engagements/' + id + '/send-whatsapp';
  const post = (body = payload, cookie = 'test') =>
    app.inject({ method: 'POST', url, payload: body, headers: { cookie } });
  expect((await post(payload, '')).statusCode).toBe(403);
  expect((await post()).statusCode).toBe(409);
  enabled = true;
  expect((await post({ ...payload, consent: false })).statusCode).toBe(400);
  expect((await post({ ...payload, phone: config.from })).statusCode).toBe(409);
  expect((await post({ ...payload, group: true })).statusCode).toBe(409);
  expect(send).not.toHaveBeenCalled();
  expect((await post()).json()).toEqual({ data: { status: 'queued', duplicate: false } });
  const path = callbackPath + '?id=' + id;
  const signature = createHmac('sha1', config.token)
    .update(
      config.origin + path + 'AccountSid' + config.account + 'MessageSidSM1MessageStatusdelivered',
    )
    .digest('base64');
  const callback = (sig: string) =>
    app.inject({
      method: 'POST',
      url: path,
      payload: 'MessageStatus=delivered&MessageSid=SM1&AccountSid=' + config.account,
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sig },
    });
  expect((await callback('invalid')).statusCode).toBe(403);
  expect((await callback(signature)).statusCode).toBe(204);
  expect(update).toHaveBeenCalledExactlyOnceWith(id, {
    sid: 'SM1',
    status: 'delivered',
    error: null,
  });
  await app.close();
});

it('keeps manual mode available before Twilio configuration without touching the database', async () => {
  const { loadConfig } = await import('../../config/env.js');
  const { MessagingService } = await import('./service.js');
  const { createFieldEncryptor } = await import('../../shared/security/field-encryption.js');
  const env = loadConfig({
    DATABASE_URL: 'postgresql://localhost/test',
    TWILIO_ACCOUNT_SID: config.account,
  });
  const service = new MessagingService(
    {} as never,
    createFieldEncryptor(Buffer.alloc(32)),
    env.twilio,
  );
  expect(await service.settings()).toEqual({
    configured: false,
    sender: null,
    enabled: false,
    mode: 'manual',
  });
  await expect(service.save(id, true, 'direct')).rejects.toMatchObject({ statusCode: 409 });
});
