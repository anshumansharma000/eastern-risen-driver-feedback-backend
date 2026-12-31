# Passenger feedback

## Languages

The context response includes `questionTranslations` alongside the unchanged
`questionnaire`. Match entries by `questionId` and option labels by `valueKey`.
The `translations` objects on these entries and on `consent` use `hi`, `mr`,
and `gu` keys. Use the original English text for missing translations.

Send the original questionnaire as `questionnaireSnapshot` and add an optional
top-level `language` of `en`, `hi`, `mr`, or `gu`. Omission means English.
Keep this field in the offline envelope and on retries. The server resolves
the wording from the pinned versions and records the displayed prompts and
selected labels. Admin detail returns `language` and, for localized answers,
`englishPrompt` and applicable `englishLabels` in selection order.

Questionnaire drafts accept `translations` on each question and option.
New consent versions accept the same field. Authored values override built-in
translations for common wording. Apply migration `0034_feedback_translations`
before deploying the API, then deploy the frontend. Keep the nullable columns
if rolling back the application.

## Optional passenger details

`POST /api/v1/passenger/feedback/submissions` requires phone, explicit privacy
consent (`consentAccepted: true`), and valid `consentedAt`. Other submission fields,
questionnaire snapshot, answers, timestamps, modes, and optional photoId keep their
existing contracts. OpenAPI is generated from `submitFeedbackBodySchema` and served
by the app's existing documentation endpoint.

Minimal respondent object:

```json
{
  "phone": "+919876543210",
  "consentAccepted": true,
  "consentedAt": "2026-11-02T10:00:00.000Z"
}
```

Name, email, and respondent bookingReference accept omission, null, empty strings,
and whitespace. Supplied values are trimmed; name is limited to 200 characters,
email to 320 with email validation, and reference to 100. Nonblank references must
match the authorized booking ignoring case. They never select a booking. Local
phone input must be converted by the client to an international number; the server
preserves its existing international normalization and duplicate-phone checks.

Migration 0031 drops only the three optional respondent NOT NULL constraints.
Existing records remain intact; no fake identities are backfilled. New missing
values are stored as null, including encrypted email. No encryption is attempted
for absent email. Canonical engagement/booking identifiers and actual booking
reference snapshots remain required. Admin responses serialize absent respondent
text as empty strings. Analytics and scoring use engagement/answer identifiers and
are independent of respondent identity.

This repository has no passenger email delivery, passenger identity search, or
feedback export endpoint. Export consumers should use admin response empty strings;
external reward/delivery consumers must tolerate absence and skip email when blank.
The receipt's existing rewardEligible calculation remains unchanged.

Validation errors retain the standard error envelope, safe message, and requestId.
`error.details.fields` contains field/message/rule objects. Passenger submission
paths use `respondent.phone`, `respondent.email`, `respondent.bookingReference`,
`respondent.consentAccepted`, etc.; answer errors identify request-array indices
such as `answers.0.value`. Missing required questions use `answers` for the summary.
Keep unknown field errors visible in a summary.

## Release sequence

1. Apply migration 0031 using the existing deployment migration process, then deploy
   the API. Deploying the migration first is compatible with the old API.
2. On a nonproduction engagement, verify `/start` with no body and submit mobile-only
   details plus explicit consent, with and without a ready photo. Verify offline
   sync, exact receipt replay, duplicate normalized phones, reference mismatch,
   invalid email, phone and consent, and admin list/detail output.
3. Confirm the published OpenAPI marks only phone/consent fields as required inside
   respondent. Coordinate the frontend release only after the deployed API passes
   the smoke checks. Live server compatibility is not established by local tests.
4. Verify any external exports/rewards/email consumers before enabling mobile-only
   clients. Preserve exact queued payloads and IDs for retries. No offline-only
   contact requirements apply.

Database integration tests require a disposable migrated `TEST_DATABASE_URL`.
Do not target a production database. HTTP contract tests also run without a database.
