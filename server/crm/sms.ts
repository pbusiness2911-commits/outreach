import crypto from 'node:crypto';
import type { Ctx } from '../engine/context.js';
import { logEvent } from '../engine/context.js';
import { config } from '../config.js';
import { inWindow, nextWindowStart, type Window } from '../lib/schedule.js';
import { renderTemplate, MissingVariableError } from '../lib/render.js';
import { CrmError, contactVars, crmSettings, findOrCreateContact, fire, getContact, logActivity, normalizePhone } from './contacts.js';

// ---------- Twilio ----------

export interface PhoneClient {
  live: boolean;
  text(to: string, body: string, from?: string | null): Promise<{ id: string; from: string }>;
  call(to: string, url: string, statusUrl: string, from?: string | null): Promise<{ id: string; from: string }>;
  recording(sid: string): Promise<{ type: string; data: Buffer }>;
}

/** No answer from Twilio: the text may or may not have gone out, so it must never be retried automatically. */
export class UnknownResult extends Error {}

export class TwilioClient implements PhoneClient {
  live = true;
  private async req(method: string, path: string, form?: Record<string, string>) {
    const { twilioSid, twilioToken } = config;
    let res: globalThis.Response;
    try {
      res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${twilioSid}${path}`, {
        method,
        headers: {
          authorization: `Basic ${Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64')}`,
          ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        },
        body: form ? new URLSearchParams(form).toString() : undefined,
        signal: AbortSignal.timeout(20000),
      });
    } catch (err: any) {
      throw new UnknownResult(`Twilio did not answer: ${err.message}`);
    }
    if (res.status >= 500) throw new UnknownResult(`Twilio had a problem (${res.status})`);
    return res;
  }
  private async json(method: string, path: string, form: Record<string, string>) {
    const res = await this.req(method, path, form);
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new CrmError(`Twilio refused: ${data.message || res.status}`, 'provider');
    return data;
  }
  async text(to: string, body: string, from?: string | null) {
    const number = from && config.twilioNumbers.includes(from) ? from : config.twilioNumbers[0];
    const r = await this.json('POST', '/Messages.json', { To: to, From: number, Body: body, StatusCallback: `${config.publicUrl}/tw/status` });
    return { id: r.sid, from: number };
  }
  async call(to: string, url: string, statusUrl: string, from?: string | null) {
    const number = from && config.twilioNumbers.includes(from) ? from : config.twilioNumbers[0];
    const r = await this.json('POST', '/Calls.json', { To: to, From: number, Url: url, StatusCallback: statusUrl });
    return { id: r.sid, from: number };
  }
  async recording(sid: string) {
    if (!/^RE[a-f0-9]{32}$/i.test(sid)) throw new CrmError('Recording not found', 'not_found');
    const res = await this.req('GET', `/Recordings/${sid}.mp3`);
    if (!res.ok) throw new CrmError('Recording not found', 'not_found');
    return { type: 'audio/mpeg', data: Buffer.from(await res.arrayBuffer()) };
  }
}

/** Test mode: nothing leaves the app. */
export class FakePhoneClient implements PhoneClient {
  live = false;
  sent: { to: string; body: string }[] = [];
  calls: { to: string; url: string }[] = [];
  async text(to: string, body: string) {
    this.sent.push({ to, body });
    return { id: `test-${crypto.randomUUID()}`, from: 'test number' };
  }
  async call(to: string, url: string) {
    this.calls.push({ to, url });
    return { id: `test-${crypto.randomUUID()}`, from: 'test number' };
  }
  async recording(): Promise<{ type: string; data: Buffer }> {
    throw new CrmError('No recordings in test mode', 'not_found');
  }
}
const fake = new FakePhoneClient();
export const phone = (ctx: Ctx): PhoneClient => ctx.phone ?? fake;

export function createPhoneClient(): PhoneClient {
  const ready = config.twilioSid && config.twilioToken && config.twilioNumbers.length;
  return ready && config.smsLive && !config.dryRun ? new TwilioClient() : new FakePhoneClient();
}

