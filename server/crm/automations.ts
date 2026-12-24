import { z } from 'zod';
import type { Ctx } from '../engine/context.js';
import { logEvent } from '../engine/context.js';
import { addSubscriber } from '../engine/newsletter.js';
import { CrmError, addTags, crmSettings, getContact, logActivity, onTrigger, removeTag, type TriggerName } from './contacts.js';
import { sendText } from './sms.js';
import { sendContactEmail } from './email.js';

export const TRIGGERS = ['contact_created', 'tag_added', 'form_submitted', 'appointment_booked', 'deal_stage', 'missed_call', 'text_received'] as const;

export const stepSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), body: z.string().min(1).max(1500) }),
  z.object({ type: z.literal('email'), subject: z.string().min(1).max(300), body: z.string().min(1).max(20000) }),
  z.object({ type: z.literal('wait'), amount: z.number().int().min(1).max(365), unit: z.enum(['minutes', 'hours', 'days']) }),
  z.object({ type: z.literal('wait_before'), hours: z.number().min(0.25).max(720) }),
  z.object({ type: z.literal('add_tag'), tag: z.string().min(1).max(40) }),
  z.object({ type: z.literal('remove_tag'), tag: z.string().min(1).max(40) }),
  z.object({ type: z.literal('task'), title: z.string().min(1).max(300), due_days: z.number().int().min(0).max(365).default(0) }),
  z.object({ type: z.literal('deal'), title: z.string().min(1).max(200), value: z.number().min(0).max(1e9).default(0) }),
  z.object({ type: z.literal('review'), channel: z.enum(['text', 'email']) }),
  z.object({ type: z.literal('newsletter') }),
  z.object({ type: z.literal('stop_if_replied') }),
  z.object({ type: z.literal('only_if_tag'), tag: z.string().min(1).max(40) }),
]);
export type Step = z.infer<typeof stepSchema>;

const MAX_DEPTH = 3; // an automation that adds a tag can start another one, but not forever

export async function trigger(ctx: Ctx, name: TriggerName, contactId: number, value: string, extra: Record<string, unknown>) {
  if (Number(extra.depth ?? 0) >= MAX_DEPTH) return;
  const list = await ctx.db.query(`SELECT * FROM automations WHERE enabled AND trigger = $1`, [name]);
  for (const a of list) {
    const f = a.trigger_filter.trim().toLowerCase();
    if (f && !(name === 'text_received' ? value.toLowerCase().includes(f) : value.toLowerCase() === f)) continue;
    if (!a.steps.length) continue;
    // already going through it: don't start a second copy (a new appointment is a new start)
    const busy = await ctx.db.query(
      `SELECT 1 FROM automation_runs WHERE automation_id = $1 AND contact_id = $2 AND status = 'active' AND COALESCE(context->>'appointment_id','') = $3`,
      [a.id, contactId, String(extra.appointment_id ?? '')],
    );
    if (busy.length) continue;
    await ctx.db.query(`INSERT INTO automation_runs(automation_id, contact_id, steps, context, next_at, created_at) VALUES ($1,$2,$3::jsonb,$4::jsonb,$5,$5)`, [
      a.id, contactId, JSON.stringify(a.steps), JSON.stringify(extra), ctx.now(),
    ]);
  }
}
onTrigger(trigger);

export async function sendReview(ctx: Ctx, contactId: number, channel: 'text' | 'email', kind: 'manual' | 'auto') {
  const s = await crmSettings(ctx.db);
  if (!s.review_link) throw new CrmError('Add your review link in Settings first');
  if (channel === 'text') await sendText(ctx, contactId, s.review_message, { kind });
  else await sendContactEmail(ctx, contactId, { subject: `How did we do, {{firstName|there}}?`, body: s.review_message }, { kind });
  await logActivity(ctx.db, contactId, 'review', `Asked for a review by ${channel}`);
}

async function finish(ctx: Ctx, id: number, status: string, detail: string | null) {
  await ctx.db.query(`UPDATE automation_runs SET status = $2, detail = $3 WHERE id = $1`, [id, status, detail]);
}

export async function automationTick(ctx: Ctx, batch = 25) {
  const due = await ctx.db.query(
    `SELECT r.*, a.name, a.enabled FROM automation_runs r JOIN automations a ON a.id = r.automation_id WHERE r.status = 'active' AND r.next_at <= $1 AND a.enabled ORDER BY r.next_at LIMIT $2`,
    [ctx.now(), batch],
  );
  for (const run of due) {
    try {
      await advance(ctx, run);
    } catch (err: any) {
      await finish(ctx, run.id, 'error', err.message);
      await logEvent(ctx.db, 'error', 'automation', `"${run.name}" stopped: ${err.message}`);
    }
  }
  return due.length;
}

