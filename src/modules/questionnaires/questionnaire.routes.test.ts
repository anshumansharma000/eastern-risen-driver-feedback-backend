import { randomUUID } from 'node:crypto';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { createAuthGuards } from '../auth/auth.guard.js';
import type { AuthService } from '../auth/auth.service.js';
import { consentRoutes, questionnaireRoutes } from './questionnaire.routes.js';
import type { QuestionnaireService } from './questionnaire.service.js';

it('restricts translation edits to admins and returns authored and default wording', async () => {
  const app = Fastify();
  const accountId = randomUUID();
  const resolveSession = vi.fn().mockResolvedValue({ principal: { accountId, role: 'DRIVER' } });
  const auth = { resolveSession } as unknown as AuthService;
  const questionnaireId = randomUUID();
  const versionId = randomUUID();
  const now = new Date();
  const question = {
    stableKey: 'safe',
    prompt: 'Was the ride safe?',
    translations: { mr: 'प्रवास सुरक्षित होता का?' },
    questionType: 'YES_NO',
    category: 'DRIVING_SAFETY',
    isRequired: true,
    contributesToScore: false,
    options: [
      { valueKey: 'yes', label: 'Yes', translations: { hi: 'जी हाँ' } },
      { valueKey: 'no', label: 'No' },
    ],
  };
  const replaceQuestions = vi.fn().mockResolvedValue({
    id: versionId,
    questionnaireId,
    versionNumber: 1,
    status: 'DRAFT',
    purpose: 'DRIVER_FEEDBACK',
    questionnaireName: 'Driver feedback',
    createdAt: now,
    updatedAt: now,
    questions: [
      {
        ...question,
        id: randomUUID(),
        status: 'ACTIVE',
        displayOrder: 0,
        scoreMin: null,
        scoreMax: null,
        options: question.options.map((option, displayOrder) => ({
          ...option,
          id: randomUUID(),
          displayOrder,
          scoreValue: null,
        })),
      },
    ],
  });
  const consent = { content: 'I agree', translations: { gu: 'હું સંમત છું' } };
  const createConsent = vi.fn().mockResolvedValue({
    ...consent,
    id: randomUUID(),
    version: 1,
    effectiveAt: now,
  });
  const options = {
    guards: createAuthGuards(auth, 'session', false),
    questionnaireService: { replaceQuestions, createConsent } as unknown as QuestionnaireService,
  };
  try {
    await app.register(cookie);
    await app.register(questionnaireRoutes, { ...options, prefix: '/questionnaires' });
    await app.register(consentRoutes, { ...options, prefix: '/consent-versions' });
    const update = () =>
      app.inject({
        method: 'PUT',
        url: '/questionnaires/' + questionnaireId + '/versions/' + versionId + '/questions',
        payload: { questions: [question] },
      });
    expect((await update()).statusCode).toBe(403);
    expect(replaceQuestions).not.toHaveBeenCalled();
    resolveSession.mockResolvedValue({ principal: { accountId, role: 'ADMIN' } });
    const response = await update();
    expect(response.statusCode, response.body).toBe(200);
    expect(replaceQuestions).toHaveBeenCalledWith(
      questionnaireId,
      versionId,
      [question],
      accountId,
    );
    expect(response.json<{ data: { questions: unknown[] } }>().data.questions[0]).toMatchObject({
      translations: question.translations,
      options: [
        { translations: { hi: 'जी हाँ', mr: 'होय', gu: 'હા' } },
        { translations: { gu: 'ના' } },
      ],
    });
    const notice = await app.inject({ method: 'POST', url: '/consent-versions', payload: consent });
    expect(notice.statusCode, notice.body).toBe(201);
    expect(createConsent).toHaveBeenCalledWith(consent.content, accountId, consent.translations);
    expect(notice.json<{ data: unknown }>().data).toMatchObject(consent);
  } finally {
    await app.close();
  }
});
