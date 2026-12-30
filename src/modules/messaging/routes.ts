import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { ApplicationServices } from '../../container.js';
import { bookingParams, linkBody, pairParams } from '../timeline/timeline.schemas.js';
import { idParamsSchema } from '../vendors/vendor.schemas.js';
import { e164PhoneSchema } from '../../shared/http/phone.schemas.js';
import { callbackPath, verifyCallback } from './twilio.js';
import { reject } from './service.js';

export const messagingRoutes: FastifyPluginAsyncTypebox<{ services: ApplicationServices }> = async (
  app,
  { services },
) => {
  const service = services.messagingService!;
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string', bodyLimit: 16384 },
    (_req, value, done) => done(null, new URLSearchParams(String(value))),
  );
  app.post(callbackPath, { schema: { querystring: idParamsSchema } }, async (req, reply) => {
    const config = service.config;
    const body = req.body;
    const signature = req.headers['x-twilio-signature'];
    if (
      !config ||
      !(body instanceof URLSearchParams) ||
      typeof signature !== 'string' ||
      !verifyCallback(config, req.query.id, body, signature)
    )
      return reply.code(403).send();
    const sid = body.get('MessageSid');
    if (sid)
      await service.update(req.query.id, {
        sid,
        status: body.get('MessageStatus') ?? '',
        error: body.get('ErrorCode')?.match(/^\d{1,10}$/)?.[0] ?? null,
      });
    return reply.code(204).send();
  });

  await app.register(
    async (scope) => {
      const admin = scope.withTypeProvider<TypeBoxTypeProvider>();
      admin.addHook('preHandler', services.guards.admin);
      admin.get('/messaging/settings', async () => ({ data: await service.settings() }));
      admin.patch(
        '/messaging/settings',
        {
          schema: {
            body: Type.Object({
              enabled: Type.Boolean(),
              mode: Type.Union([Type.Literal('direct'), Type.Literal('manual')]),
            }),
          },
        },
        async (req) => ({
          data: await service.save(req.auth!.accountId, req.body.enabled, req.body.mode),
        }),
      );
      admin.get('/messaging/logs', { schema: { querystring: idParamsSchema } }, async (req) => ({
        data: await service.logs(req.query.id),
      }));
      admin.get(
        '/timeline/bookings/:bookingId/driver-whatsapp-status',
        { schema: { params: bookingParams } },
        async (req) => ({ data: await service.latestDriverInvitations(req.params.bookingId) }),
      );
      admin.post(
        '/timeline/bookings/:bookingId/drivers/:driverId/send-whatsapp',
        {
          schema: {
            params: pairParams,
            body: Type.Object(
              {
                requestId: Type.String({ format: 'uuid' }),
                phone: e164PhoneSchema,
                consent: Type.Literal(true),
                expiresAt: linkBody.properties.expiresAt,
              },
              { additionalProperties: false },
            ),
          },
        },
        async (req) => {
          const settings = await service.settings();
          if (!settings.enabled || settings.mode !== 'direct' || !settings.driverConfigured)
            reject('Direct driver messaging is disabled.');
          const { bookingId, driverId } = req.params;
          const { phone, requestId, expiresAt } = req.body;
          const actor = req.auth!.accountId;
          const driver = await services.driverService.get(driverId);
          if (!driver.phone || driver.phone !== phone)
            reject('Check the driver’s WhatsApp number.');
          return {
            data: await service.send({
              actor,
              id: requestId,
              phone: driver.phone,
              issueDriverLink: (tx) =>
                services.timelineService.issueLinkWithNames(
                  bookingId,
                  driverId,
                  actor,
                  expiresAt ? { expiresAt } : {},
                  tx,
                ),
            }),
          };
        },
      );
      admin.post(
        '/engagements/:id/send-whatsapp',
        {
          schema: {
            params: idParamsSchema,
            body: Type.Object({
              requestId: Type.String({ format: 'uuid' }),
              phone: e164PhoneSchema,
              passengerPhone: e164PhoneSchema,
              group: Type.Boolean(),
              consent: Type.Literal(true),
            }),
          },
        },
        async (req) => {
          if (!(await service.settings()).enabled) reject('Direct messaging is disabled.');
          const engagement = await services.engagementService.get(req.params.id);
          const booking = await services.bookingService.get(engagement.bookingId);
          const { phone, passengerPhone, requestId, group } = req.body;
          if (booking.passengerPhone !== passengerPhone || (!group && phone !== passengerPhone))
            reject('Check the booking recipient and feedback mode.');
          const handoff = await services.feedbackService.issueHandoff(engagement.id);
          if (group !== handoff.allowMultipleSubmissions)
            reject('Reopen the invitation to review the feedback mode.');
          return {
            data: await service.send({
              actor: req.auth!.accountId,
              id: requestId,
              engagement: engagement.id,
              phone,
              name: phone === passengerPhone ? booking.passengerName : 'there',
              token: handoff.token,
              group,
            }),
          };
        },
      );
    },
    { prefix: '/api/v1/admin' },
  );
};
