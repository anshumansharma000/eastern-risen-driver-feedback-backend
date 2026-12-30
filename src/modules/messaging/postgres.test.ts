import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { it, expect, vi } from 'vitest';
import * as schema from '../../database/schema/index.js';
import { createFieldEncryptor } from '../../shared/security/field-encryption.js';
import { twilioConfig } from './twilio.js';
import { MessagingService } from './service.js';

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'migrates an isolated schema and serializes concurrent invitation requests',
  async () => {
    const namespace = 'wa_' + randomUUID().replaceAll('-', '');
    const pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL!,
      options: '-c search_path=' + namespace,
    });
    try {
      await pool.query('CREATE SCHEMA ' + namespace);
      await pool.query(
        await readFile(new URL('../../../drizzle/0033_whatsapp.sql', import.meta.url), 'utf8'),
      );
      vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC' + '1'.repeat(32));
      vi.stubEnv('TWILIO_AUTH_TOKEN', 'test');
      vi.stubEnv('TWILIO_WHATSAPP_FROM', '+12025550100');
      vi.stubEnv('TWILIO_FEEDBACK_SID', 'HX' + '1'.repeat(32));
      vi.stubEnv('TWILIO_GROUP_FEEDBACK_SID', 'HX' + '2'.repeat(32));
      vi.stubEnv('TWILIO_PUBLIC_ORIGIN', 'https://api.example.org');
      const driverSid = 'HX' + '3'.repeat(32);
      vi.stubEnv('TWILIO_DRIVER_TRIP_SID', driverSid);
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ sid: 'SM1' }))
        .mockResolvedValueOnce(Response.json({ sid: 'SM2' }));
      vi.stubGlobal('fetch', request);
      const service = new MessagingService(
        drizzle({ client: pool, schema }),
        createFieldEncryptor(Buffer.alloc(32)),
        twilioConfig(),
      );
      const input = {
        actor: randomUUID(),
        engagement: randomUUID(),
        name: 'Test',
        token: 'example',
        phone: '+12025550101',
        group: true,
      };
      expect((await service.settings()).enabled).toBe(false);
      await service.save(input.actor, true, 'direct');
      const outcomes = await Promise.all(
        [1, 2].map(() => service.send({ ...input, id: randomUUID() })),
      );
      expect(outcomes.filter((x) => x.duplicate)).toHaveLength(1);
      expect(request).toHaveBeenCalledTimes(1);
      const feedbackBody = request.mock.calls[0]![1]!.body as URLSearchParams;
      expect(feedbackBody.get('ContentSid')).toBe('HX' + '2'.repeat(32));
      expect(feedbackBody.get('ContentVariables')).toBe('{"1":"Test","2":"example"}');
      const [row] = await service.logs(input.engagement);
      await service.update(row!.id, { sid: 'SM1', status: 'delivered', error: null });
      await service.update(row!.id, { sid: 'SM1', status: 'sent', error: null });
      expect(await service.logs(input.engagement)).toMatchObject([
        { suffix: '0101', status: 'delivered' },
      ]);
      expect((await service.settings()).driverConfigured).toBe(true);
      const issued = {
        id: randomUUID(),
        link: 'https://drivers.example/driver-booking/#token=example',
      };
      const driver = {
        phone: input.phone,
        actor: input.actor,
        issueDriverLink: vi.fn(async () => ({
          issued,
          driverName: '  Raj\n  Kumar ',
          passengerName: ' Anu\t Sharma  ',
        })),
      };
      const sends = await Promise.all(
        [1, 2].map(() => service.send({ ...driver, id: randomUUID() })),
      );
      expect(sends.filter((x) => x.duplicate)).toHaveLength(1);
      expect(request).toHaveBeenCalledTimes(2);
      const body = request.mock.calls[1]![1]!.body as URLSearchParams;
      expect(body.get('ContentSid')).toBe(driverSid);
      expect(body.get('ContentVariables')).toBe(
        JSON.stringify({ '1': 'Raj Kumar', '2': 'Anu Sharma', '3': issued.link }),
      );
      expect(body.get('To')).toBe('whatsapp:' + input.phone);
      expect(await service.logs(issued.id)).toMatchObject([{ suffix: '0101', status: 'queued' }]);
      const bookingId = randomUUID();
      const driverId = randomUUID();
      await pool.query(
        'CREATE TABLE feedback_driver_booking_links (id uuid, booking_id uuid, driver_id uuid)',
      );
      await pool.query('INSERT INTO feedback_driver_booking_links VALUES ($1, $2, $3)', [
        issued.id,
        bookingId,
        driverId,
      ]);
      expect(await service.latestDriverInvitations(bookingId)).toMatchObject([
        { driverId, suffix: '0101', status: 'queued' },
      ]);
      expect(await service.latestDriverInvitations(randomUUID())).toEqual([]);
      const [prior] = await service.logs(issued.id);
      driver.issueDriverLink.mockClear();
      await expect(service.send({ ...driver, id: prior!.id })).rejects.toMatchObject({
        statusCode: 409,
      });
      expect(driver.issueDriverLink).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledTimes(2);
      const stored = await pool.query('SELECT * FROM whatsapp_messages');
      expect(JSON.stringify(stored.rows)).not.toContain(issued.link);
      expect(JSON.stringify(stored.rows)).not.toMatch(/Raj|Sharma/);
      await service.save(input.actor, true, 'manual');
      await expect(service.send({ ...driver, id: randomUUID() })).rejects.toMatchObject({
        statusCode: 409,
      });
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await pool.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
      await pool.end();
    }
  },
);
