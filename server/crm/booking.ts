import type { Ctx } from '../engine/context.js';
import { logEvent } from '../engine/context.js';
import { JWT } from 'google-auth-library';
import { config } from '../config.js';
import { CrmError, crmSettings, findOrCreateContact, fire, formatWhen, getContact, logActivity, recordConsent } from './contacts.js';

// ---------- Google Calendar (same service account as Gmail, one extra scope) ----------

export interface CalendarClient {
  busy(calendar: string, from: Date, to: Date): Promise<{ start: Date; end: Date }[]>;
  add(calendar: string, e: { title: string; description: string; start: Date; end: Date }): Promise<string>;
  remove(calendar: string, id: string): Promise<void>;
}
export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';

export class GoogleCalendarClient implements CalendarClient {
  private keys = JSON.parse(config.serviceAccountJson);
  private async call(calendar: string, method: 'GET' | 'POST' | 'DELETE', path: string, data?: unknown) {
    const auth = new JWT({ email: this.keys.client_email, key: this.keys.private_key, scopes: [CALENDAR_SCOPE], subject: calendar });
    return (await auth.request<any>({ url: `https://www.googleapis.com/calendar/v3${path}`, method, data, timeout: 10000 })).data;
  }
  async busy(calendar: string, from: Date, to: Date) {
    const r = await this.call(calendar, 'POST', '/freeBusy', { timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: calendar }] });
    const c = r.calendars?.[calendar];
    if (c?.errors?.length) throw new Error(c.errors[0].reason);
    return (c?.busy ?? []).map((b: any) => ({ start: new Date(b.start), end: new Date(b.end) }));
  }
  async add(calendar: string, e: { title: string; description: string; start: Date; end: Date }) {
    const r = await this.call(calendar, 'POST', '/calendars/primary/events', {
      summary: e.title, description: e.description, start: { dateTime: e.start.toISOString() }, end: { dateTime: e.end.toISOString() },
    });
    return r.id as string;
  }
  async remove(calendar: string, id: string) {
    await this.call(calendar, 'DELETE', `/calendars/primary/events/${encodeURIComponent(id)}`);
  }
}

// ---------- free times ----------

function localParts(d: Date, tz: string) {
  const p: Record<string, string> = {};
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  for (const x of f.formatToParts(d)) p[x.type] = x.value;
  return { y: +p.year, m: +p.month, d: +p.day, min: +p.hour * 60 + +p.minute };
}
/** The moment a wall clock in `tz` shows this date and minute. Null for times skipped by daylight saving. */
export function zonedTime(y: number, m: number, d: number, minutes: number, tz: string): Date | null {
  const wanted = Date.UTC(y, m - 1, d, 0, minutes);
  let t = wanted;
  for (let i = 0; i < 3; i++) {
    const p = localParts(new Date(t), tz);
    t += wanted - Date.UTC(p.y, p.m - 1, p.d, 0, p.min);
  }
  const p = localParts(new Date(t), tz);
  return Date.UTC(p.y, p.m - 1, p.d, 0, p.min) === wanted ? new Date(t) : null;
}
const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

async function busyTimes(ctx: Ctx, from: Date, to: Date) {
  const own = await ctx.db.query(`SELECT starts_at, ends_at FROM appointments WHERE status = 'booked' AND ends_at > $1 AND starts_at < $2`, [from, to]);
  const busy = own.map((a: any) => ({ start: new Date(a.starts_at), end: new Date(a.ends_at) }));
  const { google_calendar } = await crmSettings(ctx.db);
  if (google_calendar && ctx.calendar) {
    try {
      busy.push(...(await ctx.calendar.busy(google_calendar, from, to)));
    } catch (err: any) {
      // offering a time that may be taken is worse than offering none
      await logEvent(ctx.db, 'error', 'calendar', `Could not read Google Calendar: ${err.message}`);
      throw new CrmError('The calendar is not available right now. Please try again later.', 'calendar');
    }
  }
  return busy;
}

