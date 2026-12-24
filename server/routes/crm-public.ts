import { Router, type Request, type Response, type NextFunction } from 'express';
import type { Ctx } from '../engine/context.js';
import { logEvent, suppress } from '../engine/context.js';
import { config } from '../config.js';
import { escapeHtml as esc } from '../lib/render.js';
import { readToken, makeToken } from '../lib/tokens.js';
import { CrmError, addTags, crmSettings, findOrCreateContact, fire, formatWhen, getContact, logActivity, normalizePhone, recordConsent } from '../crm/contacts.js';
import { missedCall, receiveText, textStatus, validTwilioSignature } from '../crm/sms.js';
import { receiveSocial, validMetaSignature } from '../crm/social.js';
import { CONSENT_TEXT, bookFromPage, cancelAppointment, freeSlots } from '../crm/booking.js';

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

const CSS = `*{box-sizing:border-box}body{margin:0;background:#f3f6fa;color:#0a131b;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:560px;margin:0 auto;padding:40px 20px}h1{font-size:28px;line-height:1.2;margin:0 0 8px;letter-spacing:-.02em}p{margin:0 0 16px}
.box{background:#fff;border:1px solid #dbe3ec;border-radius:16px;padding:24px}label{display:block;font-weight:600;margin:0 0 6px}.f{margin:0 0 18px}
input:not([type=checkbox]):not([type=radio]),select,textarea{width:100%;font:inherit;padding:11px 12px;border:1px solid #b9c5d1;border-radius:10px;background:#fff;color:inherit}
textarea{min-height:110px}button,.btn{font:inherit;font-weight:600;border:0;border-radius:10px;padding:12px 20px;background:#125685;color:#fff;cursor:pointer}button:hover{background:#0d4269}
.c{display:flex;gap:10px;align-items:flex-start;font-weight:400;font-size:14px;color:#3f4e5c}.c input{margin-top:4px}.err{background:#fdecec;color:#8a1c1c;border-radius:10px;padding:12px 14px;margin:0 0 18px}
.hp{position:absolute;left:-9999px}h2{font-size:16px;margin:20px 0 10px}.slots{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:8px}
.slots label{margin:0;font-weight:500}.slots input{position:absolute;opacity:0}.slots span{display:block;text-align:center;border:1px solid #b9c5d1;border-radius:10px;padding:10px;cursor:pointer}
.slots input:checked+span{background:#125685;border-color:#125685;color:#fff}.slots input:focus-visible+span,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid #59b2ec;outline-offset:1px}
.opts label{font-weight:400;display:flex;gap:8px;align-items:center}small{color:#3f4e5c}`;
const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;

