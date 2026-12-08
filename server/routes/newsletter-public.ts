// Public newsletter pages, all under /n: sign-up form, confirmation, unsubscribe, web archive and tracking links.
import { Router, type Request, type Response, type NextFunction } from 'express';
import type { Ctx } from '../engine/context.js';
import { getNewsletterSettings, addSubscriber, confirmSubscriber, unsubscribe, type NewsletterSettings } from '../engine/newsletter.js';
import { readToken, checkValue } from '../lib/tokens.js';
import { escapeHtml, fillVariables } from '../lib/render.js';
import { mdToHtml, EMAIL_FONT } from '../lib/markdown.js';

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

function page(s: NewsletterSettings, title: string, body: string, opts: { wide?: boolean; index?: boolean; description?: string } = {}) {
  const e = escapeHtml;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${opts.index ? '' : '<meta name="robots" content="noindex">'}<title>${e(title)}</title>${opts.description ? `<meta name="description" content="${e(opts.description)}">` : ''}
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f4f6;color:#111827;font-family:${EMAIL_FONT};line-height:1.55}
a{color:${s.accent}}.wrap{max-width:${opts.wide ? 680 : 480}px;margin:0 auto;padding:48px 16px 64px}
.card{background:#fff;border-radius:16px;border-top:4px solid ${s.accent};padding:32px 28px;box-shadow:0 1px 2px rgba(0,0,0,.04)}
h1{margin:0 0 8px;font-size:26px;line-height:1.25;letter-spacing:-.3px}.lede{margin:0 0 22px;color:#4b5563;font-size:16px}
label{display:block;margin:0 0 6px;font-size:13px;font-weight:600;color:#374151}
input[type=email],input[type=text]{width:100%;padding:12px 14px;margin:0 0 14px;font:inherit;font-size:16px;border:1px solid #d1d5db;border-radius:10px;outline:none}
input:focus{border-color:${s.accent};box-shadow:0 0 0 3px ${s.accent}33}
button{width:100%;padding:13px 18px;font:inherit;font-size:16px;font-weight:600;color:#fff;background:${s.accent};border:0;border-radius:10px;cursor:pointer}
button:hover{filter:brightness(.94)}button.plain{background:#111827}.small{margin:14px 0 0;font-size:12px;color:#6b7280;text-align:center}
.brand{display:block;margin:0 0 18px;font-size:14px;font-weight:700;color:#111827;text-decoration:none}.brand img{height:36px;width:auto;display:block}
.hp{position:absolute;left:-5000px}.err{margin:0 0 14px;padding:10px 12px;border-radius:8px;background:#fef2f2;color:#991b1b;font-size:14px}
.list{list-style:none;margin:0;padding:0}.list li{padding:16px 0;border-top:1px solid #e5e7eb}.list li:first-child{border-top:0}
.list a{font-size:18px;font-weight:600;color:#111827;text-decoration:none}.list a:hover{color:${s.accent}}.date{font-size:13px;color:#6b7280}
.foot{margin:22px 0 0;text-align:center;font-size:12px;color:#9ca3af}
</style></head><body><div class="wrap">${body}${s.address ? `<p class="foot">${e(s.address)}</p>` : ''}</div></body></html>`;
}

const brand = (s: NewsletterSettings, link?: string) =>
  `<a class="brand" ${link ? `href="${link}"` : ''}>${s.logo_url ? `<img src="${escapeHtml(s.logo_url)}" alt="${escapeHtml(s.name)}">` : escapeHtml(s.name)}</a>`;

function signupForm(s: NewsletterSettings, error?: string) {
  return `${error ? `<p class="err">${escapeHtml(error)}</p>` : ''}
<form method="post" action="/n/subscribe">
<label for="first_name">First name</label><input id="first_name" name="first_name" type="text" autocomplete="given-name" maxlength="80">
<label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="email" required maxlength="200" placeholder="you@example.com">
<div class="hp" aria-hidden="true"><label>Leave this empty<input name="website" type="text" tabindex="-1" autocomplete="off"></label></div>
<button type="submit">Subscribe</button></form>
<p class="small">No spam. Unsubscribe with one click, any time.</p>`;
}

export function newsletterPublicRouter(ctx: Ctx) {
  const r = Router();
  const db = ctx.db;
  const hits = new Map<string, { n: number; reset: number }>();
  const limited = (ip: string) => {
    const now = Date.now();
    const h = hits.get(ip);
    if (!h || h.reset < now) {
      if (hits.size > 5000) hits.clear();
      hits.set(ip, { n: 1, reset: now + 3600000 });
      return false;
    }
    return ++h.n > 20;
  };

  // ---------- sign-up ----------
  r.get('/subscribe', wrap(async (_req, res) => {
    const s = await getNewsletterSettings(db);
    res.send(page(s, `Subscribe to ${s.name}`, `<div class="card">${brand(s)}<h1>Subscribe to ${escapeHtml(s.name)}</h1><p class="lede">${escapeHtml(s.description)}</p>${signupForm(s)}${
      s.archive_enabled ? `<p class="small"><a href="/n/archive">Read past issues</a></p>` : ''
    }</div>`, { index: true, description: s.description }));
  }));

  r.post('/subscribe', wrap(async (req, res) => {
    const s = await getNewsletterSettings(db);
    const wantsJson = req.is('application/json');
    const done = (status: number, title: string, text: string, ok: boolean) =>
      wantsJson ? res.status(status).json(ok ? { ok: true, message: text } : { error: text }) : res.status(status).send(page(s, title, `<div class="card">${brand(s, '/n/subscribe')}<h1>${escapeHtml(title)}</h1><p class="lede">${escapeHtml(text)}</p>${ok ? '' : signupForm(s)}</div>`));
    if (limited(req.ip || 'x')) return done(429, 'Too many tries', 'Please wait a while and try again.', false);
    const b = req.body || {};
    const thanks = s.double_opt_in ? ['Check your inbox', 'We sent you an email with a link to confirm your subscription.'] : ["You're subscribed", `Thanks for joining ${s.name}. The next issue will land in your inbox.`];
    if (b.website) return done(200, thanks[0], thanks[1], true); // filled by bots only
    const result = await addSubscriber(ctx, { email: String(b.email || ''), first_name: String(b.first_name || ''), tags: typeof b.tag === 'string' ? [b.tag] : [] }, { source: 'form', welcome: true });
    if (result === 'invalid') return done(400, 'Check your email address', 'That email address does not look right. Please try again.', false);
    // the same answer whether or not the address was already on the list, so the form can't be used to look people up
    done(200, thanks[0], thanks[1], true);
  }));

  r.get('/confirm/:token', wrap(async (req, res) => {
    const s = await getNewsletterSettings(db);
    const id = readToken(String(req.params.token), 'nk');
    if (!id) return res.status(404).send(page(s, 'Link not valid', `<div class="card">${brand(s)}<h1>This link is not valid</h1><p class="lede">Try signing up again.</p></div>`));
    await confirmSubscriber(ctx, id);
    res.send(page(s, 'Subscription confirmed', `<div class="card">${brand(s)}<h1>You're subscribed</h1><p class="lede">Thanks for confirming. The next issue of ${escapeHtml(s.name)} will land in your inbox.</p></div>`));
  }));

  // ---------- unsubscribe ----------
  async function sendFor(token: string) {
    const id = readToken(token, 'nu');
    if (!id) return null;
    return (await db.query(`SELECT ns.id, ns.issue_id, ns.subscriber_id, s.email, s.status FROM newsletter_sends ns JOIN subscribers s ON s.id = ns.subscriber_id WHERE ns.id = $1`, [id]))[0] ?? null;
  }
  r.get('/u/:token', wrap(async (req, res) => {
    const s = await getNewsletterSettings(db);
    const send = await sendFor(String(req.params.token));
    if (!send) return res.status(404).send(page(s, 'Link not valid', `<div class="card">${brand(s)}<h1>This link is not valid</h1></div>`));
    res.send(page(s, 'Unsubscribe', `<div class="card">${brand(s)}<h1>Unsubscribe</h1><p class="lede">Stop sending ${escapeHtml(s.name)} to <b>${escapeHtml(send.email)}</b>?</p><form method="post"><button class="plain" type="submit">Unsubscribe</button></form></div>`));
  }));
  // Also the target of the one-click "Unsubscribe" button in Gmail and Apple Mail (RFC 8058)
  r.post('/u/:token', wrap(async (req, res) => {
    const s = await getNewsletterSettings(db);
    const send = await sendFor(String(req.params.token));
    if (!send) return res.status(404).send(page(s, 'Link not valid', `<div class="card">${brand(s)}<h1>This link is not valid</h1></div>`));
    await unsubscribe(ctx, send.subscriber_id, send.issue_id);
    res.send(page(s, 'Unsubscribed', `<div class="card">${brand(s)}<h1>You're unsubscribed</h1><p class="lede">${escapeHtml(send.email)} won't receive ${escapeHtml(s.name)} any more.</p><p class="small">Changed your mind? <a href="/n/subscribe">Subscribe again</a></p></div>`));
  }));

  // ---------- tracking ----------
  r.get('/o/:token.gif', wrap(async (req, res) => {
    const id = readToken(String(req.params.token), 'no');
    if (id) await db.query(`UPDATE newsletter_sends SET opened_at = COALESCE(opened_at, now()), open_count = open_count + 1 WHERE id = $1`, [id]).catch(() => {});
    res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, private' }).send(PIXEL);
  }));

  r.get('/c/:token', wrap(async (req, res) => {
    const id = readToken(String(req.params.token), 'nc');
    const url = String(req.query.u || '');
    // the signature ties the address to this email, so the link can't be rewritten to point somewhere else
    if (!id || !/^https?:\/\//i.test(url) || !checkValue(`${id}|${url}`, String(req.query.s || ''))) return res.status(400).send('Bad link');
    await db
      .query(`UPDATE newsletter_sends SET clicked_at = COALESCE(clicked_at, now()), click_count = click_count + 1, opened_at = COALESCE(opened_at, now()) WHERE id = $1 RETURNING issue_id`, [id])
      .then((rows) => rows[0] && db.query(`INSERT INTO newsletter_clicks(send_id, issue_id, url) VALUES ($1,$2,$3)`, [id, rows[0].issue_id, url.slice(0, 2000)]))
      .catch(() => {});
    res.redirect(302, url);
  }));

  // ---------- web archive ----------
  r.get('/archive', wrap(async (_req, res) => {
    const s = await getNewsletterSettings(db);
    if (!s.archive_enabled) return res.status(404).send(page(s, 'Not found', `<div class="card"><h1>Not found</h1></div>`));
    const issues = await db.query(`SELECT subject, preview_text, slug, started_at FROM newsletter_issues WHERE status = 'sent' AND published AND slug IS NOT NULL AND audience_tag IS NULL ORDER BY started_at DESC LIMIT 200`);
    const list = issues.length
      ? `<ul class="list">${issues.map((i: any) => `<li><a href="/n/p/${escapeHtml(i.slug)}">${escapeHtml(i.subject)}</a><div class="date">${new Date(i.started_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}${i.preview_text ? ` · ${escapeHtml(i.preview_text)}` : ''}</div></li>`).join('')}</ul>`
      : `<p class="lede">The first issue is on its way.</p>`;
    res.send(page(s, s.name, `<div class="card">${brand(s)}<h1>${escapeHtml(s.name)}</h1><p class="lede">${escapeHtml(s.description)}</p>${list}</div>
<div class="card" style="margin-top:20px"><h1 style="font-size:20px">Get the next issue by email</h1>${signupForm(s)}</div>`, { wide: true, index: true, description: s.description }));
  }));

  r.get('/p/:slug', wrap(async (req, res) => {
    const s = await getNewsletterSettings(db);
    const issue = s.archive_enabled ? (await db.query(`SELECT * FROM newsletter_issues WHERE slug = $1 AND status IN ('sending','paused','sent') AND published`, [String(req.params.slug)]))[0] : null;
    if (!issue) return res.status(404).send(page(s, 'Not found', `<div class="card">${brand(s)}<h1>This issue is not available</h1><p class="small"><a href="/n/subscribe">Subscribe to ${escapeHtml(s.name)}</a></p></div>`));
    const vars = { first_name: '', last_name: '', email: '', newsletter: s.name };
    const blank = (t: string) => fillVariables(String(t).replace(/\{\{\s*([^}|]+?)\s*\}\}/g, '{{$1|}}'), vars);
    const md = blank(issue.body).replace(/^(Hi|Hello|Hey|Dear) ,/gm, '$1,');
    issue.subject = blank(issue.subject).replace(/\s+,/g, ',').trim();
    const date = new Date(issue.started_at || issue.created_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    const body = `<div class="card">${brand(s, '/n/archive')}<div class="date">${date}</div><h1 style="margin-top:6px">${escapeHtml(issue.subject)}</h1><div style="margin-top:20px">${mdToHtml(md, { accent: s.accent })}</div></div>
<div class="card" style="margin-top:20px"><h1 style="font-size:20px">Enjoyed this? Get the next one by email</h1>${signupForm(s)}</div>`;
    res.send(page(s, `${issue.subject} · ${s.name}`, body, { wide: true, index: true, description: issue.preview_text || s.description }));
  }));

  // a broken public page must never show a stack trace
  r.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).send('Something went wrong. Please try again.');
  });

  return r;
}
