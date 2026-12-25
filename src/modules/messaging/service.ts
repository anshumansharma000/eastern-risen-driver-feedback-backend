import { eq, desc, sql } from 'drizzle-orm';
import type { AppDatabase } from '../../database/client.js';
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

export class MessagingService {
  constructor(
    private db: AppDatabase,
    private fields: FieldEncryptor,
    readonly config: ReturnType<typeof twilioConfig>,
  ) {}
  async settings() {
    if (!this.config) return { configured: false, sender: null, enabled: false, mode: 'manual' };
    const [row] = await this.db.select().from(settings).where(eq(settings.key, 'feedback'));
    const enabled = Boolean(row?.enabled);
    return {
      configured: true,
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
  async update(id: string, outcome: Outcome) {
    await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(messages).where(eq(messages.id, id)).for('update');
      if (!row || (row.sid && row.sid !== outcome.sid) || !canAdvance(row.status, outcome.status))
        return;
      await tx.update(messages).set(outcome).where(eq(messages.id, id));
    });
  }
  async send(input: {
    id: string;
    actor: string;
    engagement: string;
    phone: string;
    name: string;
    token: string;
    group: boolean;
  }) {
    const { id, actor, engagement, phone, name, token, group } = input;
    if (!this.config || !(await this.settings()).enabled) reject('Direct messaging is disabled.');
    const recipient = this.fields.blindIndex('whatsapp', phone);
    const invitation = this.fields.blindIndex(
      'feedback-invite',
      JSON.stringify([engagement, token, recipient]),
    );
    const existing = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${invitation}, 0))`);
      const [prior] = await tx.select().from(messages).where(eq(messages.id, id));
      if (prior) {
        if (prior.invitation !== invitation) reject('This request was already used.');
        return prior.status;
      }
      const [latest] = await tx
        .select()
        .from(messages)
        .where(eq(messages.invitation, invitation))
        .orderBy(desc(messages.createdAt))
        .limit(1);
      if (latest && !['failed', 'undelivered'].includes(latest.status)) return latest.status;
      await tx.insert(messages).values({
        id,
        actor,
        engagement,
        recipient,
        invitation,
        suffix: phone.slice(-4),
        status: 'pending',
      });
      return null;
    });
    if (existing) return { status: existing, duplicate: true };
    const result = await sendTemplate(this.config, id, phone, name, group, token);
    await this.update(id, result);
    return { status: result.status, duplicate: false };
  }
}
