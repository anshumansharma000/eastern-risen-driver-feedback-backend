import { eq, desc, sql } from 'drizzle-orm';
import type { AppDatabase } from '../../database/client.js';
import { driverBookingLinks } from '../../database/schema/timeline.js';
import {
  whatsappSettings as settings,
  whatsappMessages as messages,
} from '../../database/schema/messaging.js';
import type { FieldEncryptor } from '../../shared/security/field-encryption.js';
import { AppError } from '../../shared/errors/app-error.js';
import { canAdvance, sendTemplate, type twilioConfig, type Outcome } from './twilio.js';

export function reject(message: string): never {
  throw new AppError({ statusCode: 409, code: 'WHATSAPP_UNAVAILABLE', message });
}

type SendRequest = {
  id: string;
  actor: string;
  phone: string;
} & (
  | { engagement: string; name: string; token: string; group: boolean }
  | {
      issueDriverLink: (tx: AppDatabase) => Promise<{
        issued: { id: string; link: string };
        driverName: string;
        passengerName: string;
      }>;
    }
);

function templateName(value: string, fallback: string) {
  return value.replace(/\s+/g, ' ').trim() || fallback;
}

export class MessagingService {
  constructor(
    private db: AppDatabase,
    private fields: FieldEncryptor,
    readonly config: ReturnType<typeof twilioConfig>,
  ) {}
  async settings() {
    if (!this.config)
      return {
        configured: false,
        driverConfigured: false,
        sender: null,
        enabled: false,
        mode: 'manual',
      };
    const [row] = await this.db.select().from(settings).where(eq(settings.key, 'feedback'));
    const enabled = Boolean(row?.enabled);
    return {
      configured: true,
      driverConfigured: Boolean(this.config.driver),
      sender: this.config.from,
      enabled,
      mode: enabled && row?.mode === 'direct' ? 'direct' : 'manual',
    };
  }
  async save(actor: string, enabled: boolean, mode: string) {
    if (enabled && !this.config) reject('Configure the WhatsApp sender and templates first.');
    const values = { actor, enabled, mode: enabled ? mode : 'manual', updatedAt: new Date() };
    await this.db
      .insert(settings)
      .values({ key: 'feedback', ...values })
      .onConflictDoUpdate({ target: settings.key, set: values });
    return this.settings();
  }
  async logs(engagement: string) {
    return this.db
      .select({
        id: messages.id,
        suffix: messages.suffix,
        status: messages.status,
        error: messages.error,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(eq(messages.engagement, engagement))
      .orderBy(desc(messages.createdAt))
      .limit(50);
  }
  async latestDriverInvitations(bookingId: string) {
    // Driver invitations use the issued link ID as their message scope.
    return this.db
      .selectDistinctOn([driverBookingLinks.driverId], {
        driverId: driverBookingLinks.driverId,
        suffix: messages.suffix,
        status: messages.status,
        createdAt: messages.createdAt,
      })
      .from(driverBookingLinks)
      .innerJoin(messages, eq(messages.engagement, driverBookingLinks.id))
      .where(eq(driverBookingLinks.bookingId, bookingId))
      .orderBy(driverBookingLinks.driverId, desc(messages.createdAt), desc(messages.id));
  }
  async update(id: string, outcome: Outcome) {
    await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(messages).where(eq(messages.id, id)).for('update');
      if (!row || (row.sid && row.sid !== outcome.sid) || !canAdvance(row.status, outcome.status))
        return;
      await tx.update(messages).set(outcome).where(eq(messages.id, id));
    });
  }
  async send(input: SendRequest) {
    const { id, actor, phone } = input;
    const settings = await this.settings();
    if (!this.config || !settings.enabled) reject('Direct messaging is disabled.');
    const driver = 'issueDriverLink' in input;
    const contentSid = driver
      ? this.config.driver
      : input.group
        ? this.config.group
        : this.config.single;
    if (!contentSid || (driver && settings.mode !== 'direct'))
      reject('Direct driver messaging is disabled.');
    const recipient = this.fields.blindIndex('whatsapp', phone);
    const reservation = await this.db.transaction(async (tx) => {
      // A replay must never recreate revoked access, even across concurrent requests.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${'whatsapp:' + id.toLowerCase()}, 0))`,
      );
      const [prior] = await tx.select().from(messages).where(eq(messages.id, id));
      if (driver && prior) reject('This request was already used.');

      // Store the driver's issued link UUID in the existing message scope column.
      const message = driver ? await input.issueDriverLink(tx) : input;
      const engagement = 'issued' in message ? message.issued.id : message.engagement;
      const token = 'issued' in message ? message.issued.link : message.token;
      const invitation = this.fields.blindIndex(
        driver ? 'driver-trip-link' : 'feedback-invite',
        JSON.stringify([engagement, token, recipient]),
      );
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${invitation}, 0))`);
      if (prior) {
        if (prior.invitation !== invitation) reject('This request was already used.');
        return { status: prior.status };
      }
      const [latest] = await tx
        .select()
        .from(messages)
        .where(eq(messages.invitation, invitation))
        .orderBy(desc(messages.createdAt))
        .limit(1);
      if (latest && !['failed', 'undelivered'].includes(latest.status))
        return { status: latest.status };
      await tx.insert(messages).values({
        id,
        actor,
        engagement,
        recipient,
        invitation,
        suffix: phone.slice(-4),
        status: 'pending',
      });
      const variables: Record<string, string> =
        'issued' in message
          ? {
              '1': templateName(message.driverName, 'there'),
              '2': templateName(message.passengerName, 'your passenger'),
              '3': token,
            }
          : { '1': templateName(message.name, 'there'), '2': token };
      return { variables };
    });
    if (reservation.status !== undefined) return { status: reservation.status, duplicate: true };

    // Commit the link and pending row together before making any network request.
    const result = await sendTemplate(this.config, id, phone, contentSid, reservation.variables);
    await this.update(id, result);
    return { status: result.status, duplicate: false };
  }
}
