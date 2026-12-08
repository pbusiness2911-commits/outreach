import { describe, it, expect } from 'vitest';
import { setup } from './helpers.js';
import {
  addSubscriber, newsletterTick, saveNewsletterSettings, startIssue, unsubscribe, confirmSubscriber, handleNewsletterInbound, renderIssue,
  getNewsletterSettings, issueStats,
} from '../server/engine/newsletter.js';
import { mdToHtml, mdToText, mdLinks } from '../server/lib/markdown.js';
import { GmailError } from '../server/lib/gmail.js';
import { readToken, checkValue } from '../server/lib/tokens.js';

async function world(settings: Record<string, unknown> = {}) {
  const w = await setup();
  const mb = (await w.db.query(`INSERT INTO mailboxes(email, from_name, last_synced_at) VALUES ('news@conversionlabs.test','Conversion Labs', now()) RETURNING *`))[0];
  await saveNewsletterSettings(w.db, { mailbox_ids: [mb.id], per_minute: 60, welcome_enabled: false, ...settings } as any);
  const issue = async (subject = 'Issue one', body = 'Hi {{first_name|there}},\n\nRead [this](https://example.com/a).') =>
    (await w.db.query(`INSERT INTO newsletter_issues(subject, body) VALUES ($1,$2) RETURNING *`, [subject, body]))[0];
  const decode = (raw: string) =>
    raw.split(/\r\n--b_[0-9a-f]+(?:--)?(?:\r\n|$)/).slice(1).map((p) => Buffer.from(p.slice(p.indexOf('\r\n\r\n') + 4).replace(/\s/g, ''), 'base64').toString('utf8')).join('\n');
  return { ...w, mb, issue, decode };
}

describe('newsletter markdown', () => {
  it('renders headings, links, buttons and lists, and escapes HTML', () => {
    const html = mdToHtml('# Title\n\nHello **bold** <script>x</script> [site](https://a.com)\n\n- one\n- two\n\n[[Book a call|https://b.com/x]]', { accent: '#123456' });
    expect(html).toContain('<h1');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('href="https://a.com"');
    expect(html).toContain('<li');
    expect(html).toContain('>Book a call</a>');
    expect(html).not.toContain('<script>');
  });
  it('never turns a javascript: address into a link', () => {
    expect(mdToHtml('[x](javascript:alert(1))', { accent: '#000000' })).not.toContain('href="javascript');
  });
  it('makes a readable text version and lists the links', () => {
    const md = 'Hi\n\n[site](https://a.com)\n\n[[Go|https://b.com]]\n\nhttps://c.com/page.';
    expect(mdToText(md)).toContain('site (https://a.com)');
    expect(mdToText(md)).toContain('Go: https://b.com');
    expect(mdLinks(md)).toEqual(['https://a.com', 'https://b.com', 'https://c.com/page']);
  });
});

describe('newsletter subscribers', () => {
  it('adds, de-duplicates and rejects bad addresses', async () => {
    const { ctx } = await world();
    expect(await addSubscriber(ctx, { email: ' Jo@Example.com ', first_name: 'Jo' }, { source: 'import' })).toBe('added');
    expect(await addSubscriber(ctx, { email: 'jo@example.com', tags: ['VIP'] }, { source: 'import' })).toBe('exists');
    expect(await addSubscriber(ctx, { email: 'nope' }, { source: 'import' })).toBe('invalid');
    const rows = await ctx.db.query(`SELECT * FROM subscribers`);
    expect(rows).toHaveLength(1);
    expect(rows[0].tags).toEqual(['vip']);
  });

  it('an import never brings back someone who unsubscribed, but the sign-up form does', async () => {
    const { ctx } = await world();
    await addSubscriber(ctx, { email: 'jo@example.com' }, { source: 'import' });
    const [sub] = await ctx.db.query(`SELECT id FROM subscribers`);
    await unsubscribe(ctx, sub.id, null);
    expect(await addSubscriber(ctx, { email: 'jo@example.com' }, { source: 'import' })).toBe('blocked');
    expect((await ctx.db.query(`SELECT status FROM subscribers`))[0].status).toBe('unsubscribed');
    expect(await addSubscriber(ctx, { email: 'jo@example.com' }, { source: 'form' })).toBe('resubscribed');
    expect((await ctx.db.query(`SELECT status FROM subscribers`))[0].status).toBe('active');
  });

  it('skips addresses on the do-not-contact list', async () => {
    const { ctx } = await world();
    await ctx.db.query(`INSERT INTO suppressions(value, kind, reason) VALUES ('blocked.com','domain','manual')`);
    expect(await addSubscriber(ctx, { email: 'a@blocked.com' }, { source: 'form' })).toBe('blocked');
  });

  it('double opt-in: confirmation email first, issues only after confirming', async () => {
    const { ctx, mail, issue, decode } = await world({ double_opt_in: true, welcome_enabled: true });
    expect(await addSubscriber(ctx, { email: 'jo@example.com', first_name: 'Jo' }, { source: 'form', welcome: true })).toBe('pending');
    await newsletterTick(ctx);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].raw).toContain('Subject: Confirm your subscription');
    const token = decode(mail.sent[0].raw).match(/\/n\/confirm\/([\w.-]+)/)![1];
    const i = await issue();
    await startIssue(ctx, i.id);
    await newsletterTick(ctx);
    expect(mail.sent).toHaveLength(1); // still pending: no issue
    expect(await confirmSubscriber(ctx, readToken(token, 'nk')!)).toBe(true);
    await newsletterTick(ctx);
    expect(mail.sent).toHaveLength(2);
    expect(mail.sent[1].raw).toContain('Subject: Welcome to');
  });
});

