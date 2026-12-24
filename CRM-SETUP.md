# Conversion Hub: going live

Do these in order. Steps 1 and 2 put the CRM online. The rest can wait, and each one works on its own.
Never paste passwords, keys or tokens into a chat. Type them straight into Render → your app → **Environment**.

## 1. Hosting

- **Render (runs the app):** the free plan can run it, but Render says free apps are not for real business use and may restart at any time. The $7 a month plan (0.5 CPU, 512 MB) is the right one.
- **Neon (keeps the data):** the app checks for work every few seconds, so the database never sleeps. That is about 180 compute hours a month. The free plan includes 100. On the paid Launch plan it comes to about $19 a month.
- **Cheaper choice:** Render's own database starts at $6 a month plus storage. Your data has to be moved there first.
- Check your real usage in both dashboards before you pay for anything.

Prices checked on 24 December 2026.

## 2. Your own domain

Use your main agency domain, for example `app.youragency.com`. Don't use one of the cold email domains.

1. Render → your app → **Settings → Custom Domains → Add Custom Domain** → type `app.youragency.com`.
2. Render shows a DNS record. Add it where you manage the domain's DNS.
3. Back in Render, press **Verify**. HTTPS is set up for you.
4. Render → **Environment** → set `PUBLIC_URL` to `https://app.youragency.com` (no slash at the end) → **Save**.
5. Keep the old `onrender.com` address switched on. Unsubscribe links in emails you already sent use it.

## 3. Business details

In the app: **Settings → Business**. Add your business name, postal address and review link.

## 4. Texts and calls (Twilio)

1. Make a Twilio account, upgrade it, and buy one US number that can do texts and calls.
2. In Twilio, register for **A2P 10DLC**. US phone companies block business texts from unregistered numbers. Twilio asks for your business details and samples of your messages, and shows which kinds of business it accepts. Approval can take days or weeks.
   - For "how do people agree?", give the link to one of your forms with the text permission checkbox.
3. In Twilio, allow calls to India (**Voice → Geographic permissions**), so your own phone can ring.
4. In Render → **Environment**, add:

   | Name | Value |
   |---|---|
   | `TWILIO_ACCOUNT_SID` | from the Twilio home page |
   | `TWILIO_AUTH_TOKEN` | from the Twilio home page |
   | `TWILIO_NUMBERS` | your number, like `+12125550100`. Two numbers: put a comma between them |
   | `MY_PHONE` | your own phone, like `+91...`. It rings when someone calls you |

5. In Twilio, open the number. Copy the two addresses from the app's **Settings → Texts and calls** into "A message comes in" and "A call comes in" (both: Webhook, HTTP POST).
6. After Twilio approves you, add `SMS_LIVE` = `true` in Render. Until then the app stays in test mode. `DRY_RUN` must not be `true`.
7. Text and call your own phone first.

## 5. Google Calendar

You need a working Google Workspace account. Suspended ones will not work.

1. Google Cloud, in the same project as your email key: turn on the **Google Calendar API**.
2. Google Admin → **Security → API controls → Domain-wide delegation** → edit the client you already have → add `https://www.googleapis.com/auth/calendar`, and keep what is there.
3. In the app: **Settings → Google Calendar** → type your calendar's email address → **Save**. The app checks that it can open it.

## 6. Facebook, Instagram and WhatsApp (optional)

1. At developers.facebook.com, make a Business app. Add Messenger, Instagram and WhatsApp.
2. In Render, add `META_APP_SECRET`, `META_VERIFY_TOKEN` (any long word you make up), `META_PAGE_TOKEN`, `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_ID`.
3. In Meta's webhook settings, use the callback address from the app's **Settings → Social messages** and the same verify token. Subscribe to `messages`.
4. Meta has to review the app before it works with the general public.

## 7. Email

Contact emails need one mailbox that works. Pick it in **Settings → Business**. Campaigns, sequences and the newsletter work as before.

## Rules the app keeps for you

- No texts to someone who never agreed. You can answer people who texted or called you in the last 7 days.
- Cold email leads never count as having agreed to texts.
- STOP blocks every text to that person. Only they can undo it, by texting START.
- Automatic and bulk texts go out only in the daytime where the person lives.
- If Twilio does not answer, the app never sends the same text again by itself.