const twiml = (res: Response, inner: string) => res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`);

/** Simple per-visitor limit for the public forms. */
function limiter(max: number, ms: number) {
  const hits = new Map<string, { n: number; until: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    const key = req.ip || 'x';
    const h = hits.get(key);
    if (!h || h.until < now) hits.set(key, { n: 1, until: now + ms });
    else if (++h.n > max) return void res.status(429).send(page('Please wait', '<h1>Please wait a few minutes</h1><p>Too many attempts came from your connection.</p>'));
    next();
  };
}

export function crmPublicRouter(ctx: Ctx) {
  const r = Router();
  const db = ctx.db;
  const limit = limiter(15, 10 * 60000);

  // Forms may be shown inside your own website; nothing else in the app can be framed.
  r.use(['/f', '/book'], (_req, res, next) => {
    res.removeHeader('X-Frame-Options');
    next();
  });

  // ---------- forms and surveys ----------
  const formBySlug = async (slug: string) => (await db.query(`SELECT * FROM forms WHERE slug = $1`, [slug]))[0];
  const field = (f: any, v: any) => {
    const req = f.required ? 'required' : '';
    const id = `q_${esc(f.key)}`;
    const name = esc(f.key);
    const value = esc(String(v ?? ''));
    if (f.type === 'choice')
      return `<fieldset class="f opts" style="border:0;padding:0"><legend style="font-weight:600;margin-bottom:6px">${esc(f.label)}</legend>${(f.options || []).map((o: string) => `<label><input type="radio" name="${name}" value="${esc(o)}" ${v === o ? 'checked' : ''} ${req}> ${esc(o)}</label>`).join('')}</fieldset>`;
    const input = f.type === 'long' ? `<textarea id="${id}" name="${name}" maxlength="5000" ${req}>${value}</textarea>` : `<input id="${id}" name="${name}" type="${f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : 'text'}" maxlength="500" value="${value}" ${req}>`;
    return `<div class="f"><label for="${id}">${esc(f.label)}${f.required ? '' : ' <small>(optional)</small>'}</label>${input}</div>`;
  };
  const consentBox = (business: string, on = false) => `<div class="f"><label class="c"><input type="checkbox" name="_consent" value="yes" ${on ? 'checked' : ''}><span>${esc(CONSENT_TEXT(business))} <small>(optional)</small></span></label></div>`;
  const formHtml = async (f: any, answers: any = {}, error = '') => {
    const s = await crmSettings(db);
    return page(f.name, `<h1>${esc(f.name)}</h1>${f.intro ? `<p>${esc(f.intro)}</p>` : ''}<form class="box" method="post">${error ? `<div class="err" role="alert">${esc(error)}</div>` : ''}${f.fields.map((x: any) => field(x, answers[x.key])).join('')}
      <div class="hp" aria-hidden="true"><label>Leave empty<input name="_website" tabindex="-1" autocomplete="off"></label></div>
      ${f.ask_consent && f.fields.some((x: any) => x.type === 'phone') ? consentBox(s.business_name, answers._consent === 'yes') : ''}<button type="submit">Send</button></form>`);
  };
  r.get('/f/:slug', wrap(async (req, res) => {
    const f = await formBySlug(String(req.params.slug));
    f ? res.send(await formHtml(f)) : res.status(404).send(page('Not found', '<h1>This form does not exist</h1>'));
  }));
  r.post('/f/:slug', limit, wrap(async (req, res) => {
    const f = await formBySlug(String(req.params.slug));
    if (!f) return res.status(404).send(page('Not found', '<h1>This form does not exist</h1>'));
    const done = () => res.send(page(f.name, `<div class="box"><h1>Sent</h1><p>${esc(f.thank_you)}</p></div>`));
    const b = req.body || {};
    if (b._website) return done(); // a robot filled the hidden field
    const answers: Record<string, string> = {};
    const person: any = { source: `${f.kind}: ${f.name}`, custom: {} };
    for (const x of f.fields) {
      const v = String(b[x.key] ?? '').trim().slice(0, 5000);
      if (!v && x.required) return res.status(400).send(await formHtml(f, b, `Please fill in "${x.label}".`));
      if (v && x.type === 'choice' && !x.options.includes(v)) return res.status(400).send(await formHtml(f, b, `Please choose an answer for "${x.label}".`));
      if (!v) continue;
      answers[x.label] = v;
      if (x.type === 'email') person.email = v;
      else if (x.type === 'phone') person.phone = v;
      else if (['first_name', 'last_name', 'company'].includes(x.key)) person[x.key] = v;
      else person.custom[x.key] = v;
    }
    let contact: any;
    try {
      contact = (await findOrCreateContact(ctx, person)).contact;
    } catch (err) {
      if (err instanceof CrmError) return res.status(400).send(await formHtml(f, b, err.message));
      throw err;
    }
    await db.query(`INSERT INTO form_submissions(form_id, contact_id, answers) VALUES ($1,$2,$3::jsonb)`, [f.id, contact.id, JSON.stringify(answers)]);
    await logActivity(db, contact.id, 'form', `${f.name}\n${Object.entries(answers).map(([k, v]) => `${k}: ${v}`).join('\n')}`);
    if (f.ask_consent && b._consent === 'yes' && person.phone && normalizePhone(person.phone) === contact.phone) {
      await recordConsent(ctx, contact.id, `ticked the box on the form "${f.name}"`, CONSENT_TEXT((await crmSettings(db)).business_name));
    }
    if (f.tag) await addTags(ctx, contact.id, [f.tag]);
    await fire(ctx, 'form_submitted', contact.id, String(f.id));
    done();
  }));

  // ---------- booking ----------
  const pageBySlug = async (slug: string) => (await db.query(`SELECT * FROM booking_pages WHERE slug = $1 AND active`, [slug]))[0];
  const bookHtml = async (p: any, b: any = {}, error = '') => {
    const s = await crmSettings(db);
    let slots: Date[] = [];
    try {
      slots = await freeSlots(ctx, p);
    } catch (err) {
      if (!(err instanceof CrmError)) throw err;
      error = err.message;
    }
    const days = new Map<string, Date[]>();
    for (const t of slots) {
      const d = t.toLocaleDateString('en-US', { timeZone: p.timezone, weekday: 'long', month: 'long', day: 'numeric' });
      days.set(d, [...(days.get(d) || []), t]);
    }
    const zone = slots[0]?.toLocaleTimeString('en-US', { timeZone: p.timezone, timeZoneName: 'long' }).replace(/^.*[AP]M /, '') || p.timezone;
    const list = [...days].map(([d, ts], i) => `<details ${i < 2 ? 'open' : ''}><summary><strong>${esc(d)}</strong></summary><div class="slots" style="margin:10px 0 18px">${ts.map((t) => `<label><input type="radio" name="start" value="${t.toISOString()}" required ${b.start === t.toISOString() ? 'checked' : ''}><span>${t.toLocaleTimeString('en-US', { timeZone: p.timezone, hour: 'numeric', minute: '2-digit' })}</span></label>`).join('')}</div></details>`).join('');
    return page(p.name, `<h1>${esc(p.name)}</h1><p>${p.duration} minutes. ${esc(p.intro)}</p>${error ? `<div class="err" role="alert">${esc(error)}</div>` : ''}
      ${slots.length ? `<form class="box" method="post"><p><small>Times are in ${esc(zone)}.</small></p>${list}<h2>Your details</h2>
      ${field({ key: 'first_name', label: 'First name', required: true }, b.first_name)}${field({ key: 'last_name', label: 'Last name' }, b.last_name)}${field({ key: 'email', label: 'Email', type: 'email', required: true }, b.email)}${field({ key: 'phone', label: 'Phone', type: 'phone' }, b.phone)}${field({ key: 'notes', label: 'Anything we should know?', type: 'long' }, b.notes)}
      <div class="hp" aria-hidden="true"><label>Leave empty<input name="_website" tabindex="-1" autocomplete="off"></label></div>${consentBox(s.business_name, b._consent === 'yes')}<button type="submit">Book this time</button></form>` : '<div class="box"><p>No free times right now. Please check back soon.</p></div>'}`);
  };
  r.get('/book/:slug', wrap(async (req, res) => {
    const p = await pageBySlug(String(req.params.slug));
    p ? res.send(await bookHtml(p)) : res.status(404).send(page('Not found', '<h1>This booking page does not exist</h1>'));
  }));
  r.post('/book/:slug', limit, wrap(async (req, res) => {
    const p = await pageBySlug(String(req.params.slug));
    if (!p) return res.status(404).send(page('Not found', '<h1>This booking page does not exist</h1>'));
    const b = req.body || {};
    if (b._website) return res.send(page(p.name, '<div class="box"><h1>Booked</h1></div>'));
    try {
      const a = await bookFromPage(ctx, p, { start: String(b.start || ''), first_name: String(b.first_name || ''), last_name: String(b.last_name || ''), email: String(b.email || ''), phone: String(b.phone || ''), notes: String(b.notes || ''), consent: b._consent === 'yes' });
      res.send(page('Booked', `<div class="box"><h1>You are booked</h1><p>${esc(p.name)}<br><strong>${esc(formatWhen(a.starts_at, p.timezone))}</strong></p><p><a href="/cancel/${makeToken('ca', a.id)}">Cancel this appointment</a></p></div>`));
    } catch (err) {
      if (!(err instanceof CrmError)) throw err;
      res.status(400).send(await bookHtml(p, b, err.message));
    }
  }));
  const apptFor = async (token: string) => {
    const id = readToken(token, 'ca');
    return id ? (await db.query(`SELECT a.*, COALESCE(p.timezone, 'America/New_York') AS tz FROM appointments a LEFT JOIN booking_pages p ON p.id = a.page_id WHERE a.id = $1`, [id]))[0] : null;
  };
  r.get('/cancel/:token', wrap(async (req, res) => {
    const a = await apptFor(String(req.params.token));
    if (!a) return res.status(404).send(page('Not found', '<h1>This link is not valid</h1>'));
    if (a.status !== 'booked') return res.send(page('Cancelled', '<div class="box"><h1>This appointment is cancelled</h1></div>'));
    res.send(page('Cancel appointment', `<div class="box"><h1>Cancel this appointment?</h1><p>${esc(a.title)}<br>${esc(formatWhen(a.starts_at, a.tz))}</p><form method="post"><button>Cancel appointment</button></form></div>`));
  }));
  r.post('/cancel/:token', wrap(async (req, res) => {
    const a = await apptFor(String(req.params.token));
    if (!a) return res.status(404).send(page('Not found', '<h1>This link is not valid</h1>'));
    await cancelAppointment(ctx, a.id);
    res.send(page('Cancelled', '<div class="box"><h1>This appointment is cancelled</h1></div>'));
  }));

  // ---------- unsubscribe from CRM emails ----------
  const unsubFor = async (token: string) => {
    const id = readToken(token, 'cu');
    const c = id ? await getContact(db, id) : null;
    return c?.email ? c : null;
  };
  r.get('/uc/:token', wrap(async (req, res) => {
    const c = await unsubFor(String(req.params.token));
    if (!c) return res.status(404).send(page('Not found', '<h1>This link is not valid</h1>'));
    res.send(page('Unsubscribe', `<div class="box"><h1>Unsubscribe</h1><p>Stop all emails to <strong>${esc(c.email)}</strong>?</p><form method="post"><button>Unsubscribe</button></form></div>`));
  }));
  r.post('/uc/:token', wrap(async (req, res) => {
    const c = await unsubFor(String(req.params.token));
    if (!c) return res.status(404).send(page('Not found', '<h1>This link is not valid</h1>'));
    await suppress(db, c.email, 'email', 'unsubscribed');
    await logEvent(db, 'info', 'unsubscribe', `${c.email} unsubscribed`);
    res.send(page('Unsubscribed', '<div class="box"><h1>You are unsubscribed</h1></div>'));
  }));

  // ---------- Twilio ----------
  r.use('/tw', (req, res, next) => {
    if (validTwilioSignature(`${config.publicUrl}${req.originalUrl}`, req.body || {}, req.headers['x-twilio-signature'] as string | undefined)) return next();
    res.status(403).send('Not signed by Twilio');
  });
  r.post('/tw/text', wrap(async (req, res) => {
    const b = req.body;
    const media = Number(b.NumMedia || 0);
    await receiveText(ctx, { from: b.From, to: b.To, body: String(b.Body || '') + (media ? `${b.Body ? '\n' : ''}[${media} picture or file, open it in Twilio]` : ''), id: b.MessageSid });
    twiml(res, '');
  }));
  r.post('/tw/status', wrap(async (req, res) => {
    await textStatus(ctx, req.body.MessageSid, req.body.MessageStatus, req.body.ErrorCode);
    res.sendStatus(204);
  }));

  const recordAttrs = async () => ((await crmSettings(db)).record_calls ? ` record="record-from-answer-dual" recordingStatusCallback="${esc(config.publicUrl)}/tw/recording"` : '');
  const NOTICE = '<Say>This call may be recorded.</Say>';
  // Someone calls your US number: ring your own phone.
  r.post('/tw/voice', wrap(async (req, res) => {
    const from = normalizePhone(req.body.From);
    let contactId: number | null = null;
    if (from) contactId = (await findOrCreateContact(ctx, { phone: from, source: 'incoming call' })).contact.id;
    await db.query(`INSERT INTO calls(contact_id, direction, status, their_number, our_number, provider_id) VALUES ($1,'in','ringing',$2,$3,$4) ON CONFLICT DO NOTHING`, [contactId, from || 'hidden number', req.body.To, req.body.CallSid]);
    if (!config.myPhone) return twiml(res, '<Say>Sorry, nobody can take your call right now.</Say>');
    const rec = await recordAttrs();
    twiml(res, `${rec ? NOTICE : ''}<Dial timeout="20" action="${esc(config.publicUrl)}/tw/voice-done"${rec}><Number>${esc(config.myPhone)}</Number></Dial>`);
  }));
  r.post('/tw/voice-done', wrap(async (req, res) => {
    const answered = req.body.DialCallStatus === 'completed';
    const c = (await db.query(`UPDATE calls SET status = $2, duration = $3 WHERE provider_id = $1 AND status = 'ringing' RETURNING *`, [req.body.CallSid, answered ? 'answered' : 'missed', Number(req.body.DialCallDuration || 0)]))[0];
    if (c && !answered && c.contact_id) await missedCall(ctx, c.contact_id);
    twiml(res, answered ? '<Hangup/>' : '<Say>Sorry we missed you. We will get back to you soon.</Say><Hangup/>');
  }));
  // You picked up: now connect you to the contact.
  r.post('/tw/bridge', wrap(async (req, res) => {
    const c = (await db.query(`SELECT * FROM calls WHERE id = $1`, [Number(req.query.call) || 0]))[0];
    if (!c) return twiml(res, '<Hangup/>');
    const rec = await recordAttrs();
    const num = rec ? `<Number url="${esc(config.publicUrl)}/tw/notice">` : '<Number>';
    twiml(res, `<Dial callerId="${esc(req.body.From)}" action="${esc(config.publicUrl)}/tw/bridge-done?call=${c.id}"${rec}>${num}${esc(c.their_number)}</Number></Dial>`);
  }));
  r.post('/tw/notice', (_req, res) => void twiml(res, NOTICE));
  r.post('/tw/bridge-done', wrap(async (req, res) => {
    await db.query(`UPDATE calls SET status = $2, duration = $3 WHERE id = $1`, [Number(req.query.call) || 0, req.body.DialCallStatus === 'completed' ? 'answered' : 'no answer', Number(req.body.DialCallDuration || 0)]);
    twiml(res, '<Hangup/>');
  }));
  r.post('/tw/call-status', wrap(async (req, res) => {
    // only matters when you never picked up yourself; otherwise bridge-done already wrote the result
    await db.query(`UPDATE calls SET status = 'cancelled' WHERE id = $1 AND status = 'ringing'`, [Number(req.query.call) || 0]);
    res.sendStatus(204);
  }));
  r.post('/tw/recording', wrap(async (req, res) => {
    await db.query(`UPDATE calls SET recording_sid = $2 WHERE provider_id = $1`, [req.body.CallSid, req.body.RecordingSid]);
    res.sendStatus(204);
  }));

  // ---------- Facebook, Instagram, WhatsApp ----------
  r.get('/meta/webhook', (req, res) => {
    const ok = config.metaVerifyToken && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === config.metaVerifyToken;
    ok ? res.type('text/plain').send(String(req.query['hub.challenge'] ?? '')) : res.sendStatus(403);
  });
  r.post('/meta/webhook', wrap(async (req, res) => {
    if (!validMetaSignature((req as any).rawBody, req.headers['x-hub-signature-256'] as string | undefined)) return res.sendStatus(403);
    await receiveSocial(ctx, req.body);
    res.sendStatus(200);
  }));

  r.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    if (!res.headersSent) res.status(500).send(page('Something went wrong', '<h1>Something went wrong</h1><p>Please try again in a few minutes.</p>'));
  });
  return r;
}
