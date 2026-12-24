// CRM tools for the Claude connector. They call the same /api routes as the screens, so every safety rule applies.
import { z } from 'zod';
import { TRIGGERS, stepSchema } from './crm/automations.js';

type Tool = (name: string, description: string, shape: z.ZodRawShape, fn: (a: any) => Promise<unknown>, logWrite?: boolean) => unknown;
type Call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => Promise<unknown>;

export function crmTools(tool: Tool, call: Call, qs: (o: Record<string, unknown>) => string) {
  const id = z.number().int();
  const APPROVED = ' ONLY call after the user approved this exact message and recipient in chat.';
  const VARS = ' Variables: {{firstName|there}}, {{company|your company}}, {{businessName}}, {{reviewLink}}, {{appointmentTime}}.';

  tool('crm_overview', 'CRM summary: contacts, deals by stage, open tasks, upcoming appointments, unread texts, and what is still to set up.', {}, () => call('GET', '/crm/home'));
  tool('crm_search_contacts', 'Find contacts by name, company, email, phone or tag (50 per page).', { q: z.string().optional(), tag: z.string().optional(), page: id.optional() }, (a) => call('GET', `/crm/contacts${qs(a)}`));
  tool('crm_get_contact', 'Everything about one contact: details, text permission, activity, texts, emails, calls, deals, tasks, appointments.', { contact_id: id }, (a) => call('GET', `/crm/contacts/${a.contact_id}`));
  const person = {
    first_name: z.string().optional(), last_name: z.string().optional(), company: z.string().optional(), email: z.string().optional(), phone: z.string().optional(),
    timezone: z.string().optional().describe('IANA zone'), custom: z.record(z.string(), z.string()).optional(),
  };
  tool('crm_add_contact', 'Add a contact (email or phone needed). If they exist, only blank details are filled in and existed=true.', { ...person, tags: z.array(z.string()).optional() }, (a) => call('POST', '/crm/contacts', a), true);
  tool('crm_update_contact', 'Change a contact\'s details.', { contact_id: id, ...person }, ({ contact_id, ...b }) => call('PATCH', `/crm/contacts/${contact_id}`, b), true);
  tool('crm_add_tags', 'Add tags. This can start automations that react to a tag.', { contact_id: id, tags: z.array(z.string()).min(1) }, ({ contact_id, ...b }) => call('POST', `/crm/contacts/${contact_id}/tags`, b), true);
  tool('crm_add_note', 'Add a note to a contact.', { contact_id: id, body: z.string().min(1) }, (a) => call('POST', `/crm/contacts/${a.contact_id}/note`, { body: a.body }), true);
  tool('crm_lead_to_contact', 'Turn a cold-email lead into a CRM contact (lead_id from search_leads). Does not give permission to text.', { lead_id: id }, (a) => call('POST', '/crm/contacts/from-lead', a), true);
  tool('crm_record_text_permission', 'Record that a contact agreed to get texts. Only when the user states, for this person, how and when they agreed. Never infer it.', { contact_id: id, how: z.string().min(5) }, (a) => call('POST', `/crm/contacts/${a.contact_id}/consent`, { how: a.how }), true);

  tool('crm_list_texts', 'Text conversations, newest first, with unread counts.', {}, () => call('GET', '/crm/texts'));
  tool('crm_get_texts', 'One text conversation. Marks it read.', { contact_id: id }, (a) => call('GET', `/crm/texts/${a.contact_id}`));
  tool('crm_send_text', `Text one contact.${VARS}${APPROVED}`, { contact_id: id, body: z.string().min(1).max(1500) }, (a) => call('POST', `/crm/contacts/${a.contact_id}/text`, { body: a.body }), true);
  tool('crm_send_email', `Email one contact from the connected mailbox.${VARS}${APPROVED}`, { contact_id: id, subject: z.string(), body: z.string() }, ({ contact_id, ...b }) => call('POST', `/crm/contacts/${contact_id}/email`, b), true);
  tool('crm_ask_for_review', `Send the saved review request to one contact.${APPROVED}`, { contact_id: id, channel: z.enum(['text', 'email']) }, (a) => call('POST', `/crm/contacts/${a.contact_id}/review`, { channel: a.channel }), true);

  tool('crm_list_social', 'Facebook, Instagram and WhatsApp conversations, newest first.', {}, () => call('GET', '/crm/social'));
  tool('crm_get_social', 'One social conversation. Marks it read.', { thread_id: id }, (a) => call('GET', `/crm/social/${a.thread_id}`));
  tool('crm_reply_social', `Reply on Facebook, Instagram or WhatsApp (only within 24 hours of their last message).${APPROVED}`, { thread_id: id, body: z.string().min(1).max(1000) }, (a) => call('POST', `/crm/social/${a.thread_id}/reply`, { body: a.body }), true);

  tool('crm_bulk_text_audience', 'How many contacts (optionally with a tag) can be texted, and why the others cannot.', { tag: z.string().optional() }, (a) => call('GET', `/crm/blasts/audience${qs(a)}`));
  tool('crm_list_bulk_texts', 'Bulk texts and their results.', {}, () => call('GET', '/crm/blasts'));
  tool('crm_draft_bulk_text', `Write a bulk text as a draft. Nothing is sent. "Reply STOP to opt out" is added automatically.${VARS}`, { name: z.string(), body: z.string().max(1400), audience_tag: z.string().optional().describe('Leave out for everyone who agreed') }, (a) => call('POST', '/crm/blasts', a), true);
  tool('crm_start_bulk_text', 'Send a drafted bulk text, now or at a set time. ONLY call after the user approved the exact text and the number of people in chat.', { blast_id: id, at: z.string().optional().describe('ISO time') }, (a) => call('POST', `/crm/blasts/${a.blast_id}/start`, { at: a.at }), true);
  tool('crm_stop_bulk_text', 'Stop a bulk text that is sending or scheduled.', { blast_id: id }, (a) => call('POST', `/crm/blasts/${a.blast_id}/stop`, {}), true);

  tool('crm_list_deals', 'Pipeline stages and deals.', {}, () => call('GET', '/crm/deals'));
  tool('crm_add_deal', 'Add a deal (first stage unless given).', { title: z.string(), value: z.number().optional(), contact_id: id.optional(), stage_id: id.optional() }, (a) => call('POST', '/crm/deals', a), true);
  tool('crm_update_deal', 'Move or change a deal. Changing the stage can start automations.', { deal_id: id, title: z.string().optional(), value: z.number().optional(), contact_id: id.optional(), stage_id: id.optional() }, ({ deal_id, ...b }) => call('PATCH', `/crm/deals/${deal_id}`, b), true);

  tool('crm_list_tasks', 'Open tasks, or finished ones with done=true.', { done: z.boolean().optional() }, (a) => call('GET', `/crm/tasks${a.done ? '?done=1' : ''}`));
  tool('crm_add_task', 'Add a task.', { title: z.string(), due_at: z.string().optional().describe('ISO time with offset'), contact_id: id.optional() }, (a) => call('POST', '/crm/tasks', a), true);
  tool('crm_finish_task', 'Mark a task done (or open again).', { task_id: id, done: z.boolean().default(true) }, (a) => call('PATCH', `/crm/tasks/${a.task_id}`, { done: a.done }), true);

  tool('crm_list_appointments', 'Appointments between two dates (default: next 90 days).', { from: z.string().optional(), to: z.string().optional() }, (a) => call('GET', `/crm/appointments${qs(a)}`));
  tool('crm_add_appointment', 'Book an appointment. Can start automations such as a confirmation message.', { contact_id: id, title: z.string(), starts_at: z.string().describe('ISO time with offset'), minutes: id, notes: z.string().optional() }, (a) => call('POST', '/crm/appointments', a), true);
  tool('crm_cancel_appointment', 'Cancel an appointment. Only after the user confirmed in chat.', { appointment_id: id }, (a) => call('POST', `/crm/appointments/${a.appointment_id}/cancel`, {}), true);

  tool('crm_list_automations', 'Automations with their steps and how many people are in them.', {}, () => call('GET', '/crm/automations'));
  tool('crm_save_automation', `Create an automation, or replace one by id. New ones start switched off. trigger_filter: tag for tag_added, form id for form_submitted, booking page id for appointment_booked, stage id for deal_stage, a word for text_received; empty = always. "wait_before" waits until N hours before the appointment.${VARS}`,
    { automation_id: id.optional(), name: z.string(), trigger: z.enum(TRIGGERS), trigger_filter: z.string().optional(), steps: z.array(stepSchema) },
    ({ automation_id, ...b }) => (automation_id ? call('PUT', `/crm/automations/${automation_id}`, b) : call('POST', '/crm/automations', b)), true);
  tool('crm_switch_automation', 'Turn an automation on or off. Turning on lets it send messages by itself: ONLY after the user approved its steps in chat.', { automation_id: id, enabled: z.boolean() }, (a) => call('POST', `/crm/automations/${a.automation_id}/enabled`, { enabled: a.enabled }), true);

  tool('crm_list_forms', 'Forms and surveys. Public address: /f/<slug>.', {}, () => call('GET', '/crm/forms'));
  tool('crm_form_answers', 'Latest answers to a form.', { form_id: id }, (a) => call('GET', `/crm/forms/${a.form_id}/submissions`));
  tool('crm_list_booking_pages', 'Booking pages. Public address: /book/<slug>.', {}, () => call('GET', '/crm/booking-pages'));
}
