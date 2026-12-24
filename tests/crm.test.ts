import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { setup } from './helpers.js';
import { FakePhoneClient, blastTick, receiveText, sendText, startBlast, validTwilioSignature, UnknownResult } from '../server/crm/sms.js';
import { findOrCreateContact, normalizePhone, promoteLead, recordConsent, updateContact, addTags } from '../server/crm/contacts.js';
import { automationTick } from '../server/crm/automations.js';
import { bookFromPage, freeSlots, zonedTime, cancelAppointment } from '../server/crm/booking.js';
import { sendContactEmail } from '../server/crm/email.js';
import { handleInbound } from '../server/engine/sync.js';
import { crmPublicRouter } from '../server/routes/crm-public.js';
import { crmApi } from '../server/routes/crm.js';
import { makeToken } from '../server/lib/tokens.js';
import { config } from '../server/config.js';

// One database for the file (starting one takes seconds); every test uses its own people.
let t: Awaited<ReturnType<typeof setup>>;
let tel: FakePhoneClient;
let server: Server;
let base = '';
const NOON = '2026-10-21T18:00:00Z'; // 2pm New York, 11am Los Angeles
let n = 1000;
const newPhone = () => `+1212555${String(n++).padStart(4, '0')}`;
const person = async (consent = true, extra: any = {}) => {
  const { contact } = await findOrCreateContact(t.ctx, { first_name: 'Dana', phone: newPhone(), ...extra });
  if (consent) await recordConsent(t.ctx, contact.id, 'test', 'agreed');
  return contact;
};
const automation = (trigger: string, steps: any[], filter = '') =>
  t.db.query(`INSERT INTO automations(name, trigger, trigger_filter, steps, enabled) VALUES ('A',$1,$2,$3::jsonb,true) RETURNING *`, [trigger, filter, JSON.stringify(steps)]).then((r) => r[0]);
const to = (phone: string) => tel.sent.filter((s) => s.to === phone);

