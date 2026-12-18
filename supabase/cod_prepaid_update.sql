-- NOIR ROAST: Cash on Delivery (COD) & Prepaid 10% Discount.
-- Paste into Supabase > SQL Editor > Run. Safe to run more than once.
-- Run AFTER supabase/accounts_update.sql, supabase/payments_update.sql, and supabase/game_update.sql.

-- 1) Payment method and prepaid discount columns on orders.
alter table public.orders add column if not exists payment_method text not null default 'prepaid'
  check (payment_method in ('cod', 'prepaid'));
alter table public.orders add column if not exists prepaid_discount_inr integer not null default 0;
alter table public.orders add column if not exists coupon_code text;
alter table public.orders add column if not exists discount_inr integer not null default 0;

-- 2) Keep coupon usage checks aware of confirmed COD orders as well as paid online orders.
create or replace function public.my_coupons()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_signed_in'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'code', c.code, 'percent_off', c.percent_off, 'expires_at', c.expires_at,
             'used', exists (
               select 1 from public.orders o
               where o.id = c.used_order_id
                 and (o.payment_status = 'paid' or o.payment_method = 'cod')
             ))
           order by c.created_at desc)
    from public.coupons c where c.user_id = v_uid
  ), '[]'::jsonb);
end;
$$;

create or replace function public.check_coupon(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_c   public.coupons%rowtype;
begin
  if v_uid is null then raise exception 'not_signed_in'; end if;
  select * into v_c from public.coupons where upper(code) = upper(btrim(coalesce(p_code, ''))) and user_id = v_uid;
  if not found then raise exception 'invalid_coupon'; end if;
  if v_c.expires_at < now() then raise exception 'coupon_expired'; end if;
  if exists (
    select 1 from public.orders o
    where o.id = v_c.used_order_id
      and (o.payment_status = 'paid' or o.payment_method = 'cod')
  ) then
    raise exception 'coupon_used';
  end if;
  return jsonb_build_object('code', v_c.code, 'percent_off', v_c.percent_off);
end;
$$;

-- 3) create_order with payment_method ('cod' | 'prepaid').
--    Prepaid gets an exclusive 10% discount calculated independently on the server.
--    COD never receives the prepaid discount and is created with payment_status = 'pending'.
drop function if exists public.create_order(uuid, text, jsonb, jsonb, text);

