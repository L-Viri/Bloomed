-- ============================================================================
-- Bloomed KCLN Flower Shop — Security & Improvements Migration
-- Idempotent migration: safe to run in Supabase SQL Editor.
-- ============================================================================

-- 1. Structured order metadata & public reference columns on customer_order
ALTER TABLE public.customer_order
    ADD COLUMN IF NOT EXISTS delivery_address_text varchar(250),
    ADD COLUMN IF NOT EXISTS scheduled_at timestamptz,
    ADD COLUMN IF NOT EXISTS add_ons_json jsonb,
    ADD COLUMN IF NOT EXISTS gift_message_text varchar(4000),
    ADD COLUMN IF NOT EXISTS rejection_reason varchar(1000),
    ADD COLUMN IF NOT EXISTS public_reference varchar(24);

ALTER TABLE public.payment
    ADD COLUMN IF NOT EXISTS receipt_image_path text,
    ADD COLUMN IF NOT EXISTS receipt_uploaded_at timestamptz;

-- 1b. Centralized configurable shop settings
CREATE TABLE IF NOT EXISTS public.shop_settings (
    id integer PRIMARY KEY CHECK (id = 1),
    shop_name varchar(120) NOT NULL DEFAULT 'Bloomed',
    shop_location varchar(120) NOT NULL DEFAULT 'Iligan City',
    gcash_number varchar(40) NOT NULL DEFAULT '0917 555 0143',
    gcash_account_name varchar(120) NOT NULL DEFAULT 'Bloomed Florals',
    delivery_fee numeric(10, 2) NOT NULL DEFAULT 75,
    open_hour integer NOT NULL DEFAULT 8,
    close_hour integer NOT NULL DEFAULT 20,
    min_lead_time_minutes integer NOT NULL DEFAULT 120
);

INSERT INTO public.shop_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- 2. Allow multiple phone numbers / households without failing on shared FB link
ALTER TABLE public.customer
    DROP CONSTRAINT IF EXISTS customer_messenger_account_key;

-- 3. Staff-verified RLS helper (defined early so shop_settings policies can reference it)
CREATE OR REPLACE FUNCTION public.is_authorized_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.staff s
        WHERE s.email IS NOT NULL
          AND lower(s.email) = lower(COALESCE(auth.jwt() ->> 'email', ''))
    );
$$;

REVOKE ALL ON FUNCTION public.is_authorized_staff() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_authorized_staff() TO authenticated;

ALTER TABLE public.shop_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS shop_settings_public_read ON public.shop_settings;
CREATE POLICY shop_settings_public_read ON public.shop_settings
    FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS shop_settings_staff_write ON public.shop_settings;
CREATE POLICY shop_settings_staff_write ON public.shop_settings
    FOR ALL TO authenticated
    USING (public.is_authorized_staff())
    WITH CHECK (public.is_authorized_staff());
GRANT SELECT ON TABLE public.shop_settings TO anon, authenticated;
GRANT INSERT, UPDATE ON TABLE public.shop_settings TO authenticated;

-- 4. Drop previous 10-arg, 11-arg, and 12-arg signatures cleanly before recreating
DROP FUNCTION IF EXISTS public.place_public_customer_order(
    text, text, text, jsonb, boolean, boolean, text, text, timestamptz, text
);
DROP FUNCTION IF EXISTS public.place_public_customer_order(
    text, text, text, jsonb, boolean, boolean, text, text, timestamptz, text, integer[]
);
DROP FUNCTION IF EXISTS public.place_public_customer_order(
    text, text, text, jsonb, boolean, boolean, text, text, timestamptz, text, integer[], text
);

