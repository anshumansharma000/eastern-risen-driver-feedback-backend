import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../app.js';
import { feedbackRoutes } from './feedback.routes.js';
import type { SubmitFeedbackInput, FeedbackService } from './feedback.service.js';
import { normalizeRespondentPhone } from './respondent-phone.js';

const url = '/api/v1/passenger/feedback/submissions';
const body = () => ({
  clientSubmissionId: randomUUID(),
  questionnaireSnapshot: {},
  respondent: {
    phone: '+919876543210',
    consentAccepted: true,
    consentedAt: new Date().toISOString(),
  },
  answers: [],
  submittedAt: new Date().toISOString(),
  submissionMode: 'ONLINE',
});

describe('passenger submission HTTP contract', () => {
  let app: FastifyInstance;
  const submit = vi.fn(async (_token: string, input: SubmitFeedbackInput) => {
    normalizeRespondentPhone(input.respondent.phone);
    return {
      id: randomUUID(),
      clientSubmissionId: input.clientSubmissionId,
      engagementId: randomUUID(),
      receivedAt: new Date(),
      submissionMode: input.submissionMode,
      replayed: false,
      rewardEligible: true,
    };
  });
  beforeEach(async () => {
    submit.mockClear();
    app = await buildApp();
    await app.register(feedbackRoutes, {
      prefix: '/api/v1/passenger/feedback',
      feedbackService: { submit } as unknown as FeedbackService,
    });
  });
  afterEach(async () => {
    await app.close();
  });

  it('rejects unsupported feedback languages before submission', async () => {
    const response = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: 'Bearer token' },
      payload: { ...body(), language: 'fr' },
    });
    expect(response.statusCode).toBe(400);
    expect(submit).not.toHaveBeenCalled();
  });

  it('publishes only phone and explicit consent as required respondent fields', async () => {
    await app.ready();
    const document = app.swagger() as unknown as {
      paths: Record<string, { post: { requestBody: unknown } }>;
    };
    const schema = document.paths['/passenger/feedback/submissions']?.post.requestBody;
    expect(schema).toMatchObject({
      content: {
        'application/json': {
          schema: {
            properties: { respondent: { required: ['phone', 'consentAccepted', 'consentedAt'] } },
          },
        },
      },
    });
  });

  it.each([undefined, null, '', '   '])(
    'accepts blank optional fields (%s) during offline sync',
    async (value) => {
      const payload = body();
      const response = await app.inject({
        method: 'POST',
        url,
        payload: {
          ...payload,
          submissionMode: 'OFFLINE_SYNC',
          respondent: {
            ...payload.respondent,
            ...(value === undefined ? {} : { name: value, email: value, bookingReference: value }),
          },
        },
      });
      expect(response.statusCode, response.body).toBe(201);
      expect(submit).toHaveBeenCalledOnce();
    },
  );

  it('trims supplied fields before validating email and lengths', async () => {
    const payload = body();
    const response = await app.inject({
      method: 'POST',
      url,
      payload: {
        ...payload,
        respondent: {
          ...payload.respondent,
          name: ' Name ',
          email: ' traveller@example.com ',
          bookingReference: ' REF ',
        },
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(submit.mock.calls[0]?.[1].respondent).toMatchObject({
      name: 'Name',
      email: 'traveller@example.com',
      bookingReference: 'REF',
    });
  });

  it.each([
    ['email', 'invalid'],
    ['email', `${'a'.repeat(310)}@example.com`],
    ['name', 'x'.repeat(201)],
    ['bookingReference', 'x'.repeat(101)],
    ['phone', undefined],
    ['phone', '9876543210'],
    ['phone', 'invalid'],
    ['consentAccepted', undefined],
    ['consentAccepted', false],
    ['consentedAt', 'invalid'],
  ])('returns actionable errors for %s=%s', async (field, value) => {
    const payload = body();
    const response = await app.inject({
      method: 'POST',
      url,
      payload: {
        ...payload,
        respondent: { ...payload.respondent, [field]: value },
      },
    });
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json()).toMatchObject({
      error: {
        requestId: expect.any(String) as unknown,
        message: expect.any(String) as unknown,
        details: {
          fields: expect.arrayContaining([
            expect.objectContaining({
              field: `respondent.${field}`,
              message: expect.any(String) as unknown,
            }) as unknown,
          ]) as unknown,
        },
      },
    });
  });
});
