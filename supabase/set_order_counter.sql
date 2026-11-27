-- NOIR ROAST: set the public "orders placed" counter shown in the hero progress card.
-- Paste into Supabase > SQL Editor > Run. Safe to run more than once.
--
-- The number on the website is NOT in the HTML/CSS/JS. index.html has empty
-- placeholders and main.js fills them from public.order_stats (row id = 1).
-- The browser only holds the anon key, which cannot write here (by design),
-- so this must be run from the SQL editor or with the service_role key.

update public.order_stats
   set orders_placed = 96,
       updated_at    = now()
 where id = 1;

-- Check: should show 96 and goal 1000.
select id, orders_placed, goal, updated_at
  from public.order_stats
 where id = 1;
