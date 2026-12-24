import type { Ctx } from '../engine/context.js';
import { getSetting } from '../engine/context.js';
import type { Queryable } from '../db/db.js';
import { config } from '../config.js';
import { isValidSyntax, normalizeEmail } from '../lib/verify.js';
import { isValidTimezone } from '../lib/schedule.js';
import type { LeadVars } from '../lib/render.js';

/** Problem the user can fix; shown as-is with status 400. */
export class CrmError extends Error {
  constructor(message: string, public code = 'invalid', public retryAt?: Date) {
    super(message);
  }
}

export interface CrmSettings {
  business_name: string;
  business_address: string;
  review_link: string;
  timezone: string;
  text_start: string;
  text_end: string;
  mailbox_id: number | null;
  missed_call_text: string;
  record_calls: boolean;
  google_calendar: string;
  review_message: string;
}
export const CRM_DEFAULTS: CrmSettings = {
  business_name: '',
  business_address: '',
  review_link: '',
  timezone: 'America/New_York',
  text_start: '09:00',
  text_end: '20:00',
  mailbox_id: null,
  missed_call_text: '',
  record_calls: false,
  google_calendar: '',
  review_message: 'Hi {{firstName|there}}, thanks for working with {{businessName}}. Would you leave us a short review? {{reviewLink}}',
};
export async function crmSettings(q: Queryable): Promise<CrmSettings> {
  return { ...CRM_DEFAULTS, ...(await getSetting<Partial<CrmSettings>>(q, 'crm', {})) };
}

/** E.164. Ten digits are read as a US number. Returns null when it can't be a phone number. */
export function normalizePhone(input: string | null | undefined): string | null {
  const s = String(input || '').trim();
  if (!s) return null;
  const digits = s.replace(/\D/g, '');
  if (s.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 10 && /^[2-9]/.test(digits)) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

export const cleanTag = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40);

export async function logActivity(q: Queryable, contactId: number, type: string, body: string) {
  await q.query(`INSERT INTO contact_activity(contact_id, type, body) VALUES ($1,$2,$3)`, [contactId, type, body]);
}

export type TriggerName =
  | 'contact_created' | 'tag_added' | 'form_submitted' | 'appointment_booked' | 'deal_stage' | 'missed_call' | 'text_received';
type Handler = (ctx: Ctx, trigger: TriggerName, contactId: number, value: string, extra: Record<string, unknown>) => Promise<void>;
let handler: Handler | null = null;
/** The automation engine registers itself here, so contacts/texts/forms never import it (no import cycle). */
export function onTrigger(h: Handler) {
  handler = h;
}
export async function fire(ctx: Ctx, trigger: TriggerName, contactId: number, value = '', extra: Record<string, unknown> = {}) {
  await handler?.(ctx, trigger, contactId, value, extra);
}

export interface ContactInput {
  first_name?: string;
  last_name?: string;
  company?: string;
  email?: string | null;
  phone?: string | null;
  timezone?: string | null;
  source?: string;
  tags?: string[];
  custom?: Record<string, string>;
}

export async function getContact(q: Queryable, id: number) {
  return (await q.query(`SELECT * FROM contacts WHERE id = $1`, [id]))[0] ?? null;
}

function clean(input: ContactInput) {
  const out: ContactInput = {};
  for (const k of ['first_name', 'last_name', 'company'] as const) if (input[k] !== undefined) out[k] = String(input[k] ?? '').trim().slice(0, 200);
  if (input.email !== undefined) {
    const e = normalizeEmail(input.email || '');
    if (e && !isValidSyntax(e)) throw new CrmError(`"${e}" is not a valid email address`);
    out.email = e || null;
  }
  if (input.phone !== undefined) {
    const p = normalizePhone(input.phone);
    if (String(input.phone || '').trim() && !p) throw new CrmError(`"${input.phone}" is not a valid phone number. Use a 10-digit US number, or start with + and the country code.`);
    out.phone = p;
  }
  if (input.timezone !== undefined) out.timezone = isValidTimezone(input.timezone) ? input.timezone : null;
  if (input.tags) out.tags = [...new Set(input.tags.map(cleanTag).filter(Boolean))];
  if (input.custom) out.custom = Object.fromEntries(Object.entries(input.custom).map(([k, v]) => [k, String(v ?? '').slice(0, 2000)]));
  return out;
}

