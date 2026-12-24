import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import type { Ctx } from '../engine/context.js';
import { suppress } from '../engine/context.js';
import { config } from '../config.js';
import { isValidTimezone } from '../lib/schedule.js';
import { CRM_DEFAULTS, CrmError, addTags, cleanTag, crmSettings, findOrCreateContact, fire, getContact, logActivity, normalizePhone, promoteLead, recordConsent, updateContact } from '../crm/contacts.js';
import { blastAudience, phone, sendText, smsSegments, startBlast, startCall } from '../crm/sms.js';
import { sendContactEmail } from '../crm/email.js';
import { TRIGGERS, sendReview, stepSchema } from '../crm/automations.js';
import { replySocial, socialReady } from '../crm/social.js';
import { cancelAppointment, createAppointment } from '../crm/booking.js';

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use a time like 09:00');
const tz = z.string().refine(isValidTimezone, 'unknown time zone');
const text = (max: number) => z.string().trim().max(max);
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'page';

export function crmApi(ctx: Ctx) {
  const r = Router();
  const db = ctx.db;
  const id = (req: Request) => {
    const n = Number(req.params.id);
    if (!Number.isInteger(n) || n < 1) throw new CrmError('Not found', 'not_found');
    return n;
  };
  const one = async (sql: string, params: unknown[]) => {
    const row = (await db.query(sql, params))[0];
    if (!row) throw new CrmError('Not found', 'not_found');
    return row;
  };
  const freeSlug = async (table: 'forms' | 'booking_pages', name: string) => {
    const base = slugify(name);
    for (let i = 1; ; i++) {
      const s = i === 1 ? base : `${base}-${i}`;
      if (!(await db.query(`SELECT 1 FROM ${table} WHERE slug = $1`, [s])).length) return s;
    }
  };

  // ---------- home ----------
  r.get('/home', wrap(async (_req, res) => {
    const now = ctx.now();
    const month = new Date(now.getTime() - 30 * 86400000);
    const [totals] = await db.query(
      `SELECT (SELECT count(*)::int FROM contacts) AS contacts, (SELECT count(*)::int FROM contacts WHERE created_at > $1) AS new_contacts,
        (SELECT COALESCE(sum(d.value),0)::float FROM deals d JOIN deal_stages s ON s.id = d.stage_id WHERE s.kind = 'open') AS open_value,
        (SELECT count(*)::int FROM deals d JOIN deal_stages s ON s.id = d.stage_id WHERE s.kind = 'open') AS open_deals,
        (SELECT COALESCE(sum(d.value),0)::float FROM deals d JOIN deal_stages s ON s.id = d.stage_id WHERE s.kind = 'won' AND d.updated_at > $1) AS won_value,
        (SELECT count(*)::int FROM sms_messages WHERE direction = 'in' AND NOT read) AS unread_texts`,
      [month],
    );
    const stages = await db.query(`SELECT s.id, s.name, s.kind, count(d.id)::int AS deals, COALESCE(sum(d.value),0)::float AS value FROM deal_stages s LEFT JOIN deals d ON d.stage_id = s.id GROUP BY s.id ORDER BY s.position`);
    const tasks = await db.query(`SELECT t.*, c.first_name, c.last_name FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.done_at IS NULL ORDER BY t.due_at NULLS LAST LIMIT 6`);
    const appointments = await db.query(`SELECT a.*, c.first_name, c.last_name FROM appointments a JOIN contacts c ON c.id = a.contact_id WHERE a.status = 'booked' AND a.ends_at > $1 ORDER BY a.starts_at LIMIT 6`, [now]);
    const s = await crmSettings(db);
    const [n] = await db.query(`SELECT (SELECT count(*)::int FROM forms) AS forms, (SELECT count(*)::int FROM booking_pages) AS pages, (SELECT count(*)::int FROM mailboxes WHERE status = 'active') AS mailboxes`);
    res.json({
      totals, stages, tasks, appointments,
      setup: { business: !!s.business_name, texting: phone(ctx).live, mailbox: n.mailboxes > 0, contacts: totals.contacts > 0, form: n.forms > 0, booking: n.pages > 0 },
    });
  }));

  // ---------- contacts ----------
  const contactBody = z.object({
    first_name: text(200).optional(), last_name: text(200).optional(), company: text(200).optional(), email: text(254).nullish(), phone: text(40).nullish(),
    timezone: z.string().nullish(), tags: z.array(z.string()).max(50).optional(), custom: z.record(z.string(), z.string()).optional(),
  });
  r.get('/contacts', wrap(async (req, res) => {
    const q = req.query.q ? `%${String(req.query.q).trim().toLowerCase().replace(/[\\%_]/g, '\\$&')}%` : null;
    const tag = req.query.tag ? cleanTag(String(req.query.tag)) : null;
    const page = Math.max(0, Number(req.query.page) || 0);
    const where = `WHERE ($1::text IS NULL OR lower(first_name || ' ' || last_name || ' ' || company || ' ' || COALESCE(email,'') || ' ' || COALESCE(phone,'')) LIKE $1) AND ($2::text IS NULL OR $2 = ANY(tags))`;
    const rows = await db.query(`SELECT * FROM contacts ${where} ORDER BY id DESC LIMIT 50 OFFSET $3`, [q, tag, page * 50]);
    const [{ n }] = await db.query(`SELECT count(*)::int AS n FROM contacts ${where}`, [q, tag]);
    const tags = await db.query(`SELECT t AS tag, count(*)::int AS n FROM contacts, unnest(tags) AS t GROUP BY 1 ORDER BY 2 DESC, 1`);
    res.json({ rows, total: n, tags });
  }));
  r.post('/contacts', wrap(async (req, res) => {
    const out = await findOrCreateContact(ctx, contactBody.parse(req.body));
    res.json({ ...out.contact, existed: !out.created });
  }));
  r.post('/contacts/import', wrap(async (req, res) => {
    const b = z.object({ rows: z.array(z.record(z.string(), z.string())).min(1).max(5000), tag: text(40).optional(), consent_note: text(500).optional() }).parse(req.body);
    const out = { added: 0, updated: 0, skipped: 0, problems: [] as string[] };
    const known = ['first_name', 'last_name', 'company', 'email', 'phone', 'timezone'];
    for (const [i, row] of b.rows.entries()) {
      try {
        const custom = Object.fromEntries(Object.entries(row).filter(([k, v]) => !known.includes(k) && v));
        const { contact, created } = await findOrCreateContact(ctx, { ...row, tags: b.tag ? [b.tag] : [], custom, source: 'import' }, { quiet: true });
        created ? out.added++ : out.updated++;
        if (b.consent_note && contact.phone && normalizePhone(row.phone) === contact.phone && !contact.sms_consent_at) await recordConsent(ctx, contact.id, 'recorded at import', b.consent_note);
      } catch (err) {
        if (!(err instanceof CrmError)) throw err;
        out.skipped++;
        if (out.problems.length < 5) out.problems.push(`Row ${i + 1}: ${err.message}`);
      }
    }
    res.json(out);
  }));
  r.post('/contacts/from-lead', wrap(async (req, res) => res.json(await promoteLead(ctx, z.number().int().parse(req.body?.lead_id)))));
  r.get('/contacts/:id', wrap(async (req, res) => {
    const c = await one(`SELECT * FROM contacts WHERE id = $1`, [id(req)]);
    const [activity, texts, emails, calls, deals, tasks, appointments, blocked] = await Promise.all([
      db.query(`SELECT * FROM contact_activity WHERE contact_id = $1 ORDER BY id DESC LIMIT 200`, [c.id]),
      db.query(`SELECT * FROM sms_messages WHERE contact_id = $1 ORDER BY id DESC LIMIT 200`, [c.id]),
      db.query(`SELECT id, direction, kind, status, error, subject, body, created_at FROM messages WHERE contact_id = $1 OR ($2::int IS NOT NULL AND lead_id = $2) ORDER BY id DESC LIMIT 200`, [c.id, c.lead_id]),
      db.query(`SELECT * FROM calls WHERE contact_id = $1 ORDER BY id DESC LIMIT 100`, [c.id]),
      db.query(`SELECT d.*, d.value::float AS value, s.name AS stage FROM deals d JOIN deal_stages s ON s.id = d.stage_id WHERE contact_id = $1 ORDER BY d.id DESC`, [c.id]),
      db.query(`SELECT * FROM tasks WHERE contact_id = $1 ORDER BY done_at NULLS FIRST, due_at NULLS LAST`, [c.id]),
      db.query(`SELECT * FROM appointments WHERE contact_id = $1 ORDER BY starts_at DESC`, [c.id]),
      c.email ? db.query(`SELECT reason FROM suppressions WHERE value = $1 OR value = split_part($1, '@', 2) LIMIT 1`, [c.email]) : [],
    ]);
    res.json({ ...c, activity, texts, emails, calls, deals, tasks, appointments, email_blocked: blocked[0]?.reason ?? null });
  }));
  r.patch('/contacts/:id', wrap(async (req, res) => res.json(await updateContact(ctx, id(req), contactBody.parse(req.body)))));
  r.delete('/contacts/:id', wrap(async (req, res) => {
    const c = await one(`SELECT * FROM contacts WHERE id = $1`, [id(req)]);
    if (c.sms_opt_out_at) throw new CrmError('They replied STOP. Keep this contact, so the app remembers never to text them.');
    await db.query(`DELETE FROM contacts WHERE id = $1`, [c.id]);
    res.json({ ok: true });
  }));
  r.post('/contacts/:id/tags', wrap(async (req, res) => {
    const c = await one(`SELECT id FROM contacts WHERE id = $1`, [id(req)]);
    await addTags(ctx, c.id, z.array(z.string()).parse(req.body?.tags));
    res.json(await getContact(db, c.id));
  }));
  r.post('/contacts/:id/note', wrap(async (req, res) => {
    const c = await one(`SELECT id FROM contacts WHERE id = $1`, [id(req)]);
    await logActivity(db, c.id, 'note', text(5000).min(1, 'write a note first').parse(req.body?.body));
    res.json({ ok: true });
  }));
  r.post('/contacts/:id/consent', wrap(async (req, res) => {
    const c = await one(`SELECT * FROM contacts WHERE id = $1`, [id(req)]);
    if (!c.phone) throw new CrmError('Add their phone number first');
    if (c.sms_opt_out_at) throw new CrmError('They replied STOP. Only they can undo that, by texting START.');
    await recordConsent(ctx, c.id, 'recorded by you', text(1000).min(5, 'say how and when they agreed').parse(req.body?.how));
    res.json({ ok: true });
  }));
  r.post('/contacts/:id/text', wrap(async (req, res) => res.json(await sendText(ctx, id(req), z.string().parse(req.body?.body), { kind: 'manual' }))));
  r.post('/contacts/:id/email', wrap(async (req, res) => {
    const b = z.object({ subject: text(300), body: text(20000) }).parse(req.body);
    res.json({ id: await sendContactEmail(ctx, id(req), b, { kind: 'manual' }) });
  }));
  r.post('/contacts/:id/call', wrap(async (req, res) => res.json(await startCall(ctx, id(req)))));
  r.post('/contacts/:id/review', wrap(async (req, res) => {
    await sendReview(ctx, id(req), z.enum(['text', 'email']).parse(req.body?.channel), 'manual');
    res.json({ ok: true });
  }));
  r.post('/contacts/:id/block-email', wrap(async (req, res) => {
    const c = await one(`SELECT * FROM contacts WHERE id = $1`, [id(req)]);
    if (c.email) await suppress(db, c.email, 'email', 'manual');
    res.json({ ok: true });
  }));

  r.get('/fields', wrap(async (_req, res) => res.json(await db.query(`SELECT * FROM custom_fields ORDER BY id`))));
  r.post('/fields', wrap(async (req, res) => {
    const label = text(60).min(1).parse(req.body?.label);
    const key = slugify(label).replace(/-/g, '_');
    if (['first_name', 'last_name', 'company', 'email', 'phone', 'timezone', 'tags'].includes(key)) throw new CrmError('Contacts already have that field');
    res.json(await one(`INSERT INTO custom_fields(key, label) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label RETURNING *`, [key, label]));
  }));
  r.delete('/fields/:id', wrap(async (req, res) => {
    await db.query(`DELETE FROM custom_fields WHERE id = $1`, [id(req)]); // answers stay on the contacts
    res.json({ ok: true });
  }));

  // ---------- texts ----------
  r.get('/texts', wrap(async (_req, res) => {
    res.json(
      await db.query(
        `SELECT * FROM (SELECT DISTINCT ON (m.contact_id) m.contact_id, m.body, m.direction, m.status, m.created_at, c.first_name, c.last_name, c.phone, c.company, c.sms_opt_out_at,
            (SELECT count(*)::int FROM sms_messages u WHERE u.contact_id = m.contact_id AND u.direction = 'in' AND NOT u.read) AS unread
           FROM sms_messages m JOIN contacts c ON c.id = m.contact_id ORDER BY m.contact_id, m.id DESC) x ORDER BY created_at DESC LIMIT 300`,
      ),
    );
  }));
  r.get('/texts/:id', wrap(async (req, res) => {
    const contact = await one(`SELECT * FROM contacts WHERE id = $1`, [id(req)]);
    const messages = await db.query(`SELECT * FROM (SELECT * FROM sms_messages WHERE contact_id = $1 ORDER BY id DESC LIMIT 300) x ORDER BY id`, [contact.id]);
    await db.query(`UPDATE sms_messages SET read = true WHERE contact_id = $1 AND NOT read`, [contact.id]);
    res.json({ contact, messages });
  }));
  r.get('/unread', wrap(async (_req, res) =>
    res.json((await db.query(`SELECT (SELECT count(*)::int FROM sms_messages WHERE direction = 'in' AND NOT read) AS texts, (SELECT count(*)::int FROM social_messages WHERE direction = 'in' AND NOT read) AS social`))[0])));

  // ---------- Facebook, Instagram, WhatsApp ----------
  r.get('/social', wrap(async (_req, res) =>
    res.json(await db.query(
      `SELECT t.*, c.first_name, c.last_name, m.body, m.direction, m.created_at AS last_at, (SELECT count(*)::int FROM social_messages u WHERE u.thread_id = t.id AND NOT u.read) AS unread
       FROM social_threads t JOIN LATERAL (SELECT * FROM social_messages WHERE thread_id = t.id ORDER BY id DESC LIMIT 1) m ON true LEFT JOIN contacts c ON c.id = t.contact_id ORDER BY m.id DESC LIMIT 300`))));
  r.get('/social/:id', wrap(async (req, res) => {
    const thread = await one(`SELECT t.*, c.first_name, c.last_name FROM social_threads t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.id = $1`, [id(req)]);
    const messages = await db.query(`SELECT * FROM (SELECT * FROM social_messages WHERE thread_id = $1 ORDER BY id DESC LIMIT 300) x ORDER BY id`, [thread.id]);
    await db.query(`UPDATE social_messages SET read = true WHERE thread_id = $1 AND NOT read`, [thread.id]);
    res.json({ thread, messages });
  }));
  r.post('/social/:id/reply', wrap(async (req, res) => res.json(await replySocial(ctx, id(req), z.string().parse(req.body?.body)))));
  r.post('/social/:id/link', wrap(async (req, res) => {
    const contact = z.number().int().nullable().parse(req.body?.contact_id);
    res.json(await one(`UPDATE social_threads SET contact_id = $2 WHERE id = $1 RETURNING *`, [id(req), contact]));
  }));

  // ---------- bulk texts ----------
  const blastBody = z.object({ name: text(200).min(1), body: text(1400), audience_tag: z.string().nullish() });
  r.get('/blasts', wrap(async (_req, res) =>
    res.json(await db.query(
      `SELECT b.*, count(r.id)::int AS total, count(r.id) FILTER (WHERE r.status = 'sent')::int AS sent, count(r.id) FILTER (WHERE r.status = 'queued')::int AS waiting,
         count(r.id) FILTER (WHERE r.status IN ('failed','unknown'))::int AS failed, count(r.id) FILTER (WHERE r.status = 'skipped')::int AS skipped
       FROM sms_blasts b LEFT JOIN sms_blast_recipients r ON r.blast_id = b.id GROUP BY b.id ORDER BY b.id DESC`))));
  r.get('/blasts/audience', wrap(async (req, res) => res.json(await blastAudience(ctx, req.query.tag ? cleanTag(String(req.query.tag)) : null))));
  r.post('/blasts', wrap(async (req, res) => {
    const b = blastBody.parse(req.body);
    const row = await one(`INSERT INTO sms_blasts(name, body, audience_tag) VALUES ($1,$2,$3) RETURNING *`, [b.name, b.body, b.audience_tag ? cleanTag(b.audience_tag) : null]);
    res.json({ ...row, segments: smsSegments(b.body) });
  }));
  r.put('/blasts/:id', wrap(async (req, res) => {
    const b = blastBody.parse(req.body);
    res.json(await one(`UPDATE sms_blasts SET name = $2, body = $3, audience_tag = $4 WHERE id = $1 AND status = 'draft' RETURNING *`, [id(req), b.name, b.body, b.audience_tag ? cleanTag(b.audience_tag) : null]));
  }));
  r.post('/blasts/:id/start', wrap(async (req, res) => {
    const at = req.body?.at ? new Date(String(req.body.at)) : null;
    if (at && (Number.isNaN(at.getTime()) || at < ctx.now())) throw new CrmError('Pick a time in the future');
    await startBlast(ctx, id(req), at);
    res.json({ ok: true });
  }));
  r.post('/blasts/:id/stop', wrap(async (req, res) => {
    await db.query(`UPDATE sms_blast_recipients SET status = 'skipped', error = 'stopped by you' WHERE blast_id = $1 AND status = 'queued'`, [id(req)]);
    await db.query(`UPDATE sms_blasts SET status = 'stopped', finished_at = now() WHERE id = $1 AND status IN ('sending','scheduled')`, [id(req)]);
    res.json({ ok: true });
  }));
  r.delete('/blasts/:id', wrap(async (req, res) => {
    await one(`DELETE FROM sms_blasts WHERE id = $1 AND status = 'draft' RETURNING id`, [id(req)]);
    res.json({ ok: true });
  }));

  // ---------- calls ----------
  r.get('/calls', wrap(async (_req, res) => res.json(await db.query(`SELECT k.*, c.first_name, c.last_name FROM calls k LEFT JOIN contacts c ON c.id = k.contact_id ORDER BY k.id DESC LIMIT 200`))));
  r.get('/calls/:id/recording', wrap(async (req, res) => {
    const c = await one(`SELECT recording_sid FROM calls WHERE id = $1 AND recording_sid IS NOT NULL`, [id(req)]);
    const rec = await phone(ctx).recording(c.recording_sid);
    res.type(rec.type).setHeader('Cache-Control', 'private, no-store');
    res.send(rec.data);
  }));

  // ---------- deals ----------
  const dealBody = z.object({ title: text(200).min(1), value: z.number().min(0).max(1e9).default(0), contact_id: z.number().int().nullish(), stage_id: z.number().int().optional() });
  r.get('/deals', wrap(async (_req, res) => {
    const stages = await db.query(`SELECT * FROM deal_stages ORDER BY position`);
    const deals = await db.query(`SELECT d.*, d.value::float AS value, c.first_name, c.last_name, c.company FROM deals d LEFT JOIN contacts c ON c.id = d.contact_id ORDER BY d.updated_at DESC LIMIT 1000`);
    res.json({ stages, deals });
  }));
  r.post('/deals', wrap(async (req, res) => {
    const b = dealBody.parse(req.body);
    const d = await one(`INSERT INTO deals(title, value, contact_id, stage_id) VALUES ($1,$2,$3,COALESCE($4,(SELECT id FROM deal_stages ORDER BY position LIMIT 1))) RETURNING *`, [b.title, b.value, b.contact_id ?? null, b.stage_id ?? null]);
    if (d.contact_id) await logActivity(db, d.contact_id, 'deal', `Deal added: ${d.title}`);
    res.json(d);
  }));
  r.patch('/deals/:id', wrap(async (req, res) => {
    const b = dealBody.partial().parse(req.body);
    const old = await one(`SELECT * FROM deals WHERE id = $1`, [id(req)]);
    const d = await one(`UPDATE deals SET title = $2, value = $3, contact_id = $4, stage_id = $5, updated_at = now() WHERE id = $1 RETURNING *`, [
      old.id, b.title ?? old.title, req.body.value === undefined ? old.value : b.value, b.contact_id === undefined ? old.contact_id : b.contact_id, b.stage_id ?? old.stage_id,
    ]);
    if (d.stage_id !== old.stage_id && d.contact_id) {
      const s = await one(`SELECT name FROM deal_stages WHERE id = $1`, [d.stage_id]);
      await logActivity(db, d.contact_id, 'deal', `${d.title} moved to ${s.name}`);
      await fire(ctx, 'deal_stage', d.contact_id, String(d.stage_id));
    }
    res.json(d);
  }));
  r.delete('/deals/:id', wrap(async (req, res) => {
    await db.query(`DELETE FROM deals WHERE id = $1`, [id(req)]);
    res.json({ ok: true });
  }));
  r.put('/stages', wrap(async (req, res) => {
    const list = z.array(z.object({ id: z.number().int().optional(), name: text(60).min(1), kind: z.enum(['open', 'won', 'lost']) })).min(2).max(15).parse(req.body);
    if (!list.some((s) => s.kind === 'open')) throw new CrmError('Keep at least one open stage');
    await db.tx(async (q) => {
      const keep = list.flatMap((s) => (s.id ? [s.id] : []));
      const used = await q.query(`SELECT DISTINCT s.name FROM deal_stages s JOIN deals d ON d.stage_id = s.id WHERE NOT (s.id = ANY($1::int[]))`, [keep]);
      if (used.length) throw new CrmError(`Move the deals out of "${used[0].name}" before removing it`);
      await q.query(`DELETE FROM deal_stages WHERE NOT (id = ANY($1::int[]))`, [keep]);
      for (const [i, s] of list.entries()) {
        if (s.id) await q.query(`UPDATE deal_stages SET name = $2, kind = $3, position = $4 WHERE id = $1`, [s.id, s.name, s.kind, i]);
        else await q.query(`INSERT INTO deal_stages(name, kind, position) VALUES ($1,$2,$3)`, [s.name, s.kind, i]);
      }
    });
    res.json(await db.query(`SELECT * FROM deal_stages ORDER BY position`));
  }));

  // ---------- tasks ----------
  r.get('/tasks', wrap(async (req, res) =>
    res.json(await db.query(`SELECT t.*, c.first_name, c.last_name FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id WHERE (t.done_at IS NOT NULL) = $1 ORDER BY ${req.query.done ? 't.done_at DESC' : 't.due_at NULLS LAST, t.id'} LIMIT 300`, [!!req.query.done]))));
  const taskBody = z.object({ title: text(300).min(1), due_at: z.string().datetime({ offset: true }).nullish(), contact_id: z.number().int().nullish() });
  r.post('/tasks', wrap(async (req, res) => {
    const b = taskBody.parse(req.body);
    res.json(await one(`INSERT INTO tasks(title, due_at, contact_id) VALUES ($1,$2,$3) RETURNING *`, [b.title, b.due_at ?? null, b.contact_id ?? null]));
  }));
  r.patch('/tasks/:id', wrap(async (req, res) => {
    const b = taskBody.partial().extend({ done: z.boolean().optional() }).parse(req.body);
    const t = await one(`SELECT * FROM tasks WHERE id = $1`, [id(req)]);
    res.json(await one(`UPDATE tasks SET title = $2, due_at = $3, done_at = $4 WHERE id = $1 RETURNING *`, [t.id, b.title ?? t.title, b.due_at === undefined ? t.due_at : b.due_at, b.done === undefined ? t.done_at : b.done ? ctx.now() : null]));
  }));
  r.delete('/tasks/:id', wrap(async (req, res) => {
    await db.query(`DELETE FROM tasks WHERE id = $1`, [id(req)]);
    res.json({ ok: true });
  }));

  // ---------- templates ----------
  const templateBody = z.object({ name: text(100).min(1), channel: z.enum(['text', 'email']), subject: text(300).default(''), body: text(20000).min(1) });
  r.get('/templates', wrap(async (_req, res) => res.json(await db.query(`SELECT * FROM message_templates ORDER BY name`))));
  r.post('/templates', wrap(async (req, res) => {
    const b = templateBody.parse(req.body);
    res.json(await one(`INSERT INTO message_templates(name, channel, subject, body) VALUES ($1,$2,$3,$4) RETURNING *`, [b.name, b.channel, b.subject, b.body]));
  }));
  r.put('/templates/:id', wrap(async (req, res) => {
    const b = templateBody.parse(req.body);
    res.json(await one(`UPDATE message_templates SET name = $2, channel = $3, subject = $4, body = $5 WHERE id = $1 RETURNING *`, [id(req), b.name, b.channel, b.subject, b.body]));
  }));
  r.delete('/templates/:id', wrap(async (req, res) => {
    await db.query(`DELETE FROM message_templates WHERE id = $1`, [id(req)]);
    res.json({ ok: true });
  }));

  // ---------- automations ----------
  const autoBody = z.object({ name: text(200).min(1), trigger: z.enum(TRIGGERS), trigger_filter: text(100).default(''), steps: z.array(stepSchema).max(30) });
  r.get('/automations', wrap(async (_req, res) =>
    res.json(await db.query(
      `SELECT a.*, count(r.id) FILTER (WHERE r.status = 'active')::int AS active, count(r.id) FILTER (WHERE r.status = 'done')::int AS done, count(r.id) FILTER (WHERE r.status = 'error')::int AS errors
       FROM automations a LEFT JOIN automation_runs r ON r.automation_id = a.id GROUP BY a.id ORDER BY a.id DESC`))));
  r.get('/automations/:id/runs', wrap(async (req, res) =>
    res.json(await db.query(`SELECT r.id, r.step, r.status, r.detail, r.next_at, r.created_at, c.id AS contact_id, c.first_name, c.last_name FROM automation_runs r JOIN contacts c ON c.id = r.contact_id WHERE r.automation_id = $1 ORDER BY r.id DESC LIMIT 100`, [id(req)]))));
  r.post('/automations', wrap(async (req, res) => {
    const b = autoBody.parse(req.body);
    res.json(await one(`INSERT INTO automations(name, trigger, trigger_filter, steps) VALUES ($1,$2,$3,$4::jsonb) RETURNING *`, [b.name, b.trigger, b.trigger_filter, JSON.stringify(b.steps)]));
  }));
  r.put('/automations/:id', wrap(async (req, res) => {
    const b = autoBody.parse(req.body);
    res.json(await one(`UPDATE automations SET name = $2, trigger = $3, trigger_filter = $4, steps = $5::jsonb WHERE id = $1 RETURNING *`, [id(req), b.name, b.trigger, b.trigger_filter, JSON.stringify(b.steps)]));
  }));
  r.post('/automations/:id/enabled', wrap(async (req, res) => {
    const on = z.boolean().parse(req.body?.enabled);
    const a = await one(`SELECT * FROM automations WHERE id = $1`, [id(req)]);
    if (on && !a.steps.length) throw new CrmError('Add at least one step first');
    // people who were waiting while it was off are not sent old messages when it comes back on
    if (!on) await db.query(`UPDATE automation_runs SET status = 'stopped', detail = 'automation turned off' WHERE automation_id = $1 AND status = 'active'`, [a.id]);
    res.json(await one(`UPDATE automations SET enabled = $2 WHERE id = $1 RETURNING *`, [a.id, on]));
  }));
  r.delete('/automations/:id', wrap(async (req, res) => {
    await db.query(`DELETE FROM automations WHERE id = $1`, [id(req)]);
    res.json({ ok: true });
  }));

  // ---------- forms ----------
  const formBody = z.object({
    name: text(150).min(1), kind: z.enum(['form', 'survey']).default('form'), intro: text(1000).default(''), tag: text(40).default(''), ask_consent: z.boolean().default(true), thank_you: text(500).default('Thank you. We will be in touch soon.'),
    fields: z.array(z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/), label: text(200).min(1), type: z.enum(['text', 'long', 'email', 'phone', 'choice']), required: z.boolean().default(false), options: z.array(text(200).min(1)).max(30).optional() })).min(1).max(40),
  }).superRefine((f, c) => {
    if (!f.fields.some((x) => (x.type === 'email' || x.type === 'phone') && x.required)) c.addIssue({ code: 'custom', message: 'make the email or phone question required, so you can tell who answered' });
    if (new Set(f.fields.map((x) => x.key)).size !== f.fields.length) c.addIssue({ code: 'custom', message: 'two questions have the same name' });
    if (f.fields.some((x) => x.type === 'choice' && !x.options?.length)) c.addIssue({ code: 'custom', message: 'add answers to the multiple-choice question' });
  });
  r.get('/forms', wrap(async (_req, res) => res.json(await db.query(`SELECT f.*, count(s.id)::int AS submissions FROM forms f LEFT JOIN form_submissions s ON s.form_id = f.id GROUP BY f.id ORDER BY f.id DESC`))));
  r.get('/forms/:id/submissions', wrap(async (req, res) => res.json(await db.query(`SELECT s.*, c.first_name, c.last_name FROM form_submissions s LEFT JOIN contacts c ON c.id = s.contact_id WHERE s.form_id = $1 ORDER BY s.id DESC LIMIT 200`, [id(req)]))));
  r.post('/forms', wrap(async (req, res) => {
    const b = formBody.parse(req.body);
    res.json(await one(`INSERT INTO forms(name, slug, kind, intro, fields, tag, ask_consent, thank_you) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8) RETURNING *`, [b.name, await freeSlug('forms', b.name), b.kind, b.intro, JSON.stringify(b.fields), cleanTag(b.tag), b.ask_consent, b.thank_you]));
  }));
  r.put('/forms/:id', wrap(async (req, res) => {
    const b = formBody.parse(req.body);
    res.json(await one(`UPDATE forms SET name = $2, kind = $3, intro = $4, fields = $5::jsonb, tag = $6, ask_consent = $7, thank_you = $8 WHERE id = $1 RETURNING *`, [id(req), b.name, b.kind, b.intro, JSON.stringify(b.fields), cleanTag(b.tag), b.ask_consent, b.thank_you]));
  }));
  r.delete('/forms/:id', wrap(async (req, res) => {
    await db.query(`DELETE FROM forms WHERE id = $1`, [id(req)]);
    res.json({ ok: true });
  }));

  // ---------- booking ----------
  const pageBody = z.object({
    name: text(150).min(1), intro: text(1000).default(''), duration: z.number().int().min(5).max(480), buffer: z.number().int().min(0).max(240), notice_hours: z.number().int().min(0).max(720), days_ahead: z.number().int().min(1).max(90),
    timezone: tz, days: z.array(z.number().int().min(0).max(6)).min(1), start_time: HHMM, end_time: HHMM, active: z.boolean().default(true),
  }).refine((p) => p.start_time < p.end_time, 'the day must end after it starts');
  const PAGE_COLS = ['name', 'intro', 'duration', 'buffer', 'notice_hours', 'days_ahead', 'timezone', 'days', 'start_time', 'end_time', 'active'] as const;
  r.get('/booking-pages', wrap(async (_req, res) => res.json(await db.query(`SELECT * FROM booking_pages ORDER BY id`))));
  r.post('/booking-pages', wrap(async (req, res) => {
    const b = pageBody.parse(req.body);
    res.json(await one(`INSERT INTO booking_pages(${PAGE_COLS.join(', ')}, slug) VALUES (${PAGE_COLS.map((_, i) => `$${i + 1}`).join(', ')}, $12) RETURNING *`, [...PAGE_COLS.map((k) => b[k]), await freeSlug('booking_pages', b.name)]));
  }));
  r.put('/booking-pages/:id', wrap(async (req, res) => {
    const b = pageBody.parse(req.body);
    res.json(await one(`UPDATE booking_pages SET ${PAGE_COLS.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [id(req), ...PAGE_COLS.map((k) => b[k])]));
  }));
  r.get('/appointments', wrap(async (req, res) => {
    const from = req.query.from ? new Date(String(req.query.from)) : new Date(ctx.now().getTime() - 86400000);
    const to = req.query.to ? new Date(String(req.query.to)) : new Date(ctx.now().getTime() + 90 * 86400000);
    if (Number.isNaN(+from) || Number.isNaN(+to)) throw new CrmError('Bad date');
    res.json(await db.query(`SELECT a.*, c.first_name, c.last_name, c.phone, c.email FROM appointments a JOIN contacts c ON c.id = a.contact_id WHERE a.starts_at BETWEEN $1 AND $2 ORDER BY a.starts_at`, [from, to]));
  }));
  r.post('/appointments', wrap(async (req, res) => {
    const b = z.object({ contact_id: z.number().int(), title: text(200).min(1), starts_at: z.string().datetime({ offset: true }), minutes: z.number().int().min(5).max(480), notes: text(2000).optional() }).parse(req.body);
    await one(`SELECT id FROM contacts WHERE id = $1`, [b.contact_id]);
    res.json(await createAppointment(ctx, { contactId: b.contact_id, start: new Date(b.starts_at), minutes: b.minutes, title: b.title, notes: b.notes }));
  }));
  r.post('/appointments/:id/cancel', wrap(async (req, res) => {
    await cancelAppointment(ctx, id(req));
    res.json({ ok: true });
  }));

  // ---------- settings ----------
  const settingsBody = z.object({
    business_name: text(150), business_address: text(300), review_link: z.union([z.literal(''), z.string().url().startsWith('http')]), timezone: tz, text_start: HHMM, text_end: HHMM,
    mailbox_id: z.number().int().nullable(), missed_call_text: text(600), record_calls: z.boolean(), google_calendar: z.union([z.literal(''), z.string().email()]), review_message: text(600).min(1),
  }).partial();
  const settingsOut = async () => ({
    ...(await crmSettings(db)),
    status: { texting: phone(ctx).live, numbers: config.twilioNumbers, twilio_ready: !!(config.twilioSid && config.twilioToken && config.twilioNumbers.length), my_phone: !!config.myPhone, google: !!ctx.calendar, social: socialReady(), public_url: config.publicUrl },
  });
  r.get('/settings', wrap(async (_req, res) => res.json(await settingsOut())));
  r.put('/settings', wrap(async (req, res) => {
    const next = { ...CRM_DEFAULTS, ...(await crmSettings(db)), ...settingsBody.parse(req.body) };
    if (next.text_start >= next.text_end) throw new CrmError('Texting hours must end after they start');
    if (next.google_calendar && ctx.calendar) {
      try {
        await ctx.calendar.busy(next.google_calendar, ctx.now(), new Date(ctx.now().getTime() + 86400000));
      } catch (err: any) {
        throw new CrmError(`Could not open that Google Calendar. Check the calendar step in CRM-SETUP.md. (${err.message})`);
      }
    }
    await db.query(`INSERT INTO settings(key, value) VALUES ('crm', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(next)]);
    res.json(await settingsOut());
  }));

  r.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof CrmError) return res.status(err.code === 'not_found' ? 404 : 400).json({ error: err.message, code: err.code });
    next(err);
  });
  return r;
}
