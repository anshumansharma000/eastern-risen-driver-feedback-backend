import { Type } from 'typebox';
import { feedbackBrandingSchema } from '../bookings/booking.schemas.js';
import { e164PhoneSchema } from '../../shared/http/phone.schemas.js';
import {
  consentSchema,
  translationsSchema,
  questionCategorySchema,
  questionnairePurposeSchema,
  questionTypeSchema,
} from '../questionnaires/questionnaire.schemas.js';
import { engagementSchema } from '../engagements/engagement.schemas.js';

const passengerOptionSchema = Type.Object({
  valueKey: Type.String(),
  label: Type.String(),
  scoreValue: Type.Union([Type.Number(), Type.Null()]),
  displayOrder: Type.Integer(),
});

const passengerQuestionSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  stableKey: Type.String(),
  prompt: Type.String(),
  questionType: questionTypeSchema,
  category: questionCategorySchema,
  isRequired: Type.Boolean(),
  displayOrder: Type.Integer(),
  contributesToScore: Type.Boolean(),
  scoreMin: Type.Union([Type.Number(), Type.Null()]),
  scoreMax: Type.Union([Type.Number(), Type.Null()]),
  options: Type.Array(passengerOptionSchema),
});

export const issueFeedbackLinkBodySchema = Type.Object(
  { allowMultipleSubmissions: Type.Optional(Type.Boolean()) },
  { additionalProperties: false },
);

export const passengerContextSchema = Type.Object({
  questionTranslations: Type.Array(
    Type.Object({
      questionId: Type.String({ format: 'uuid' }),
      translations: translationsSchema(1000),
      options: Type.Array(
        Type.Object({
          valueKey: Type.String(),
          translations: translationsSchema(200),
        }),
      ),
    }),
  ),
  feedbackBranding: feedbackBrandingSchema,
  engagement: Type.Object({
    id: Type.String({ format: 'uuid' }),
    sequenceNumber: Type.Integer({ minimum: 1 }),
    bookingReference: Type.String(),
    driver: Type.Object({ displayName: Type.String() }),
    trips: Type.Array(
      Type.Object({
        id: Type.String({ format: 'uuid' }),
        pickupLocation: Type.String(),
        destination: Type.String(),
        scheduledAt: Type.String({ format: 'date-time' }),
        scheduledEndAt: Type.String({ format: 'date-time' }),
        vehicle: Type.Object({ registrationNumber: Type.String(), displayName: Type.String() }),
      }),
      { minItems: 1 },
    ),
  }),
  allowMultipleSubmissions: Type.Boolean(),
  questionnaire: Type.Object({
    schemaVersion: Type.Literal(2),
    sections: Type.Array(
      Type.Object({
        purpose: questionnairePurposeSchema,
        title: Type.String(),
        questionnaireId: Type.String({ format: 'uuid' }),
        questionnaireVersionId: Type.String({ format: 'uuid' }),
        versionNumber: Type.Integer(),
        questions: Type.Array(passengerQuestionSchema),
      }),
    ),
  }),
  consent: consentSchema,
  completion: Type.Object({
    agencyName: Type.String(),
    timezone: Type.String(),
    thankYouMessage: Type.String(),
  }),
});

export const passengerContextResponseSchema = Type.Object({ data: passengerContextSchema });

export const startFeedbackResponseSchema = Type.Object({
  data: Type.Object({
    engagementId: Type.String({ format: 'uuid' }),
    status: Type.Literal('FEEDBACK_STARTED'),
    startedFeedbackAt: Type.String({ format: 'date-time' }),
  }),
});

export const handoffResponseSchema = Type.Object({
  data: Type.Intersect([
    engagementSchema,
    Type.Object({
      feedbackAccessToken: Type.String(),
      feedbackAccessTokenExpiresAt: Type.String({ format: 'date-time' }),
      allowMultipleSubmissions: Type.Boolean(),
      feedbackLink: Type.String({ format: 'uri' }),
    }),
  ]),
});