/**
 * Finds the person by phone, then email; creates them when new. Existing details are never overwritten, only
 * blanks are filled, so a public form can't change someone's record.
 */
export async function findOrCreateContact(ctx: Ctx, input: ContactInput, opts: { quiet?: boolean } = {}): Promise<{ contact: any; created: boolean }> {
  const c = clean(input);
  if (!c.email && !c.phone) throw new CrmError('Add an email address or a phone number');
  const db = ctx.db;
  const find = async () =>
    (await db.query(`SELECT * FROM contacts WHERE ($1::text IS NOT NULL AND phone = $1) OR ($2::text IS NOT NULL AND email = $2) ORDER BY (phone = $1) DESC NULLS LAST LIMIT 1`, [c.phone ?? null, c.email ?? null]))[0];
  const existing = await find();
  if (existing) {
    // a phone or email that already belongs to someone else stays with them
    const freePhone = c.phone && !existing.phone && !(await db.query(`SELECT 1 FROM contacts WHERE phone = $1`, [c.phone])).length ? c.phone : null;
    const freeEmail = c.email && !existing.email && !(await db.query(`SELECT 1 FROM contacts WHERE email = $1`, [c.email])).length ? c.email : null;
    await db.query(
      `UPDATE contacts SET first_name = CASE WHEN first_name = '' THEN $2 ELSE first_name END, last_name = CASE WHEN last_name = '' THEN $3 ELSE last_name END,
         company = CASE WHEN company = '' THEN $4 ELSE company END, phone = COALESCE(phone, $5), email = COALESCE(email, $6),
         timezone = COALESCE(timezone, $7), custom = $8::jsonb || custom, updated_at = now() WHERE id = $1`,
      [existing.id, c.first_name ?? '', c.last_name ?? '', c.company ?? '', freePhone, freeEmail, c.timezone ?? null, JSON.stringify(c.custom ?? {})],
    );
    await addTags(ctx, existing.id, c.tags ?? []);
    return { contact: await getContact(db, existing.id), created: false };
  }
  const row = (
    await db.query(
      `INSERT INTO contacts(first_name, last_name, company, email, phone, timezone, source, custom, lead_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,
         (SELECT l.id FROM leads l WHERE l.email = $4 AND NOT EXISTS (SELECT 1 FROM contacts x WHERE x.lead_id = l.id)))
       ON CONFLICT DO NOTHING RETURNING *`,
      [c.first_name ?? '', c.last_name ?? '', c.company ?? '', c.email ?? null, c.phone ?? null, c.timezone ?? null, input.source || 'manual', JSON.stringify(c.custom ?? {})],
    )
  )[0];
  if (!row) return { contact: await find(), created: false }; // two requests at the same moment
  await logActivity(db, row.id, 'created', `Added from ${input.source || 'manual entry'}`);
  if (!opts.quiet) await fire(ctx, 'contact_created', row.id);
  await addTags(ctx, row.id, c.tags ?? [], opts);
  return { contact: await getContact(db, row.id), created: true };
}

export async function updateContact(ctx: Ctx, id: number, input: ContactInput) {
  const c = clean(input);
  const old = await getContact(ctx.db, id);
  if (!old) throw new CrmError('Contact not found', 'not_found');
  const phone = c.phone !== undefined ? c.phone : old.phone;
  const email = c.email !== undefined ? c.email : old.email;
  if (!phone && !email) throw new CrmError('A contact needs an email address or a phone number');
  const clash = (await ctx.db.query(`SELECT id FROM contacts WHERE id <> $1 AND (phone = $2 OR email = $3) LIMIT 1`, [id, phone, email]))[0];
  if (clash) throw new CrmError('Another contact already has that phone number or email');
  const phoneChanged = phone !== old.phone;
  await ctx.db.query(
    `UPDATE contacts SET first_name = $2, last_name = $3, company = $4, email = $5, phone = $6, timezone = $7, custom = $8::jsonb, updated_at = now(),
       sms_consent_at = CASE WHEN $9 THEN NULL ELSE sms_consent_at END, sms_consent_source = CASE WHEN $9 THEN NULL ELSE sms_consent_source END,
       sms_consent_text = CASE WHEN $9 THEN NULL ELSE sms_consent_text END WHERE id = $1`,
    [id, c.first_name ?? old.first_name, c.last_name ?? old.last_name, c.company ?? old.company, email, phone,
      c.timezone !== undefined ? c.timezone : old.timezone, JSON.stringify({ ...old.custom, ...(c.custom ?? {}) }), phoneChanged],
  );
  if (phoneChanged && old.sms_consent_at) await logActivity(ctx.db, id, 'consent', 'Phone number changed, so the text permission was cleared');
  if (c.tags) {
    const removed = old.tags.filter((t: string) => !c.tags!.includes(t));
    for (const t of removed) await removeTag(ctx, id, t);
    await addTags(ctx, id, c.tags);
  }
  return getContact(ctx.db, id);
}

