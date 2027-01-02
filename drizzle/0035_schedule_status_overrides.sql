ALTER TABLE "bookings" ADD COLUMN "status_override" text;--> statement-breakpoint
ALTER TABLE "feedback_trip_progress" ADD COLUMN "status_override" text;
--> statement-breakpoint
-- Recover the last explicit admin choice, independently of later driver reports.
UPDATE feedback_trip_progress p SET status_override = a.choice
FROM (SELECT DISTINCT ON (entity_id) entity_id, metadata->>'to' AS choice
      FROM audit_events WHERE action = 'TRIP_OPERATION_CHANGED'
      ORDER BY entity_id, created_at DESC, id DESC) a
WHERE p.trip_id = a.entity_id AND a.choice IN ('SCHEDULED','IN_PROGRESS','COMPLETED','CANCELLED');
