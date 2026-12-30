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
  driver: 'HX' + '4'.repeat(32),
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
  const send = () => sendTemplate(config, id, phone, config.group, { '1': 'Test', '2': 'opaque' });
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
    driverConfigured: false,
    sender: null,
    enabled: false,
    mode: 'manual',
  });
  await expect(service.save(id, true, 'direct')).rejects.toMatchObject({ statusCode: 409 });
});

it('isolates the driver template from the passenger templates', () => {
  const env = {
    TWILIO_ACCOUNT_SID: config.account,
    TWILIO_AUTH_TOKEN: config.token,
    TWILIO_WHATSAPP_FROM: config.from,
    TWILIO_PUBLIC_ORIGIN: config.origin,
    TWILIO_FEEDBACK_SID: config.single,
    TWILIO_GROUP_FEEDBACK_SID: config.group,
  };
  for (const sid of ['', 'invalid', config.single, config.group]) {
    expect(twilioConfig({ ...env, TWILIO_DRIVER_TRIP_SID: sid })).toMatchObject({
      driver: null,
      single: config.single,
      group: config.group,
    });
  }
  expect(twilioConfig({ ...env, TWILIO_DRIVER_TRIP_SID: config.driver })).toEqual(config);
});

it('only issues the assigned driver link after admin, settings, consent and recipient checks', async () => {
  const app = Fastify();
  const bookingId = randomUUID(),
    driverId = randomUUID(),
    linkId = randomUUID();
  const link = 'https://drivers.example/driver-booking/#token=example';
  const issueLink = vi.fn(async () => ({
    issued: { id: linkId, link },
    driverName: 'Driver',
    passengerName: 'Passenger',
  }));
  const tx = {};
  const send = vi.fn(async (input: { issueDriverLink: (db: unknown) => Promise<unknown> }) => {
    await input.issueDriverLink(tx);
    return { status: 'queued', duplicate: false };
  });
  const settings = { enabled: false, mode: 'direct', driverConfigured: true };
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
    driverService: { get: vi.fn(async () => ({ phone })) },
    messagingService: {
      settings: async () => settings,
      send,
      latestDriverInvitations: vi.fn(async () => [
        { driverId, suffix: '0101', status: 'delivered', createdAt: '2026-01-01T00:00:00Z' },
      ]),
    },
    timelineService: { issueLinkWithNames: issueLink },
  };
  await app.register(messagingRoutes, { services: services as unknown as ApplicationServices });
  const url =
    '/api/v1/admin/timeline/bookings/' + bookingId + '/drivers/' + driverId + '/send-whatsapp';
  const payload = {
    requestId: randomUUID(),
    phone,
    consent: true,
    expiresAt: '2030-02-01T18:00:00Z',
  };
  const post = (body = payload, cookie = 'test') =>
    app.inject({ method: 'POST', url, payload: body, headers: { cookie } });
  try {
    const history = '/api/v1/admin/timeline/bookings/' + bookingId + '/driver-whatsapp-status';
    expect((await app.inject({ method: 'GET', url: history })).statusCode).toBe(403);
    const result = await app.inject({ method: 'GET', url: history, headers: { cookie: 'test' } });
    expect(result.json<{ data: unknown }>().data).toEqual([
      { driverId, suffix: '0101', status: 'delivered', createdAt: '2026-01-01T00:00:00Z' },
    ]);
    expect(services.messagingService.latestDriverInvitations).toHaveBeenCalledWith(bookingId);
    expect((await post(payload, '')).statusCode).toBe(403);
    expect((await post()).statusCode).toBe(409);
    settings.enabled = true;
    settings.mode = 'manual';
    expect((await post()).statusCode).toBe(409);
    settings.mode = 'direct';
    settings.driverConfigured = false;
    expect((await post()).statusCode).toBe(409);
    settings.driverConfigured = true;
    expect((await post({ ...payload, consent: false })).statusCode).toBe(400);
    expect((await post({ ...payload, expiresAt: 'invalid' })).statusCode).toBe(400);
    expect((await post({ ...payload, phone: config.from })).statusCode).toBe(409);
    expect(issueLink).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    issueLink.mockRejectedValueOnce(Object.assign(new Error('Not assigned'), { statusCode: 403 }));
    expect((await post()).statusCode).toBe(403);
    expect((await post()).json()).toEqual({ data: { status: 'queued', duplicate: false } });
    expect(services.driverService.get).toHaveBeenLastCalledWith(driverId);
    expect(issueLink).toHaveBeenLastCalledWith(
      bookingId,
      driverId,
      id,
      {
        expiresAt: payload.expiresAt,
      },
      tx,
    );
    expect(send.mock.calls.at(-1)?.[0]).toMatchObject({
      actor: id,
      id: payload.requestId,
      phone,
    });
  } finally {
    await app.close();
  }
});