describe('newsletter sending', () => {
  it('sends one email per active subscriber, personalised, with a working unsubscribe and tracked links', async () => {
    const { ctx, mail, issue, decode } = await world();
    await addSubscriber(ctx, { email: 'a@one.com', first_name: 'Ann' }, { source: 'import' });
    await addSubscriber(ctx, { email: 'b@two.com' }, { source: 'import' });
    const i = await issue();
    expect(await startIssue(ctx, i.id)).toBe(2);
    expect(await startIssue(ctx, i.id)).toBe(0); // a second start queues nobody twice
    await newsletterTick(ctx);
    await newsletterTick(ctx);
    expect(mail.sent).toHaveLength(2);
    const toAnn = mail.sent.find((m) => m.raw.includes('<a@one.com>'))!;
    expect(toAnn.raw).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
    expect(toAnn.raw).toMatch(/List-Unsubscribe: <mailto:news@conversionlabs\.test\?subject=unsubscribe>, <https:\/\/app\.test\/n\/u\//);
    const body = decode(toAnn.raw);
    expect(body).toContain('Hi Ann,');
    expect(decode(mail.sent.find((m) => m.raw.includes('b@two.com'))!.raw)).toContain('Hi there,');
    const link = body.match(/https:\/\/app\.test\/n\/c\/([\w.-]+)\?u=([^&"]+)&amp;s=([\w-]+)/)!;
    const sendId = readToken(link[1], 'nc')!;
    expect(checkValue(`${sendId}|${decodeURIComponent(link[2])}`, link[3])).toBe(true);
    expect(checkValue(`${sendId}|https://evil.example`, link[3])).toBe(false);
    expect(body).toContain('/n/o/');
    const [done] = await ctx.db.query(`SELECT status, slug FROM newsletter_issues WHERE id = $1`, [i.id]);
    expect(done).toMatchObject({ status: 'sent', slug: 'issue-one' });
    expect((await issueStats(ctx.db, [i.id])).get(i.id)).toMatchObject({ recipients: 2, sent: 2, waiting: 0 });
  });

  it('respects the daily limit per mailbox and the pace per minute', async () => {
    const { ctx, mail, issue, advance } = await world({ per_minute: 6, daily_per_mailbox: 3 });
    for (let n = 0; n < 5; n++) await addSubscriber(ctx, { email: `p${n}@x${n}.com` }, { source: 'import' });
    await startIssue(ctx, (await issue()).id);
    expect(await newsletterTick(ctx)).toBe(2); // 6 a minute = 2 per 20-second pass
    expect(await newsletterTick(ctx)).toBe(1); // daily limit of 3 reached
    expect(await newsletterTick(ctx)).toBe(0);
    advance(25 * 3600000);
    expect(await newsletterTick(ctx)).toBe(2);
    expect(mail.sent).toHaveLength(5);
  });

  it('skips people who unsubscribed after the issue was queued, and honours pause', async () => {
    const { ctx, mail, issue } = await world();
    await addSubscriber(ctx, { email: 'a@one.com' }, { source: 'import' });
    await addSubscriber(ctx, { email: 'b@two.com' }, { source: 'import' });
    const i = await issue();
    await startIssue(ctx, i.id);
    await ctx.db.query(`UPDATE newsletter_issues SET status = 'paused' WHERE id = $1`, [i.id]);
    expect(await newsletterTick(ctx)).toBe(0);
    const [a] = await ctx.db.query(`SELECT id FROM subscribers WHERE email = 'a@one.com'`);
    await unsubscribe(ctx, a.id, null);
    await ctx.db.query(`UPDATE newsletter_issues SET status = 'sending' WHERE id = $1`, [i.id]);
    await newsletterTick(ctx);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].raw).toContain('b@two.com');
    expect((await issueStats(ctx.db, [i.id])).get(i.id)).toMatchObject({ sent: 1, skipped: 1 });
  });

  it('starts a scheduled issue only when its time comes', async () => {
    const { ctx, mail, issue, advance } = await world();
    await addSubscriber(ctx, { email: 'a@one.com' }, { source: 'import' });
    const i = await issue();
    await ctx.db.query(`UPDATE newsletter_issues SET status = 'scheduled', scheduled_at = $2 WHERE id = $1`, [i.id, new Date(ctx.now().getTime() + 3600000)]);
    await newsletterTick(ctx);
    expect(mail.sent).toHaveLength(0);
    advance(3700000);
    await newsletterTick(ctx);
    expect(mail.sent).toHaveLength(1);
  });

  it('a Gmail rate limit puts the email back in the queue; a timeout is checked against Gmail, never resent blindly', async () => {
    const { ctx, mail, issue, advance } = await world();
    await addSubscriber(ctx, { email: 'a@one.com' }, { source: 'import' });
    const i = await issue();
    await startIssue(ctx, i.id);
    mail.failNext = new GmailError('slow down', 429, 'rateLimitExceeded');
    expect(await newsletterTick(ctx)).toBe(0);
    expect((await ctx.db.query(`SELECT status FROM newsletter_sends`))[0].status).toBe('queued');
    advance(31 * 60000);
    mail.failNext = new GmailError('socket hang up', 0);
    await newsletterTick(ctx);
    expect((await ctx.db.query(`SELECT status FROM newsletter_sends`))[0].status).toBe('unknown');
    advance(6 * 60000);
    await newsletterTick(ctx); // Gmail has no record yet: stays parked
    expect(mail.sent).toHaveLength(0);
    advance(15 * 60000);
    await newsletterTick(ctx); // still nothing in Gmail after 15 minutes: queued again
    await newsletterTick(ctx);
    expect(mail.sent).toHaveLength(1);
    expect((await ctx.db.query(`SELECT status FROM newsletter_issues`))[0].status).toBe('sent');
  });

  it('a hard bounce removes the subscriber; an "unsubscribe" email unsubscribes', async () => {
    const { ctx, mb, issue } = await world();
    await addSubscriber(ctx, { email: 'gone@one.com' }, { source: 'import' });
    await addSubscriber(ctx, { email: 'b@two.com' }, { source: 'import' });
    const i = await issue();
    await startIssue(ctx, i.id);
    await newsletterTick(ctx);
    const bounce = { headers: { from: 'mailer-daemon@googlemail.com' }, text: 'Address not found. Your message wasn\'t delivered to gone@one.com because the address couldn\'t be found. 550 5.1.1 The email account that you tried to reach does not exist.' };
    expect(await handleNewsletterInbound(ctx, mb, bounce, 'bounce', 'mailer-daemon@googlemail.com', 'Delivery Status Notification (Failure)')).toBe(true);
    expect((await ctx.db.query(`SELECT status FROM subscribers WHERE email = 'gone@one.com'`))[0].status).toBe('bounced');
    expect(await handleNewsletterInbound(ctx, mb, { headers: {}, text: '' }, 'reply', 'b@two.com', 'unsubscribe')).toBe(true);
    const [b] = await ctx.db.query(`SELECT status, unsubscribed_issue_id FROM subscribers WHERE email = 'b@two.com'`);
    expect(b).toMatchObject({ status: 'unsubscribed', unsubscribed_issue_id: i.id });
    expect(await handleNewsletterInbound(ctx, mb, { headers: {}, text: 'hello' }, 'reply', 'stranger@x.com', 'hello')).toBe(false);
  });

  it('previews carry no tracking and no live unsubscribe token', async () => {
    const { ctx } = await world();
    const mail = renderIssue(ctx, await getNewsletterSettings(ctx.db), { subject: 'Hello {{first_name}}', body: 'See https://example.com' }, { first_name: '', email: 'x@y.com' }, null);
    expect(mail.subject).toBe('Hello');
    expect(mail.html).not.toContain('/n/c/');
    expect(mail.html).not.toContain('/n/o/');
    expect(mail.unsubscribeUrl).toBeUndefined();
  });
});
