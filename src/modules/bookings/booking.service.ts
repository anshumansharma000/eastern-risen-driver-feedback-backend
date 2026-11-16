import { and, count, desc, eq, ne, sql, type SQL } from 'drizzle-orm';
import sharp from 'sharp';
import type { AppDatabase } from '../../database/client.js';
import { commercialBookings } from '../core/persistence/commercial.schema.js';
import {
  auditEvents,
  driverBookingLinks,
  bookingDriverEngagements,
  bookings,
  trips,
} from '../../database/schema/index.js';
import { findPostgresError } from '../../shared/database/postgres-error.js';
import { AppError } from '../../shared/errors/app-error.js';
import type { FieldEncryptor } from '../../shared/security/field-encryption.js';

export type BookingStatus = 'ACTIVE' | 'COMPLETED' | 'CANCELLED' | 'ARCHIVED';

export interface CreateBookingInput {
  readonly bookingReference: string;
  readonly commercialBookingId?: string | null;
  readonly tourName?: string | null;
  readonly fileNumber?: string | null;
  readonly passengerName: string;
  readonly passengerPhone: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly notes?: string | null;
}

export interface UpdateBookingInput {
  readonly bookingReference?: string;
  readonly commercialBookingId?: string | null;
  readonly tourName?: string | null;
  readonly fileNumber?: string | null;
  readonly passengerName?: string;
  readonly passengerPhone?: string;
  readonly startsAt?: string;
  readonly endsAt?: string;
  readonly notes?: string | null;
  readonly status?: Exclude<BookingStatus, 'ARCHIVED'>;
}

const bookingSelection = {
  id: bookings.id,
  bookingReference: bookings.bookingReference,
  commercialBookingId: bookings.commercialBookingId,
  tourName: bookings.tourName,
  fileNumber: bookings.fileNumber,
  passengerName: bookings.passengerName,
  passengerPhoneCiphertext: bookings.passengerPhoneCiphertext,
  startsAt: bookings.startsAt,
  endsAt: bookings.endsAt,
  status: bookings.status,
  notes: bookings.notes,
  // Keep both sides qualified: Drizzle strips qualifiers from interpolated columns
  // inside a scalar selection, which would otherwise compare trips.booking_id to
  // trips.id instead of the outer booking id.
  tripCount: sql<number>`(
    select count(*)::int
    from "trips" as "booking_trips"
    where "booking_trips"."booking_id" = "bookings"."id"
  )`,
  createdAt: bookings.createdAt,
  updatedAt: bookings.updatedAt,
  archivedAt: bookings.archivedAt,
};

export class BookingService {
  constructor(
    private readonly db: AppDatabase,
    private readonly encryptor: FieldEncryptor,
  ) {}

  async create(input: CreateBookingInput, actorAccountId: string) {
    const period = validatePeriod(input.startsAt, input.endsAt);
    if (input.commercialBookingId)
      await this.requireConfirmedCommercialBooking(input.commercialBookingId);
    try {
      const [booking] = await this.db
        .insert(bookings)
        .values({
          bookingReference: input.bookingReference.trim(),
          commercialBookingId: input.commercialBookingId ?? null,
          tourName: normalizeOptionalText(input.tourName),
          fileNumber: normalizeOptionalText(input.fileNumber),
          passengerName: input.passengerName.trim(),
          passengerPhoneCiphertext: this.encryptor.encrypt(input.passengerPhone),
          startsAt: period.startsAt,
          endsAt: period.endsAt,
          notes: input.notes?.trim() || null,
          createdByAccountId: actorAccountId,
        })
        .returning();
      await this.db.insert(auditEvents).values({
        actorAccountId,
        action: 'BOOKING_CREATED',
        entityType: 'BOOKING',
        entityId: booking!.id,
      });
      return this.get(booking!.id);
    } catch (error) {
      throw mapBookingError(error);
    }
  }

