import { Type } from 'typebox';
import { e164PhoneSchema } from '../../shared/http/phone.schemas.js';
import { idParamsSchema } from '../vendors/vendor.schemas.js';
import { engagementSchema } from '../engagements/engagement.schemas.js';

export { idParamsSchema };

export const bookingStatusSchema = Type.Union([
  Type.Literal('ACTIVE'),
  Type.Literal('COMPLETED'),
  Type.Literal('CANCELLED'),
  Type.Literal('ARCHIVED'),
]);

const bookingFields = {
  bookingReference: Type.String({ minLength: 1, maxLength: 100 }),
  commercialBookingId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  tourName: Type.Union([Type.String({ maxLength: 200 }), Type.Null()]),
  fileNumber: Type.Union([Type.String({ maxLength: 100 }), Type.Null()]),
  passengerName: Type.String({ minLength: 1, maxLength: 200 }),
  passengerPhone: e164PhoneSchema,
  startsAt: Type.String({ format: 'date-time' }),
  endsAt: Type.String({ format: 'date-time' }),
  notes: Type.Union([Type.String({ maxLength: 2000 }), Type.Null()]),
};

export const createBookingBodySchema = Type.Object(
  {
    bookingReference: bookingFields.bookingReference,
    commercialBookingId: Type.Optional(bookingFields.commercialBookingId),
    tourName: Type.Optional(bookingFields.tourName),
    fileNumber: Type.Optional(bookingFields.fileNumber),
    passengerName: bookingFields.passengerName,
    passengerPhone: bookingFields.passengerPhone,
    startsAt: bookingFields.startsAt,
    endsAt: bookingFields.endsAt,
    notes: Type.Optional(bookingFields.notes),
  },
  { additionalProperties: false },
);

export const updateBookingBodySchema = Type.Object(
  {
    bookingReference: Type.Optional(bookingFields.bookingReference),
    commercialBookingId: Type.Optional(bookingFields.commercialBookingId),
    tourName: Type.Optional(bookingFields.tourName),
    fileNumber: Type.Optional(bookingFields.fileNumber),
    passengerName: Type.Optional(bookingFields.passengerName),
    passengerPhone: Type.Optional(bookingFields.passengerPhone),
    startsAt: Type.Optional(bookingFields.startsAt),
    endsAt: Type.Optional(bookingFields.endsAt),
    notes: Type.Optional(bookingFields.notes),
    status: Type.Optional(
      Type.Union([
        Type.Literal('ACTIVE'),
        Type.Literal('COMPLETED'),
        Type.Literal('CANCELLED'),
        Type.Literal('AUTO'),
        Type.Literal('SCHEDULED'),
        Type.Literal('IN_PROGRESS'),
      ]),
    ),
  },
  { additionalProperties: false, minProperties: 1 },
);

export const bookingListQuerySchema = Type.Object({
  status: Type.Optional(bookingStatusSchema),
  page: Type.Optional(Type.Integer({ minimum: 1, default: 1 })),
  pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 25 })),
});

export const bookingSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  bookingReference: Type.String(),
  commercialBookingId: bookingFields.commercialBookingId,
  tourName: Type.Union([Type.String(), Type.Null()]),
  fileNumber: Type.Union([Type.String(), Type.Null()]),
  passengerName: Type.String(),
  passengerPhone: Type.Union([bookingFields.passengerPhone, Type.Null()]),
  startsAt: Type.String({ format: 'date-time' }),
  endsAt: Type.String({ format: 'date-time' }),
  status: bookingStatusSchema,
  operationalStatus: Type.Optional(Type.String()),
  manualStatus: Type.Optional(Type.Boolean()),
  notes: Type.Union([Type.String(), Type.Null()]),
  tripCount: Type.Integer(),
  createdAt: Type.String({ format: 'date-time' }),
  updatedAt: Type.String({ format: 'date-time' }),
  archivedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
});

export const bookingResponseSchema = Type.Object({ data: bookingSchema });
export const feedbackBrandingSchema = Type.Object({
  title: Type.Union([Type.String(), Type.Null()]),
  logo: Type.Union([Type.String(), Type.Null()]),
});

export const updateFeedbackBrandingSchema = Type.Object(
  {
    title: Type.Optional(Type.Union([Type.String({ maxLength: 120 }), Type.Null()])),
    logo: Type.Optional(
      Type.Union([
        Type.String({
          maxLength: 350_000,
          pattern: '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$',
        }),
        Type.Null(),
      ]),
    ),
  },
  { additionalProperties: false, minProperties: 1 },
);

export const bookingDetailResponseSchema = Type.Object({
  data: Type.Object({
    ...bookingSchema.properties,
    feedbackBranding: feedbackBrandingSchema,
    engagements: Type.Array(engagementSchema),
  }),
});
export const bookingListResponseSchema = Type.Object({
  data: Type.Array(bookingSchema),
  pagination: Type.Object({
    page: Type.Integer(),
    pageSize: Type.Integer(),
    total: Type.Integer(),
  }),
});
