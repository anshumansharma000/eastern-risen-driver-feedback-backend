import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { paginationSchema } from '../../shared/http/response.schemas.js';
import type { AuthGuards } from '../auth/auth.guard.js';
import {
  adminFeedbackDetailSchema,
  adminFeedbackDetailQuerySchema,
  adminFeedbackPhotoAccessSchema,
  adminFeedbackListQuerySchema,
  adminFeedbackSummarySchema,
  updateFeedbackReviewBodySchema,
} from './admin-feedback.schemas.js';
import type { AdminFeedbackService } from './admin-feedback.service.js';
import type { FeedbackLanguage } from '../questionnaires/feedback-language.js';
import type {
  buildCompositeQuestionnaireSnapshot,
  FeedbackQuestion,
} from './questionnaire-snapshot.js';

export interface AdminFeedbackRouteOptions {
  readonly guards: AuthGuards;
  readonly adminFeedbackService: AdminFeedbackService;
}

const idParamsSchema = Type.Object({ id: Type.String({ format: 'uuid' }) });

export const adminFeedbackRoutes: FastifyPluginAsyncTypebox<AdminFeedbackRouteOptions> = async (
  app,
  options,
) => {
  app.addHook('preHandler', options.guards.admin);

  app.get(
    '/',
    {
      schema: {
        tags: ['feedback review'],
        summary: 'List and filter passenger feedback',
        querystring: adminFeedbackListQuerySchema,
        response: {
          200: Type.Object({
            data: Type.Array(adminFeedbackSummarySchema),
            pagination: paginationSchema,
            meta: Type.Object({ timezone: Type.String(), dateBasis: Type.Literal('SUBMITTED_AT') }),
          }),
        },
      },
    },
    async (request) => {
      const page = request.query.page ?? 1;
      const pageSize = request.query.pageSize ?? 25;
      const result = await options.adminFeedbackService.list({
        page,
        pageSize,
        view: request.query.view ?? 'DRIVER',
        ...(request.query.month ? { month: request.query.month } : {}),
        ...(request.query.driverId ? { driverId: request.query.driverId } : {}),
        ...(request.query.driverSource ? { driverSource: request.query.driverSource } : {}),
        ...(request.query.vendorId ? { vendorId: request.query.vendorId } : {}),
        ...(request.query.reviewState ? { reviewState: request.query.reviewState } : {}),
        ...(request.query.submissionMode ? { submissionMode: request.query.submissionMode } : {}),
        ...(request.query.category ? { category: request.query.category } : {}),
        ...(request.query.minimumScore !== undefined
          ? { minimumScore: request.query.minimumScore }
          : {}),
        ...(request.query.maximumScore !== undefined
          ? { maximumScore: request.query.maximumScore }
          : {}),
        ...(request.query.negativeOnly !== undefined
          ? { negativeOnly: request.query.negativeOnly }
          : {}),
      });
      return {
        data: result.items.map(serializeSummary),
        pagination: { page, pageSize, total: result.total },
        meta: { timezone: result.timezone, dateBasis: 'SUBMITTED_AT' as const },
      };
    },
  );

  app.get(
    '/:id/photo-url',
    {
      schema: {
        tags: ['feedback review'],
        summary: 'Create a short-lived private URL for an attached feedback photo',
        params: idParamsSchema,
        response: { 200: adminFeedbackPhotoAccessSchema },
      },
    },
    async (request) => {
      const result = await options.adminFeedbackService.getPhotoAccess(request.params.id);
      return {
        data: {
          ...result,
          expiresAt: result.expiresAt.toISOString(),
        },
      };
    },
  );

  app.get(
    '/:id',
    {
      schema: {
        tags: ['feedback review'],
        summary: 'Inspect one immutable feedback submission and its review history',
        params: idParamsSchema,
        querystring: adminFeedbackDetailQuerySchema,
        response: { 200: Type.Object({ data: adminFeedbackDetailSchema }) },
      },
    },
    async (request) => ({
      data: serializeDetail(
        await options.adminFeedbackService.get(request.params.id, request.query.view ?? 'DRIVER'),
      ),
    }),
  );

  app.patch(
    '/:id/review-state',
    {
      schema: {
        tags: ['feedback review'],
        summary: 'Flag, unflag, or archive feedback without changing submitted answers',
        params: idParamsSchema,
        body: updateFeedbackReviewBodySchema,
        response: { 200: Type.Object({ data: adminFeedbackSummarySchema }) },
      },
    },
    async (request) => {
      await options.adminFeedbackService.updateReviewState(
        request.params.id,
        request.body.state,
        request.body.reason,
        request.auth!.accountId,
      );
      return {
        data: serializeSummaryFromDetail(await options.adminFeedbackService.get(request.params.id)),
      };
    },
  );
};

