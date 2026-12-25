# WhatsApp feedback rollout

The frontend continues to open WhatsApp when the backend is older, unavailable, unconfigured or disabled. Drivers always use the existing flow. Direct invitations require an admin session. No production credentials belong in this repository.

Set TEST_DATABASE_URL to an isolated PostgreSQL test database to exercise migration 0033 and concurrent send protection. The integration test creates and removes its own schema. Apply migration 0033 through the existing migration process before starting the new API. It adds two tables and indexes without modifying bookings. The previous backend can run with those tables in place.

## Configure the API service

| Server variable | Value |
| --- | --- |
| TWILIO_ACCOUNT_SID | AC account identifier |
| TWILIO_AUTH_TOKEN | Account secret for REST and callback validation |
| TWILIO_WHATSAPP_FROM | Registered WhatsApp sender in international format, e.g. +12025550100, without the whatsapp prefix |
| TWILIO_FEEDBACK_SID | HX Content SID for the individual invitation |
| TWILIO_GROUP_FEEDBACK_SID | HX Content SID for the group invitation |
| TWILIO_PUBLIC_ORIGIN | Exact public HTTPS API origin without trailing slash, path or query |
| PASSENGER_FEEDBACK_URL | Existing public feedback page URL |

Create two approved content templates. Both use {{1}} for the passenger name and {{2}} for the opaque token in a URL button. For example, if the feedback page is https://feedback.example.org/feedback/ then the button must point to https://feedback.example.org/feedback/?token={{2}}. Match the actual deployed path and query. Never put the token in the message body. Additional travellers are greeted with “Hi there”.

- Individual body example — Hi {{1}}, thank you for travelling with Eastern Risen Expeditions. Please rate your recent trip.
- Group body example — Hi {{1}}, please share this invitation with your travel group. Each traveller can give feedback once using their phone number.

Allow HTTPS POST requests to /api/v1/webhooks/twilio/status?id=UUID, preserving the query string and form body. The send request supplies this callback URL. The API checks the Twilio signature. Configuration checks are local and cannot establish sender registration or approval.

## Verify and enable

1. Start with direct sending disabled. Confirm manual sharing opens the expected prefilled chat.
2. Use a staging sender and opted-in test recipients. Enable direct sending under Admin → Settings. Keep manual as the default until tested. Reopen the booking after settings changes.
3. Choose Send via Twilio. Verify the passenger and consent. Group mode allows extra international numbers, separated by commas or newlines. The passenger is always included. Keep the page open until processing completes. The browser submits one request per recipient.
4. Refresh recent sends and verify receipt and feedback link on the test phone. Check that repeat submissions do not send the same invitation twice. The API permits a fresh attempt after failed or undelivered results. For unknown or pending attempts, check Twilio before any manual follow-up. Network errors stop the remaining batch.
5. After successful testing, select direct as the default. The manual button remains available. To roll back, disable direct sending and leave the additive migration in place. In-flight sends cannot be recalled.

Admins must verify opt-in and check opt-outs against existing records before each batch. The checkbox is an attestation, not an automated consent registry. Logs retain the actor, recipient blind index, last four digits, invitation fingerprint, request ID, timestamps, provider SID, status and error code. Manual opening does not prove delivery. The default switch affects the order and emphasis of the two actions. It never sends automatically.