  async update(id: string, input: UpdateBookingInput, actorAccountId: string) {
    const current = await this.get(id);
    if (current.status === 'ARCHIVED') notEditable();
    if (input.commercialBookingId)
      await this.requireConfirmedCommercialBooking(input.commercialBookingId);
    const period = validatePeriod(
      input.startsAt ?? current.startsAt.toISOString(),
      input.endsAt ?? current.endsAt.toISOString(),
    );
    try {
      return await this.db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${'booking:' + id}, 0))`,
        );
        const [locked] = await tx.select().from(bookings).where(eq(bookings.id, id)).for('update');
        if (!locked || locked.updatedAt.getTime() !== current.updatedAt.getTime())
          throw new AppError({
            code: 'BOOKING_CHANGED',
            message: 'Booking changed; reload before editing',
            statusCode: 409,
          });
        const [outsideTrip] = await tx
          .select({ id: trips.id })
          .from(trips)
          .where(
            and(
              eq(trips.bookingId, id),
              ne(trips.status, 'ARCHIVED'),
              sql`(${trips.scheduledAt} < ${period.startsAt} OR ${trips.scheduledEndAt} > ${period.endsAt})`,
            ),
          )
          .limit(1);
        if (outsideTrip) {
          throw new AppError({
            code: 'BOOKING_PERIOD_EXCLUDES_TRIPS',
            message: 'The booking period must contain all active trips',
            statusCode: 409,
          });
        }
        if (input.status === 'COMPLETED') await this.validateTourFeedbackConfiguration(id, tx);
        const [updated] = await tx
          .update(bookings)
          .set({
            ...(input.bookingReference !== undefined
              ? { bookingReference: input.bookingReference.trim() }
              : {}),
            ...(input.commercialBookingId !== undefined
              ? { commercialBookingId: input.commercialBookingId }
              : {}),
            ...(input.tourName !== undefined
              ? { tourName: normalizeOptionalText(input.tourName) }
              : {}),
            ...(input.fileNumber !== undefined
              ? { fileNumber: normalizeOptionalText(input.fileNumber) }
              : {}),
            ...(input.passengerName !== undefined
              ? { passengerName: input.passengerName.trim() }
              : {}),
            ...(input.passengerPhone !== undefined
              ? { passengerPhoneCiphertext: this.encryptor.encrypt(input.passengerPhone) }
              : {}),
            startsAt: period.startsAt,
            endsAt: period.endsAt,
            ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(bookings.id, id), ne(bookings.status, 'ARCHIVED')))
          .returning({ id: bookings.id });
        if (!updated) notEditable();
        await tx.insert(auditEvents).values({
          actorAccountId,
          action: 'BOOKING_UPDATED',
          entityType: 'BOOKING',
          entityId: id,
          metadata: { changedFields: Object.keys(input).sort().join(',') },
        });
        if (input.status === 'CANCELLED')
          await tx
            .update(driverBookingLinks)
            .set({ revokedAt: new Date() })
            .where(eq(driverBookingLinks.bookingId, id));
        const [result] = await tx
          .select(bookingSelection)
          .from(bookings)
          .where(eq(bookings.id, id));
        return this.withPassengerPhone(result!);
      });
    } catch (error) {
      throw mapBookingError(error);
    }
  }

  async updateFeedbackBranding(
    id: string,
    input: { title?: string | null; logo?: string | null },
    actorAccountId: string,
  ) {
    const logo = input.logo ? await normalizeFeedbackLogo(input.logo) : input.logo;
    return this.db.transaction(async (tx) => {
      const [booking] = await tx
        .update(bookings)
        .set({
          ...(input.title !== undefined ? { feedbackTitle: input.title?.trim() || null } : {}),
          ...(logo !== undefined ? { feedbackLogo: logo } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(bookings.id, id), ne(bookings.status, 'ARCHIVED')))
        .returning({ title: bookings.feedbackTitle, logo: bookings.feedbackLogo });
      if (!booking) {
        const [existing] = await tx
          .select({ id: bookings.id })
          .from(bookings)
          .where(eq(bookings.id, id));
        if (existing) notEditable();
        throw new AppError({
          code: 'BOOKING_NOT_FOUND',
          message: 'Booking was not found',
          statusCode: 404,
        });
      }
      await tx.insert(auditEvents).values({
        actorAccountId,
        action: 'BOOKING_UPDATED',
        entityType: 'BOOKING',
        entityId: id,
        metadata: {
          changedFields: Object.keys(input)
            .map((field) => 'feedbackBranding.' + field)
            .join(','),
        },
      });
      return booking;
    });
  }

  async get(id: string) {
    const [booking] = await this.db
      .select({
        ...bookingSelection,
        feedbackTitle: bookings.feedbackTitle,
        feedbackLogo: bookings.feedbackLogo,
      })
      .from(bookings)
      .where(eq(bookings.id, id))
      .limit(1);
    if (!booking) {
      throw new AppError({
        code: 'BOOKING_NOT_FOUND',
        message: 'Booking was not found',
        statusCode: 404,
      });
    }
    return this.withPassengerPhone(booking);
  }

  async list(input: { status?: BookingStatus; page: number; pageSize: number }) {
    const conditions: SQL[] = [
      input.status ? eq(bookings.status, input.status) : ne(bookings.status, 'ARCHIVED'),
    ];
    const filter = and(...conditions);
    const offset = (input.page - 1) * input.pageSize;
    const [items, [total]] = await Promise.all([
      this.db
        .select(bookingSelection)
        .from(bookings)
        .where(filter)
        .orderBy(desc(bookings.startsAt), desc(bookings.createdAt), desc(bookings.id))
        .limit(input.pageSize)
        .offset(offset),
      this.db.select({ value: count() }).from(bookings).where(filter),
    ]);
    return { items: items.map((item) => this.withPassengerPhone(item)), total: total?.value ?? 0 };
  }

  async archive(id: string, actorAccountId: string) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'booking:' + id}, 0))`);
      const now = new Date();
      const [booking] = await tx
        .update(bookings)
        .set({ status: 'ARCHIVED', archivedAt: now, updatedAt: now })
        .where(eq(bookings.id, id))
        .returning({ id: bookings.id });
      if (!booking) {
        throw new AppError({
          code: 'BOOKING_NOT_FOUND',
          message: 'Booking was not found',
          statusCode: 404,
        });
      }
      await tx.insert(auditEvents).values({
        actorAccountId,
        action: 'BOOKING_ARCHIVED',
        entityType: 'BOOKING',
        entityId: id,
      });
      await tx
        .update(driverBookingLinks)
        .set({ revokedAt: now })
        .where(eq(driverBookingLinks.bookingId, id));
      const [result] = await tx.select(bookingSelection).from(bookings).where(eq(bookings.id, id));
      return this.withPassengerPhone(result!);
    });
  }

  private withPassengerPhone<T extends { passengerPhoneCiphertext: string | null }>(booking: T) {
    const { passengerPhoneCiphertext, ...rest } = booking;
    return {
      ...rest,
      passengerPhone: passengerPhoneCiphertext
        ? this.encryptor.decrypt(passengerPhoneCiphertext)
        : null,
    };
  }

  private async requireConfirmedCommercialBooking(id: string) {
    const [booking] = await this.db
      .select({ status: commercialBookings.status })
      .from(commercialBookings)
      .where(eq(commercialBookings.id, id));
    if (!booking || booking.status !== 'CONFIRMED') {
      throw new AppError({
        code: 'COMMERCIAL_BOOKING_NOT_CONFIRMED',
        message: 'A linked commercial booking must be confirmed',
        statusCode: 409,
      });
    }
  }

  private async validateTourFeedbackConfiguration(
    bookingId: string,
    database: Pick<AppDatabase, 'select'> = this.db,
  ) {
    const [lastEngagement] = await database
      .select({
        id: bookingDriverEngagements.id,
        hasTour: sql<boolean>`exists (
          select 1 from "engagement_feedback_sections" as "tour_section"
          where "tour_section"."engagement_id" = "booking_driver_engagements"."id"
            and "tour_section"."purpose" = 'TOUR_EXPERIENCE'
        )`,
      })
      .from(bookingDriverEngagements)
      .where(
        and(
          eq(bookingDriverEngagements.bookingId, bookingId),
          ne(bookingDriverEngagements.status, 'ARCHIVED'),
        ),
      )
      .orderBy(desc(bookingDriverEngagements.sequenceNumber))
      .limit(1);
    if (!lastEngagement || !lastEngagement.hasTour) {
      throw new AppError({
        code: 'BOOKING_TOUR_FEEDBACK_MISSING',
        message: 'The final engagement must include tour experience feedback',
        statusCode: 409,
      });
    }
  }
}

