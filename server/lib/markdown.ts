// A small, safe Markdown renderer for newsletter issues. Output uses inline styles only, so it survives Gmail and Outlook.
// Supported: # ## ### headings, **bold**, *italic*, [links](url), bare links, ![image](url), - and 1. lists, > quotes,
// --- dividers and [[Button text|https://link]] buttons.

export interface MdOptions {
  accent: string;
  /** Rewrites every link target (used for click tracking). */
  link?: (url: string) => string;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const safeUrl = (u: string) => (/^(https?:\/\/|mailto:)/i.test(u.trim()) ? u.trim() : null);

const FONT = `-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;
const P = `margin:0 0 18px;font-size:16px;line-height:1.65;color:#1f2937`;

function inline(src: string, o: MdOptions): string {
  const href = (u: string) => esc(o.link && /^https?:/i.test(u) ? o.link(u) : u);
  const a = (label: string, url: string) => `<a href="${href(url)}" style="color:${o.accent};text-decoration:underline">${label}</a>`;
  // links are pulled out first so their text and address are never touched by the bold / italic rules
  const held: string[] = [];
  const hold = (html: string) => `\u0001${held.push(html) - 1}\u0001`;
  let s = src.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label: string, url: string) => {
    const u = safeUrl(url);
    return u ? hold(a(emphasis(esc(label)), u)) : m;
  });
  s = s.replace(/https?:\/\/[^\s<>()]+[^\s<>().,!?;:'"]/g, (u) => hold(a(esc(u), u)));
  s = emphasis(esc(s));
  return s.replace(/\u0001(\d+)\u0001/g, (_m, i) => held[Number(i)]);
}

function emphasis(s: string) {
  return s
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
}

/** Markdown -> email-safe HTML (the content only, no page around it). */
export function mdToHtml(md: string, o: MdOptions): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    if (!t) {
      i++;
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      out.push(`<div style="margin:28px 0;border-top:1px solid #e5e7eb;font-size:0;line-height:0">&nbsp;</div>`);
      i++;
      continue;
    }
    const h = t.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      const size = [28, 22, 18][h[1].length - 1];
      const top = [8, 28, 22][h[1].length - 1];
      out.push(`<h${h[1].length} style="margin:${top}px 0 12px;font-size:${size}px;line-height:1.3;font-weight:700;color:#111827">${inline(h[2], o)}</h${h[1].length}>`);
      i++;
      continue;
    }
    const btn = t.match(/^\[\[([^|\]]+)\|([^\]]+)\]\]$/);
    if (btn && safeUrl(btn[2])) {
      const url = safeUrl(btn[2])!;
      const target = esc(o.link && /^https?:/i.test(url) ? o.link(url) : url);
      out.push(
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 24px"><tr><td style="border-radius:8px;background:${o.accent}">` +
          `<a href="${target}" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${esc(btn[1].trim())}</a>` +
          `</td></tr></table>`,
      );
      i++;
      continue;
    }
    const img = t.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
    if (img && safeUrl(img[2])) {
      out.push(`<img src="${esc(safeUrl(img[2])!)}" alt="${esc(img[1])}" width="552" style="display:block;width:100%;max-width:552px;height:auto;margin:6px 0 22px;border-radius:10px;border:0">`);
      i++;
      continue;
    }
    if (/^>\s?/.test(t)) {
      const q: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) q.push(lines[i].trim().replace(/^>\s?/, '')), i++;
      out.push(`<blockquote style="margin:0 0 20px;padding:4px 0 4px 16px;border-left:3px solid ${o.accent};font-size:16px;line-height:1.65;color:#4b5563;font-style:italic">${q.map((x) => inline(x, o)).join('<br>')}</blockquote>`);
      continue;
    }
    const isUl = (x: string) => /^[-*]\s+/.test(x.trim());
    const isOl = (x: string) => /^\d+[.)]\s+/.test(x.trim());
    if (isUl(t) || isOl(t)) {
      const ordered = isOl(t);
      const test = ordered ? isOl : isUl;
      const items: string[] = [];
      while (i < lines.length && test(lines[i])) items.push(lines[i].trim().replace(ordered ? /^\d+[.)]\s+/ : /^[-*]\s+/, '')), i++;
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag} style="margin:0 0 18px;padding-left:24px;font-size:16px;line-height:1.65;color:#1f2937">${items.map((x) => `<li style="margin:0 0 6px">${inline(x, o)}</li>`).join('')}</${tag}>`);
      continue;
    }
    // paragraph: runs until a blank line or the start of another block
    const para: string[] = [];
    while (i < lines.length) {
      const x = lines[i].trim();
      if (!x || /^(#{1,3})\s+/.test(x) || /^>\s?/.test(x) || isUl(x) || isOl(x) || /^(-{3,}|\*{3,}|_{3,})$/.test(x) || /^\[\[[^\]]+\]\]$/.test(x) || /^!\[[^\]]*\]\([^)]+\)$/.test(x)) break;
      para.push(x);
      i++;
    }
    out.push(`<p style="${P}">${para.map((x) => inline(x, o)).join('<br>')}</p>`);
  }
  return out.join('\n');
}

/** Markdown -> readable plain text (the text part of the email). */
export function mdToText(md: string): string {
  return md
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => {
      const t = l.trim();
      const btn = t.match(/^\[\[([^|\]]+)\|([^\]]+)\]\]$/);
      if (btn) return `${btn[1].trim()}: ${btn[2].trim()}`;
      const img = t.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
      if (img) return img[1] ? `[${img[1]}]` : '';
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) return '----------';
      return l
        .replace(/^\s*#{1,3}\s+/, '')
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
        .replace(/\*\*([^*\n]+)\*\*/g, '$1')
        .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1$2');
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Every http(s) link in an issue, in order, without repeats. */
export function mdLinks(md: string): string[] {
  const out = new Set<string>();
  for (const m of md.matchAll(/\]\((https?:\/\/[^)\s]+)\)|\|(https?:\/\/[^\]\s]+)\]\]|(https?:\/\/[^\s<>()\]]+[^\s<>()\].,!?;:'"])/g)) out.add(m[1] || m[2] || m[3]);
  return [...out];
}

export const EMAIL_FONT = FONT;
