import { sql, type SQL } from 'drizzle-orm';
import type { OperationalStatus } from '../../database/schema/timeline.js';
import type { BookingStatus } from '../bookings/booking.service.js';

// The same expression drives list filters, booking totals and trip displays.
// Use qualified names because Drizzle strips table qualifiers in single-table selects.
function scheduledProgress(start: SQL, end: SQL, override: SQL, now: SQL) {
  return sql<OperationalStatus>`coalesce(${override}, case
    when ${now} < ${start} then 'SCHEDULED'
    when ${now} >= ${end} + interval '30 minutes' then 'COMPLETED'
    else 'IN_PROGRESS' end)`;
}

export function tripProgress(now = sql`current_timestamp`) {
  const progress = scheduledProgress(
    sql`"trips"."scheduled_at"`,
    sql`"trips"."scheduled_end_at"`,
    sql`(select p.status_override from feedback_trip_progress p where p.trip_id = "trips"."id")`,
    sql`case when "bookings"."status" = 'CANCELLED' then coalesce("bookings"."cancelled_at", "bookings"."updated_at") else ${now} end`,
  );
  return sql<OperationalStatus>`case when "bookings"."status" = 'CANCELLED'
    and ${progress} <> 'COMPLETED' then 'CANCELLED' else ${progress} end`;
}

export function bookingProgress(now = sql`current_timestamp`) {
  const progress = scheduledProgress(
    sql`t.scheduled_at`,
    sql`t.scheduled_end_at`,
    sql`p.status_override`,
    now,
  );
  return sql<OperationalStatus | 'ACTIVE' | 'ARCHIVED'>`case
    when "bookings"."status" <> 'ACTIVE' then "bookings"."status"::text
    when "bookings"."status_override" is not null then "bookings"."status_override"
    else (select case
      when count(*) = 0 then 'ACTIVE'
      when bool_and(s.state = 'CANCELLED') then 'CANCELLED'
      when bool_and(s.state in ('COMPLETED','CANCELLED')) then 'COMPLETED'
      when bool_or(s.state in ('IN_PROGRESS','COMPLETED')) then 'IN_PROGRESS'
      else 'SCHEDULED' end
      from (select ${progress} as state from trips t
        left join feedback_trip_progress p on p.trip_id = t.id
        where t.booking_id = "bookings"."id" and t.status <> 'ARCHIVED') s)
    end`;
}

export function bookingLifecycle(now = sql`current_timestamp`) {
  return sql<BookingStatus>`(select case when state in ('SCHEDULED','IN_PROGRESS') then 'ACTIVE' else state end from (select ${bookingProgress(now)} as state) sub)`;
}
