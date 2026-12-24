import crypto from 'node:crypto';
import type { Ctx } from '../engine/context.js';
import { config } from '../config.js';
import { CrmError } from './contacts.js';

// Facebook Messenger, Instagram and WhatsApp through Meta's official API.
export type Channel = 'facebook' | 'instagram' | 'whatsapp';
const GRAPH = `https://graph.facebook.com/${config.metaVersion}`;

export const socialReady = () => ({
  facebook: !!(config.metaSecret && config.metaPageToken),
  instagram: !!(config.metaSecret && config.metaPageToken),
  whatsapp: !!(config.metaSecret && config.whatsappToken && config.whatsappPhoneId),
});

/** Meta signs the exact bytes it sends. */
export function validMetaSignature(raw: Buffer | undefined, header: string | undefined, secret = config.metaSecret) {
  if (!secret || !raw || !header) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
  return expected.length === header.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(header));
}

async function receive(ctx: Ctx, channel: Channel, from: string, id: string, body: string, name = '') {
  if (!from || !id) return;
  const [t] = await ctx.db.query(
    `INSERT INTO social_threads(channel, external_id, name, last_in_at) VALUES ($1,$2,$3,$4)
     ON CONFLICT (channel, external_id) DO UPDATE SET last_in_at = EXCLUDED.last_in_at, name = CASE WHEN social_threads.name = '' THEN EXCLUDED.name ELSE social_threads.name END RETURNING *`,
    [channel, from, name, ctx.now()],
  );
  if (channel === 'whatsapp' && !t.contact_id) await ctx.db.query(`UPDATE social_threads SET contact_id = (SELECT id FROM contacts WHERE phone = $2) WHERE id = $1`, [t.id, `+${from}`]);
  await ctx.db.query(`INSERT INTO social_messages(thread_id, direction, body, status, provider_id, read, created_at) VALUES ($1,'in',$2,'received',$3,false,$4) ON CONFLICT DO NOTHING`, [t.id, body, id, ctx.now()]);
}

export async function receiveSocial(ctx: Ctx, p: any) {
  if (p?.object === 'page' || p?.object === 'instagram') {
    const channel: Channel = p.object === 'page' ? 'facebook' : 'instagram';
    for (const e of p.entry ?? []) {
      for (const m of e.messaging ?? []) {
        if (!m.message?.mid || m.message.is_echo) continue; // echoes are our own messages
        await receive(ctx, channel, String(m.sender?.id ?? ''), m.message.mid, m.message.text || '[picture or file, open it in the app they wrote from]');
      }
    }
  } else if (p?.object === 'whatsapp_business_account') {
    for (const e of p.entry ?? []) {
      for (const c of e.changes ?? []) {
        for (const m of c.value?.messages ?? []) {
          const who = c.value.contacts?.find((x: any) => x.wa_id === m.from)?.profile?.name ?? '';
          await receive(ctx, 'whatsapp', String(m.from ?? ''), m.id, m.text?.body || `[${m.type || 'file'}, open it in WhatsApp]`, who);
        }
      }
    }
  }
}

export async function replySocial(ctx: Ctx, threadId: number, body: string) {
  const text = body.trim();
  if (!text) throw new CrmError('Write a message first');
  if (text.length > 1000) throw new CrmError('That message is too long (1,000 characters at most)');
  const t = (await ctx.db.query(`SELECT * FROM social_threads WHERE id = $1`, [threadId]))[0];
  if (!t) throw new CrmError('Conversation not found', 'not_found');
  if (!t.last_in_at || ctx.now().getTime() - new Date(t.last_in_at).getTime() > 24 * 3600000) {
    throw new CrmError('Meta only allows replies within 24 hours of their last message. Wait until they write again.', 'window');
  }
  const live = socialReady()[t.channel as Channel] && !config.dryRun;
  const [row] = await ctx.db.query(`INSERT INTO social_messages(thread_id, direction, body, status, created_at) VALUES ($1,'out',$2,$3,$4) RETURNING *`, [t.id, text, live ? 'sending' : 'test', ctx.now()]);
  if (!live) return row;
  const wa = t.channel === 'whatsapp';
  const fail = async (status: string, message: string) => {
    await ctx.db.query(`UPDATE social_messages SET status = $2, error = $3 WHERE id = $1`, [row.id, status, message]);
    throw new CrmError(message, status);
  };
  let res: globalThis.Response;
  try {
    res = await fetch(wa ? `${GRAPH}/${config.whatsappPhoneId}/messages` : `${GRAPH}/me/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${wa ? config.whatsappToken : config.metaPageToken}` },
      body: JSON.stringify(wa ? { messaging_product: 'whatsapp', to: t.external_id, type: 'text', text: { body: text } } : { recipient: { id: t.external_id }, messaging_type: 'RESPONSE', message: { text } }),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    return fail('unknown', 'Meta did not answer. Check the conversation before sending it again.');
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) return fail(res.status >= 500 ? 'unknown' : 'failed', `Meta refused: ${data.error?.message || res.status}`);
  return (await ctx.db.query(`UPDATE social_messages SET status = 'sent', provider_id = $2 WHERE id = $1 RETURNING *`, [row.id, data.message_id ?? data.messages?.[0]?.id ?? null]))[0];
}