create or replace function public.create_order(
  p_user uuid,
  p_email text,
  p_customer jsonb,
  p_items jsonb,
  p_coupon text default null,
  p_payment_method text default 'prepaid'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name             text := btrim(coalesce(p_customer->>'name', ''));
  v_email            text := lower(btrim(coalesce(p_email, '')));
  v_phone            text := btrim(coalesce(p_customer->>'phone', ''));
  v_addr1            text := btrim(coalesce(p_customer->>'addr1', ''));
  v_addr2            text := nullif(btrim(coalesce(p_customer->>'addr2', '')), '');
  v_city             text := btrim(coalesce(p_customer->>'city', ''));
  v_state            text := btrim(coalesce(p_customer->>'state', ''));
  v_pin              text := btrim(coalesce(p_customer->>'pin', ''));
  v_land             text := nullif(btrim(coalesce(p_customer->>'landmark', '')), '');
  v_method           text := lower(btrim(coalesce(p_payment_method, 'prepaid')));
  v_subtotal         integer := 0;
  v_coupon_discount  integer := 0;
  v_prepaid_discount integer := 0;
  v_discount         integer := 0;
  v_total            integer;
  v_status           text;
  v_coupon           public.coupons%rowtype;
  v_order_id         uuid;
  v_number           text;
  v_item             jsonb;
  v_prod             public.products%rowtype;
  v_qty              integer;
begin
  if p_user is null then raise exception 'not_signed_in'; end if;
  if v_method not in ('cod', 'prepaid') then raise exception 'invalid_payment_method'; end if;
  if char_length(v_name) < 2 or char_length(v_name) > 100            then raise exception 'invalid_name'; end if;
  if v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' or char_length(v_email) > 200 then raise exception 'invalid_email'; end if;
  if v_phone !~ '^[6-9][0-9]{9}$'                                    then raise exception 'invalid_phone'; end if;
  if char_length(v_addr1) < 3 or char_length(v_addr1) > 200          then raise exception 'invalid_address'; end if;
  if char_length(coalesce(v_addr2, '')) > 200 or char_length(coalesce(v_land, '')) > 200 then raise exception 'invalid_address'; end if;
  if char_length(v_city) < 2 or char_length(v_city) > 100            then raise exception 'invalid_city'; end if;
  if char_length(v_state) < 2 or char_length(v_state) > 60           then raise exception 'invalid_state'; end if;
  if v_pin !~ '^[1-9][0-9]{5}$'                                      then raise exception 'invalid_pin'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 10 then raise exception 'invalid_items'; end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_qty := (v_item->>'qty')::integer;
    if v_qty is null or v_qty < 1 or v_qty > 20 then raise exception 'invalid_quantity'; end if;
    select * into v_prod from public.products where id = v_item->>'id' and active;
    if not found then raise exception 'invalid_product'; end if;
    v_subtotal := v_subtotal + v_prod.price_inr * v_qty;
  end loop;

  -- Optional coupon: must be this customer's own, unexpired, and not already used on a paid or COD order.
  if nullif(btrim(coalesce(p_coupon, '')), '') is not null then
    select * into v_coupon from public.coupons
      where upper(code) = upper(btrim(p_coupon)) and user_id = p_user for update;
    if not found then raise exception 'invalid_coupon'; end if;
    if v_coupon.expires_at < now() then raise exception 'coupon_expired'; end if;
    if exists (
      select 1 from public.orders o
      where o.id = v_coupon.used_order_id
        and (o.payment_status = 'paid' or o.payment_method = 'cod')
    ) then
      raise exception 'coupon_used';
    end if;
    v_coupon_discount := floor(v_subtotal * v_coupon.percent_off / 100.0);
  end if;

  -- Exclusive 10% prepaid discount: applied ONLY when payment_method = 'prepaid', never on COD.
  if v_method = 'prepaid' then
    v_prepaid_discount := floor((v_subtotal - v_coupon_discount) * 10 / 100.0);
    v_status := 'awaiting_payment';
  else
    v_prepaid_discount := 0;
    v_status := 'new';
  end if;

  v_discount := v_coupon_discount + v_prepaid_discount;
  v_total := greatest(0, v_subtotal - v_discount);

  v_number := 'NR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  insert into public.orders (order_number, full_name, email, phone, address_line1, address_line2,
                             city, state, pin_code, landmark, subtotal_inr, delivery_inr, total_inr,
                             user_id, status, payment_status, payment_method, coupon_code, discount_inr, prepaid_discount_inr)
  values (v_number, v_name, v_email, v_phone, v_addr1, v_addr2,
          v_city, v_state, v_pin, v_land, v_subtotal, 0, v_total,
          p_user, v_status, 'pending', v_method, v_coupon.code, v_discount, v_prepaid_discount)
  returning id into v_order_id;

  if v_coupon.id is not null then
    update public.coupons set used_order_id = v_order_id where id = v_coupon.id;
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_prod from public.products where id = v_item->>'id';
    insert into public.order_items (order_id, product_id, product_name, unit_price_inr, quantity)
    values (v_order_id, v_prod.id, v_prod.name, v_prod.price_inr, (v_item->>'qty')::integer);
  end loop;

  -- COD orders are confirmed immediately upon placement; prepaid orders increment after Razorpay capture.
  if v_method = 'cod' then
    update public.order_stats set orders_placed = orders_placed + 1, updated_at = now() where id = 1;
  end if;

  return jsonb_build_object(
    'order_id', v_order_id,
    'order_number', v_number,
    'total', v_total,
    'subtotal', v_subtotal,
    'prepaid_discount', v_prepaid_discount,
    'discount', v_discount,
    'payment_method', v_method,
    'payment_status', 'pending'
  );