/** Twilio signs every request it makes to us; anything unsigned is refused. */
export function validTwilioSignature(url: string, params: Record<string, unknown>, signature: string | undefined, token = config.twilioToken) {
  if (!token || !signature) return false;
  const data = url + Object.keys(params).sort().map((k) => k + String(params[k] ?? '')).join('');
  const expected = crypto.createHmac('sha1', token).update(data, 'utf8').digest('base64');
  return expected.length === signature.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

// ---------- who may be texted, and when ----------

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

/** The hours that are fine for this person. Without a known time zone, it must be a decent hour across the whole mainland US. */
function windows(contact: any, start: string, end: string, fallbackTz: string): Window[] {
  // the law's outer limits are 8am to 9pm local time, whatever the settings say
  const s = start < '08:00' ? '08:00' : start;
  const e = end > '21:00' ? '21:00' : end;
  const area = /^\+1(\d{3})/.exec(contact.phone || '')?.[1];
  const zones = contact.timezone
    ? [contact.timezone]
    : area === '808' ? ['Pacific/Honolulu']
    : area === '907' ? ['America/Anchorage']
    : area ? ['America/New_York', 'America/Los_Angeles']
    : [fallbackTz];
  return zones.map((timezone) => ({ timezone, sendDays: ALL_DAYS, start: s, end: e }));
}
export async function nextTextTime(ctx: Ctx, contact: any): Promise<Date> {
  const s = await crmSettings(ctx.db);
  const ws = windows(contact, s.text_start, s.text_end, s.timezone);
  let t = ctx.now();
  for (let i = 0; i < 20; i++) {
    if (ws.every((w) => inWindow(t, w))) return t;
    for (const w of ws) t = nextWindowStart(t, w);
  }
  throw new CrmError('The texting hours in Settings leave no time that suits this person');
}

/**
 * manual: you typing to one person. auto: an automation. blast: bulk.
 * Bulk always needs written permission. The others also accept a person who texted or called us in the last 7 days.
 */
export async function checkCanText(ctx: Ctx, contact: any, kind: 'manual' | 'auto' | 'blast') {
  if (!contact?.phone) throw new CrmError('This contact has no phone number', 'no_phone');
  if (contact.sms_opt_out_at) throw new CrmError('They replied STOP, so they cannot be texted. Only they can undo that, by texting START.', 'opted_out');
  if (contact.sms_consent_at) return;
  if (kind !== 'blast') {
    const since = new Date(ctx.now().getTime() - 7 * 86400000);
    const recent = await ctx.db.query(
      `SELECT 1 FROM sms_messages WHERE contact_id = $1 AND direction = 'in' AND created_at > $2 UNION ALL SELECT 1 FROM calls WHERE contact_id = $1 AND direction = 'in' AND created_at > $2 LIMIT 1`,
      [contact.id, since],
    );
    if (recent.length) return;
  }
  throw new CrmError('No permission to text them yet. Record how and when they agreed on their contact page first.', 'no_consent');
}

export function smsSegments(body: string) {
  const gsm = /^[\x20-\x7e\n\r£¥èéùìòÇØøÅåÆæßÉÄÖÑÜ§¿äöñüà€]*$/.test(body);
  const [one, many] = gsm ? [160, 153] : [70, 67];
  return body.length <= one ? 1 : Math.ceil(body.length / many);
}

export async function sendText(
  ctx: Ctx,
  contactId: number,
  template: string,
  opts: { kind: 'manual' | 'auto' | 'blast'; blastId?: number; extra?: Record<string, unknown>; ignoreHours?: boolean },
) {
  const contact = await getContact(ctx.db, contactId);
  await checkCanText(ctx, contact, opts.kind);
  let body: string;
  try {
    body = renderTemplate(template, await contactVars(ctx, contact, opts.extra), `sms:${contactId}:${opts.blastId ?? ''}`).trim();
  } catch (err) {
    if (err instanceof MissingVariableError) throw new CrmError(`${err.message}. Write it like {{firstName|there}}.`, 'missing_variable');
    throw err;
  }
  if (!body) throw new CrmError('Write a message first');
  if (body.length > 1500) throw new CrmError('That text is too long (1,500 characters at most)');
  if (opts.kind === 'blast' && !/\bstop\b/i.test(body)) body += '\nReply STOP to opt out';
  if (opts.kind !== 'manual' && !opts.ignoreHours) {
    const at = await nextTextTime(ctx, contact);
    if (at > ctx.now()) throw new CrmError('Outside texting hours', 'quiet_hours', at);
  }
  const last = (await ctx.db.query(`SELECT our_number FROM sms_messages WHERE contact_id = $1 AND our_number IS NOT NULL ORDER BY id DESC LIMIT 1`, [contactId]))[0];
  const client = phone(ctx);
  const row = (
    await ctx.db.query(`INSERT INTO sms_messages(contact_id, blast_id, direction, body, status, created_at) VALUES ($1,$2,'out',$3,'sending',$4) RETURNING id`, [contactId, opts.blastId ?? null, body, ctx.now()])
  )[0];
  try {
    const r = await client.text(contact.phone, body, last?.our_number);
    await ctx.db.query(`UPDATE sms_messages SET status = $2, provider_id = $3, our_number = $4 WHERE id = $1`, [row.id, client.live ? 'sent' : 'test', r.id, r.from]);
  } catch (err: any) {
    await ctx.db.query(`UPDATE sms_messages SET status = $2, error = $3 WHERE id = $1`, [row.id, err instanceof UnknownResult ? 'unknown' : 'failed', err.message]);
    throw err instanceof UnknownResult ? new CrmError(`${err.message}. Check before sending it again.`, 'unknown') : err;
  }
  return (await ctx.db.query(`SELECT * FROM sms_messages WHERE id = $1`, [row.id]))[0];
}

// ---------- incoming ----------

const STOP = /^(stop|stopall|stop all|unsubscribe|cancel|end|quit|revoke|optout|opt out)$/i;
const START = /^(start|unstop|yes start)$/i;

export async function receiveText(ctx: Ctx, m: { from: string; to: string; body: string; id: string }) {
  const from = normalizePhone(m.from);
  if (!from) return;
  if ((await ctx.db.query(`SELECT 1 FROM sms_messages WHERE provider_id = $1`, [m.id])).length) return; // Twilio repeats itself sometimes
  const { contact } = await findOrCreateContact(ctx, { phone: from, source: 'incoming text' });
  const ins = await ctx.db.query(
    `INSERT INTO sms_messages(contact_id, direction, body, status, our_number, provider_id, read, created_at) VALUES ($1,'in',$2,'received',$3,$4,false,$5) ON CONFLICT DO NOTHING RETURNING id`,
    [contact.id, m.body, m.to, m.id, ctx.now()],
  );
  if (!ins.length) return;
  const word = m.body.trim().replace(/[.!]+$/, '');
  if (STOP.test(word)) {
    // Twilio itself sends the "you are unsubscribed" confirmation
    await ctx.db.query(`UPDATE contacts SET sms_opt_out_at = $2 WHERE id = $1`, [contact.id, ctx.now()]);
    await ctx.db.query(`UPDATE sms_blast_recipients SET status = 'skipped', error = 'opted out' WHERE contact_id = $1 AND status = 'queued'`, [contact.id]);
    await logActivity(ctx.db, contact.id, 'consent', 'Replied STOP: no more texts');
    await logEvent(ctx.db, 'info', 'text', `${contact.first_name || from} opted out of texts`);
    return;
  }
  if (START.test(word) && contact.sms_opt_out_at) {
    await ctx.db.query(`UPDATE contacts SET sms_opt_out_at = NULL, sms_consent_at = $2, sms_consent_source = 'texted START', sms_consent_text = $3 WHERE id = $1`, [contact.id, ctx.now(), m.body]);
    await logActivity(ctx.db, contact.id, 'consent', 'Texted START: texts are allowed again');
    return;
  }
  await fire(ctx, 'text_received', contact.id, m.body);
}

export async function textStatus(ctx: Ctx, id: string, status: string, error?: string) {
  const known: Record<string, string> = { delivered: 'delivered', undelivered: 'failed', failed: 'failed' };
  if (!known[status]) return;
  await ctx.db.query(`UPDATE sms_messages SET status = $2, error = $3 WHERE provider_id = $1`, [id, known[status], known[status] === 'failed' ? `Not delivered (Twilio code ${error || 'unknown'})` : null]);
}

// ---------- bulk ----------

const AUDIENCE = `FROM contacts c WHERE ($1::text IS NULL OR $1 = ANY(c.tags))`;
const OK_TO_TEXT = `c.phone IS NOT NULL AND c.sms_opt_out_at IS NULL AND c.sms_consent_at IS NOT NULL`;

export async function blastAudience(ctx: Ctx, tag: string | null) {
  return (
    await ctx.db.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE ${OK_TO_TEXT})::int AS can_text,
        count(*) FILTER (WHERE c.phone IS NULL)::int AS no_phone,
        count(*) FILTER (WHERE c.phone IS NOT NULL AND c.sms_opt_out_at IS NOT NULL)::int AS opted_out,
        count(*) FILTER (WHERE c.phone IS NOT NULL AND c.sms_opt_out_at IS NULL AND c.sms_consent_at IS NULL)::int AS no_permission ${AUDIENCE}`,
      [tag || null],
    )
  )[0];
}

export async function startBlast(ctx: Ctx, id: number, when?: Date | null) {
  const b = (await ctx.db.query(`SELECT * FROM sms_blasts WHERE id = $1`, [id]))[0];
  if (!b) throw new CrmError('Bulk text not found', 'not_found');
  if (b.status !== 'draft') throw new CrmError('This bulk text was already started');
  if (!b.body.trim()) throw new CrmError('Write the message first');
  if (!(await crmSettings(ctx.db)).business_name) throw new CrmError('Add your business name in Settings first. Bulk texts must say who they are from.');
  await ctx.db.tx(async (q) => {
    const claimed = await q.query(`UPDATE sms_blasts SET status = $2, scheduled_at = $3, started_at = $4 WHERE id = $1 AND status = 'draft' RETURNING id`, [id, when ? 'scheduled' : 'sending', when ?? null, ctx.now()]);
    if (!claimed.length) throw new CrmError('This bulk text was already started');
    const added = await q.query(
      `INSERT INTO sms_blast_recipients(blast_id, contact_id, next_at) SELECT $2, c.id, $3 ${AUDIENCE} AND ${OK_TO_TEXT} ON CONFLICT DO NOTHING RETURNING id`,
      [b.audience_tag || null, id, when ?? ctx.now()],
    );
    if (!added.length) throw new CrmError('Nobody in this group has agreed to get texts yet');
  });
  await logEvent(ctx.db, 'info', 'text', `Bulk text "${b.name}" ${when ? 'scheduled' : 'started'}`);
}

/** A few at a time (about one a second), which also suits the carriers' limits for a single number. */
export async function blastTick(ctx: Ctx, batch = 10) {
  const now = ctx.now();
  await ctx.db.query(`UPDATE sms_blasts SET status = 'sending' WHERE status = 'scheduled' AND scheduled_at <= $1`, [now]);
  // a row left "sending" by a crash may have gone out: never repeat it
  await ctx.db.query(`UPDATE sms_blast_recipients SET status = 'unknown', error = 'The app restarted while sending' WHERE status = 'sending' AND next_at < $1`, [new Date(now.getTime() - 10 * 60000)]);
  const rows = await ctx.db.query(
    `SELECT r.*, b.body FROM sms_blast_recipients r JOIN sms_blasts b ON b.id = r.blast_id WHERE r.status = 'queued' AND r.next_at <= $1 AND b.status = 'sending' ORDER BY r.id LIMIT $2`,
    [now, batch],
  );
  const live = phone(ctx).live;
  for (const r of rows) {
    const mine = await ctx.db.query(`UPDATE sms_blast_recipients SET status = 'sending', next_at = $2 WHERE id = $1 AND status = 'queued' RETURNING id`, [r.id, now]);
    if (!mine.length) continue;
    try {
      await sendText(ctx, r.contact_id, r.body, { kind: 'blast', blastId: r.blast_id });
      await ctx.db.query(`UPDATE sms_blast_recipients SET status = 'sent' WHERE id = $1`, [r.id]);
    } catch (err: any) {
      const code = err instanceof CrmError ? err.code : 'error';
      if (code === 'quiet_hours') await ctx.db.query(`UPDATE sms_blast_recipients SET status = 'queued', next_at = $2 WHERE id = $1`, [r.id, err.retryAt]);
      else await ctx.db.query(`UPDATE sms_blast_recipients SET status = $2, error = $3 WHERE id = $1`, [r.id, code === 'unknown' ? 'unknown' : ['opted_out', 'no_consent', 'no_phone', 'missing_variable'].includes(code) ? 'skipped' : 'failed', err.message]);
    }
    if (live) await new Promise((ok) => setTimeout(ok, 1000));
  }
  await ctx.db.query(
    `UPDATE sms_blasts b SET status = 'sent', finished_at = $1 WHERE b.status = 'sending' AND NOT EXISTS (SELECT 1 FROM sms_blast_recipients r WHERE r.blast_id = b.id AND r.status IN ('queued','sending'))`,
    [now],
  );
}

// ---------- calls ----------

/** Rings your own phone first; when you pick up, it connects you to the contact, who sees your US number. */
export async function startCall(ctx: Ctx, contactId: number) {
  const c = await getContact(ctx.db, contactId);
  if (!c?.phone) throw new CrmError('This contact has no phone number', 'no_phone');
  const client = phone(ctx);
  if (client.live && !config.myPhone) throw new CrmError('Add MY_PHONE (the phone that should ring first) to the app settings on Render');
  const row = (await ctx.db.query(`INSERT INTO calls(contact_id, direction, status, their_number, created_at) VALUES ($1,'out',$2,$3,$4) RETURNING id`, [contactId, client.live ? 'ringing' : 'test', c.phone, ctx.now()]))[0];
  try {
    const r = await client.call(config.myPhone || 'test', `${config.publicUrl}/tw/bridge?call=${row.id}`, `${config.publicUrl}/tw/call-status?call=${row.id}`);
    await ctx.db.query(`UPDATE calls SET provider_id = $2, our_number = $3 WHERE id = $1`, [row.id, r.id, r.from]);
  } catch (err: any) {
    await ctx.db.query(`UPDATE calls SET status = 'failed' WHERE id = $1`, [row.id]);
    throw err instanceof UnknownResult ? new CrmError(err.message, 'unknown') : err;
  }
  await logActivity(ctx.db, contactId, 'call', client.live ? 'You called them' : 'Test call (nothing was dialled)');
  return row;
}

export async function missedCall(ctx: Ctx, contactId: number) {
  await logActivity(ctx.db, contactId, 'call', 'Missed call from them');
  const s = await crmSettings(ctx.db);
  if (s.missed_call_text.trim()) {
    await sendText(ctx, contactId, s.missed_call_text, { kind: 'auto', ignoreHours: true }).catch((err) => logActivity(ctx.db, contactId, 'call', `Missed-call text not sent: ${err.message}`));
  }
  await fire(ctx, 'missed_call', contactId);
}
