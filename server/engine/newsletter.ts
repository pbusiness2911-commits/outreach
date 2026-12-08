// Newsletter: subscribers, issues and a paced sender. Kept apart from cold outreach: its own tables, its own
// unsubscribe list and its own sending pace, so neither side can disturb the other.
import type { Queryable } from '../db/db.js';
import { Ctx, logEvent, isSuppressed } from './context.js';
import { fillVariables, escapeHtml } from '../lib/render.js';
import { mdToHtml, mdToText, EMAIL_FONT } from '../lib/markdown.js';
import { buildMime, newMessageId } from '../lib/mime.js';
import { GmailError } from '../lib/gmail.js';
import { makeToken, signValue } from '../lib/tokens.js';
import { normalizeEmail, isValidSyntax } from '../lib/verify.js';
import { bouncedAddress, isHardBounce } from '../lib/classify.js';

export const NEWSLETTER_DEFAULTS = {
  name: 'Conversion Labs Newsletter',
  description: 'Practical ideas for getting more booked jobs, in your inbox.',
  from_name: 'Conversion Labs',
  mailbox_ids: [] as number[],
  reply_to: '',
  accent: '#1a6faf',
  logo_url: '',
  address: '',
  double_opt_in: false,
  welcome_enabled: true,
  welcome_subject: 'Welcome to {{newsletter}}',
  welcome_body:
    "Hi {{first_name|there}},\n\nThanks for subscribing to **{{newsletter}}**. You're on the list, and the next issue will land in your inbox soon.\n\nIf you ever have a question, just reply to this email.",
  per_minute: 6,
  daily_per_mailbox: 300,
  track_opens: true,
  track_clicks: true,
  archive_enabled: true,
};
export type NewsletterSettings = typeof NEWSLETTER_DEFAULTS;

export async function getNewsletterSettings(q: Queryable): Promise<NewsletterSettings> {
  const r = await q.query<{ value: Partial<NewsletterSettings> }>(`SELECT value FROM settings WHERE key = 'newsletter'`);
  return { ...NEWSLETTER_DEFAULTS, ...(r[0]?.value || {}) };
}

export async function saveNewsletterSettings(q: Queryable, patch: Partial<NewsletterSettings>) {
  const next = { ...(await getNewsletterSettings(q)), ...patch };
  await q.query(`INSERT INTO settings(key, value) VALUES ('newsletter', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(next)]);
  return next;
}

// ---------- subscribers ----------

export type AddResult = 'added' | 'resubscribed' | 'exists' | 'invalid' | 'blocked' | 'pending';

/**
 * Adds one person. "form" sign-ups may come back after unsubscribing (they asked to) and get the welcome or
 * confirmation email; imports never bring back someone who unsubscribed or bounced.
 */
export async function addSubscriber(
  ctx: Ctx,
  input: { email: string; first_name?: string; last_name?: string; tags?: string[] },
  opts: { source: 'manual' | 'import' | 'form'; welcome?: boolean },
): Promise<AddResult> {
  const email = normalizeEmail(input.email || '');
  if (!isValidSyntax(email)) return 'invalid';
  if (await isSuppressed(ctx.db, email)) return 'blocked';
  const s = await getNewsletterSettings(ctx.db);
  const now = ctx.now();
  const tags = cleanTags(input.tags);
  const first = (input.first_name || '').trim().slice(0, 80);
  const last = (input.last_name || '').trim().slice(0, 80);
  const needsConfirm = opts.source === 'form' && s.double_opt_in;
  const existing = (await ctx.db.query(`SELECT * FROM subscribers WHERE email = $1`, [email]))[0];

  if (existing) {
    const mergeTags = `ARRAY(SELECT DISTINCT unnest(tags || $2::text[]))`;
    if (existing.status === 'active') {
      await ctx.db.query(
        `UPDATE subscribers SET tags = ${mergeTags}, first_name = CASE WHEN first_name = '' THEN $3 ELSE first_name END, last_name = CASE WHEN last_name = '' THEN $4 ELSE last_name END WHERE id = $1`,
        [existing.id, tags, first, last],
      );
      return 'exists';
    }
    if (opts.source !== 'form') {
      if (existing.status !== 'pending') return 'blocked'; // unsubscribed or bounced: only they can come back
      await ctx.db.query(`UPDATE subscribers SET status = 'active', confirmed_at = $2, tags = ${mergeTags.replace('$2', '$3')} WHERE id = $1`, [existing.id, now, tags]);
      return 'added';
    }
    if (existing.status === 'bounced') return 'blocked';
    await ctx.db.query(
      `UPDATE subscribers SET status = $2, unsubscribed_at = NULL, unsubscribed_issue_id = NULL, confirmed_at = $3,
              tags = ARRAY(SELECT DISTINCT unnest(tags || $4::text[])), first_name = CASE WHEN $5 <> '' THEN $5 ELSE first_name END
        WHERE id = $1`,
      [existing.id, needsConfirm ? 'pending' : 'active', needsConfirm ? null : now, tags, first],
    );
    await queueTransactional(ctx, existing.id, needsConfirm ? 'confirm' : s.welcome_enabled ? 'welcome' : null);
    return needsConfirm ? 'pending' : 'resubscribed';
  }

  const row = (
    await ctx.db.query(
      `INSERT INTO subscribers(email, first_name, last_name, status, source, tags, confirmed_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [email, first, last, needsConfirm ? 'pending' : 'active', opts.source, tags, needsConfirm ? null : now, now],
    )
  )[0];
  if (needsConfirm) await queueTransactional(ctx, row.id, 'confirm');
  else if (opts.welcome && s.welcome_enabled) await queueTransactional(ctx, row.id, 'welcome');
  return needsConfirm ? 'pending' : 'added';
}