end;
$$;

revoke all on function public.create_order(uuid, text, jsonb, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.create_order(uuid, text, jsonb, jsonb, text, text) to service_role;

-- 4) Update Shipway claim function (if Shipway columns exist) to include COD orders and payment_method.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'orders' and column_name = 'shipway_status') then
    execute $fn$
      create or replace function public.claim_shipway_push(p_order_number text)
      returns jsonb
      language plpgsql
      security definer
      set search_path = public
      as $body$
      declare
        v_order public.orders%rowtype;
      begin
        update public.orders
           set shipway_status = 'sending', shipway_attempted_at = now()
         where order_number = p_order_number
           and (payment_status = 'paid' or payment_method = 'cod')
           and (shipway_status in ('pending', 'failed')
                or (shipway_status = 'sending' and shipway_attempted_at < now() - interval '10 minutes'))
        returning * into v_order;
        if not found then return null; end if;

        return jsonb_build_object(
          'order_number', v_order.order_number,
          'full_name', v_order.full_name,
          'email', v_order.email,
          'phone', v_order.phone,
          'address_line1', v_order.address_line1,
          'address_line2', v_order.address_line2,
          'landmark', v_order.landmark,
          'city', v_order.city,
          'state', v_order.state,
          'pin_code', v_order.pin_code,
          'total_inr', v_order.total_inr,
          'payment_method', v_order.payment_method,
          'paid_at', coalesce(v_order.paid_at, v_order.created_at),
          'items', coalesce((
            select jsonb_agg(jsonb_build_object(
                     'name', oi.product_name,
                     'price', oi.unit_price_inr,
                     'quantity', oi.quantity,
                     'sku', p.sku,
                     'hsn_code', p.hsn_code,
                     'gst_rate', p.gst_rate,
                     'weight_g', p.weight_g) order by oi.id)
              from public.order_items oi
              left join public.products p on p.id = oi.product_id
             where oi.order_id = v_order.id), '[]'::jsonb)
        );
      end;
      $body$;

      create or replace function public.list_shipway_pending()
      returns setof text
      language sql
      security definer
      set search_path = public
      as $body$
        select order_number from public.orders
         where (payment_status = 'paid' or payment_method = 'cod')
           and (shipway_status in ('pending', 'failed')
                or (shipway_status = 'sending' and shipway_attempted_at < now() - interval '10 minutes'))
           and (shipway_attempted_at is null or shipway_attempted_at < now() - interval '5 minutes')
         order by created_at
         limit 20;
      $body$;

      create or replace function public.update_shipment(p_order_number text, p_awb text, p_carrier text, p_status text, p_tracking_url text)
      returns boolean
      language plpgsql
      security definer
      set search_path = public
      as $body$
      declare
        v_code text := upper(btrim(coalesce(p_status, '')));
        v_found integer;
      begin
        update public.orders
           set awb_number      = coalesce(nullif(btrim(p_awb), ''), awb_number),
               carrier_name    = coalesce(nullif(btrim(p_carrier), ''), carrier_name),
               tracking_url    = coalesce(nullif(btrim(p_tracking_url), ''), tracking_url),
               shipment_status = coalesce(nullif(left(v_code, 12), ''), shipment_status),
               status          = case when v_code = 'DEL' then 'delivered'
                                      when v_code <> '' and status = 'new' then 'shipped'
                                      else status end,
               delivered_at    = case when v_code = 'DEL' then coalesce(delivered_at, now()) else delivered_at end
         where order_number = p_order_number and (payment_status = 'paid' or payment_method = 'cod');
        get diagnostics v_found = row_count;
        return v_found > 0;
      end;
      $body$;
    $fn$;
  end if;
end $$;
