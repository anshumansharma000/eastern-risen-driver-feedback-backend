import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { Check } from 'typebox/value';
import { AppError } from '../../shared/errors/app-error.js';

const metric = Type.Object(
  {
    event: Type.Union([
      Type.Literal('feedback_opened'),
      Type.Literal('feedback_questions'),
      Type.Literal('feedback_review'),
      Type.Literal('feedback_photo'),
      Type.Literal('feedback_submitted'),
      Type.Literal('feedback_saved'),
      Type.Literal('share_opened'),
      Type.Literal('link_copied'),
      Type.Literal('booking_opened'),
    ]),
    durationBucket: Type.Optional(
      Type.Union([
        Type.Literal('under_10s'),
        Type.Literal('10_29s'),
        Type.Literal('30_59s'),
        Type.Literal('1_2m'),
        Type.Literal('3_5m'),
        Type.Literal('over_5m'),
      ]),
    ),
  },
  { additionalProperties: false },
);

export const uxMetricsRoutes: FastifyPluginAsyncTypebox = async (app) => {
  app.post(
    '/api/v1/ux-metrics',
    {
      bodyLimit: 256,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        summary: 'Record one anonymous usability event',
        body: metric,
        querystring: Type.Object({}, { additionalProperties: false }),
        response: { 204: Type.Null() },
      },
      preValidation: async (request) => {
        // Fastify's default validator can strip unknown fields and coerce values.
        if (request.url.includes('?') || !Check(metric, request.body)) {
          throw new AppError({
            statusCode: 400,
            code: 'REQUEST_VALIDATION_FAILED',
            message: 'Invalid usability event.',
          });
        }
      },
    },
    async (request, reply) => {
      const { event, durationBucket } = request.body;
      // Use the app logger so the event has no request ID or request metadata.
      app.log.info({ uxMetric: { event, durationBucket } }, 'UX metric');
      return reply.status(204).send(null);
    },
  );
};