export function cleanTags(tags?: string[] | null): string[] {
  return [...new Set((tags || []).map((t) => String(t).trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 20);
}

async function queueTransactional(ctx: Ctx, subscriberId: number, kind: 'welcome' | 'confirm' | null) {
  if (!kind) return;
  await ctx.db.query(`INSERT INTO newsletter_sends(kind, subscriber_id, created_at) VALUES ($1,$2,$3)`, [kind, subscriberId, ctx.now()]);
}

/** Confirmation link clicked: the person is now a subscriber. */
export async function confirmSubscriber(ctx: Ctx, subscriberId: number) {
  const r = await ctx.db.query(`UPDATE subscribers SET status = 'active', confirmed_at = $2 WHERE id = $1 AND status = 'pending' RETURNING id`, [subscriberId, ctx.now()]);
  if (r.length && (await getNewsletterSettings(ctx.db)).welcome_enabled) await queueTransactional(ctx, subscriberId, 'welcome');
  return r.length > 0;
}

export async function unsubscribe(ctx: Ctx, subscriberId: number, issueId: number | null) {
  const r = await ctx.db.query(
    `UPDATE subscribers SET status = 'unsubscribed', unsubscribed_at = $2, unsubscribed_issue_id = $3 WHERE id = $1 AND status <> 'unsubscribed' RETURNING email`,
    [subscriberId, ctx.now(), issueId],
  );
  if (r.length) await logEvent(ctx.db, 'info', 'newsletter', `${r[0].email} unsubscribed from the newsletter`);
  return r.length > 0;
}

// ---------- issues ----------

export async function uniqueSlug(q: Queryable, subject: string, issueId: number) {
  const base = subject.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'issue';
  for (let n = 0; n < 50; n++) {
    const slug = n ? `${base}-${n + 1}` : base;
    if (!(await q.query(`SELECT 1 FROM newsletter_issues WHERE slug = $1 AND id <> $2`, [slug, issueId])).length) return slug;
  }
  return `${base}-${issueId}`;
}

export async function audienceCount(q: Queryable, tag: string | null) {
  return (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM subscribers WHERE status = 'active' AND ($1::text IS NULL OR $1 = ANY(tags))`, [tag || null]))[0].n;
}

/** Puts one email per active subscriber in the queue. Safe to run twice: nobody is queued a second time. */
export async function startIssue(ctx: Ctx, issueId: number) {
  const issue = (await ctx.db.query(`SELECT * FROM newsletter_issues WHERE id = $1`, [issueId]))[0];
  if (!issue || !['scheduled', 'draft'].includes(issue.status)) return 0;
  const now = ctx.now();
  const rows = await ctx.db.tx(async (q) => {
    const slug = issue.slug || (await uniqueSlug(q, issue.subject, issue.id));
    await q.query(`UPDATE newsletter_issues SET status = 'sending', started_at = $2, slug = $3, updated_at = $2 WHERE id = $1`, [issueId, now, slug]);
    return q.query(
      `INSERT INTO newsletter_sends(kind, issue_id, subscriber_id, created_at)
       SELECT 'issue', $1, s.id, $3 FROM subscribers s
        WHERE s.status = 'active' AND ($2::text IS NULL OR $2 = ANY(s.tags))
          AND NOT EXISTS (SELECT 1 FROM suppressions x WHERE x.value = s.email OR (x.kind = 'domain' AND x.value = split_part(s.email, '@', 2)))
       ON CONFLICT DO NOTHING RETURNING id`,
      [issueId, issue.audience_tag, now],
    );
  });
  await logEvent(ctx.db, 'info', 'newsletter', `Newsletter "${issue.subject}" started sending to ${rows.length} subscribers`);
  return rows.length;
}

// ---------- rendering ----------

const subjectLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

/** {{first_name}} with no fallback becomes empty instead of blocking the send. */
function fill(text: string, vars: Record<string, string>) {
  return fillVariables(text.replace(/\{\{\s*([^}|]+?)\s*\}\}/g, '{{$1|}}'), vars);
}

function subscriberVars(sub: any, s: NewsletterSettings) {
  return { first_name: sub.first_name || '', last_name: sub.last_name || '', email: sub.email || '', newsletter: s.name };
}

export function emailShell(
  s: NewsletterSettings,
  o: { content: string; preview?: string; unsubscribeUrl?: string; webUrl?: string; pixelUrl?: string; title: string; footerNote?: string },
) {
  const header = s.logo_url
    ? `<img src="${escapeHtml(s.logo_url)}" alt="${escapeHtml(s.name)}" height="40" style="display:block;height:40px;width:auto;border:0">`
    : `<div style="font-family:${EMAIL_FONT};font-size:20px;font-weight:700;color:#111827;letter-spacing:-0.2px">${escapeHtml(s.name)}</div>`;
  const links = [
    o.unsubscribeUrl && `<a href="${escapeHtml(o.unsubscribeUrl)}" style="color:#6b7280;text-decoration:underline">Unsubscribe</a>`,
    o.webUrl && `<a href="${escapeHtml(o.webUrl)}" style="color:#6b7280;text-decoration:underline">View in browser</a>`,
  ].filter(Boolean);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(o.title)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;-webkit-text-size-adjust:100%">
${o.preview ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escapeHtml(o.preview)}${'&#847;&zwnj;&nbsp;'.repeat(40)}</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f4f6"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
<tr><td style="background:#ffffff;border-radius:14px 14px 0 0;border-top:4px solid ${s.accent};padding:26px 24px 18px">${header}</td></tr>
<tr><td style="background:#ffffff;border-radius:0 0 14px 14px;padding:8px 24px 26px;font-family:${EMAIL_FONT}">
${o.content}
</td></tr>
<tr><td style="padding:20px 24px 8px;font-family:${EMAIL_FONT};font-size:12px;line-height:1.6;color:#6b7280;text-align:center">
${escapeHtml(o.footerNote ?? `You're receiving this because you subscribed to ${s.name}.`)}<br>
${links.join(' &nbsp;·&nbsp; ')}
${s.address ? `<br><span style="color:#9ca3af">${escapeHtml(s.address)}</span>` : ''}
</td></tr>
</table>
</td></tr></table>
${o.pixelUrl ? `<img src="${escapeHtml(o.pixelUrl)}" width="1" height="1" alt="" style="display:none">` : ''}
</body></html>`;
}

export interface Rendered {
  subject: string;
  text: string;
  html: string;
  unsubscribeUrl?: string;
}

/** The email exactly as one subscriber gets it. sendId is null for previews and tests (no tracking, no working unsubscribe). */
export function renderIssue(ctx: Ctx, s: NewsletterSettings, issue: { subject: string; preview_text?: string; body: string; slug?: string | null }, sub: any, sendId: number | null): Rendered {
  const vars = subscriberVars(sub, s);
  const md = fill(issue.body || '', vars);
  const unsubscribeUrl = sendId ? `${ctx.publicUrl}/n/u/${makeToken('nu', sendId)}` : `${ctx.publicUrl}/n/subscribe`;
  const webUrl = issue.slug && s.archive_enabled ? `${ctx.publicUrl}/n/p/${issue.slug}` : undefined;
  const link =
    sendId && s.track_clicks
      ? (url: string) => (url.startsWith(`${ctx.publicUrl}/n/`) ? url : `${ctx.publicUrl}/n/c/${makeToken('nc', sendId)}?u=${encodeURIComponent(url)}&s=${signValue(`${sendId}|${url}`)}`)
      : undefined;
  const subject = subjectLine(fill(issue.subject || '', vars));
  const html = emailShell(s, {
    title: subject,
    content: mdToHtml(md, { accent: s.accent, link }),
    preview: issue.preview_text ? fill(issue.preview_text, vars) : undefined,
    unsubscribeUrl,
    webUrl,
    pixelUrl: sendId && s.track_opens ? `${ctx.publicUrl}/n/o/${makeToken('no', sendId)}.gif` : undefined,
  });
  const text = `${mdToText(md)}\n\n--\nYou're receiving this because you subscribed to ${s.name}.\nUnsubscribe: ${unsubscribeUrl}${webUrl ? `\nView in browser: ${webUrl}` : ''}${s.address ? `\n${s.address}` : ''}`;
  return { subject, text, html, unsubscribeUrl: sendId ? unsubscribeUrl : undefined };
}

function renderWelcome(ctx: Ctx, s: NewsletterSettings, sub: any, sendId: number): Rendered {
  return renderIssue(ctx, { ...s, track_clicks: false, track_opens: false }, { subject: s.welcome_subject, body: s.welcome_body }, sub, sendId);
}

function renderConfirm(ctx: Ctx, s: NewsletterSettings, sub: any): Rendered {
  const url = `${ctx.publicUrl}/n/confirm/${makeToken('nk', sub.id)}`;
  const vars = subscriberVars(sub, s);
  const md = fill(`Hi {{first_name|there}},\n\nPlease confirm that you want to receive **{{newsletter}}**.\n\n[[Confirm my subscription|${url}]]\n\nIf you didn't ask for this, ignore this email and you won't hear from us again.`, vars);
  const subject = `Confirm your subscription to ${s.name}`;
  return {
    subject,
    text: mdToText(md),
    html: emailShell(s, { title: subject, content: mdToHtml(md, { accent: s.accent }), footerNote: `Someone entered this address on the ${s.name} sign-up form.` }),
  };
}

// ---------- sending ----------

// After a Gmail rate limit: mailbox id -> don't send before (ms). Kept per running app, so tests never share it.
const backoffs = new WeakMap<Ctx, Map<number, number>>();
function backoffFor(ctx: Ctx) {
  let m = backoffs.get(ctx);
  if (!m) backoffs.set(ctx, (m = new Map()));
  return m;
}

async function usedLast24h(ctx: Ctx, mailboxId: number) {
  return (
    await ctx.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM newsletter_sends WHERE mailbox_id = $1 AND status IN ('sent','sending','unknown','bounced') AND COALESCE(sent_at, claimed_at) > $2`,
      [mailboxId, new Date(ctx.now().getTime() - 86400000)],
    )
  )[0].n;
}

/** One pass: starts scheduled issues, then every newsletter mailbox sends a few emails (pace set in Newsletter settings). */
export async function newsletterTick(ctx: Ctx): Promise<number> {
  const db = ctx.db;
  const now = ctx.now();
  for (const i of await db.query(`SELECT id FROM newsletter_issues WHERE status = 'scheduled' AND scheduled_at <= $1 ORDER BY scheduled_at`, [now])) await startIssue(ctx, i.id);
  await reconcile(ctx);

  const s = await getNewsletterSettings(db);
  let sent = 0;
  if (s.mailbox_ids.length) {
    const mailboxes = await db.query(`SELECT * FROM mailboxes WHERE id = ANY($1::int[]) AND status = 'active' ORDER BY random()`, [s.mailbox_ids]);
    const perTick = Math.max(1, Math.round(s.per_minute / 3)); // the job runs every 20 seconds
    for (const mb of mailboxes) {
      if ((backoffFor(ctx).get(mb.id) ?? 0) > now.getTime()) continue;
      let room = Math.min(perTick, s.daily_per_mailbox - (await usedLast24h(ctx, mb.id)));
      while (room-- > 0) {
        const row = (
          await db.query(
            `UPDATE newsletter_sends SET status = 'sending', claimed_at = $1, mailbox_id = $2, error = NULL
              WHERE id = (SELECT ns.id FROM newsletter_sends ns LEFT JOIN newsletter_issues i ON i.id = ns.issue_id
                           WHERE ns.status = 'queued' AND (ns.issue_id IS NULL OR i.status = 'sending')
                           ORDER BY (ns.issue_id IS NULL) DESC, ns.id LIMIT 1)
              RETURNING *`,
            [now, mb.id],
          )
        )[0];
        if (!row) break;
        const result = await sendOne(ctx, s, mb, row);
        if (result === 'sent') sent++;
        if (result === 'stop') break;
      }
    }
  }
  await db.query(
    `UPDATE newsletter_issues SET status = 'sent', completed_at = $1, updated_at = $1
      WHERE status = 'sending' AND NOT EXISTS (SELECT 1 FROM newsletter_sends ns WHERE ns.issue_id = newsletter_issues.id AND ns.status IN ('queued','sending','unknown'))`,
    [now],
  );
  return sent;
}

async function sendOne(ctx: Ctx, s: NewsletterSettings, mb: any, row: any): Promise<'sent' | 'skipped' | 'failed' | 'stop'> {
  const db = ctx.db;
  const skip = async (why: string) => {
    await db.query(`UPDATE newsletter_sends SET status = 'skipped', error = $2, mailbox_id = NULL, claimed_at = NULL WHERE id = $1`, [row.id, why]);
    return 'skipped' as const;
  };
  const sub = (await db.query(`SELECT * FROM subscribers WHERE id = $1`, [row.subscriber_id]))[0];
  if (!sub) return skip('subscriber removed');
  if (sub.status !== (row.kind === 'confirm' ? 'pending' : 'active')) return skip(row.kind === 'confirm' ? 'already confirmed' : `subscriber is ${sub.status}`);
  if (await isSuppressed(db, sub.email)) return skip('on the do-not-contact list');

  let mail: Rendered;
  try {
    if (row.kind === 'issue') {
      const issue = (await db.query(`SELECT * FROM newsletter_issues WHERE id = $1`, [row.issue_id]))[0];
      mail = renderIssue(ctx, s, issue, sub, row.id);
    } else mail = row.kind === 'welcome' ? renderWelcome(ctx, s, sub, row.id) : renderConfirm(ctx, s, sub);
    if (!mail.subject) throw new Error('empty subject');
  } catch (err: any) {
    await db.query(`UPDATE newsletter_sends SET status = 'failed', error = $2 WHERE id = $1`, [row.id, String(err?.message || err).slice(0, 300)]);
    return 'failed';
  }

  // Message-ID is saved before sending, so a crash or timeout can be checked against Gmail instead of resent blindly
  const rfcId = newMessageId(mb.email);
  await db.query(`UPDATE newsletter_sends SET rfc_message_id = $2 WHERE id = $1`, [row.id, rfcId]);
  const raw = buildMime({
    fromEmail: mb.email, fromName: s.from_name || mb.from_name || s.name, to: sub.email,
    toName: [sub.first_name, sub.last_name].filter(Boolean).join(' ') || undefined,
    subject: mail.subject, text: mail.text, html: mail.html, messageId: rfcId,
    replyTo: isValidSyntax(s.reply_to) ? s.reply_to : null,
    unsubscribeUrl: mail.unsubscribeUrl, unsubscribeMailto: mail.unsubscribeUrl ? mb.email : null,
  });
  try {
    const r = await ctx.mail.send(mb.email, raw);
    await db.query(`UPDATE newsletter_sends SET status = 'sent', gmail_message_id = $2, sent_at = $3, error = NULL WHERE id = $1`, [row.id, r.id, ctx.now()]);
    return 'sent';
  } catch (err: any) {
    const requeue = () => db.query(`UPDATE newsletter_sends SET status = 'queued', mailbox_id = NULL, claimed_at = NULL, rfc_message_id = NULL WHERE id = $1`, [row.id]);
    if (err instanceof GmailError && err.status > 0) {
      // Google answered with an error: nothing went out
      if (err.authProblem) {
        await requeue();
        await db.query(`UPDATE mailboxes SET status = 'error', paused_reason = $2 WHERE id = $1`, [mb.id, `Gmail access problem: ${err.message}`]);
        await logEvent(db, 'error', 'mailbox', `Paused ${mb.email}: Gmail access problem (${err.message})`, { mailbox_id: mb.id });
        return 'stop';
      }
      if (err.retryable) {
        await requeue();
        backoffFor(ctx).set(mb.id, ctx.now().getTime() + 30 * 60000);
        await logEvent(db, 'warn', 'newsletter', `Gmail rate limit for ${mb.email}; newsletter sending from it waits 30 minutes`, { mailbox_id: mb.id });
        return 'stop';
      }
      await db.query(`UPDATE newsletter_sends SET status = 'failed', error = $2 WHERE id = $1`, [row.id, err.message.slice(0, 300)]);
      return 'failed';
    }
    // No answer: it may have gone out. reconcile() asks Gmail before anything else happens to this row.
    await db.query(`UPDATE newsletter_sends SET status = 'unknown', error = $2 WHERE id = $1`, [row.id, String(err?.message || err).slice(0, 300)]);
    return 'stop';
  }
}

/** Rows stuck mid-send (crash or timeout): ask Gmail whether the email really went out. */
async function reconcile(ctx: Ctx) {
  const now = ctx.now().getTime();
  const stuck = await ctx.db.query(
    `SELECT ns.*, mb.email AS mb_email FROM newsletter_sends ns LEFT JOIN mailboxes mb ON mb.id = ns.mailbox_id
      WHERE ns.status IN ('sending','unknown') AND ns.claimed_at < $1`,
    [new Date(now - 5 * 60000)],
  );
  for (const row of stuck) {
    const requeue = () => ctx.db.query(`UPDATE newsletter_sends SET status = 'queued', mailbox_id = NULL, claimed_at = NULL, rfc_message_id = NULL WHERE id = $1`, [row.id]);
    if (!row.rfc_message_id || !row.mb_email) {
      await requeue();
      continue;
    }
    let found: { id: string } | null;
    try {
      found = await ctx.mail.findByRfcId(row.mb_email, row.rfc_message_id);
    } catch {
      continue; // try again next time; the row stays parked
    }
    if (found) await ctx.db.query(`UPDATE newsletter_sends SET status = 'sent', gmail_message_id = $2, sent_at = claimed_at, error = NULL WHERE id = $1`, [row.id, found.id]);
    else if (new Date(row.claimed_at).getTime() < now - 15 * 60000) await requeue();
  }
}

/** Sends one email right now (test emails). Never tracked, never counted in stats. */
export async function sendNow(ctx: Ctx, s: NewsletterSettings, to: string, mail: Rendered) {
  const mb = (await ctx.db.query(`SELECT * FROM mailboxes WHERE id = ANY($1::int[]) AND status = 'active' ORDER BY id LIMIT 1`, [s.mailbox_ids]))[0];
  if (!mb) throw new Error('Choose a working sending mailbox in Newsletter settings first.');
  const raw = buildMime({
    fromEmail: mb.email, fromName: s.from_name || mb.from_name || s.name, to, subject: mail.subject, text: mail.text, html: mail.html,
    messageId: newMessageId(mb.email), replyTo: isValidSyntax(s.reply_to) ? s.reply_to : null,
  });
  await ctx.mail.send(mb.email, raw);
  return mb.email as string;
}

// ---------- inbox: bounces and "unsubscribe" emails ----------

/** Called for inbox mail that isn't part of a cold-outreach conversation. Returns true when it belonged to the newsletter. */
export async function handleNewsletterInbound(
  ctx: Ctx,
  mb: any,
  m: { headers: Record<string, string>; text: string },
  kind: string,
  from: string,
  subject: string,
): Promise<boolean> {
  if (kind === 'bounce') {
    const recent = await ctx.db.query(
      `SELECT ns.id, ns.subscriber_id, s.email FROM newsletter_sends ns JOIN subscribers s ON s.id = ns.subscriber_id
        WHERE ns.mailbox_id = $1 AND ns.status = 'sent' AND ns.sent_at > $2 ORDER BY ns.id DESC`,
      [mb.id, new Date(ctx.now().getTime() - 14 * 86400000)],
    );
    if (!recent.length) return false;
    const addr = bouncedAddress({ from, subject, text: m.text, headers: m.headers }, [...new Set(recent.map((r: any) => r.email as string))]);
    const hit = recent.find((r: any) => r.email === addr);
    if (!hit) return false;
    await ctx.db.query(`UPDATE newsletter_sends SET status = 'bounced', error = 'bounced' WHERE id = $1`, [hit.id]);
    if (isHardBounce(m.text)) {
      await ctx.db.query(`UPDATE subscribers SET status = 'bounced' WHERE id = $1 AND status IN ('active','pending')`, [hit.subscriber_id]);
      await logEvent(ctx.db, 'warn', 'newsletter', `Newsletter bounced for ${hit.email}; removed from the subscriber list`, { mailbox_id: mb.id });
    }
    return true;
  }
  // Gmail's and Apple Mail's "Unsubscribe" button can send an email with this subject instead of opening the link
  if (/^\s*unsubscribe\s*$/i.test(subject)) {
    const sub = (await ctx.db.query(`SELECT id FROM subscribers WHERE email = $1 AND status IN ('active','pending')`, [from]))[0];
    if (!sub) return false;
    const last = (await ctx.db.query(`SELECT issue_id FROM newsletter_sends WHERE subscriber_id = $1 AND mailbox_id = $2 ORDER BY id DESC LIMIT 1`, [sub.id, mb.id]))[0];
    if (!last) return false;
    await unsubscribe(ctx, sub.id, last.issue_id ?? null);
    return true;
  }
  return false;
}

// ---------- numbers ----------

export async function issueStats(q: Queryable, issueIds: number[]) {
  const out = new Map<number, any>();
  if (!issueIds.length) return out;
  const rows = await q.query(
    `SELECT issue_id,
            count(*)::int AS recipients,
            count(*) FILTER (WHERE status IN ('sent','bounced'))::int AS sent,
            count(*) FILTER (WHERE status = 'queued' OR status = 'sending' OR status = 'unknown')::int AS waiting,
            count(*) FILTER (WHERE status = 'bounced')::int AS bounced,
            count(*) FILTER (WHERE status = 'failed')::int AS failed,
            count(*) FILTER (WHERE status = 'skipped')::int AS skipped,
            count(*) FILTER (WHERE opened_at IS NOT NULL)::int AS opened,
            count(*) FILTER (WHERE clicked_at IS NOT NULL)::int AS clicked
       FROM newsletter_sends WHERE issue_id = ANY($1::int[]) GROUP BY issue_id`,
    [issueIds],
  );
  const unsubs = await q.query(`SELECT unsubscribed_issue_id AS issue_id, count(*)::int AS n FROM subscribers WHERE unsubscribed_issue_id = ANY($1::int[]) GROUP BY 1`, [issueIds]);
  for (const id of issueIds) out.set(id, { recipients: 0, sent: 0, waiting: 0, bounced: 0, failed: 0, skipped: 0, opened: 0, clicked: 0, unsubscribed: 0 });
  for (const r of rows) out.set(r.issue_id, { ...out.get(r.issue_id), ...r });
  for (const u of unsubs) out.get(u.issue_id).unsubscribed = u.n;
  return out;
}
