import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import type { Ctx } from '../engine/context.js';
import { logEvent } from '../engine/context.js';
import {
  NEWSLETTER_DEFAULTS, getNewsletterSettings, saveNewsletterSettings, addSubscriber, cleanTags, unsubscribe, audienceCount,
  startIssue, renderIssue, sendNow, issueStats, uniqueSlug,
} from '../engine/newsletter.js';
import { isValidSyntax, normalizeEmail } from '../lib/verify.js';
import { mdLinks } from '../lib/markdown.js';

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

const SAMPLE = { first_name: 'Alex', last_name: 'Morgan', email: 'alex@example.com' };

export function newsletterApi(ctx: Ctx) {
  const r = Router();
  const db = ctx.db;

  /** Things that must be fixed before anything can be sent. */
  async function problems() {
    const s = await getNewsletterSettings(db);
    const out: string[] = [];
    const mbs = s.mailbox_ids.length ? await db.query(`SELECT id, email, status FROM mailboxes WHERE id = ANY($1::int[])`, [s.mailbox_ids]) : [];
    if (!mbs.length) out.push('Choose a sending mailbox in Settings.');
    else if (!mbs.some((m: any) => m.status === 'active')) out.push('The newsletter mailbox is paused or has an error. Fix it on the Mailboxes page.');
    if (!s.name.trim()) out.push('Give the newsletter a name in Settings.');
    return out;
  }

  // ---------- overview ----------
  r.get('/overview', wrap(async (_req, res) => {
    const s = await getNewsletterSettings(db);
    const d30 = new Date(Date.now() - 30 * 86400000);
    const [counts] = await db.query(
      `SELECT count(*) FILTER (WHERE status = 'active')::int AS active,
              count(*) FILTER (WHERE status = 'pending')::int AS pending,
              count(*) FILTER (WHERE status = 'unsubscribed')::int AS unsubscribed,
              count(*) FILTER (WHERE status = 'bounced')::int AS bounced,
              count(*) FILTER (WHERE status = 'active' AND created_at > $1)::int AS new_30d,
              count(*) FILTER (WHERE status = 'unsubscribed' AND unsubscribed_at > $1)::int AS unsubscribed_30d
         FROM subscribers`,
      [d30],
    );
    const growth = await db.query(
      `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, count(*)::int AS n FROM subscribers WHERE created_at > $1 AND status <> 'pending' GROUP BY 1 ORDER BY 1`,
      [d30],
    );
    const [rates] = await db.query(
      `SELECT count(*) FILTER (WHERE ns.status IN ('sent','bounced'))::int AS sent,
              count(*) FILTER (WHERE ns.opened_at IS NOT NULL)::int AS opened,
              count(*) FILTER (WHERE ns.clicked_at IS NOT NULL)::int AS clicked
         FROM newsletter_sends ns WHERE ns.kind = 'issue' AND ns.created_at > $1`,
      [new Date(Date.now() - 90 * 86400000)],
    );
    res.json({ settings: s, counts, growth, rates, problems: await problems(), publicUrl: ctx.publicUrl });
  }));

  // ---------- settings ----------
  const settingsSchema = z.object({
    name: z.string().trim().min(1).max(80),
    description: z.string().max(300),
    from_name: z.string().max(80),
    mailbox_ids: z.array(z.number().int()).max(20),
    reply_to: z.string().max(200).refine((v) => !v || isValidSyntax(v), 'not a valid email address'),
    accent: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'use a colour like #1a6faf'),
    logo_url: z.string().max(500).refine((v) => !v || /^https:\/\//.test(v), 'must start with https://'),
    address: z.string().max(200),
    double_opt_in: z.boolean(),
    welcome_enabled: z.boolean(),
    welcome_subject: z.string().trim().min(1).max(200),
    welcome_body: z.string().min(1).max(20000),
    per_minute: z.number().int().min(1).max(60),
    daily_per_mailbox: z.number().int().min(1).max(1900),
    track_opens: z.boolean(),
    track_clicks: z.boolean(),
    archive_enabled: z.boolean(),
  }).partial();

  r.get('/settings', wrap(async (_req, res) => {
    const mailboxes = await db.query(
      `SELECT mb.id, mb.email, mb.from_name, mb.status,
              (SELECT count(*)::int FROM campaign_mailboxes cm JOIN campaigns c ON c.id = cm.campaign_id WHERE cm.mailbox_id = mb.id AND c.status = 'running') AS running_campaigns
         FROM mailboxes mb ORDER BY mb.email`,
    );
    res.json({ settings: await getNewsletterSettings(db), defaults: NEWSLETTER_DEFAULTS, mailboxes, publicUrl: ctx.publicUrl });
  }));
  r.put('/settings', wrap(async (req, res) => {
    const patch = settingsSchema.parse(req.body);
    if (patch.mailbox_ids) {
      const known = await db.query(`SELECT id FROM mailboxes WHERE id = ANY($1::int[])`, [patch.mailbox_ids]);
      patch.mailbox_ids = known.map((m: any) => m.id);
    }
    res.json({ settings: await saveNewsletterSettings(db, patch) });
  }));

  // ---------- subscribers ----------
  r.get('/subscribers', wrap(async (req, res) => {
    const search = req.query.q ? `%${String(req.query.q).toLowerCase()}%` : null;
    const status = ['active', 'pending', 'unsubscribed', 'bounced'].includes(String(req.query.status)) ? String(req.query.status) : null;
    const tag = req.query.tag ? String(req.query.tag) : null;
    const where = `($1::text IS NULL OR email LIKE $1 OR lower(first_name || ' ' || last_name) LIKE $1) AND ($2::text IS NULL OR status = $2) AND ($3::text IS NULL OR $3 = ANY(tags))`;
    if (req.query.format === 'csv') {
      const rows = await db.query(`SELECT email, first_name, last_name, status, source, tags, created_at FROM subscribers WHERE ${where} ORDER BY id`, [search, status, tag]);
      const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`;
      const csv = ['email,first_name,last_name,status,source,tags,subscribed_at', ...rows.map((s: any) => [s.email, s.first_name, s.last_name, s.status, s.source, s.tags.join(' '), new Date(s.created_at).toISOString()].map(cell).join(','))].join('\n');
      return res.json({ csv, count: rows.length });
    }
    const page = Math.max(0, Number(req.query.page) || 0);
    const rows = await db.query(
      `SELECT s.*,
              (SELECT count(*)::int FROM newsletter_sends ns WHERE ns.subscriber_id = s.id AND ns.kind = 'issue' AND ns.status IN ('sent','bounced')) AS received,
              (SELECT count(*)::int FROM newsletter_sends ns WHERE ns.subscriber_id = s.id AND ns.kind = 'issue' AND ns.opened_at IS NOT NULL) AS opened
         FROM subscribers s WHERE ${where} ORDER BY s.id DESC LIMIT 100 OFFSET $4`,
      [search, status, tag, page * 100],
    );
    const [{ n }] = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM subscribers WHERE ${where}`, [search, status, tag]);
    res.json({ rows, total: n, page });
  }));

  r.get('/tags', wrap(async (_req, res) => {
    res.json(await db.query(`SELECT t AS tag, count(*)::int AS n FROM subscribers, unnest(tags) AS t WHERE status = 'active' GROUP BY t ORDER BY n DESC, t LIMIT 200`));
  }));

  r.get('/audience', wrap(async (req, res) => {
    res.json({ count: await audienceCount(db, req.query.tag ? String(req.query.tag) : null) });
  }));

  const importSchema = z.object({
    subscribers: z.array(z.object({ email: z.string(), first_name: z.string().optional(), last_name: z.string().optional(), tags: z.array(z.string()).optional() })).min(1).max(50000),
    tags: z.array(z.string()).optional(),
    welcome: z.boolean().optional(),
    confirmed_opt_in: z.literal(true, { message: 'Confirm that these people asked to receive your emails.' }),
  });
  r.post('/subscribers', wrap(async (req, res) => {
    const body = importSchema.parse(req.body);
    const extra = cleanTags(body.tags);
    const out = { added: 0, exists: 0, invalid: 0, blocked: 0 };
    const single = body.subscribers.length === 1;
    for (const s of body.subscribers) {
      const result = await addSubscriber(ctx, { ...s, tags: [...(s.tags || []), ...extra] }, { source: single ? 'manual' : 'import', welcome: !!body.welcome });
      if (result === 'added' || result === 'resubscribed' || result === 'pending') out.added++;
      else out[result]++;
    }
    if (out.added) await logEvent(db, 'info', 'newsletter', `${out.added} newsletter subscriber${out.added === 1 ? '' : 's'} added`);
    res.json(out);
  }));

  r.put('/subscribers/:id', wrap(async (req, res) => {
    const body = z.object({ first_name: z.string().max(80).optional(), last_name: z.string().max(80).optional(), tags: z.array(z.string()).optional(), status: z.enum(['active', 'unsubscribed']).optional() }).parse(req.body);
    const id = Number(req.params.id);
    const cur = (await db.query(`SELECT * FROM subscribers WHERE id = $1`, [id]))[0];
    if (!cur) return res.status(404).json({ error: 'Subscriber not found' });
    if (body.status === 'unsubscribed') await unsubscribe(ctx, id, null);
    if (body.status === 'active' && cur.status !== 'active') {
      if (cur.status === 'unsubscribed') return res.status(400).json({ error: 'This person unsubscribed. Only they can sign up again, through the sign-up form.' });
      await db.query(`UPDATE subscribers SET status = 'active', confirmed_at = COALESCE(confirmed_at, now()) WHERE id = $1`, [id]);
    }
    await db.query(`UPDATE subscribers SET first_name = COALESCE($2, first_name), last_name = COALESCE($3, last_name), tags = COALESCE($4::text[], tags) WHERE id = $1`, [
      id, body.first_name ?? null, body.last_name ?? null, body.tags ? cleanTags(body.tags) : null,
    ]);
    res.json((await db.query(`SELECT * FROM subscribers WHERE id = $1`, [id]))[0]);
  }));

  r.delete('/subscribers/:id', wrap(async (req, res) => {
    await db.query(`DELETE FROM subscribers WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  }));

  // ---------- issues ----------
  r.get('/issues', wrap(async (_req, res) => {
    const rows = await db.query(`SELECT id, subject, preview_text, status, audience_tag, scheduled_at, started_at, completed_at, slug, published, created_at, updated_at FROM newsletter_issues ORDER BY COALESCE(started_at, scheduled_at, updated_at) DESC LIMIT 200`);
    const stats = await issueStats(db, rows.map((i: any) => i.id));
    res.json(rows.map((i: any) => ({ ...i, stats: stats.get(i.id) })));
  }));

  r.post('/issues', wrap(async (req, res) => {
    const subject = String(req.body?.subject || '').trim().slice(0, 200);
    const body = typeof req.body?.body === 'string' ? req.body.body.slice(0, 200000) : STARTER;
    res.json((await db.query(`INSERT INTO newsletter_issues(subject, preview_text, body) VALUES ($1,$2,$3) RETURNING *`, [subject, String(req.body?.preview_text || '').slice(0, 200), body]))[0]);
  }));

  const getIssue = async (id: unknown) => (await db.query(`SELECT * FROM newsletter_issues WHERE id = $1`, [Number(id)]))[0];

  r.get('/issues/:id', wrap(async (req, res) => {
    const issue = await getIssue(req.params.id);
    if (!issue) return res.status(404).json({ error: 'Issue not found' });
    const stats = (await issueStats(db, [issue.id])).get(issue.id);
    const clicks = await db.query(`SELECT url, count(*)::int AS clicks, count(DISTINCT send_id)::int AS people FROM newsletter_clicks WHERE issue_id = $1 GROUP BY url ORDER BY people DESC, clicks DESC LIMIT 50`, [issue.id]);
    const s = await getNewsletterSettings(db);
    res.json({
      issue, stats, clicks, links: mdLinks(issue.body),
      audience: await audienceCount(db, issue.audience_tag),
      problems: await problems(),
      webUrl: issue.slug ? `${ctx.publicUrl}/n/p/${issue.slug}` : null,
      pace: { per_minute: s.per_minute, daily_per_mailbox: s.daily_per_mailbox, mailboxes: s.mailbox_ids.length },
    });
  }));

  r.put('/issues/:id', wrap(async (req, res) => {
    const issue = await getIssue(req.params.id);
    if (!issue) return res.status(404).json({ error: 'Issue not found' });
    const body = z.object({
      subject: z.string().max(200).optional(), preview_text: z.string().max(200).optional(), body: z.string().max(200000).optional(),
      audience_tag: z.string().max(40).nullable().optional(), published: z.boolean().optional(),
    }).parse(req.body);
    const contentEdit = body.subject !== undefined || body.preview_text !== undefined || body.body !== undefined || body.audience_tag !== undefined;
    if (contentEdit && issue.status !== 'draft') return res.status(400).json({ error: issue.status === 'scheduled' ? 'Cancel the schedule before editing this issue.' : 'This issue has already gone out and can no longer be edited.' });
    res.json((await db.query(
      `UPDATE newsletter_issues SET subject = COALESCE($2, subject), preview_text = COALESCE($3, preview_text), body = COALESCE($4, body),
              audience_tag = CASE WHEN $5 THEN $6 ELSE audience_tag END, published = COALESCE($7, published), updated_at = now()
        WHERE id = $1 RETURNING *`,
      [issue.id, body.subject?.trim() ?? null, body.preview_text ?? null, body.body ?? null, body.audience_tag !== undefined, body.audience_tag || null, body.published ?? null],
    ))[0]);
  }));

  r.delete('/issues/:id', wrap(async (req, res) => {
    const issue = await getIssue(req.params.id);
    if (issue?.status === 'sending') return res.status(400).json({ error: 'Pause this issue before deleting it.' });
    await db.query(`DELETE FROM newsletter_issues WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  }));

  r.post('/issues/:id/duplicate', wrap(async (req, res) => {
    const issue = await getIssue(req.params.id);
    if (!issue) return res.status(404).json({ error: 'Issue not found' });
    res.json((await db.query(`INSERT INTO newsletter_issues(subject, preview_text, body, audience_tag) VALUES ($1,$2,$3,$4) RETURNING *`, [`${issue.subject} (copy)`.slice(0, 200), issue.preview_text, issue.body, issue.audience_tag]))[0]);
  }));

  // Renders whatever is in the editor right now (saved or not), as a sample subscriber sees it
  r.post('/preview', wrap(async (req, res) => {
    const body = z.object({ subject: z.string().max(200).default(''), preview_text: z.string().max(200).default(''), body: z.string().max(200000).default(''), welcome: z.boolean().optional() }).parse(req.body);
    const s = await getNewsletterSettings(db);
    const mail = renderIssue(ctx, s, body, SAMPLE, null);
    res.json({ subject: mail.subject, html: mail.html, text: mail.text });
  }));

  r.post('/issues/:id/test', wrap(async (req, res) => {
    const issue = await getIssue(req.params.id);
    if (!issue) return res.status(404).json({ error: 'Issue not found' });
    const to = normalizeEmail(String(req.body?.to || ''));
    if (!isValidSyntax(to)) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (!issue.subject.trim() || !issue.body.trim()) return res.status(400).json({ error: 'Add a subject and some content first.' });
    const s = await getNewsletterSettings(db);
    const mail = renderIssue(ctx, s, issue, { ...SAMPLE, email: to }, null);
    const from = await sendNow(ctx, s, to, { ...mail, subject: `[TEST] ${mail.subject}` });
    res.json({ ok: true, from });
  }));

  r.post('/issues/:id/send', wrap(async (req, res) => {
    const issue = await getIssue(req.params.id);
    if (!issue) return res.status(404).json({ error: 'Issue not found' });
    if (issue.status !== 'draft') return res.status(400).json({ error: `This issue is already ${issue.status}.` });
    const errors = await problems();
    if (!issue.subject.trim()) errors.push('Add a subject line.');
    if (!issue.body.trim()) errors.push('The issue is empty.');
    const audience = await audienceCount(db, issue.audience_tag);
    if (!audience) errors.push(issue.audience_tag ? `No active subscribers have the tag "${issue.audience_tag}".` : 'You have no active subscribers yet.');
    if (errors.length) return res.status(400).json({ error: errors.join(' ') });
    const when = req.body?.scheduled_at ? new Date(req.body.scheduled_at) : null;
    if (when && (isNaN(when.getTime()) || when.getTime() < Date.now() - 60000)) return res.status(400).json({ error: 'Pick a time in the future.' });
    const slug = issue.slug || (await uniqueSlug(db, issue.subject, issue.id));
    if (when) {
      await db.query(`UPDATE newsletter_issues SET status = 'scheduled', scheduled_at = $2, slug = $3, updated_at = now() WHERE id = $1`, [issue.id, when, slug]);
      await logEvent(db, 'info', 'newsletter', `Newsletter "${issue.subject}" scheduled for ${when.toISOString()}`);
      return res.json({ ok: true, scheduled_at: when, audience });
    }
    await db.query(`UPDATE newsletter_issues SET slug = $2, scheduled_at = now() WHERE id = $1`, [issue.id, slug]);
    res.json({ ok: true, queued: await startIssue(ctx, issue.id), audience });
  }));

  r.post('/issues/:id/unschedule', wrap(async (req, res) => {
    const out = await db.query(`UPDATE newsletter_issues SET status = 'draft', scheduled_at = NULL, updated_at = now() WHERE id = $1 AND status = 'scheduled' RETURNING id`, [req.params.id]);
    if (!out.length) return res.status(400).json({ error: 'This issue is not scheduled.' });
    res.json({ ok: true });
  }));
  r.post('/issues/:id/pause', wrap(async (req, res) => {
    const out = await db.query(`UPDATE newsletter_issues SET status = 'paused', updated_at = now() WHERE id = $1 AND status = 'sending' RETURNING id`, [req.params.id]);
    if (!out.length) return res.status(400).json({ error: 'This issue is not sending.' });
    res.json({ ok: true });
  }));
  r.post('/issues/:id/resume', wrap(async (req, res) => {
    const out = await db.query(`UPDATE newsletter_issues SET status = 'sending', updated_at = now() WHERE id = $1 AND status = 'paused' RETURNING id`, [req.params.id]);
    if (!out.length) return res.status(400).json({ error: 'This issue is not paused.' });
    res.json({ ok: true });
  }));

  r.get('/issues/:id/recipients', wrap(async (req, res) => {
    const f = String(req.query.filter || 'all');
    const cond = f === 'opened' ? 'ns.opened_at IS NOT NULL' : f === 'clicked' ? 'ns.clicked_at IS NOT NULL' : f === 'not_opened' ? `ns.status = 'sent' AND ns.opened_at IS NULL` : f === 'problems' ? `ns.status IN ('bounced','failed','skipped')` : 'TRUE';
    res.json(await db.query(
      `SELECT ns.id, ns.status, ns.error, ns.sent_at, ns.opened_at, ns.open_count, ns.clicked_at, ns.click_count, s.email, s.first_name, s.last_name
         FROM newsletter_sends ns JOIN subscribers s ON s.id = ns.subscriber_id WHERE ns.issue_id = $1 AND ${cond} ORDER BY ns.id LIMIT 500`,
      [req.params.id],
    ));
  }));

  return r;
}

const STARTER = `Hi {{first_name|there}},

Open with one or two lines about what this issue covers and why it matters to the reader.

## The main idea

Write the main part here. Short paragraphs read best in email.

- A point worth remembering
- Another point
- A third point

[[Read the full story|https://example.com]]

---

That's it for this week. Hit reply and tell me what you'd like to see next.
`;
