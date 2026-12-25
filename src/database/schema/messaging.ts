import { pgTable, uuid, text, timestamp, boolean, index } from 'drizzle-orm/pg-core';

export const whatsappSettings = pgTable('whatsapp_settings', {
  key: text().primaryKey(),
  enabled: boolean().notNull(),
  mode: text().notNull(),
  actor: uuid().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const whatsappMessages = pgTable(
  'whatsapp_messages',
  {
    id: uuid().primaryKey(),
    engagement: uuid().notNull(),
    actor: uuid().notNull(),
    recipient: text().notNull(),
    suffix: text().notNull(),
    invitation: text().notNull(),
    status: text().notNull(),
    sid: text().unique(),
    error: text(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('wa_invitation_idx').on(t.invitation),
    index('wa_history_idx').on(t.engagement, t.createdAt),
  ],
);