function serializeSummary(item: {
  id: string;
  engagementId: string;
  bookingReference: string;
  respondentName: string | null;
  driverId: string;
  driverName: string;
  driverSource: 'AGENCY' | 'OUTSOURCED';
  vendorId: string | null;
  vendorName: string | null;
  submittedAt: Date;
  receivedAt: Date;
  submissionMode: 'ONLINE' | 'OFFLINE_SYNC';
  reviewState: 'NORMAL' | 'FLAGGED' | 'ARCHIVED';
  overallScore: number | null;
}) {
  return {
    id: item.id,
    engagementId: item.engagementId,
    bookingReference: item.bookingReference,
    respondentName: item.respondentName ?? '',
    driver: {
      id: item.driverId,
      displayName: item.driverName,
      sourceType: item.driverSource,
      vendorId: item.vendorId,
      vendorName: item.vendorName,
    },
    submittedAt: item.submittedAt.toISOString(),
    receivedAt: item.receivedAt.toISOString(),
    submissionMode: item.submissionMode,
    reviewState: item.reviewState,
    overallScore: item.overallScore,
  };
}

function serializeDetail(result: Awaited<ReturnType<AdminFeedbackService['get']>>) {
  const submission = result.submission;
  const snapshot = submission.questionnaireSnapshot;
  const language: FeedbackLanguage =
    snapshot.language === 'hi' || snapshot.language === 'mr' || snapshot.language === 'gu'
      ? snapshot.language
      : 'en';
  const sections =
    language !== 'en' && Array.isArray(snapshot.sections)
      ? (snapshot.sections as ReturnType<typeof buildCompositeQuestionnaireSnapshot>['sections'])
      : [];
  const originals = new Map(
    sections.flatMap((section) => section.questions.map((q) => [q.id, q] as const)),
  );
  return {
    language,
    ...serializeSummaryFromDetail(result),
    respondent: {
      name: submission.respondentName ?? '',
      phone: result.respondentPhone,
      email: result.respondentEmail,
      bookingReference: submission.respondentBookingReference ?? '',
    },
    engagement: result.engagement,
    trips: result.trips.map((trip) => ({
      id: trip.id,
      pickupLocation: trip.pickupLocation,
      destination: trip.destination,
      scheduledAt: trip.scheduledAt.toISOString(),
      scheduledEndAt: trip.scheduledEndAt.toISOString(),
      vehicle: trip.vehicleSnapshot,
    })),
    consentVersionId: submission.consentVersionId,
    consentedAt: submission.consentedAt.toISOString(),
    questionnaireSections: result.sections,
    photo: result.photo
      ? {
          ...result.photo,
          contentType: result.photo.contentType!,
          byteSize: result.photo.byteSize!,
          attachedAt: result.photo.attachedAt!.toISOString(),
        }
      : null,
    answers: result.answers.map((answer) => ({
      ...englishReading(originals.get(answer.versionQuestionId), answer.answerPayload),
      id: answer.id,
      questionId: answer.versionQuestionId,
      stableKey: answer.questionStableKey,
      prompt: answer.questionPromptSnapshot,
      questionType: answer.questionTypeSnapshot,
      category: answer.categorySnapshot,
      purpose: answer.questionnairePurposeSnapshot,
      displayOrder: answer.displayOrderSnapshot,
      value: answer.answerPayload,
      numericScore: answer.numericScore,
    })),
    reviewHistory: result.history.map((event) => ({
      id: event.id,
      action: event.action,
      reason: event.reason,
      performedBy: {
        accountId: event.performedByAccountId,
        displayName: event.performedByDisplayName,
      },
      createdAt: event.createdAt.toISOString(),
    })),
  };
}

function englishReading(
  question: Pick<FeedbackQuestion, 'prompt' | 'options'> | undefined,
  value: Record<string, unknown>,
) {
  if (!question) return {};
  if (!question.options.length) return { englishPrompt: question.prompt };
  const selected: unknown[] = Array.isArray(value.options) ? value.options : [value];
  const labels = selected.map((item) => {
    if (!item || typeof item !== 'object' || !('optionKey' in item)) return undefined;
    return question.options.find((option) => option.valueKey === item.optionKey)?.label;
  });
  return labels.length && labels.every((label) => label !== undefined)
    ? { englishPrompt: question.prompt, englishLabels: labels }
    : { englishPrompt: question.prompt };
}

function serializeSummaryFromDetail(result: Awaited<ReturnType<AdminFeedbackService['get']>>) {
  const submission = result.submission;
  return serializeSummary({
    id: submission.id,
    engagementId: submission.engagementId,
    bookingReference: submission.bookingReferenceSnapshot,
    respondentName: submission.respondentName,
    driverId: submission.driverId,
    driverName: submission.driverNameSnapshot,
    driverSource: submission.driverSourceSnapshot,
    vendorId: submission.vendorId,
    vendorName: submission.vendorNameSnapshot,
    submittedAt: submission.submittedAt,
    receivedAt: submission.receivedAt,
    submissionMode: submission.submissionMode,
    reviewState: submission.currentReviewState,
    overallScore: result.overallScore,
  });
}
