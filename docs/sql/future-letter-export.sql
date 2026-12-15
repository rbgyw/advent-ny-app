-- Private data. Run only as the database owner, outside the browser application.
-- Export as JSON to preserve line breaks and avoid spreadsheet formula evaluation.
select a.letter_id, a.recipient_email, a.body, a.created_at, a.due_at,
       l.status, l.sent_at, l.delivery_uncertain
from future_letter_archive.responses a
left join public.future_letters l on l.id = a.letter_id
order by a.created_at, a.letter_id;
