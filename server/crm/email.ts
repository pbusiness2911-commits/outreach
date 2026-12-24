import type { Ctx } from '../engine/context.js';
import { isSuppressed, logEvent, suppress } from '../engine/context.js';
import { buildMime, newMessageId } from '../lib/mime.js';
import { renderTemplate, MissingVariableError } from '../lib/render.js';
import { makeToken } from '../lib/tokens.js';
import { bouncedAddress, isHardBounce, wantsUnsubscribe } from '../lib/classify.js';
import { CrmError, contactVars, crmSettings, getContact } from './contacts.js';

/** One email to one contact, from a connected mailbox. "auto" adds the unsubscribe link and postal address. */
export async function sendContactEmail(
  ctx: Ctx,
  contactId: number,
  input: { subject: string; body: string },
  opts: { kind: 'manual' | 'auto'; extra?: Record<string, unknown> },
) {
  const c = await getContact(ctx.db, contactId);
  if (!c?.email) throw new CrmError('This contact has no email address', 'no_email');
  const blocked = await isSuppressed(ctx.db, c.email);
  if (blocked) throw new CrmError(`${c.email} is on the do-not-contact list (${blocked})`, 'opted_out');
  const s = await crmSettings(ctx.db);
  const mb = (
    await ctx.db.query(`SELECT * FROM mailboxes WHERE status = 'active' AND ($1::int IS NULL OR id = $1) ORDER BY id LIMIT 1`, [s.mailbox_id])
  )[0];
  if (!mb) throw new CrmError('No working mailbox to send from. Connect one under Mailboxes, then choose it in Settings.', 'no_mailbox');
  if (opts.kind === 'auto' && !s.business_address) throw new CrmError('Add your business address in Settings first. US law requires it in automatic emails.', 'no_address');

  let subject: string, body: string;
  try {
    const vars = { ...(await contactVars(ctx, c, opts.extra)), sender_name: mb.from_name };
    subject = renderTemplate(input.subject, vars, `mail:${contactId}`).replace(/[\r\n]+/g, ' ').trim();
    body = renderTemplate(input.body, vars, `mail:${contactId}`).trim();
  } catch (err) {
    if (err instanceof MissingVariableError) throw new CrmError(`${err.message}. Write it like {{firstName|there}}.`, 'missing_variable');
    throw err;
  }
  if (!subject || !body) throw new CrmError('An email needs a subject and a message');
  if (mb.signature) body += `\n\n${mb.signature}`;
  const unsubscribeUrl = opts.kind === 'auto' ? `${ctx.publicUrl}/uc/${makeToken('cu', contactId)}` : null;
  if (unsubscribeUrl) body += `\n\n${[s.business_name, s.business_address].filter(Boolean).join(', ')}\nUnsubscribe: ${unsubscribeUrl}`;

  const rfcId = newMessageId(mb.email);
  const raw = buildMime({ fromEmail: mb.email, fromName: mb.from_name, to: c.email, toName: [c.first_name, c.last_name].filter(Boolean).join(' ') || undefined, subject, text: body, messageId: rfcId, unsubscribeUrl });
  // written before sending, like campaign emails, so a crash leaves a trace instead of a silent repeat
  const row = (
    await ctx.db.query(
      `INSERT INTO messages(contact_id, mailbox_id, direction, kind, status, from_email, to_email, subject, body, rfc_message_id, created_at) VALUES ($1,$2,'out','manual','pending',$3,$4,$5,$6,$7,$8) RETURNING id`,
      [contactId, mb.id, mb.email, c.email, subject, body, rfcId, ctx.now()],
    )
  )[0];
  try {
    const sent = await ctx.mail.send(mb.email, raw);
    await ctx.db.query(`UPDATE messages SET status = 'sent', gmail_message_id = $2, gmail_thread_id = $3 WHERE id = $1`, [row.id, sent.id, sent.threadId]);
  } catch (err: any) {
    await ctx.db.query(`UPDATE messages SET status = 'failed', error = $2 WHERE id = $1`, [row.id, err.message]);
    throw new CrmError(`The email was not sent: ${err.message}`, 'provider');
  }
  return row.id as number;
}

/** Inbox mail that isn't part of a cold campaign: is it a reply (or bounce) from someone in the CRM? */
export async function handleContactInbound(
  ctx: Ctx,
  mb: any,
  m: { id: string; threadId: string; headers: Record<string, string>; text: string },
  kind: string,
  from: string,
  subject: string,
): Promise<boolean> {
  let contactId: number | null =
    (await ctx.db.query(`SELECT contact_id FROM messages WHERE mailbox_id = $1 AND gmail_thread_id = $2 AND contact_id IS NOT NULL LIMIT 1`, [mb.id, m.threadId]))[0]?.contact_id ?? null;
  if (kind === 'bounce') {
    if (!contactId) {
      const recent = await ctx.db.query(`SELECT DISTINCT contact_id, to_email FROM messages WHERE mailbox_id = $1 AND contact_id IS NOT NULL AND direction = 'out' AND created_at > $2`, [mb.id, new Date(ctx.now().getTime() - 14 * 86400000)]);
      const addr = bouncedAddress({ from, subject, text: m.text, headers: m.headers }, recent.map((r: any) => r.to_email));
      contactId = recent.find((r: any) => r.to_email === addr)?.contact_id ?? null;
    }
    if (!contactId) return false;
    const c = await getContact(ctx.db, contactId);
    if (c?.email && isHardBounce(m.text)) {
      await suppress(ctx.db, c.email, 'email', 'bounced');
      await logEvent(ctx.db, 'warn', 'bounce', `Email to ${c.email} bounced; added to do-not-contact list`, { mailbox_id: mb.id });
    }
  } else {
    contactId ??= (await ctx.db.query(`SELECT id FROM contacts WHERE email = $1`, [from]))[0]?.id ?? null;
    if (!contactId) return false;
    if (wantsUnsubscribe(m.text)) await suppress(ctx.db, from, 'email', 'unsubscribed');
  }
  await ctx.db.query(
    `INSERT INTO messages(contact_id, mailbox_id, direction, kind, status, from_email, to_email, subject, body, rfc_message_id, gmail_message_id, gmail_thread_id, created_at)
     VALUES ($1,$2,'in',$3,'sent',$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
    [contactId, mb.id, kind, from, mb.email, subject, m.text, m.headers['message-id'] || null, m.id, m.threadId, ctx.now()],
  );
  return true;
}
