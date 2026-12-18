DROP POLICY IF EXISTS product_public_read_active ON public.product;
CREATE POLICY product_public_read_active ON public.product
    FOR SELECT TO anon USING (active IS TRUE);

GRANT SELECT ON TABLE public.product TO anon;

UPDATE public.payment
SET payment_status = 'Pending Verification'
WHERE lower(btrim(payment_status)) = 'pending verification';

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
    p_delivery_address text
)
RETURNS TABLE (
    order_id integer,
    total_amount numeric,
    payment_deadline timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_full_name text := btrim(COALESCE(p_full_name, ''));
    v_contact_number text := btrim(COALESCE(p_contact_number, ''));
    v_first_name text;
    v_last_name text;
    v_messenger_account text := NULLIF(btrim(COALESCE(p_messenger_account, '')), '');
    v_delivery_address text := btrim(COALESCE(p_delivery_address, ''));
    v_gift_message text := btrim(COALESCE(p_gift_message, ''));
    v_order_notes text;
    v_customer_id integer;
    v_order_id integer;
    v_deadline timestamptz;
    v_now timestamptz := now();
    v_total numeric(10, 2) := 0;
    v_unit_price numeric(10, 2);
    v_item jsonb;
    v_product_id integer;
    v_quantity integer;
BEGIN
    IF v_full_name = '' OR length(v_full_name) > 300 OR v_full_name !~ '\s' THEN
        RAISE EXCEPTION 'Enter your first and last name.';
    END IF;
    IF length(v_contact_number) = 0 OR length(v_contact_number) > 30 THEN
        RAISE EXCEPTION 'Enter a valid contact number.';
    END IF;
    IF COALESCE(length(v_messenger_account), 0) > 255 THEN
        RAISE EXCEPTION 'The messenger link must be 255 characters or fewer.';
    END IF;
    IF length(v_gift_message) > 4000 THEN
        RAISE EXCEPTION 'The card message must be 4,000 characters or fewer.';
    END IF;
    IF p_fulfillment_type NOT IN ('Delivery', 'Store Pickup') THEN
        RAISE EXCEPTION 'Choose delivery or store pickup.';
    END IF;
    IF p_fulfillment_at IS NULL OR p_fulfillment_at <= v_now THEN
        RAISE EXCEPTION 'Choose a future delivery or pickup time.';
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

    v_first_name := split_part(v_full_name, ' ', 1);
    v_last_name := btrim(substr(v_full_name, length(v_first_name) + 1));
    IF length(v_first_name) > 150 OR length(v_last_name) > 150 THEN
        RAISE EXCEPTION 'Your name is too long.';
    END IF;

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

        SELECT product.selling_price
        INTO v_unit_price
        FROM public.product
        WHERE product.product_id = v_product_id
          AND product.active IS TRUE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'A selected bouquet is no longer available.';
        END IF;

        v_total := v_total + (v_unit_price * v_quantity);
    END LOOP;

    IF COALESCE(p_add_greeting_card, false) THEN
        v_total := v_total + 50;
    END IF;
    IF COALESCE(p_add_satin_ribbon, false) THEN
        v_total := v_total + 25;
    END IF;
    IF p_fulfillment_type = 'Delivery' THEN
        v_total := v_total + 75;
    END IF;

    v_order_notes := concat_ws(
        E'\n',
        'Fulfillment: ' || p_fulfillment_type,
        'Scheduled: ' || to_char(p_fulfillment_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD HH24:MI'),
        CASE WHEN p_fulfillment_type = 'Delivery'
            THEN 'Delivery address: ' || v_delivery_address
            ELSE NULL
        END,
        CASE WHEN COALESCE(p_add_greeting_card, false) THEN 'Add-on: Greeting card' ELSE NULL END,
        CASE WHEN COALESCE(p_add_satin_ribbon, false) THEN 'Add-on: Satin ribbon' ELSE NULL END,
        CASE WHEN v_gift_message <> '' THEN 'Card message: ' || v_gift_message ELSE NULL END,
        CASE WHEN v_messenger_account IS NOT NULL
            THEN 'Messenger: ' || v_messenger_account
            ELSE NULL
        END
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
    ON CONFLICT (contact_number) DO NOTHING
    RETURNING customer_id INTO v_customer_id;
    IF v_customer_id IS NULL THEN
        SELECT customer.customer_id
        INTO v_customer_id
        FROM public.customer
        WHERE customer.contact_number = v_contact_number;
    END IF;

    v_deadline := v_now + interval '24 hours';
    INSERT INTO public.customer_order (
        customer_id,
        order_date,
        order_status,
        total_amount,
        payment_deadline
    )
    VALUES (v_customer_id, v_now, 'Pending Payment', v_total, v_deadline)
    RETURNING customer_order.order_id INTO v_order_id;

    FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
    LOOP
        v_product_id := (v_item->>'product_id')::integer;
        v_quantity := (v_item->>'quantity')::integer;
        SELECT product.selling_price
        INTO v_unit_price
        FROM public.product
        WHERE product.product_id = v_product_id
          AND product.active IS TRUE;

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
            v_product_id,
            v_quantity,
            v_unit_price,
            v_unit_price * v_quantity,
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

    RETURN QUERY SELECT v_order_id, v_total, v_deadline;
END;
$$;

REVOKE ALL ON FUNCTION public.place_public_customer_order(
    text, text, text, jsonb, boolean, boolean, text, text, timestamptz, text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.place_public_customer_order(
    text, text, text, jsonb, boolean, boolean, text, text, timestamptz, text
) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_public_recipe_materials()
RETURNS TABLE (
    product_id integer,
    inventory_item_id integer,
    item_name varchar,
    quantity_required numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT pm.product_id, ii.inventory_item_id, ii.item_name, pm.quantity_required
    FROM public.product_material AS pm
    JOIN public.product AS p ON p.product_id = pm.product_id
    JOIN public.inventory_item AS ii ON ii.inventory_item_id = pm.inventory_item_id
    WHERE p.active IS TRUE
    ORDER BY pm.product_id, ii.inventory_item_id;
$$;

REVOKE ALL ON FUNCTION public.get_public_recipe_materials() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_recipe_materials() TO anon, authenticated;
