ALTER TABLE public.inventory_item
    ADD COLUMN IF NOT EXISTS unit_cost decimal(10, 2) DEFAULT 0,
    ADD COLUMN IF NOT EXISTS typical_shelf_life_days integer;

CREATE OR REPLACE FUNCTION public.create_inventory_item_with_starting_stock(
    p_item_name varchar,
    p_category varchar,
    p_unit varchar,
    p_starting_quantity decimal,
    p_reorder_level decimal,
    p_unit_cost decimal,
    p_received_date date,
    p_expiry_date date,
    p_staff_id integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_item public.inventory_item%ROWTYPE;
    v_transaction public.inventory_transaction%ROWTYPE;
    v_typical_shelf_life_days integer;
BEGIN
    IF p_item_name IS NULL
       OR length(btrim(p_item_name)) = 0
       OR length(btrim(p_item_name)) > 150 THEN
        RAISE EXCEPTION 'Item name of 1 to 150 characters is required';
    END IF;
    IF p_category IS NULL OR p_category NOT IN ('Fresh Stems', 'Materials') THEN
        RAISE EXCEPTION 'Choose Fresh Stems or Materials';
    END IF;
    IF p_unit IS NULL OR length(btrim(p_unit)) = 0 OR length(btrim(p_unit)) > 20 THEN
        RAISE EXCEPTION 'Unit of 1 to 20 characters is required';
    END IF;
    IF p_starting_quantity IS NULL OR p_starting_quantity < 0
       OR p_starting_quantity <> round(p_starting_quantity, 2) THEN
        RAISE EXCEPTION 'Starting quantity must be non-negative with at most two decimal places';
    END IF;
    IF p_reorder_level IS NULL OR p_reorder_level < 0
       OR p_reorder_level <> round(p_reorder_level, 2) THEN
        RAISE EXCEPTION 'Low-stock level must be non-negative with at most two decimal places';
    END IF;
    IF COALESCE(p_unit_cost, 0) < 0
       OR COALESCE(p_unit_cost, 0) <> round(COALESCE(p_unit_cost, 0), 2) THEN
        RAISE EXCEPTION 'Unit cost must be non-negative with at most two decimal places';
    END IF;
    IF p_received_date IS NULL
       OR p_received_date > (now() AT TIME ZONE 'Asia/Manila')::date THEN
        RAISE EXCEPTION 'Starting stock needs a received date no later than today';
    END IF;
    IF p_category = 'Fresh Stems'
       AND (p_expiry_date IS NULL
            OR p_expiry_date < p_received_date
            OR p_expiry_date < (now() AT TIME ZONE 'Asia/Manila')::date) THEN
        RAISE EXCEPTION 'Fresh-stem stock needs an expiry date no earlier than today or the date received';
    END IF;
    IF p_category = 'Materials' AND p_expiry_date IS NOT NULL THEN
        RAISE EXCEPTION 'Expiry dates are only supported for fresh stems';
    END IF;
    IF p_starting_quantity > 0 AND (p_staff_id IS NULL OR p_staff_id <= 0) THEN
        RAISE EXCEPTION 'A valid staff member is required to log starting stock';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(lower(btrim(p_item_name)))::bigint);
    IF EXISTS (
        SELECT 1
        FROM public.inventory_item
        WHERE lower(btrim(item_name)) = lower(btrim(p_item_name))
    ) THEN
        RAISE EXCEPTION 'An inventory item named "%" already exists', btrim(p_item_name);
    END IF;

    v_typical_shelf_life_days := CASE
        WHEN p_category = 'Materials' THEN NULL
        ELSE GREATEST(1, p_expiry_date - p_received_date)
    END;

    INSERT INTO public.inventory_item (
        item_name,
        category,
        unit,
        quantity_available,
        reorder_level,
        unit_cost,
        typical_shelf_life_days
    )
    VALUES (
        btrim(p_item_name),
        p_category,
        btrim(p_unit),
        0,
        p_reorder_level,
        COALESCE(p_unit_cost, 0),
        v_typical_shelf_life_days
    )
    RETURNING * INTO v_item;

    INSERT INTO public.inventory_opening_stock (inventory_item_id, remaining_quantity)
    VALUES (v_item.inventory_item_id, 0)
    ON CONFLICT (inventory_item_id) DO NOTHING;

    IF p_starting_quantity > 0 THEN
        UPDATE public.inventory_item
        SET quantity_available = quantity_available + p_starting_quantity
        WHERE inventory_item_id = v_item.inventory_item_id
        RETURNING * INTO v_item;

        INSERT INTO public.inventory_transaction (
            inventory_item_id,
            staff_id,
            order_id,
            transaction_type,
            quantity_changed,
            remaining_quantity,
            transaction_date,
            expires_at
        )
        VALUES (
            v_item.inventory_item_id,
            p_staff_id,
            NULL,
            'Restock',
            p_starting_quantity,
            p_starting_quantity,
            COALESCE(p_received_date, current_date)::timestamp,
            CASE
                WHEN p_category = 'Fresh Stems'
                    THEN (p_expiry_date + time '23:59:59') AT TIME ZONE 'Asia/Manila'
                ELSE NULL
            END
        )
        RETURNING * INTO v_transaction;
    END IF;

    RETURN jsonb_build_object(
        'item', jsonb_build_object(
            'inventory_item_id', v_item.inventory_item_id,
            'item_name', v_item.item_name,
            'category', v_item.category,
            'unit', v_item.unit,
            'quantity_available', v_item.quantity_available,
            'reorder_level', v_item.reorder_level,
            'unit_cost', v_item.unit_cost,
            'typical_shelf_life_days', v_item.typical_shelf_life_days
        ),
        'batch', CASE
            WHEN v_transaction.transaction_id IS NULL THEN NULL
            ELSE jsonb_build_object(
                'transaction_id', v_transaction.transaction_id,
                'inventory_item_id', v_transaction.inventory_item_id,
                'staff_id', v_transaction.staff_id,
                'quantity_changed', v_transaction.quantity_changed,
                'remaining_quantity', v_transaction.remaining_quantity,
                'transaction_date', v_transaction.transaction_date,
                'expires_at', v_transaction.expires_at
            )
        END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_inventory_item_with_starting_stock(
    varchar, varchar, varchar, decimal, decimal, decimal, date, date, integer
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_inventory_item_with_starting_stock(
    varchar, varchar, varchar, decimal, decimal, decimal, date, date, integer
) TO authenticated;

CREATE OR REPLACE FUNCTION public.create_inventory_restock_batches(
    p_batches jsonb,
    p_staff_id integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_batch record;
    v_item public.inventory_item%ROWTYPE;
    v_transaction public.inventory_transaction%ROWTYPE;
    v_now timestamptz;
    v_received_at timestamp;
    v_expires_at timestamptz;
    v_results jsonb := '[]'::jsonb;
BEGIN
    IF p_batches IS NULL OR jsonb_typeof(p_batches) <> 'array'
       OR jsonb_array_length(p_batches) = 0 THEN
        RAISE EXCEPTION 'At least one stock batch is required';
    END IF;
    IF p_staff_id IS NULL OR p_staff_id <= 0 THEN
        RAISE EXCEPTION 'A valid staff_id is required';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_batches) AS batch(
            inventory_item_id integer,
            quantity decimal(10, 2),
            expires_in_days integer,
            received_date date,
            expiry_date date,
            unit_cost decimal(10, 2)
        )
        WHERE batch.inventory_item_id IS NULL
           OR batch.inventory_item_id <= 0
           OR batch.quantity IS NULL
           OR batch.quantity <= 0
           OR (batch.expires_in_days IS NOT NULL AND batch.expires_in_days <= 0)
           OR (batch.unit_cost IS NOT NULL AND batch.unit_cost < 0)
    ) THEN
        RAISE EXCEPTION 'Stock batches need valid item IDs, positive quantities, and non-negative optional costs';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_batches) AS batch(value)
        WHERE (batch.value ->> 'quantity')::numeric
                  <> round((batch.value ->> 'quantity')::numeric, 2)
           OR (batch.value ->> 'unit_cost') IS NOT NULL
              AND (batch.value ->> 'unit_cost')::numeric
                  <> round((batch.value ->> 'unit_cost')::numeric, 2)
    ) THEN
        RAISE EXCEPTION 'Stock quantities and unit costs may have at most two decimal places';
    END IF;
    IF EXISTS (
        SELECT inventory_item_id
        FROM jsonb_to_recordset(p_batches) AS batch(
            inventory_item_id integer,
            quantity decimal(10, 2)
        )
        GROUP BY inventory_item_id
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'An inventory item can only be staged once per stock submission';
    END IF;

    FOR v_batch IN
        SELECT *
        FROM jsonb_to_recordset(p_batches) AS batch(
            inventory_item_id integer,
            quantity decimal(10, 2),
            expires_in_days integer,
            received_date date,
            expiry_date date,
            unit_cost decimal(10, 2)
        )
        ORDER BY inventory_item_id
    LOOP
        v_now := clock_timestamp();
        v_received_at := COALESCE(v_batch.received_date::timestamp, v_now::timestamp);
        IF v_batch.received_date IS NOT NULL
           AND v_batch.received_date > (v_now AT TIME ZONE 'Asia/Manila')::date THEN
            RAISE EXCEPTION 'A stock received date cannot be in the future';
        END IF;
        IF v_batch.expiry_date IS NOT NULL
           AND (v_batch.expires_in_days IS NOT NULL
                OR v_batch.expiry_date < COALESCE(v_batch.received_date, v_now::date)
                OR v_batch.expiry_date < (v_now AT TIME ZONE 'Asia/Manila')::date) THEN
            RAISE EXCEPTION 'A stock expiry date must be no earlier than today or the received date';
        END IF;

        SELECT *
        INTO v_item
        FROM public.inventory_item
        WHERE inventory_item_id = v_batch.inventory_item_id
        FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Inventory item % does not exist', v_batch.inventory_item_id;
        END IF;
        IF v_item.category = 'Fresh Stems' AND v_batch.expiry_date IS NULL
           AND v_batch.expires_in_days IS NULL THEN
            RAISE EXCEPTION 'Fresh-stem stock requires an expiry date';
        END IF;
        IF v_item.category = 'Materials' AND v_batch.expiry_date IS NOT NULL THEN
            RAISE EXCEPTION 'Expiry dates are only supported for fresh stems';
        END IF;

        UPDATE public.inventory_item
        SET quantity_available = quantity_available + v_batch.quantity,
            unit_cost = COALESCE(v_batch.unit_cost, unit_cost)
        WHERE inventory_item_id = v_item.inventory_item_id
        RETURNING * INTO v_item;

        v_expires_at := CASE
            WHEN v_batch.expiry_date IS NOT NULL
                THEN (v_batch.expiry_date + time '23:59:59') AT TIME ZONE 'Asia/Manila'
            WHEN v_batch.expires_in_days IS NOT NULL
                THEN v_now + make_interval(days => v_batch.expires_in_days)
            ELSE NULL
        END;
        INSERT INTO public.inventory_transaction (
            inventory_item_id,
            staff_id,
            order_id,
            transaction_type,
            quantity_changed,
            remaining_quantity,
            transaction_date,
            expires_at
        )
        VALUES (
            v_item.inventory_item_id,
            p_staff_id,
            NULL,
            'Restock',
            v_batch.quantity,
            v_batch.quantity,
            v_received_at,
            v_expires_at
        )
        RETURNING * INTO v_transaction;

        v_results := v_results || jsonb_build_array(jsonb_build_object(
            'batch', jsonb_build_object(
                'transaction_id', v_transaction.transaction_id,
                'inventory_item_id', v_transaction.inventory_item_id,
                'staff_id', v_transaction.staff_id,
                'quantity_changed', v_transaction.quantity_changed,
                'remaining_quantity', v_transaction.remaining_quantity,
                'transaction_date', v_transaction.transaction_date,
                'expires_at', v_transaction.expires_at
            ),
            'item', jsonb_build_object(
                'inventory_item_id', v_item.inventory_item_id,
                'item_name', v_item.item_name,
                'category', v_item.category,
                'unit', v_item.unit,
                'quantity_available', v_item.quantity_available,
                'reorder_level', v_item.reorder_level,
                'unit_cost', v_item.unit_cost,
                'typical_shelf_life_days', v_item.typical_shelf_life_days
            )
        ));
    END LOOP;

    RETURN v_results;
END;
$$;

REVOKE ALL ON FUNCTION public.create_inventory_restock_batches(jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_inventory_restock_batches(jsonb, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