function normalizeOptionalText(value: string | null | undefined) {
  return value?.trim() || null;
}

function validatePeriod(startsAtInput: string, endsAtInput: string) {
  const startsAt = new Date(startsAtInput);
  const endsAt = new Date(endsAtInput);
  if (endsAt <= startsAt) {
    throw new AppError({
      code: 'INVALID_BOOKING_PERIOD',
      message: 'Booking end time must be after its start time',
      statusCode: 400,
    });
  }
  return { startsAt, endsAt };
}

function notEditable(): never {
  throw new AppError({
    code: 'BOOKING_NOT_EDITABLE',
    message: 'An archived booking cannot be edited',
    statusCode: 409,
  });
}

function mapBookingError(error: unknown): unknown {
  if (findPostgresError(error, '23505')?.constraint === 'bookings_reference_unique') {
    return new AppError({
      code: 'BOOKING_REFERENCE_ALREADY_EXISTS',
      message: 'This booking reference is already in use',
      statusCode: 409,
    });
  }
  return error;
}

async function normalizeFeedbackLogo(dataUrl: string): Promise<string> {
  try {
    const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    if (bytes.length > 256 * 1024) throw new Error('Logo is too large');
    const image = sharp(bytes, { limitInputPixels: 16_000_000, failOn: 'error' });
    const { format } = await image.metadata();
    if (format !== 'png' && format !== 'jpeg' && format !== 'webp') {
      throw new Error('Unsupported logo format');
    }
    const logo = await image
      .autoOrient()
      .resize(480, 240, { fit: 'inside', withoutEnlargement: true })
      .webp()
      .toBuffer();
    return 'data:image/webp;base64,' + logo.toString('base64');
  } catch {
    throw new AppError({
      code: 'FEEDBACK_LOGO_INVALID',
      message: 'Choose a valid PNG, JPEG, or WebP logo up to 256 KB.',
      statusCode: 422,
    });
  }
}