beforeAll(async () => {
  t = await setup(NOON);
  tel = new FakePhoneClient();
  t.ctx.phone = tel;
  await t.db.query(`INSERT INTO settings(key, value) VALUES ('crm', $1)`, [JSON.stringify({ business_name: 'Test Co', business_address: '1 Main St, Austin TX', review_link: 'https://example.com/r', missed_call_text: 'Sorry we missed you, {{firstName|there}}' })]);
  const app = express();
  app.use(express.json({ verify: (req: any, _res, buf) => { req.rawBody = buf; } }), express.urlencoded({ extended: false }));
  app.use(crmPublicRouter(t.ctx));
  app.use('/api/crm', crmApi(t.ctx));
  server = app.listen(0);
  await new Promise((ok) => server.once('listening', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60000);
afterAll(() => void server?.close());

describe('who can be texted', () => {
  it('reads US and international numbers, refuses nonsense', () => {
    expect(normalizePhone('(212) 555-0147')).toBe('+12125550147');
    expect(normalizePhone('1-212-555-0147')).toBe('+12125550147');
    expect(normalizePhone('+91 98765 43210')).toBe('+919876543210');
    expect(normalizePhone('12345')).toBeNull();
  });
  it('refuses to text someone who never agreed', async () => {
    const c = await person(false);
    await expect(sendText(t.ctx, c.id, 'Hi', { kind: 'manual' })).rejects.toThrow(/permission/i);
    expect(to(c.phone)).toHaveLength(0);
  });
  it('lets you answer someone who texted first, but not add them to a bulk text', async () => {
    const phone = newPhone();
    await receiveText(t.ctx, { from: phone, to: '+1', body: 'Do you do kitchens?', id: `in-${phone}` });
    const [c] = await t.db.query(`SELECT * FROM contacts WHERE phone = $1`, [phone]);
    await sendText(t.ctx, c.id, 'Yes we do', { kind: 'manual' });
    expect(to(phone)).toHaveLength(1);
    await expect(sendText(t.ctx, c.id, 'Sale', { kind: 'blast' })).rejects.toThrow(/permission/i);
  });
  it('STOP blocks every kind of text, consent cannot override it, START undoes it', async () => {
    const c = await person();
    await receiveText(t.ctx, { from: c.phone, to: '+1', body: ' Stop. ', id: `stop-${c.id}` });
    await recordConsent(t.ctx, c.id, 'test', 'agreed again');
    for (const kind of ['manual', 'auto', 'blast'] as const) await expect(sendText(t.ctx, c.id, 'Hi', { kind })).rejects.toThrow(/STOP/);
    await receiveText(t.ctx, { from: c.phone, to: '+1', body: 'START', id: `start-${c.id}` });
    await sendText(t.ctx, c.id, 'Welcome back', { kind: 'manual' });
    expect(to(c.phone)).toHaveLength(1);
  });
  it('drops the permission when the phone number changes', async () => {
    const c = await person();
    expect((await updateContact(t.ctx, c.id, { phone: newPhone() })).sms_consent_at).toBeNull();
  });
  it('a cold lead turned into a contact has no permission to be texted', async () => {
    const [l] = await t.db.query(`INSERT INTO leads(email, domain, first_name, phone) VALUES ('lee@x.com','x.com','Lee',$1) RETURNING id`, [newPhone()]);
    const c = await promoteLead(t.ctx, l.id);
    expect([c.lead_id, c.sms_consent_at]).toEqual([l.id, null]);
    await expect(sendText(t.ctx, c.id, 'Hi', { kind: 'manual' })).rejects.toThrow(/permission/i);
  });
});

describe('bulk texts', () => {
  it('goes only to people who agreed, once each, with the STOP line', async () => {
    const yes = await person(true, { tags: ['b1'] });
    const no = await person(false, { tags: ['b1'] });
    const [b] = await t.db.query(`INSERT INTO sms_blasts(name, body, audience_tag) VALUES ('B','Hello {{firstName}}','b1') RETURNING id`);
    await startBlast(t.ctx, b.id);
    await expect(startBlast(t.ctx, b.id)).rejects.toThrow(/already/);
    await Promise.all([blastTick(t.ctx), blastTick(t.ctx)]);
    await blastTick(t.ctx);
    expect(to(yes.phone).map((s) => s.body)).toEqual(['Hello Dana\nReply STOP to opt out']);
    expect(to(no.phone)).toHaveLength(0);
    expect((await t.db.query(`SELECT status FROM sms_blasts WHERE id = $1`, [b.id]))[0].status).toBe('sent');
  });
  it('waits for daytime in both coasts, then sends', async () => {
    const c = await person(true, { tags: ['b2'] });
    const [b] = await t.db.query(`INSERT INTO sms_blasts(name, body, audience_tag) VALUES ('B','Hi','b2') RETURNING id`);
    t.setNow('2026-10-22T13:30:00Z'); // 9:30 New York, 6:30 Los Angeles
    await startBlast(t.ctx, b.id);
    await blastTick(t.ctx);
    expect(to(c.phone)).toHaveLength(0);
    t.setNow('2026-10-22T16:05:00Z');
    await blastTick(t.ctx);
    expect(to(c.phone)).toHaveLength(1);
    t.setNow(NOON);
  });
  it('never repeats a text when the phone company did not answer', async () => {
    await person(true, { tags: ['b3'] });
    const [b] = await t.db.query(`INSERT INTO sms_blasts(name, body, audience_tag) VALUES ('B','Hi','b3') RETURNING id`);
    let tries = 0;
    t.ctx.phone = Object.assign(new FakePhoneClient(), { text: async () => { tries++; throw new UnknownResult('timeout'); } });
    await startBlast(t.ctx, b.id);
    for (let i = 0; i < 3; i++) await blastTick(t.ctx);
    t.ctx.phone = tel;
    expect(tries).toBe(1);
  });
});

describe('automations', () => {
  it('texts, waits, and stops when the person replies', async () => {
    const a = await automation('tag_added', [{ type: 'text', body: 'One' }, { type: 'wait', amount: 1, unit: 'days' }, { type: 'stop_if_replied' }, { type: 'text', body: 'Two' }], 'quote');
    const quiet = await person(), talks = await person();
    await addTags(t.ctx, quiet.id, ['Quote']);
    await addTags(t.ctx, talks.id, ['quote']);
    await automationTick(t.ctx);
    t.advance(3600000);
    await receiveText(t.ctx, { from: talks.phone, to: '+1', body: 'Call me', id: `r-${talks.id}` });
    t.advance(23 * 3600000);
    await automationTick(t.ctx);
    expect(to(quiet.phone).map((s) => s.body)).toEqual(['One', 'Two']);
    expect(to(talks.phone).map((s) => s.body)).toEqual(['One']);
    await t.db.query(`DELETE FROM automations WHERE id = $1`, [a.id]);
    t.setNow(NOON);
  });
  it('two automations that trigger each other do not run forever', async () => {
    const a = await automation('tag_added', [{ type: 'remove_tag', tag: 'pong' }, { type: 'add_tag', tag: 'pong' }], 'ping');
    const b = await automation('tag_added', [{ type: 'remove_tag', tag: 'ping' }, { type: 'add_tag', tag: 'ping' }], 'pong');
    const c = await person();
    await addTags(t.ctx, c.id, ['ping']);
    for (let i = 0; i < 10; i++) await automationTick(t.ctx);
    const [{ runs }] = await t.db.query(`SELECT count(*)::int AS runs FROM automation_runs WHERE contact_id = $1`, [c.id]);
    expect(runs).toBeLessThanOrEqual(3);
    await t.db.query(`DELETE FROM automations WHERE id = ANY($1::int[])`, [[a.id, b.id]]);
  });
});

describe('booking', () => {
  const makePage = (slug: string) => t.db.query(`INSERT INTO booking_pages(name, slug, duration, notice_hours, days_ahead) VALUES ('Intro call',$1,30,1,7) RETURNING *`, [slug]).then((r) => r[0]);
  it('handles daylight saving', () => {
    expect(zonedTime(2026, 3, 7, 540, 'America/New_York')!.toISOString()).toBe('2026-03-07T14:00:00.000Z');
    expect(zonedTime(2026, 3, 9, 540, 'America/New_York')!.toISOString()).toBe('2026-03-09T13:00:00.000Z');
    expect(zonedTime(2026, 3, 8, 150, 'America/New_York')).toBeNull();
  });
  it('never books the same time twice, sends the reminder, and stops it after a cancellation', async () => {
    const p = await makePage('intro');
    const a = await automation('appointment_booked', [{ type: 'wait_before', hours: 2 }, { type: 'text', body: 'See you at {{appointmentTime}}' }], String(p.id));
    const slot = (await freeSlots(t.ctx, p)).find((s) => s.toISOString() === '2026-10-22T18:00:00.000Z')!;
    const book = (start: Date, phone: string) => bookFromPage(t.ctx, p, { start: start.toISOString(), first_name: 'Sam', phone, consent: true });
    const [p1, p2, p3] = [newPhone(), newPhone(), newPhone()];
    const both = await Promise.allSettled([book(slot, p1), book(slot, p2)]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const cancelled = await book(new Date('2026-10-22T19:00:00Z'), p3);
    await cancelAppointment(t.ctx, cancelled.id);
    await automationTick(t.ctx);
    t.setNow('2026-10-22T17:05:00Z');
    await automationTick(t.ctx);
    expect([...to(p1), ...to(p2)].map((s) => s.body)).toEqual(['See you at Thu, Oct 22, 2:00 PM EDT']);
    expect(to(p3)).toHaveLength(0);
    await t.db.query(`DELETE FROM automations WHERE id = $1`, [a.id]);
    t.setNow(NOON);
  });
  it('offers no times when Google Calendar cannot be read', async () => {
    const p = await makePage('gcal');
    await t.db.query(`UPDATE settings SET value = value || '{"google_calendar":"me@x.com"}'::jsonb WHERE key = 'crm'`);
    t.ctx.calendar = { busy: async () => { throw new Error('denied'); }, add: async () => 'x', remove: async () => {} };
    await expect(freeSlots(t.ctx, p)).rejects.toThrow(/not available/);
    t.ctx.calendar = undefined;
    await t.db.query(`UPDATE settings SET value = value - 'google_calendar' WHERE key = 'crm'`);
  });
});

describe('contact emails', () => {
  it('sends, files the reply under the contact, and respects unsubscribe', async () => {
    const [mb] = await t.db.query(`INSERT INTO mailboxes(email, from_name) VALUES ('me@test.co','Me') RETURNING *`);
    const { contact: c } = await findOrCreateContact(t.ctx, { first_name: 'Ann', email: 'ann@client.com' });
    await sendContactEmail(t.ctx, c.id, { subject: 'Hi {{firstName}}', body: 'Hello' }, { kind: 'auto' });
    expect(t.mail.sent.at(-1)!.raw).toContain('List-Unsubscribe-Post');
    const [out] = await t.db.query(`SELECT * FROM messages WHERE contact_id = $1`, [c.id]);
    expect(await handleInbound(t.ctx, mb, { id: 'g1', threadId: out.gmail_thread_id, headers: { from: 'Ann <ann@client.com>', subject: 'Re: Hi Ann' }, text: 'Sounds good', snippet: 'Sounds good' })).toBe(true);
    expect(await t.db.query(`SELECT direction FROM messages WHERE contact_id = $1 ORDER BY id`, [c.id])).toEqual([{ direction: 'out' }, { direction: 'in' }]);
    expect((await fetch(`${base}/uc/${makeToken('cu', c.id)}`, { method: 'POST' })).status).toBe(200);
    await expect(sendContactEmail(t.ctx, c.id, { subject: 'a', body: 'b' }, { kind: 'manual' })).rejects.toThrow(/do-not-contact/);
  });
});

describe('public pages', () => {
  const post = (path: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body) });
  it('form: consent only when ticked, existing details kept, STOP kept, HTML escaped', async () => {
    const f = await (await fetch(`${base}/api/crm/forms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Get a <b>quote</b>', tag: 'web', fields: [{ key: 'first_name', label: 'First name', type: 'text' }, { key: 'phone', label: 'Phone', type: 'phone', required: true }, { key: 'budget', label: 'Budget', type: 'text' }] }) })).json();
    const html = await (await fetch(`${base}/f/${f.slug}`)).text();
    expect(html).toContain('Get a &lt;b&gt;quote');
    expect(html).not.toContain('checked>');
    const phone = newPhone();
    expect((await post(`/f/${f.slug}`, { first_name: 'Kim', phone, budget: '<script>' })).status).toBe(200);
    const get = async () => (await t.db.query(`SELECT * FROM contacts WHERE phone = $1`, [phone]))[0];
    expect(await get()).toMatchObject({ first_name: 'Kim', sms_consent_at: null, tags: ['web'], custom: { budget: '<script>' } });
    await receiveText(t.ctx, { from: phone, to: '+1', body: 'STOP', id: `s-${phone}` });
    await post(`/f/${f.slug}`, { first_name: 'Hacker', phone, _consent: 'yes' });
    const c = await get();
    expect(c.first_name).toBe('Kim');
    expect(c.sms_consent_at).not.toBeNull();
    expect(c.sms_opt_out_at).not.toBeNull();
    expect((await post(`/f/${f.slug}`, { first_name: 'NoPhone' })).status).toBe(400);
  });
  it('Twilio requests must be signed; a missed call gets one text back', async () => {
    config.twilioToken = 'test-token';
    config.myPhone = '+919800000000';
    const sign = (path: string, body: Record<string, string>) =>
      crypto.createHmac('sha1', 'test-token').update(config.publicUrl + path + Object.keys(body).sort().map((k) => k + body[k]).join('')).digest('base64');
    const from = newPhone();
    const call = { From: from, To: '+13125550100', CallSid: 'CA1' };
    expect((await post('/tw/voice', call)).status).toBe(403);
    expect((await post('/tw/voice', call, { 'x-twilio-signature': sign('/tw/voice', { ...call, From: '+1' }) })).status).toBe(403);
    const xml = await (await post('/tw/voice', call, { 'x-twilio-signature': sign('/tw/voice', call) })).text();
    expect(xml).toContain('<Number>+919800000000</Number>');
    const done = { CallSid: 'CA1', DialCallStatus: 'no-answer' };
    for (let i = 0; i < 2; i++) await post('/tw/voice-done', done, { 'x-twilio-signature': sign('/tw/voice-done', done) });
    expect(to(from).map((s) => s.body)).toEqual(['Sorry we missed you, there']);
    expect(validTwilioSignature('x', {}, 'abc', '')).toBe(false);
    config.twilioToken = '';
    config.myPhone = '';
  });
  it('social: signed messages only, no duplicates, no reply after 24 hours', async () => {
    config.metaSecret = 'meta-secret';
    const send = (sig?: string) => {
      const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { contacts: [{ wa_id: '12125550999', profile: { name: 'Wes' } }], messages: [{ from: '12125550999', id: 'wa1', type: 'text', text: { body: 'Hello' } }] } }] }] });
      return fetch(`${base}/meta/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig ?? `sha256=${crypto.createHmac('sha256', 'meta-secret').update(body).digest('hex')}` }, body });
    };
    expect((await send('sha256=bad')).status).toBe(403);
    await send();
    await send();
    const [th] = await (await fetch(`${base}/api/crm/social`)).json();
    expect(th).toMatchObject({ channel: 'whatsapp', name: 'Wes', unread: 1 });
    const reply = () => fetch(`${base}/api/crm/social/${th.id}/reply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"body":"Hi Wes"}' });
    expect((await (await reply()).json()).status).toBe('test');
    t.advance(25 * 3600000);
    expect((await reply()).status).toBe(400);
    t.setNow(NOON);
    config.metaSecret = '';
  });
});