export const feedbackLinkResponseSchema = Type.Object({
  data: Type.Object({
    engagementId: Type.String({ format: 'uuid' }),
    feedbackLink: Type.String({ format: 'uri' }),
    feedbackAccessTokenExpiresAt: Type.String({ format: 'date-time' }),
    allowMultipleSubmissions: Type.Boolean(),
  }),
});

export const adminFeedbackShareResponseSchema = Type.Object({
  data: Type.Object({
    engagementId: Type.String({ format: 'uuid' }),
    feedbackLink: Type.String({ format: 'uri' }),
    feedbackAccessTokenExpiresAt: Type.String({ format: 'date-time' }),
    allowMultipleSubmissions: Type.Boolean(),
    recipient: Type.Object({
      name: Type.String(),
      phone: Type.Union([e164PhoneSchema, Type.Null()]),
    }),
  }),
});

export const createPhotoUploadBodySchema = Type.Object(
  {
    contentType: Type.Union([
      Type.Literal('image/jpeg'),
      Type.Literal('image/png'),
      Type.Literal('image/webp'),
    ]),
    sizeBytes: Type.Integer({ minimum: 1, maximum: 104_857_600 }),
  },
  { additionalProperties: false },
);

export const photoUploadResponseSchema = Type.Object({
  data: Type.Object({
    id: Type.String({ format: 'uuid' }),
    uploadUrl: Type.String({ format: 'uri' }),
    method: Type.Literal('PUT'),
    headers: Type.Object({ 'Content-Type': Type.String() }),
    expiresAt: Type.String({ format: 'date-time' }),
    maxBytes: Type.Integer(),
  }),
});

export const completedPhotoResponseSchema = Type.Object({
  data: Type.Object({
    id: Type.String({ format: 'uuid' }),
    status: Type.Literal('READY'),
    contentType: Type.Literal('image/jpeg'),
    byteSize: Type.Integer(),
    completedAt: Type.String({ format: 'date-time' }),
  }),
});

// The question type determines the value shape; domain validation occurs against
// the immutable questionnaire snapshot to avoid JSON-schema union coercion.
const answerValueSchema = Type.Unknown();

export const feedbackLanguageSchema = Type.Union([
  Type.Literal('en'),
  Type.Literal('hi'),
  Type.Literal('mr'),
  Type.Literal('gu'),
]);

export const submitFeedbackBodySchema = Type.Object(
  {
    language: Type.Optional(feedbackLanguageSchema),
    clientSubmissionId: Type.String({ format: 'uuid' }),
    questionnaireSnapshot: Type.Unknown(),
    respondent: Type.Object(
      {
        name: Type.Optional(Type.Union([Type.String({ maxLength: 200 }), Type.Null()])),
        phone: Type.String({ minLength: 1, maxLength: 40 }),
        email: Type.Optional(
          Type.Union([
            Type.String({ format: 'email', maxLength: 320 }),
            Type.String({ pattern: '^\\s*$' }),
            Type.Null(),
          ]),
        ),
        bookingReference: Type.Optional(Type.Union([Type.String({ maxLength: 100 }), Type.Null()])),
        consentAccepted: Type.Literal(true),
        consentedAt: Type.String({ format: 'date-time' }),
      },
      { additionalProperties: false },
    ),
    answers: Type.Array(
      Type.Object(
        {
          questionId: Type.String({ format: 'uuid' }),
          value: answerValueSchema,
        },
        { additionalProperties: false },
      ),
      { maxItems: 100 },
    ),
    submittedAt: Type.String({ format: 'date-time' }),
    submissionMode: Type.Union([Type.Literal('ONLINE'), Type.Literal('OFFLINE_SYNC')]),
    photoId: Type.Optional(Type.String({ format: 'uuid' })),
  },
  { additionalProperties: false },
);

export const submissionReceiptSchema = Type.Object({
  data: Type.Object({
    id: Type.String({ format: 'uuid' }),
    clientSubmissionId: Type.String({ format: 'uuid' }),
    engagementId: Type.String({ format: 'uuid' }),
    receivedAt: Type.String({ format: 'date-time' }),
    submissionMode: Type.Union([Type.Literal('ONLINE'), Type.Literal('OFFLINE_SYNC')]),
    replayed: Type.Boolean(),
    rewardEligible: Type.Boolean(),
  }),
});