CREATE OR REPLACE FUNCTION public.place_public_customer_order(
    p_full_name text,
    p_contact_number text,
    p_messenger_account text,
    p_items jsonb,
    p_add_greeting_card boolean,
    p_add_satin_ribbon boolean,
    p_gift_message text,
    p_fulfillment_type text,
    p_fulfillment_at timestamptz,
    p_delivery_address text,
    p_add_on_ids integer[] DEFAULT NULL,
    p_special_instructions text DEFAULT ''
)
RETURNS TABLE (
    order_id integer,
    total_amount numeric,
    payment_deadline timestamptz,
    public_reference varchar
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_full_name text := btrim(regexp_replace(COALESCE(p_full_name, ''), E'[\\r\\n]+', ' ', 'g'));
    v_raw_digits text := regexp_replace(COALESCE(p_contact_number, ''), '[^0-9]', '', 'g');
    v_contact_number text;
    v_first_name text;
    v_last_name text;
    v_messenger_account text := NULLIF(btrim(regexp_replace(COALESCE(p_messenger_account, ''), E'[\\r\\n]+', ' ', 'g')), '');
    v_delivery_address text := btrim(regexp_replace(COALESCE(p_delivery_address, ''), E'[\\r\\n]+', ' ', 'g'));
    v_special_instructions text := btrim(regexp_replace(COALESCE(p_special_instructions, ''), E'[\\r\\n]+', ' ', 'g'));
    v_raw_gift_message text := btrim(replace(replace(COALESCE(p_gift_message, ''), E'\r\n', E'\n'), E'\r', E'\n'));
    v_gift_message text;
    v_order_notes text;
    v_add_on_lines text[] := ARRAY[]::text[];
    v_add_ons_json jsonb := '[]'::jsonb;
    v_seen_add_ons text[] := ARRAY[]::text[];
    v_add_on record;
    v_merged_item record;
    v_shortage record;
    v_customer_id integer;
    v_order_id integer;
    v_public_reference varchar(24);
    v_deadline timestamptz;
    v_now timestamptz := now();
    v_total numeric(10, 2) := 0;
    v_unit_price numeric(10, 2);
    v_recent_count integer := 0;
    v_global_recent_count integer := 0;
    v_delivery_fee numeric(10, 2) := 75;
    v_open_hour integer := 8;
    v_close_hour integer := 20;
    v_min_lead_minutes integer := 120;
    v_manila_time time;
    v_item jsonb;
    v_product_id integer;
    v_quantity integer;
    v_merged_items jsonb := '{}'::jsonb;
BEGIN
    SELECT
        s.delivery_fee,
        s.open_hour,
        s.close_hour,
        s.min_lead_time_minutes
    INTO
        v_delivery_fee,
        v_open_hour,
        v_close_hour,
        v_min_lead_minutes
    FROM public.shop_settings s
    WHERE s.id = 1;

    v_delivery_fee := COALESCE(v_delivery_fee, 75);
    v_open_hour := COALESCE(v_open_hour, 8);
    v_close_hour := COALESCE(v_close_hour, 20);
    v_min_lead_minutes := COALESCE(v_min_lead_minutes, 120);

    IF v_raw_digits ~ '^639[0-9]{9}$' THEN
        v_contact_number := '0' || substr(v_raw_digits, 3);
    ELSE
        v_contact_number := v_raw_digits;
    END IF;

    IF v_full_name = '' OR length(v_full_name) > 300 OR v_full_name !~ '\s' THEN
        RAISE EXCEPTION 'Enter your first and last name.';
    END IF;
    IF v_contact_number !~ '^09[0-9]{9}$' THEN
        RAISE EXCEPTION 'Enter a valid 11-digit mobile number starting with 09.';
    END IF;
    IF COALESCE(length(v_messenger_account), 0) > 255 THEN
        RAISE EXCEPTION 'The messenger link must be 255 characters or fewer.';
    END IF;
    IF length(v_special_instructions) > 1000 THEN
        RAISE EXCEPTION 'Special instructions must be 1,000 characters or fewer.';
    END IF;
    IF length(v_raw_gift_message) > 4000 THEN
        RAISE EXCEPTION 'The card message must be 4,000 characters or fewer.';
    END IF;
    IF p_fulfillment_type NOT IN ('Delivery', 'Store Pickup') THEN
        RAISE EXCEPTION 'Choose delivery or store pickup.';
    END IF;
    IF p_fulfillment_at IS NULL OR p_fulfillment_at < (v_now + make_interval(mins => v_min_lead_minutes)) THEN
        RAISE EXCEPTION 'Choose a delivery or pickup time at least % minutes from now.', v_min_lead_minutes;
    END IF;

    v_manila_time := (p_fulfillment_at AT TIME ZONE 'Asia/Manila')::time;
    IF extract(hour FROM v_manila_time) < v_open_hour
       OR extract(hour FROM v_manila_time) > v_close_hour
       OR (extract(hour FROM v_manila_time) = v_close_hour AND extract(minute FROM v_manila_time) > 0) THEN
        RAISE EXCEPTION 'Delivery and pickup hours are %:00 to %:00 (PHT).', v_open_hour, v_close_hour;
    END IF;

    IF p_fulfillment_type = 'Delivery' AND v_delivery_address = '' THEN
        RAISE EXCEPTION 'Enter a delivery address.';
    END IF;
    IF length(v_delivery_address) > 250 THEN
        RAISE EXCEPTION 'The delivery address must be 250 characters or fewer.';
    END IF;
    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Choose between 1 and 50 bouquet items.';
    END IF;
    IF jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 50 THEN
        RAISE EXCEPTION 'Choose between 1 and 50 bouquet items.';
    END IF;

    -- Serialize concurrent public order stock checks
    PERFORM pg_advisory_xact_lock(hashtext('public_order_stock_lock'));

    -- Global burst limit + per-phone rate limit
    SELECT count(*)
    INTO v_global_recent_count
    FROM public.customer_order co
    WHERE co.order_date >= v_now - interval '15 minutes';

    IF v_global_recent_count >= 40 THEN
        RAISE EXCEPTION 'Our order queue is busy right now. Please try again in a few minutes.';
    END IF;

    SELECT count(*)
    INTO v_recent_count
    FROM public.customer_order co
    JOIN public.customer c ON c.customer_id = co.customer_id
    WHERE c.contact_number = v_contact_number
      AND co.order_date >= v_now - interval '15 minutes';

    IF v_recent_count >= 5 THEN
        RAISE EXCEPTION 'Too many recent orders submitted for this contact number. Please wait a few minutes.';
    END IF;

    v_first_name := split_part(v_full_name, ' ', 1);
    v_last_name := btrim(substr(v_full_name, length(v_first_name) + 1));
    IF length(v_first_name) > 150 OR length(v_last_name) > 150 THEN
        RAISE EXCEPTION 'Your name is too long.';
    END IF;

    -- Validate and merge quantities per product_id
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
    LOOP
        IF COALESCE(v_item->>'product_id', '') !~ '^[0-9]+$'
           OR COALESCE(v_item->>'quantity', '') !~ '^[0-9]+$' THEN
            RAISE EXCEPTION 'Each item must have a valid product and quantity.';
        END IF;

        v_product_id := (v_item->>'product_id')::integer;
        v_quantity := (v_item->>'quantity')::integer;
        IF v_quantity < 1 OR v_quantity > 99 THEN
            RAISE EXCEPTION 'Each bouquet quantity must be between 1 and 99.';
        END IF;

        IF v_merged_items ? (v_product_id::text) THEN
            v_quantity := (v_merged_items->>(v_product_id::text))::integer + v_quantity;
            IF v_quantity > 99 THEN
                RAISE EXCEPTION 'Each bouquet quantity must be between 1 and 99.';
            END IF;
        END IF;
        v_merged_items := jsonb_set(v_merged_items, ARRAY[v_product_id::text], to_jsonb(v_quantity));
    END LOOP;

    -- Price check & recipe validation for every merged bouquet
    FOR v_merged_item IN
        SELECT key::integer AS product_id, value::integer AS quantity
        FROM jsonb_each_text(v_merged_items)
    LOOP
        SELECT product.selling_price
        INTO v_unit_price
        FROM public.product
        WHERE product.product_id = v_merged_item.product_id
          AND product.active IS TRUE
          AND product.product_type <> 'Add-On';
        IF NOT FOUND THEN
            RAISE EXCEPTION 'A selected bouquet is no longer available.';
        END IF;

        IF NOT EXISTS (
            SELECT 1
            FROM public.product_material pm
            WHERE pm.product_id = v_merged_item.product_id
        ) THEN
            RAISE EXCEPTION 'A selected bouquet has no active recipe materials.';
        END IF;

        v_total := v_total + (v_unit_price * v_merged_item.quantity);
    END LOOP;

    -- Server-side shared-stem inventory check including unexpired Pending Payment reservations
    SELECT
        ii.item_name,
        (req.new_qty + COALESCE(res.reserved_qty, 0)) AS needed_qty,
        ii.quantity_available
    INTO v_shortage
    FROM (
        SELECT
            pm.inventory_item_id,
            SUM(pm.quantity_required * merged.qty) AS new_qty
        FROM (
            SELECT key::integer AS product_id, value::integer AS qty
            FROM jsonb_each_text(v_merged_items)
        ) AS merged
        JOIN public.product_material pm ON pm.product_id = merged.product_id
        GROUP BY pm.inventory_item_id
    ) AS req
    JOIN public.inventory_item ii ON ii.inventory_item_id = req.inventory_item_id
    LEFT JOIN (
        SELECT
            pm2.inventory_item_id,
            SUM(pm2.quantity_required * oi.quantity) AS reserved_qty
        FROM public.customer_order co
        JOIN public.order_item oi ON oi.order_id = co.order_id
        JOIN public.product_material pm2 ON pm2.product_id = oi.product_id
        WHERE co.order_status = 'Pending Payment'
          AND co.payment_deadline > v_now
        GROUP BY pm2.inventory_item_id
    ) AS res ON res.inventory_item_id = req.inventory_item_id
    WHERE (req.new_qty + COALESCE(res.reserved_qty, 0)) > ii.quantity_available
    LIMIT 1;

    IF FOUND THEN
        RAISE EXCEPTION 'Selected bouquets exceed available stock for %.', v_shortage.item_name;
    END IF;

    -- Authoritative add-ons from public.product when p_add_on_ids is supplied
    IF p_add_on_ids IS NOT NULL AND COALESCE(array_length(p_add_on_ids, 1), 0) > 0 THEN
        FOR v_add_on IN
            SELECT DISTINCT
                p.product_id,
                btrim(regexp_replace(p.product_name, E'[\\r\\n]+', ' ', 'g')) AS clean_name,
                p.selling_price
            FROM public.product p
            WHERE p.product_id = ANY(p_add_on_ids)
              AND p.product_type = 'Add-On'
              AND p.active IS TRUE
            ORDER BY p.product_id
        LOOP
            v_total := v_total + v_add_on.selling_price;
            v_seen_add_ons := array_append(v_seen_add_ons, lower(v_add_on.clean_name));
            v_add_on_lines := array_append(
                v_add_on_lines,
                format('Add-on: %s (+₱%s)', v_add_on.clean_name, trim(trailing '.' FROM trim(trailing '0' FROM to_char(v_add_on.selling_price, 'FM999999990.00'))))
            );
            v_add_ons_json := v_add_ons_json || jsonb_build_array(
                jsonb_build_object(
                    'label', v_add_on.clean_name,
                    'amount', v_add_on.selling_price
                )
            );
        END LOOP;
    END IF;

    -- Legacy fallback flags for Greeting Card / Satin Ribbon if not already added above
    IF COALESCE(p_add_greeting_card, false) AND NOT ('greeting card' = ANY(v_seen_add_ons)) THEN
        v_total := v_total + 50;
        v_add_on_lines := array_append(v_add_on_lines, 'Add-on: Greeting Card (+₱50)');
        v_add_ons_json := v_add_ons_json || jsonb_build_array(
            jsonb_build_object('label', 'Greeting Card', 'amount', 50)
        );
    END IF;
    IF COALESCE(p_add_satin_ribbon, false) AND NOT ('satin ribbon' = ANY(v_seen_add_ons)) THEN
        v_total := v_total + 25;
        v_add_on_lines := array_append(v_add_on_lines, 'Add-on: Satin Ribbon (+₱25)');
        v_add_ons_json := v_add_ons_json || jsonb_build_array(
            jsonb_build_object('label', 'Satin Ribbon', 'amount', 25)
        );
    END IF;

    IF p_fulfillment_type = 'Delivery' THEN
        v_total := v_total + v_delivery_fee;
    END IF;

    -- Neutralize lines inside card message or instructions that could mimic metadata keys
    IF v_special_instructions ~* '^[[:space:]]*(Buyer:|Recipient:|Fulfillment:|Scheduled:|Delivery address:|Add-on:|Card message:|Messenger:)' THEN
        v_special_instructions := '> ' || v_special_instructions;
    END IF;

    v_gift_message := CASE
        WHEN v_raw_gift_message = '' THEN ''
        ELSE regexp_replace(
            v_raw_gift_message,
            '^[[:space:]]*(Buyer:|Fulfillment:|Scheduled:|Delivery address:|Add-on:|Card message:|Messenger:)',
            E'> \\1',
            'gim'
        )
    END;

    v_order_notes := concat_ws(
        E'\n',
        'Buyer: ' || v_full_name || ' · ' || v_contact_number,
        'Fulfillment: ' || p_fulfillment_type,
        'Scheduled: ' || to_char(p_fulfillment_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD HH24:MI'),
        CASE WHEN p_fulfillment_type = 'Delivery'
            THEN 'Delivery address: ' || v_delivery_address
            ELSE NULL
        END,
        NULLIF(v_special_instructions, ''),
        NULLIF(array_to_string(v_add_on_lines, E'\n'), ''),
        CASE WHEN v_messenger_account IS NOT NULL
            THEN 'Messenger: ' || v_messenger_account
            ELSE NULL
        END,
        CASE WHEN v_gift_message <> '' THEN 'Card message: ' || v_gift_message ELSE NULL END
    );
    IF length(v_order_notes) > 4000 THEN
        RAISE EXCEPTION 'The order details are too long.';
    END IF;

    INSERT INTO public.customer (
        first_name,
        last_name,
        contact_number,
        messenger_account
    )
    VALUES (
        v_first_name,
        v_last_name,
        v_contact_number,
        v_messenger_account
    )
    ON CONFLICT (contact_number) DO UPDATE
        SET first_name = EXCLUDED.first_name,
            last_name = EXCLUDED.last_name,
            messenger_account = COALESCE(EXCLUDED.messenger_account, public.customer.messenger_account)
    RETURNING customer_id INTO v_customer_id;

    v_deadline := v_now + interval '24 hours';
    INSERT INTO public.customer_order (
        customer_id,
        order_date,
        order_status,
        total_amount,
        payment_deadline,
        delivery_address_text,
        scheduled_at,
        add_ons_json,
        gift_message_text
    )
    VALUES (
        v_customer_id,
        v_now,
        'Pending Payment',
        v_total,
        v_deadline,
        NULLIF(v_delivery_address, ''),
        p_fulfillment_at,
        v_add_ons_json,
        NULLIF(v_gift_message, '')
    )
    RETURNING customer_order.order_id INTO v_order_id;

    v_public_reference := format(
        'BLM-%s-%s',
        to_char(v_now AT TIME ZONE 'Asia/Manila', 'YYYYMMDD'),
        upper(substr(md5(random()::text || clock_timestamp()::text || v_order_id::text), 1, 4))
    );

    UPDATE public.customer_order
    SET public_reference = v_public_reference
    WHERE public.customer_order.order_id = v_order_id;

    FOR v_merged_item IN
        SELECT key::integer AS product_id, value::integer AS quantity
        FROM jsonb_each_text(v_merged_items)
    LOOP
        SELECT product.selling_price
        INTO v_unit_price
        FROM public.product
        WHERE product.product_id = v_merged_item.product_id
          AND product.active IS TRUE
          AND product.product_type <> 'Add-On';

        INSERT INTO public.order_item (
            order_id,
            product_id,
            quantity,
            unit_price,
            sub_total,
            customization_notes
        )
        VALUES (
            v_order_id,
            v_merged_item.product_id,
            v_merged_item.quantity,
            v_unit_price,
            v_unit_price * v_merged_item.quantity,
            v_order_notes
        );
    END LOOP;

    INSERT INTO public.payment (
        order_id,
        amount,
        payment_method,
        payment_status,
        paid_at
    )
    VALUES (v_order_id, v_total, 'GCash', 'Pending Verification', v_now);

    RETURN QUERY SELECT v_order_id, v_total, v_deadline, v_public_reference;
END;
$$;

REVOKE ALL ON FUNCTION public.place_public_customer_order(
    text, text, text, jsonb, boolean, boolean, text, text, timestamptz, text, integer[], text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.place_public_customer_order(
    text, text, text, jsonb, boolean, boolean, text, text, timestamptz, text, integer[], text
) TO anon, authenticated;

-- 5. Public bouquet availability RPC (subtracts soft reservations and caps exposed max at 10)
CREATE OR REPLACE FUNCTION public.get_public_product_availability()
RETURNS TABLE (
    product_id integer,
    can_make integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH reserved AS (
        SELECT
            pm2.inventory_item_id,
            SUM(pm2.quantity_required * oi.quantity) AS reserved_qty
        FROM public.customer_order co
        JOIN public.order_item oi ON oi.order_id = co.order_id
        JOIN public.product_material pm2 ON pm2.product_id = oi.product_id
        WHERE co.order_status = 'Pending Payment'
          AND co.payment_deadline > now()
        GROUP BY pm2.inventory_item_id
    )
    SELECT
        p.product_id,
        COALESCE(
            CASE
                WHEN count(pm.inventory_item_id) = 0 THEN 0
                ELSE LEAST(
                    10,
                    GREATEST(
                        0,
                        floor(min(
                            GREATEST(0, ii.quantity_available - COALESCE(r.reserved_qty, 0))
                            / NULLIF(pm.quantity_required, 0)
                        ))
                    )::integer
                )
            END,
            0
        ) AS can_make
    FROM public.product AS p
    LEFT JOIN public.product_material AS pm
        ON pm.product_id = p.product_id
    LEFT JOIN public.inventory_item AS ii
        ON ii.inventory_item_id = pm.inventory_item_id
    LEFT JOIN reserved AS r
        ON r.inventory_item_id = ii.inventory_item_id
    WHERE p.active IS TRUE
      AND p.product_type <> 'Add-On'
    GROUP BY p.product_id
    ORDER BY p.product_id;
$$;

REVOKE ALL ON FUNCTION public.get_public_product_availability() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_product_availability() TO anon, authenticated;

-- 5b. Public material availability RPC (subtracts soft reservations & caps exposed qty to 10x max recipe req)
CREATE OR REPLACE FUNCTION public.get_public_material_availability()
RETURNS TABLE (
    inventory_item_id integer,
    quantity_available numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH reserved AS (
        SELECT
            pm2.inventory_item_id,
            SUM(pm2.quantity_required * oi.quantity) AS reserved_qty
        FROM public.customer_order co
        JOIN public.order_item oi ON oi.order_id = co.order_id
        JOIN public.product_material pm2 ON pm2.product_id = oi.product_id
        WHERE co.order_status = 'Pending Payment'
          AND co.payment_deadline > now()
        GROUP BY pm2.inventory_item_id
    )
    SELECT
        ii.inventory_item_id,
        LEAST(
            GREATEST(0, ii.quantity_available - COALESCE(r.reserved_qty, 0)),
            MAX(pm.quantity_required) * 10
        ) AS quantity_available
    FROM public.inventory_item AS ii
    JOIN public.product_material AS pm
        ON pm.inventory_item_id = ii.inventory_item_id
    JOIN public.product AS p
        ON p.product_id = pm.product_id
    LEFT JOIN reserved AS r
        ON r.inventory_item_id = ii.inventory_item_id
    WHERE p.active IS TRUE
      AND p.product_type <> 'Add-On'
    GROUP BY ii.inventory_item_id, ii.quantity_available, r.reserved_qty
    ORDER BY ii.inventory_item_id;
$$;

REVOKE ALL ON FUNCTION public.get_public_material_availability() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_material_availability() TO anon, authenticated;

-- 6. Automatic overdue order expiration helper
CREATE OR REPLACE FUNCTION public.expire_overdue_orders()
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_updated integer;
BEGIN
    UPDATE public.customer_order
    SET order_status = 'Expired'
    WHERE order_status = 'Pending Payment'
      AND payment_deadline <= now();

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_overdue_orders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.expire_overdue_orders() TO authenticated;

-- 7. Harden recipe-images Storage bucket (JPG/PNG/WebP only, 5 MB max)
UPDATE storage.buckets
SET
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE id = 'recipe-images';

-- 8. Private payment-receipts Storage bucket + secure public receipt attachment RPC
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'payment-receipts',
    'payment-receipts',
    false,
    5242880,
    ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
SET
    public = false,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

DROP POLICY IF EXISTS payment_receipts_public_insert ON storage.objects;
CREATE POLICY payment_receipts_public_insert ON storage.objects
    FOR INSERT TO anon, authenticated
    WITH CHECK (
        bucket_id = 'payment-receipts'
        AND name ~ '^order-[0-9]+/receipt-[a-zA-Z0-9-]+\.(jpg|png|webp)$'
    );

DROP POLICY IF EXISTS payment_receipts_staff_select ON storage.objects;
CREATE POLICY payment_receipts_staff_select ON storage.objects
    FOR SELECT TO authenticated
    USING (
        bucket_id = 'payment-receipts'
        AND public.is_authorized_staff()
    );

DROP POLICY IF EXISTS payment_receipts_staff_delete ON storage.objects;
CREATE POLICY payment_receipts_staff_delete ON storage.objects
    FOR DELETE TO authenticated
    USING (
        bucket_id = 'payment-receipts'
        AND public.is_authorized_staff()
    );

CREATE OR REPLACE FUNCTION public.attach_public_payment_receipt(
    p_order_id integer,
    p_public_reference text,
    p_receipt_path text
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_path text := btrim(COALESCE(p_receipt_path, ''));
    v_order record;
    v_uploaded_at timestamptz := now();
BEGIN
    IF p_order_id IS NULL OR p_order_id <= 0 THEN
        RAISE EXCEPTION 'Invalid order ID.';
    END IF;

    IF v_clean_path !~ ('^order-' || p_order_id::text || '/receipt-[a-zA-Z0-9-]+\.(jpg|png|webp)$') THEN
        RAISE EXCEPTION 'Invalid receipt file path.';
    END IF;

    SELECT co.order_id, co.order_status, co.payment_deadline, co.public_reference
    INTO v_order
    FROM public.customer_order co
    WHERE co.order_id = p_order_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.';
    END IF;

    IF v_order.order_status <> 'Pending Payment' THEN
        RAISE EXCEPTION 'Receipts can only be attached to orders pending payment verification.';
    END IF;

    IF v_order.payment_deadline <= v_uploaded_at THEN
        RAISE EXCEPTION 'The payment window for this order has expired.';
    END IF;

    IF v_order.public_reference IS NOT NULL
       AND upper(btrim(COALESCE(p_public_reference, ''))) <> upper(v_order.public_reference) THEN
        RAISE EXCEPTION 'Order reference does not match.';
    END IF;

    UPDATE public.payment
    SET
        receipt_image_path = v_clean_path,
        receipt_uploaded_at = v_uploaded_at
    WHERE order_id = p_order_id
      AND payment_status = 'Pending Verification';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'No pending payment record found for this order.';
    END IF;

    RETURN v_uploaded_at;
END;
$$;

REVOKE ALL ON FUNCTION public.attach_public_payment_receipt(integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.attach_public_payment_receipt(integer, text, text) TO anon, authenticated;