async function advance(ctx: Ctx, run: any) {
  let i: number = run.step;
  while (i < run.steps.length) {
    const s: Step = run.steps[i];
    const contact = await getContact(ctx.db, run.contact_id);
    if (!contact) return finish(ctx, run.id, 'stopped', 'contact deleted');
    let appt: any = null;
    if (run.context.appointment_id) {
      appt = (await ctx.db.query(`SELECT * FROM appointments WHERE id = $1`, [run.context.appointment_id]))[0];
      if (appt?.status !== 'booked') return finish(ctx, run.id, 'stopped', 'appointment cancelled');
    }
    // Move past the step before doing it: after a crash it may be missed, but it is never done twice.
    const mine = await ctx.db.query(`UPDATE automation_runs SET step = $2 WHERE id = $1 AND step = $3 AND status = 'active' RETURNING id`, [run.id, i + 1, i]);
    if (!mine.length) return;
    const wake = (at: Date, step = i + 1) => ctx.db.query(`UPDATE automation_runs SET next_at = $2, step = $3 WHERE id = $1`, [run.id, at, step]);

    if (s.type === 'wait') {
      const ms = { minutes: 60000, hours: 3600000, days: 86400000 }[s.unit];
      await wake(new Date(ctx.now().getTime() + s.amount * ms));
      return;
    }
    if (s.type === 'wait_before') {
      if (appt) {
        const at = new Date(new Date(appt.starts_at).getTime() - s.hours * 3600000);
        if (at > ctx.now()) {
          await wake(at);
          return;
        }
      }
      // booked too late for this reminder (or no appointment): leave out the step it was for
      i += 2;
      await ctx.db.query(`UPDATE automation_runs SET step = $2 WHERE id = $1`, [run.id, i]);
      continue;
    }
    if (s.type === 'only_if_tag' && !contact.tags.includes(s.tag.trim().toLowerCase())) return finish(ctx, run.id, 'stopped', `does not have the tag "${s.tag}"`);
    if (s.type === 'stop_if_replied') {
      const replied = await ctx.db.query(
        `SELECT 1 FROM sms_messages WHERE contact_id = $1 AND direction = 'in' AND created_at > $2
         UNION ALL SELECT 1 FROM messages WHERE contact_id = $1 AND direction = 'in' AND kind = 'reply' AND created_at > $2 LIMIT 1`,
        [contact.id, run.created_at],
      );
      if (replied.length) return finish(ctx, run.id, 'stopped', 'they replied');
    }
    try {
      await act(ctx, s, contact, run);
    } catch (err: any) {
      if (err instanceof CrmError && err.code === 'quiet_hours' && err.retryAt) {
        await wake(err.retryAt, i);
        return;
      }
      if (!(err instanceof CrmError)) throw err;
      // one message that can't go out shouldn't block the tasks and tags after it
      await logActivity(ctx.db, contact.id, 'automation', `"${run.name}" skipped a step: ${err.message}`);
    }
    i++;
  }
  await finish(ctx, run.id, 'done', null);
}

async function act(ctx: Ctx, s: Step, contact: any, run: any) {
  switch (s.type) {
    case 'text':
      await sendText(ctx, contact.id, s.body, { kind: 'auto', extra: run.context });
      break;
    case 'email':
      await sendContactEmail(ctx, contact.id, s, { kind: 'auto', extra: run.context });
      break;
    case 'add_tag':
      await addTags(ctx, contact.id, [s.tag], { depth: Number(run.context.depth ?? 0) + 1 });
      break;
    case 'remove_tag':
      await removeTag(ctx, contact.id, s.tag);
      break;
    case 'task':
      await ctx.db.query(`INSERT INTO tasks(contact_id, title, due_at) VALUES ($1,$2,$3)`, [contact.id, s.title, new Date(ctx.now().getTime() + s.due_days * 86400000)]);
      break;
    case 'deal':
      await ctx.db.query(`INSERT INTO deals(contact_id, title, value, stage_id) VALUES ($1,$2,$3,(SELECT id FROM deal_stages WHERE kind = 'open' ORDER BY position LIMIT 1))`, [contact.id, s.title, s.value]);
      break;
    case 'review':
      await sendReview(ctx, contact.id, s.channel, 'auto');
      break;
    case 'newsletter':
      if (!contact.email) throw new CrmError('no email address for the newsletter');
      await addSubscriber(ctx, { email: contact.email, first_name: contact.first_name, last_name: contact.last_name }, { source: 'form' });
      break;
  }
}
