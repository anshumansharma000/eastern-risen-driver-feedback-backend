import { createHmac, timingSafeEqual } from 'node:crypto';

export const callbackPath = '/api/v1/webhooks/twilio/status';
export function twilioConfig(env = process.env) {
  const {
    TWILIO_ACCOUNT_SID: account = '',
    TWILIO_AUTH_TOKEN: token = '',
    TWILIO_WHATSAPP_FROM: from = '',
    TWILIO_FEEDBACK_SID: single = '',
    TWILIO_GROUP_FEEDBACK_SID: group = '',
    TWILIO_PUBLIC_ORIGIN: origin = '',
    TWILIO_DRIVER_TRIP_SID: driverSid = '',
  } = env;
  if (
    !/^AC[\da-f]{32}$/i.test(account) ||
    !token ||
    !/^\+[1-9]\d{7,14}$/.test(from) ||
    ![single, group].every((x) => /^HX[\da-f]{32}$/i.test(x)) ||
    !URL.canParse(origin) ||
    new URL(origin).origin !== origin ||
    !origin.startsWith('https://')
  )
    return null;
  const driver =
    /^HX[\da-f]{32}$/i.test(driverSid) && ![single, group].includes(driverSid) ? driverSid : null;
  return { account, token, from, single, group, origin, driver };
}
type Config = NonNullable<ReturnType<typeof twilioConfig>>;
const callback = (config: Config, id: string) => config.origin + callbackPath + '?id=' + id;

export function verifyCallback(
  config: Config,
  id: string,
  body: URLSearchParams,
  signature: string,
) {
  if (body.get('AccountSid') !== config.account || !/^[a-f0-9-]{36}$/i.test(id)) return false;
  const keys = [...body.keys()].sort();
  if (new Set(keys).size !== keys.length) return false;
  const input = callback(config, id) + keys.map((k) => k + body.get(k)).join('');
  const expected = createHmac('sha1', config.token).update(input).digest();
  const actual = Buffer.from(signature, 'base64');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export type Outcome = { status: string; sid: string | null; error: string | null };
export async function sendTemplate(
  c: Config,
  id: string,
  phone: string,
  contentSid: string,
  variables: Record<string, string>,
): Promise<Outcome> {
  const uncertain = { status: 'unknown', sid: null, error: null };
  try {
    const response = await fetch(
      'https://api.twilio.com/2010-04-01/Accounts/' + c.account + '/Messages.json',
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: 'Basic ' + Buffer.from(c.account + ':' + c.token).toString('base64'),
        },
        body: new URLSearchParams({
          From: 'whatsapp:' + c.from,
          To: 'whatsapp:' + phone,
          ContentSid: contentSid,
          ContentVariables: JSON.stringify(variables),
          StatusCallback: callback(c, id),
        }),
      },
    );
    const data = (await response.json()) as { sid?: string; code?: number };
    if (response.ok && data.sid) return { status: 'queued', sid: data.sid, error: null };
    if (
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 408 &&
      typeof data.code === 'number'
    )
      return { status: 'failed', sid: null, error: String(data.code) };
  } catch {
    /* A timeout can occur after the provider has accepted the send. */
  }
  return uncertain;
}

const states = [
  'pending',
  'unknown',
  'queued',
  'sending',
  'sent',
  'failed',
  'undelivered',
  'delivered',
  'read',
];
export function canAdvance(current: string, next: string) {
  return (
    states.includes(next) &&
    states.indexOf(next) > states.indexOf(current) &&
    !['failed', 'undelivered'].includes(current)
  );
}