export async function freeSlots(ctx: Ctx, page: any): Promise<Date[]> {
  const now = ctx.now();
  const first = new Date(now.getTime() + page.notice_hours * 3600000);
  const last = new Date(now.getTime() + page.days_ahead * 86400000);
  const busy = await busyTimes(ctx, now, new Date(last.getTime() + 86400000));
  const today = localParts(now, page.timezone);
  const out: Date[] = [];
  for (let i = 0; i <= page.days_ahead; i++) {
    const day = new Date(Date.UTC(today.y, today.m - 1, today.d + i));
    if (!page.days.includes(day.getUTCDay())) continue;
    for (let min = toMin(page.start_time); min + page.duration <= toMin(page.end_time); min += page.duration + page.buffer) {
      const start = zonedTime(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), min, page.timezone);
      if (!start || start < first || start > last) continue;
      const end = new Date(start.getTime() + page.duration * 60000);
      const gap = page.buffer * 60000;
      if (busy.some((b) => start.getTime() < b.end.getTime() + gap && end.getTime() + gap > b.start.getTime())) continue;
      out.push(start);
    }
  }
  return out;
}

export async function createAppointment(ctx: Ctx, a: { contactId: number; start: Date; minutes: number; title: string; notes?: string; pageId?: number | null }) {
  const end = new Date(a.start.getTime() + a.minutes * 60000);
  // Check and insert in one step under a lock, so two visitors can't take the same time.
  const row = await ctx.db.tx(async (q) => {
    await q.query(`SELECT pg_advisory_xact_lock(424243)`);
    const clash = await q.query(`SELECT 1 FROM appointments WHERE status = 'booked' AND starts_at < $2 AND ends_at > $1 LIMIT 1`, [a.start, end]);
    if (clash.length) throw new CrmError('That time was just taken. Please pick another one.', 'taken');
    return (
      await q.query(`INSERT INTO appointments(page_id, contact_id, title, starts_at, ends_at, notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [a.pageId ?? null, a.contactId, a.title, a.start, end, a.notes ?? ''])
    )[0];
  });
  const c = await getContact(ctx.db, a.contactId);
  const s = await crmSettings(ctx.db);
  await logActivity(ctx.db, a.contactId, 'appointment', `${a.title} booked for ${formatWhen(a.start, c.timezone || s.timezone)}`);
  if (s.google_calendar && ctx.calendar) {
    try {
      const id = await ctx.calendar.add(s.google_calendar, {
        title: `${a.title}: ${[c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || c.phone}`,
        description: [c.phone, c.email, c.company, a.notes].filter(Boolean).join('\n'), start: a.start, end,
      });
      await ctx.db.query(`UPDATE appointments SET google_event_id = $2 WHERE id = $1`, [row.id, id]);
    } catch (err: any) {
      await logEvent(ctx.db, 'error', 'calendar', `Appointment saved here but not in Google Calendar: ${err.message}`);
    }
  }
  await fire(ctx, 'appointment_booked', a.contactId, String(a.pageId ?? ''), { appointment_id: row.id });
  return row;
}

export async function cancelAppointment(ctx: Ctx, id: number) {
  const a = (await ctx.db.query(`UPDATE appointments SET status = 'cancelled' WHERE id = $1 AND status = 'booked' RETURNING *`, [id]))[0];
  if (!a) return;
  await logActivity(ctx.db, a.contact_id, 'appointment', `${a.title} cancelled`);
  const s = await crmSettings(ctx.db);
  if (a.google_event_id && s.google_calendar && ctx.calendar) {
    await ctx.calendar.remove(s.google_calendar, a.google_event_id).catch((err) => logEvent(ctx.db, 'warn', 'calendar', `Cancelled here, but still in Google Calendar: ${err.message}`));
  }
}

export const CONSENT_TEXT = (business: string) =>
  `I agree to get text messages from ${business || 'this business'} about my request, appointments and offers. Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help. Agreeing is not a condition of purchase.`;

export async function bookFromPage(ctx: Ctx, page: any, input: { start: string; first_name: string; last_name?: string; email?: string; phone?: string; notes?: string; consent?: boolean }) {
  const start = new Date(input.start);
  const free = await freeSlots(ctx, page);
  if (!free.some((s) => s.getTime() === start.getTime())) throw new CrmError('That time is no longer free. Please pick another one.', 'taken');
  const { contact } = await findOrCreateContact(ctx, { ...input, source: `booking: ${page.name}` });
  if (input.consent && input.phone) await recordConsent(ctx, contact.id, `ticked the box on the booking page "${page.name}"`, CONSENT_TEXT((await crmSettings(ctx.db)).business_name));
  return createAppointment(ctx, { contactId: contact.id, start, minutes: page.duration, title: page.name, notes: (input.notes || '').slice(0, 2000), pageId: page.id });
}
