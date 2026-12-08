-- Hold leads whose email address was only guessed from a name pattern and never confirmed.
-- They were bouncing at 15-19% on the first email. Nothing is deleted: the leads stay in the
-- campaign as "skipped" with this exact detail, so they can be queued again once verified.
UPDATE campaign_leads cl
   SET status = 'skipped', status_detail = 'held: guessed email, not verified'
  FROM leads l
 WHERE l.id = cl.lead_id
   AND cl.status = 'queued' AND cl.next_step = 0
   AND l.custom->>'priority' = 'Verify first'
   AND l.verification_status IN ('risky', 'unverified');
