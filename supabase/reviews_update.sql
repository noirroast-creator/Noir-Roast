-- NOIR ROAST: Product reviews (5-star ratings + written reviews).
-- Paste this whole file into Supabase > SQL Editor > Run.
-- Safe to run more than once. Needs supabase/schema.sql to have been run already.

-- 1) Reviews table. Row level security is on with no direct write policies:
--    all reads and writes go through the functions below so user_id stays private.
create table if not exists public.product_reviews (
  id             uuid primary key default gen_random_uuid(),
  product_id     text not null references public.products(id) on delete cascade,
  user_id        uuid not null references auth.users(id) on delete cascade,
  reviewer_name  text not null check (char_length(btrim(reviewer_name)) between 2 and 60),
  rating         integer not null check (rating between 1 and 5),
  comment        text not null check (char_length(btrim(comment)) between 5 and 800),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create unique index if not exists product_reviews_one_per_user
  on public.product_reviews (product_id, user_id);
create index if not exists product_reviews_product_idx
  on public.product_reviews (product_id, created_at desc);

alter table public.product_reviews enable row level security;
revoke all on public.product_reviews from anon, authenticated;

-- 2) Public summary for every active product (count + average rating).
create or replace function public.get_review_summaries()
returns table (
  product_id    text,
  review_count  bigint,
  avg_rating    numeric
)
language sql
security definer
set search_path = public
as $$
  select
    p.id as product_id,
    count(r.id) as review_count,
    coalesce(round(avg(r.rating)::numeric, 2), 0) as avg_rating
  from public.products p
  left join public.product_reviews r on r.product_id = p.id
  where p.active
  group by p.id;
$$;

-- 3) Full review list + summary for one product (plus the signed-in customer's own review, if any).
create or replace function public.get_product_reviews(p_product_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_count    bigint;
  v_avg      numeric;
  v_reviews  jsonb;
  v_mine     jsonb;
begin
  if not exists (select 1 from public.products where id = p_product_id and active) then
    raise exception 'invalid_product';
  end if;

  select count(*), coalesce(round(avg(rating)::numeric, 2), 0)
    into v_count, v_avg
    from public.product_reviews
   where product_id = p_product_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', r.id,
      'reviewer_name', r.reviewer_name,
      'rating', r.rating,
      'comment', r.comment,
      'created_at', r.created_at,
      'updated_at', r.updated_at,
      'is_mine', (v_uid is not null and r.user_id = v_uid)
    ) order by r.created_at desc
  ), '[]'::jsonb)
    into v_reviews
    from public.product_reviews r
   where r.product_id = p_product_id;

  if v_uid is not null then
    select jsonb_build_object(
      'id', r.id,
      'reviewer_name', r.reviewer_name,
      'rating', r.rating,
      'comment', r.comment
    )
      into v_mine
      from public.product_reviews r
     where r.product_id = p_product_id and r.user_id = v_uid;
  end if;

  return jsonb_build_object(
    'product_id', p_product_id,
    'review_count', v_count,
    'avg_rating', v_avg,
    'reviews', v_reviews,
    'my_review', v_mine
  );
end;
$$;

-- 4) Submit or update the signed-in customer's review for a product.
create or replace function public.submit_product_review(
  p_product_id     text,
  p_rating         integer,
  p_reviewer_name  text,
  p_comment        text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_name  text := btrim(coalesce(p_reviewer_name, ''));
  v_text  text := btrim(coalesce(p_comment, ''));
begin
  if v_uid is null then raise exception 'not_signed_in'; end if;
  if not exists (select 1 from public.products where id = p_product_id and active) then
    raise exception 'invalid_product';
  end if;
  if p_rating is null or p_rating < 1 or p_rating > 5 then
    raise exception 'invalid_rating';
  end if;
  if char_length(v_name) < 2 or char_length(v_name) > 60 then
    raise exception 'invalid_name';
  end if;
  if char_length(v_text) < 5 or char_length(v_text) > 800 then
    raise exception 'invalid_comment';
  end if;

  insert into public.product_reviews (product_id, user_id, reviewer_name, rating, comment)
  values (p_product_id, v_uid, v_name, p_rating, v_text)
  on conflict (product_id, user_id) do update
     set reviewer_name = excluded.reviewer_name,
         rating        = excluded.rating,
         comment       = excluded.comment,
         updated_at    = now();

  return public.get_product_reviews(p_product_id);
end;
$$;

revoke all on function public.get_review_summaries() from public;
revoke all on function public.get_product_reviews(text) from public;
revoke all on function public.submit_product_review(text, integer, text, text) from public;

grant execute on function public.get_review_summaries() to anon, authenticated;
grant execute on function public.get_product_reviews(text) to anon, authenticated;
grant execute on function public.submit_product_review(text, integer, text, text) to authenticated;