export async function addTags(ctx: Ctx, id: number, tags: string[], opts: { quiet?: boolean; depth?: number } = {}) {
  for (const raw of tags) {
    const tag = cleanTag(raw);
    if (!tag) continue;
    const r = await ctx.db.query(`UPDATE contacts SET tags = array_append(tags, $2::text), updated_at = now() WHERE id = $1 AND NOT ($2::text = ANY(tags)) RETURNING id`, [id, tag]);
    if (!r.length) continue;
    await logActivity(ctx.db, id, 'tag', `Tag added: ${tag}`);
    if (!opts.quiet) await fire(ctx, 'tag_added', id, tag, { depth: opts.depth ?? 0 });
  }
}
export async function removeTag(ctx: Ctx, id: number, tag: string) {
  await ctx.db.query(`UPDATE contacts SET tags = array_remove(tags, $2::text), updated_at = now() WHERE id = $1`, [id, cleanTag(tag)]);
}

/** Records that this person agreed to get texts. Never undoes a STOP: only the person can, by texting START. */
export async function recordConsent(ctx: Ctx, id: number, source: string, text: string) {
  await ctx.db.query(
    `UPDATE contacts SET sms_consent_at = $2, sms_consent_source = $3, sms_consent_text = $4, updated_at = now() WHERE id = $1`,
    [id, ctx.now(), source, text.slice(0, 1000)],
  );
  await logActivity(ctx.db, id, 'consent', `Agreed to get texts (${source})`);
}

/** Turns a cold lead into a contact. Text permission is never assumed. */
export async function promoteLead(ctx: Ctx, leadId: number) {
  const l = (await ctx.db.query(`SELECT * FROM leads WHERE id = $1`, [leadId]))[0];
  if (!l) throw new CrmError('Lead not found', 'not_found');
  const { contact } = await findOrCreateContact(ctx, {
    first_name: l.first_name, last_name: l.last_name, company: l.company, email: l.email, phone: normalizePhone(l.phone), timezone: l.timezone, source: 'email campaign',
  });
  await ctx.db.query(`UPDATE contacts SET lead_id = $2 WHERE id = $1 AND lead_id IS NULL AND NOT EXISTS (SELECT 1 FROM contacts WHERE lead_id = $2)`, [contact.id, leadId]);
  return getContact(ctx.db, contact.id);
}

export async function contactVars(ctx: Ctx, contact: any, extra: Record<string, unknown> = {}): Promise<LeadVars> {
  const s = await crmSettings(ctx.db);
  let appointment = '';
  if (extra.appointment_id) {
    const a = (await ctx.db.query(`SELECT a.starts_at, p.timezone FROM appointments a LEFT JOIN booking_pages p ON p.id = a.page_id WHERE a.id = $1`, [extra.appointment_id]))[0];
    if (a) appointment = formatWhen(a.starts_at, contact.timezone || a.timezone || s.timezone);
  }
  return {
    ...(contact.custom || {}),
    first_name: contact.first_name, last_name: contact.last_name, company: contact.company, email: contact.email, phone: contact.phone,
    businessname: s.business_name, reviewlink: s.review_link, appointmenttime: appointment,
  };
}

export function formatWhen(d: Date | string, tz: string) {
  return new Date(d).toLocaleString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
}
export const publicBase = () => config.publicUrl;
