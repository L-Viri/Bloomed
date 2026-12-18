ALTER TABLE public.inventory_item
    ADD COLUMN IF NOT EXISTS typical_shelf_life_days integer;

ALTER TABLE public.inventory_transaction
    ADD COLUMN IF NOT EXISTS remaining_quantity decimal(10, 2),
    ADD COLUMN IF NOT EXISTS expires_at timestamptz;

ALTER TABLE public.waste_log_item
    ADD COLUMN IF NOT EXISTS source_transaction_id integer,
    ADD COLUMN IF NOT EXISTS source_opening_stock boolean NOT NULL DEFAULT false;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'inventory_item_typical_shelf_life_days_positive'
          AND conrelid = 'public.inventory_item'::regclass
    ) THEN
        ALTER TABLE public.inventory_item
            ADD CONSTRAINT inventory_item_typical_shelf_life_days_positive
            CHECK (typical_shelf_life_days IS NULL OR typical_shelf_life_days > 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'inventory_transaction_remaining_quantity_valid'
          AND conrelid = 'public.inventory_transaction'::regclass
    ) THEN
        ALTER TABLE public.inventory_transaction
            ADD CONSTRAINT inventory_transaction_remaining_quantity_valid
            CHECK (
                remaining_quantity IS NULL
                OR (
                    transaction_type = 'Restock'
                    AND quantity_changed > 0
                    AND remaining_quantity >= 0
                    AND remaining_quantity <= quantity_changed
                )
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'inventory_transaction_expires_at_restock'
          AND conrelid = 'public.inventory_transaction'::regclass
    ) THEN
        ALTER TABLE public.inventory_transaction
            ADD CONSTRAINT inventory_transaction_expires_at_restock
            CHECK (expires_at IS NULL OR transaction_type = 'Restock');
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'waste_log_item_source_transaction_fk'
          AND conrelid = 'public.waste_log_item'::regclass
    ) THEN
        ALTER TABLE public.waste_log_item
            ADD CONSTRAINT waste_log_item_source_transaction_fk
            FOREIGN KEY (source_transaction_id)
            REFERENCES public.inventory_transaction (transaction_id);
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'waste_log_item_source_opening_valid'
          AND conrelid = 'public.waste_log_item'::regclass
    ) THEN
        ALTER TABLE public.waste_log_item
            ADD CONSTRAINT waste_log_item_source_opening_valid
            CHECK (NOT source_opening_stock OR source_transaction_id IS NULL);
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.inventory_opening_stock (
    inventory_item_id integer PRIMARY KEY
        REFERENCES public.inventory_item (inventory_item_id) ON DELETE CASCADE,
    remaining_quantity decimal(10, 2) NOT NULL CHECK (remaining_quantity >= 0)
);

ALTER TABLE public.inventory_opening_stock ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'inventory_opening_stock'
          AND policyname = 'inventory_opening_stock_authenticated_full_access'
    ) THEN
        CREATE POLICY inventory_opening_stock_authenticated_full_access
            ON public.inventory_opening_stock
            FOR ALL TO authenticated USING (true) WITH CHECK (true);
    END IF;
END;
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.inventory_opening_stock TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.inventory_item TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.inventory_transaction TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.waste_log TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.waste_log_item TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE
    public.inventory_item_inventory_item_id_seq,
    public.inventory_transaction_transaction_id_seq,
    public.waste_log_waste_log_id_seq,
    public.waste_log_item_waste_log_item_id_seq
    TO authenticated;

UPDATE public.inventory_item
SET typical_shelf_life_days = 7
WHERE category = 'Fresh Stems'
  AND typical_shelf_life_days IS NULL;

DO $$
DECLARE
    v_item record;
BEGIN
    FOR v_item IN
        SELECT
            ii.inventory_item_id,
            ii.quantity_available - COALESCE(SUM(it.quantity_changed), 0) AS opening_quantity,
            COALESCE(
                SUM(CASE WHEN it.quantity_changed < 0 THEN -it.quantity_changed ELSE 0 END),
                0
            ) AS total_deductions
        FROM public.inventory_item AS ii
        LEFT JOIN public.inventory_transaction AS it
            ON it.inventory_item_id = ii.inventory_item_id
        GROUP BY ii.inventory_item_id, ii.quantity_available
    LOOP
        IF v_item.opening_quantity < 0 THEN
            RAISE EXCEPTION
                'Cannot initialize FIFO stock for inventory item %: historical transactions exceed available stock',
                v_item.inventory_item_id;
        END IF;

        INSERT INTO public.inventory_opening_stock (inventory_item_id, remaining_quantity)
        VALUES (
            v_item.inventory_item_id,
            GREATEST(0, v_item.opening_quantity - v_item.total_deductions)
        )
        ON CONFLICT (inventory_item_id) DO NOTHING;
    END LOOP;
END;
$$;

WITH opening_data AS (
    SELECT
        ii.inventory_item_id,
        ii.quantity_available - COALESCE(SUM(it.quantity_changed), 0) AS opening_quantity,
        COALESCE(
            SUM(CASE WHEN it.quantity_changed < 0 THEN -it.quantity_changed ELSE 0 END),
            0
        ) AS total_deductions
    FROM public.inventory_item AS ii
    LEFT JOIN public.inventory_transaction AS it
        ON it.inventory_item_id = ii.inventory_item_id
    GROUP BY ii.inventory_item_id, ii.quantity_available
),
restock_rows AS (
    SELECT
        it.transaction_id,
        it.inventory_item_id,
        it.quantity_changed,
        COALESCE(
            SUM(it.quantity_changed) OVER (
                PARTITION BY it.inventory_item_id
                ORDER BY it.transaction_date, it.transaction_id
                ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
            ),
            0
        ) AS previous_restock_quantity
    FROM public.inventory_transaction AS it
    WHERE it.transaction_type = 'Restock'
),
remaining_batches AS (
    SELECT
        r.transaction_id,
        GREATEST(
            0,
            LEAST(
                r.quantity_changed,
                od.opening_quantity + r.previous_restock_quantity + r.quantity_changed
                    - GREATEST(
                        od.opening_quantity + r.previous_restock_quantity,
                        od.total_deductions
                    )
            )
        ) AS remaining_quantity
    FROM restock_rows AS r
    JOIN opening_data AS od USING (inventory_item_id)
)
UPDATE public.inventory_transaction AS it
SET remaining_quantity = rb.remaining_quantity
FROM remaining_batches AS rb
WHERE it.transaction_id = rb.transaction_id
  AND it.remaining_quantity IS NULL;

UPDATE public.inventory_transaction AS it
SET expires_at = (
    (it.transaction_date + make_interval(days => ii.typical_shelf_life_days))
    AT TIME ZONE 'UTC'
)
FROM public.inventory_item AS ii
WHERE it.inventory_item_id = ii.inventory_item_id
  AND it.transaction_type = 'Restock'
  AND it.expires_at IS NULL
  AND ii.typical_shelf_life_days IS NOT NULL;

DO $$
DECLARE
    v_item record;
BEGIN
    FOR v_item IN
        SELECT
            ii.inventory_item_id,
            ii.quantity_available,
            os.remaining_quantity
                + COALESCE(SUM(it.remaining_quantity), 0) AS tracked_quantity
        FROM public.inventory_item AS ii
        JOIN public.inventory_opening_stock AS os USING (inventory_item_id)
        LEFT JOIN public.inventory_transaction AS it
            ON it.inventory_item_id = ii.inventory_item_id
           AND it.transaction_type = 'Restock'
        GROUP BY ii.inventory_item_id, ii.quantity_available, os.remaining_quantity
    LOOP
        IF v_item.tracked_quantity <> v_item.quantity_available THEN
            RAISE EXCEPTION
                'Cannot initialize FIFO stock for inventory item %: tracked stock does not match available stock',
                v_item.inventory_item_id;
        END IF;
    END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_payment_and_confirm_order(
    p_order_id integer,
    p_payment_id integer,
    p_staff_id integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_order public.customer_order%ROWTYPE;
    v_payment public.payment%ROWTYPE;
    v_requirement record;
    v_batch record;
    v_available decimal(10, 2);
    v_opening_available decimal(10, 2);
    v_deduction_remaining decimal(10, 2);
    v_deduction decimal(10, 2);
BEGIN
    SELECT *
    INTO v_order
    FROM public.customer_order
    WHERE order_id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order % does not exist', p_order_id;
    END IF;
    IF v_order.order_status <> 'Pending Payment' THEN
        RAISE EXCEPTION 'Order % is not awaiting payment', p_order_id;
    END IF;
    IF v_order.payment_deadline <= now() THEN
        RAISE EXCEPTION 'Payment deadline has passed for order %', p_order_id;
    END IF;

    SELECT *
    INTO v_payment
    FROM public.payment
    WHERE payment_id = p_payment_id
      AND order_id = p_order_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment % does not belong to order %', p_payment_id, p_order_id;
    END IF;
    IF v_payment.payment_status <> 'Pending Verification' THEN
        RAISE EXCEPTION 'Payment % is not awaiting verification', p_payment_id;
    END IF;
    IF v_payment.paid_at > v_order.payment_deadline THEN
        RAISE EXCEPTION 'Payment for order % was submitted after its deadline', p_order_id;
    END IF;
    IF v_payment.amount <> v_order.total_amount THEN
        RAISE EXCEPTION 'Payment amount does not match order % total', p_order_id;
    END IF;
    IF NOT EXISTS (
        SELECT 1
        FROM public.order_item
        WHERE order_id = p_order_id
    ) THEN
        RAISE EXCEPTION 'Order % has no items', p_order_id;
    END IF;
    IF EXISTS (
        SELECT 1
        FROM public.order_item AS oi
        WHERE oi.order_id = p_order_id
          AND NOT EXISTS (
              SELECT 1
              FROM public.product_material AS pm
              WHERE pm.product_id = oi.product_id
          )
    ) THEN
        RAISE EXCEPTION 'One or more products in order % have no material recipe', p_order_id;
    END IF;

    FOR v_requirement IN
        SELECT
            pm.inventory_item_id,
            SUM(pm.quantity_required * oi.quantity) AS quantity_required
        FROM public.order_item AS oi
        JOIN public.product_material AS pm ON pm.product_id = oi.product_id
        WHERE oi.order_id = p_order_id
        GROUP BY pm.inventory_item_id
        ORDER BY pm.inventory_item_id
    LOOP
        SELECT quantity_available
        INTO v_available
        FROM public.inventory_item
        WHERE inventory_item_id = v_requirement.inventory_item_id
        FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Inventory item % referenced by order % does not exist',
                v_requirement.inventory_item_id, p_order_id;
        END IF;
        IF v_available < v_requirement.quantity_required THEN
            RAISE EXCEPTION 'Insufficient stock for inventory item %',
                v_requirement.inventory_item_id;
        END IF;

        SELECT remaining_quantity
        INTO v_opening_available
        FROM public.inventory_opening_stock
        WHERE inventory_item_id = v_requirement.inventory_item_id
        FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'FIFO opening stock is missing for inventory item %',
                v_requirement.inventory_item_id;
        END IF;

        v_deduction_remaining := v_requirement.quantity_required;
        v_deduction := LEAST(v_opening_available, v_deduction_remaining);
        UPDATE public.inventory_opening_stock
        SET remaining_quantity = remaining_quantity - v_deduction
        WHERE inventory_item_id = v_requirement.inventory_item_id;
        v_deduction_remaining := v_deduction_remaining - v_deduction;

        IF v_deduction_remaining > 0 THEN
            FOR v_batch IN
                SELECT transaction_id, remaining_quantity
                FROM public.inventory_transaction
                WHERE inventory_item_id = v_requirement.inventory_item_id
                  AND transaction_type = 'Restock'
                  AND remaining_quantity > 0
                ORDER BY transaction_date, transaction_id
                FOR UPDATE
            LOOP
                v_deduction := LEAST(v_batch.remaining_quantity, v_deduction_remaining);
                UPDATE public.inventory_transaction
                SET remaining_quantity = remaining_quantity - v_deduction
                WHERE transaction_id = v_batch.transaction_id;
                v_deduction_remaining := v_deduction_remaining - v_deduction;
                EXIT WHEN v_deduction_remaining = 0;
            END LOOP;
        END IF;
        IF v_deduction_remaining > 0 THEN
            RAISE EXCEPTION 'FIFO stock batches do not cover inventory item %',
                v_requirement.inventory_item_id;
        END IF;

        UPDATE public.inventory_item
        SET quantity_available = quantity_available - v_requirement.quantity_required
        WHERE inventory_item_id = v_requirement.inventory_item_id;

        INSERT INTO public.inventory_transaction (
            inventory_item_id,
            staff_id,
            order_id,
            transaction_type,
            quantity_changed,
            transaction_date
        )
        VALUES (
            v_requirement.inventory_item_id,
            p_staff_id,
            p_order_id,
            'Order Deduction',
            -v_requirement.quantity_required,
            now()
        );
    END LOOP;

    UPDATE public.payment
    SET payment_status = 'Verified',
        verified_by_staff_id = p_staff_id
    WHERE payment_id = p_payment_id;
    UPDATE public.customer_order
    SET order_status = 'Confirmed'
    WHERE order_id = p_order_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_inventory_item_with_opening_stock(
    p_item_name varchar,
    p_typical_shelf_life_days integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_item public.inventory_item%ROWTYPE;
    v_category varchar(40);
    v_unit varchar(20);
BEGIN
    IF p_item_name IS NULL OR length(trim(p_item_name)) = 0 OR length(trim(p_item_name)) > 150 THEN
        RAISE EXCEPTION 'Item name of 1 to 150 characters is required';
    END IF;
    IF p_typical_shelf_life_days IS NOT NULL AND p_typical_shelf_life_days <= 0 THEN
        RAISE EXCEPTION 'Typical shelf life must be greater than zero';
    END IF;

    IF p_typical_shelf_life_days IS NULL THEN
        v_category := 'Materials';
        v_unit := 'pcs';
    ELSE
        v_category := 'Fresh Stems';
        v_unit := 'stems';
    END IF;

    INSERT INTO public.inventory_item (
        item_name,
        category,
        unit,
        quantity_available,
        reorder_level,
        typical_shelf_life_days
    )
    VALUES (
        trim(p_item_name),
        v_category,
        v_unit,
        0,
        CASE WHEN v_category = 'Fresh Stems' THEN 10 ELSE 5 END,
        p_typical_shelf_life_days
    )
    RETURNING * INTO v_item;

    INSERT INTO public.inventory_opening_stock (inventory_item_id, remaining_quantity)
    VALUES (v_item.inventory_item_id, 0)
    ON CONFLICT (inventory_item_id) DO NOTHING;

    RETURN jsonb_build_object(
        'inventory_item_id', v_item.inventory_item_id,
        'item_name', v_item.item_name,
        'category', v_item.category,
        'unit', v_item.unit,
        'quantity_available', v_item.quantity_available,
        'reorder_level', v_item.reorder_level,
        'typical_shelf_life_days', v_item.typical_shelf_life_days
    );
END;
$$;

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
            expires_in_days integer
        )
        WHERE batch.inventory_item_id IS NULL
           OR batch.inventory_item_id <= 0
           OR batch.quantity IS NULL
           OR batch.quantity <= 0
           OR (batch.expires_in_days IS NOT NULL AND batch.expires_in_days <= 0)
    ) THEN
        RAISE EXCEPTION 'Stock batches need valid item IDs, positive quantities, and positive optional expiry days';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_batches) AS batch(value)
        WHERE (batch.value ->> 'quantity')::numeric
              <> round((batch.value ->> 'quantity')::numeric, 2)
    ) THEN
        RAISE EXCEPTION 'Stock quantities may have at most two decimal places';
    END IF;
    IF EXISTS (
        SELECT inventory_item_id
        FROM jsonb_to_recordset(p_batches) AS batch(
            inventory_item_id integer,
            quantity decimal(10, 2),
            expires_in_days integer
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
            expires_in_days integer
        )
        ORDER BY inventory_item_id
    LOOP
        UPDATE public.inventory_item
        SET quantity_available = quantity_available + v_batch.quantity
        WHERE inventory_item_id = v_batch.inventory_item_id
        RETURNING * INTO v_item;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Inventory item % does not exist', v_batch.inventory_item_id;
        END IF;

        v_now := clock_timestamp();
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
            v_now::timestamp,
            CASE
                WHEN v_batch.expires_in_days IS NULL THEN NULL
                ELSE v_now + make_interval(days => v_batch.expires_in_days)
            END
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
                'reorder_level', v_item.reorder_level
            )
        ));
    END LOOP;

    RETURN v_results;
END;
$$;

CREATE OR REPLACE FUNCTION public.undo_inventory_restock_submission(
    p_transaction_ids integer[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_item record;
BEGIN
    IF p_transaction_ids IS NULL OR cardinality(p_transaction_ids) = 0
       OR array_position(p_transaction_ids, NULL) IS NOT NULL THEN
        RAISE EXCEPTION 'At least one valid restock transaction_id is required';
    END IF;
    IF cardinality(p_transaction_ids) <> (
        SELECT count(DISTINCT id)
        FROM unnest(p_transaction_ids) AS ids(id)
    ) THEN
        RAISE EXCEPTION 'A restock transaction_id cannot be repeated';
    END IF;

    PERFORM 1
    FROM public.inventory_item AS ii
    WHERE ii.inventory_item_id IN (
        SELECT it.inventory_item_id
        FROM public.inventory_transaction AS it
        WHERE it.transaction_id = ANY (p_transaction_ids)
    )
    ORDER BY ii.inventory_item_id
    FOR UPDATE;

    PERFORM 1
    FROM public.inventory_transaction AS it
    WHERE it.transaction_id = ANY (p_transaction_ids)
    ORDER BY it.transaction_id
    FOR UPDATE;

    IF (
        SELECT count(*)
        FROM public.inventory_transaction AS it
        WHERE it.transaction_id = ANY (p_transaction_ids)
          AND it.transaction_type = 'Restock'
          AND it.order_id IS NULL
    ) <> cardinality(p_transaction_ids) THEN
        RAISE EXCEPTION 'One or more submitted restock batches no longer exist';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM public.inventory_transaction AS it
        WHERE it.transaction_id = ANY (p_transaction_ids)
          AND it.remaining_quantity IS DISTINCT FROM it.quantity_changed
    ) THEN
        RAISE EXCEPTION 'A submitted stock batch has already been used and cannot be undone';
    END IF;

    FOR v_item IN
        SELECT it.inventory_item_id, SUM(it.quantity_changed) AS quantity_to_remove
        FROM public.inventory_transaction AS it
        WHERE it.transaction_id = ANY (p_transaction_ids)
        GROUP BY it.inventory_item_id
        ORDER BY it.inventory_item_id
    LOOP
        UPDATE public.inventory_item
        SET quantity_available = quantity_available - v_item.quantity_to_remove
        WHERE inventory_item_id = v_item.inventory_item_id
          AND quantity_available >= v_item.quantity_to_remove;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Available stock is inconsistent for inventory item %',
                v_item.inventory_item_id;
        END IF;
    END LOOP;

    DELETE FROM public.inventory_transaction
    WHERE transaction_id = ANY (p_transaction_ids);
END;
$$;

DROP FUNCTION IF EXISTS public.restore_inventory_restock_batch(
    integer, decimal, timestamp, integer
);

CREATE OR REPLACE FUNCTION public.restore_inventory_restock_batch(
    p_inventory_item_id integer,
    p_quantity decimal(10, 2),
    p_transaction_date timestamp,
    p_staff_id integer,
    p_expires_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_item public.inventory_item%ROWTYPE;
    v_batch public.inventory_transaction%ROWTYPE;
BEGIN
    IF p_quantity IS NULL OR p_quantity <= 0
       OR p_transaction_date IS NULL
       OR p_staff_id IS NULL OR p_staff_id <= 0 THEN
        RAISE EXCEPTION 'Valid restock details are required';
    END IF;

    UPDATE public.inventory_item
    SET quantity_available = quantity_available + p_quantity
    WHERE inventory_item_id = p_inventory_item_id
    RETURNING * INTO v_item;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Inventory item % does not exist', p_inventory_item_id;
    END IF;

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
        p_inventory_item_id,
        p_staff_id,
        NULL,
        'Restock',
        p_quantity,
        p_quantity,
        p_transaction_date,
        p_expires_at
    )
    RETURNING * INTO v_batch;

    RETURN jsonb_build_object(
        'batch', jsonb_build_object(
            'transaction_id', v_batch.transaction_id,
            'inventory_item_id', v_batch.inventory_item_id,
            'staff_id', v_batch.staff_id,
            'quantity_changed', v_batch.quantity_changed,
            'remaining_quantity', v_batch.remaining_quantity,
            'transaction_date', v_batch.transaction_date,
            'expires_at', v_batch.expires_at
        ),
        'item', jsonb_build_object(
            'inventory_item_id', v_item.inventory_item_id,
            'item_name', v_item.item_name,
            'category', v_item.category,
            'unit', v_item.unit,
            'quantity_available', v_item.quantity_available,
            'reorder_level', v_item.reorder_level
        )
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.log_waste_batches(
    p_entries jsonb,
    p_staff_id integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_entry record;
    v_item public.inventory_item%ROWTYPE;
    v_log_id integer;
    v_log_item_id integer;
    v_item_id integer;
    v_entries jsonb := '[]'::jsonb;
    v_now timestamp := now()::timestamp;
BEGIN
    IF p_entries IS NULL OR jsonb_typeof(p_entries) <> 'array'
       OR jsonb_array_length(p_entries) = 0 THEN
        RAISE EXCEPTION 'At least one waste entry is required';
    END IF;
    IF p_staff_id IS NULL OR p_staff_id <= 0 THEN
        RAISE EXCEPTION 'A valid staff_id is required';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_entries) AS entry(
            inventory_item_id integer,
            quantity decimal(10, 2),
            reason varchar(4000),
            source_transaction_id integer,
            source_opening_stock boolean
        )
        WHERE entry.inventory_item_id IS NULL
           OR entry.inventory_item_id <= 0
           OR entry.quantity IS NULL
           OR entry.quantity <= 0
           OR entry.reason IS NULL
           OR length(trim(entry.reason)) = 0
           OR entry.source_opening_stock IS NULL
           OR (entry.source_opening_stock AND entry.source_transaction_id IS NOT NULL)
           OR (NOT entry.source_opening_stock AND entry.source_transaction_id IS NULL)
    ) THEN
        RAISE EXCEPTION 'Waste entries require a valid source batch, positive quantity, and reason';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_entries) AS entry(value)
        WHERE (entry.value ->> 'quantity')::numeric
              <> round((entry.value ->> 'quantity')::numeric, 2)
    ) THEN
        RAISE EXCEPTION 'Waste quantities may have at most two decimal places';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_entries) AS entry(
            inventory_item_id integer,
            quantity decimal(10, 2),
            reason varchar(4000),
            source_transaction_id integer,
            source_opening_stock boolean
        )
        GROUP BY entry.inventory_item_id, entry.source_transaction_id, entry.source_opening_stock
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'A FIFO source batch can only be staged once per waste submission';
    END IF;

    FOR v_item_id IN
        SELECT DISTINCT entry.inventory_item_id
        FROM jsonb_to_recordset(p_entries) AS entry(
            inventory_item_id integer,
            quantity decimal(10, 2),
            reason varchar(4000),
            source_transaction_id integer,
            source_opening_stock boolean
        )
        ORDER BY entry.inventory_item_id
    LOOP
        PERFORM 1
        FROM public.inventory_item
        WHERE inventory_item_id = v_item_id
        FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Inventory item % does not exist', v_item_id;
        END IF;
    END LOOP;

    INSERT INTO public.waste_log (staff_id, log_date, log_notes)
    VALUES (p_staff_id, v_now, NULL)
    RETURNING waste_log_id INTO v_log_id;

    FOR v_entry IN
        SELECT *
        FROM jsonb_to_recordset(p_entries) AS entry(
            inventory_item_id integer,
            quantity decimal(10, 2),
            reason varchar(4000),
            source_transaction_id integer,
            source_opening_stock boolean
        )
        ORDER BY inventory_item_id, source_opening_stock DESC, source_transaction_id
    LOOP
        IF v_entry.source_opening_stock THEN
            UPDATE public.inventory_opening_stock
            SET remaining_quantity = remaining_quantity - v_entry.quantity
            WHERE inventory_item_id = v_entry.inventory_item_id
              AND remaining_quantity >= v_entry.quantity;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'Insufficient opening stock for inventory item %',
                    v_entry.inventory_item_id;
            END IF;
        ELSE
            UPDATE public.inventory_transaction
            SET remaining_quantity = remaining_quantity - v_entry.quantity
            WHERE transaction_id = v_entry.source_transaction_id
              AND inventory_item_id = v_entry.inventory_item_id
              AND transaction_type = 'Restock'
              AND order_id IS NULL
              AND remaining_quantity >= v_entry.quantity;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'The selected restock batch is missing or has insufficient quantity';
            END IF;
        END IF;

        UPDATE public.inventory_item
        SET quantity_available = quantity_available - v_entry.quantity
        WHERE inventory_item_id = v_entry.inventory_item_id
          AND quantity_available >= v_entry.quantity
        RETURNING * INTO v_item;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Available stock is inconsistent for inventory item %',
                v_entry.inventory_item_id;
        END IF;

        INSERT INTO public.waste_log_item (
            waste_log_id,
            inventory_item_id,
            quantity_wasted,
            waste_reason,
            source_transaction_id,
            source_opening_stock
        )
        VALUES (
            v_log_id,
            v_entry.inventory_item_id,
            v_entry.quantity,
            trim(v_entry.reason),
            v_entry.source_transaction_id,
            v_entry.source_opening_stock
        )
        RETURNING waste_log_item_id INTO v_log_item_id;

        v_entries := v_entries || jsonb_build_array(jsonb_build_object(
            'waste_log_id', v_log_id,
            'waste_log_item_id', v_log_item_id,
            'inventory_item_id', v_item.inventory_item_id,
            'staff_id', p_staff_id,
            'item_name', v_item.item_name,
            'quantity_wasted', v_entry.quantity,
            'unit', v_item.unit,
            'waste_reason', trim(v_entry.reason),
            'log_date', v_now,
            'log_notes', NULL,
            'source_transaction_id', v_entry.source_transaction_id,
            'source_opening_stock', v_entry.source_opening_stock
        ));
    END LOOP;

    RETURN jsonb_build_object('waste_log_id', v_log_id, 'entries', v_entries);
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_waste_log_entry(
    p_waste_log_item_id integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_inventory_item_id integer;
    v_entry record;
BEGIN
    SELECT inventory_item_id
    INTO v_inventory_item_id
    FROM public.waste_log_item
    WHERE waste_log_item_id = p_waste_log_item_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Waste entry % does not exist', p_waste_log_item_id;
    END IF;

    PERFORM 1
    FROM public.inventory_item
    WHERE inventory_item_id = v_inventory_item_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Inventory item % does not exist', v_inventory_item_id;
    END IF;

    SELECT
        wli.waste_log_id,
        wli.waste_log_item_id,
        wli.inventory_item_id,
        wli.quantity_wasted,
        wli.waste_reason,
        wli.source_transaction_id,
        wli.source_opening_stock,
        wl.staff_id,
        wl.log_date,
        wl.log_notes,
        ii.item_name,
        ii.unit
    INTO v_entry
    FROM public.waste_log_item AS wli
    JOIN public.waste_log AS wl ON wl.waste_log_id = wli.waste_log_id
    JOIN public.inventory_item AS ii ON ii.inventory_item_id = wli.inventory_item_id
    WHERE wli.waste_log_item_id = p_waste_log_item_id
    FOR UPDATE OF wli, wl;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Waste entry % no longer exists', p_waste_log_item_id;
    END IF;

    IF v_entry.source_opening_stock THEN
        UPDATE public.inventory_opening_stock
        SET remaining_quantity = remaining_quantity + v_entry.quantity_wasted
        WHERE inventory_item_id = v_entry.inventory_item_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Opening stock for inventory item % is missing',
                v_entry.inventory_item_id;
        END IF;
    ELSIF v_entry.source_transaction_id IS NOT NULL THEN
        UPDATE public.inventory_transaction
        SET remaining_quantity = remaining_quantity + v_entry.quantity_wasted
        WHERE transaction_id = v_entry.source_transaction_id
          AND inventory_item_id = v_entry.inventory_item_id
          AND transaction_type = 'Restock'
          AND remaining_quantity + v_entry.quantity_wasted <= quantity_changed;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'The original restock batch cannot be refunded safely';
        END IF;
    END IF;

    IF v_entry.source_opening_stock OR v_entry.source_transaction_id IS NOT NULL THEN
        UPDATE public.inventory_item
        SET quantity_available = quantity_available + v_entry.quantity_wasted
        WHERE inventory_item_id = v_entry.inventory_item_id;
    END IF;

    DELETE FROM public.waste_log_item
    WHERE waste_log_item_id = v_entry.waste_log_item_id;
    IF NOT EXISTS (
        SELECT 1
        FROM public.waste_log_item
        WHERE waste_log_id = v_entry.waste_log_id
    ) THEN
        DELETE FROM public.waste_log
        WHERE waste_log_id = v_entry.waste_log_id;
    END IF;

    RETURN jsonb_build_object(
        'waste_log_id', v_entry.waste_log_id,
        'waste_log_item_id', v_entry.waste_log_item_id,
        'inventory_item_id', v_entry.inventory_item_id,
        'staff_id', v_entry.staff_id,
        'item_name', v_entry.item_name,
        'quantity_wasted', v_entry.quantity_wasted,
        'unit', v_entry.unit,
        'waste_reason', v_entry.waste_reason,
        'log_date', v_entry.log_date,
        'log_notes', v_entry.log_notes,
        'source_transaction_id', v_entry.source_transaction_id,
        'source_opening_stock', v_entry.source_opening_stock
    );
END;
$$;

DROP FUNCTION IF EXISTS public.restore_waste_log_entry(
    integer, integer, timestamp, varchar, decimal, varchar
);

CREATE OR REPLACE FUNCTION public.restore_waste_log_entry(
    p_inventory_item_id integer,
    p_staff_id integer,
    p_log_date timestamp,
    p_log_notes varchar,
    p_quantity_wasted decimal(10, 2),
    p_waste_reason varchar,
    p_source_transaction_id integer,
    p_source_opening_stock boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_log_id integer;
    v_log_item_id integer;
    v_item public.inventory_item%ROWTYPE;
BEGIN
    IF p_inventory_item_id IS NULL OR p_inventory_item_id <= 0
       OR p_staff_id IS NULL OR p_staff_id <= 0
       OR p_quantity_wasted IS NULL OR p_quantity_wasted <= 0
       OR p_log_date IS NULL
       OR p_waste_reason IS NULL
       OR length(trim(p_waste_reason)) = 0
       OR p_source_opening_stock IS NULL
       OR (p_source_opening_stock AND p_source_transaction_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Valid waste entry details are required';
    END IF;

    SELECT *
    INTO v_item
    FROM public.inventory_item
    WHERE inventory_item_id = p_inventory_item_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Inventory item % does not exist', p_inventory_item_id;
    END IF;

    IF p_source_opening_stock THEN
        UPDATE public.inventory_opening_stock
        SET remaining_quantity = remaining_quantity - p_quantity_wasted
        WHERE inventory_item_id = p_inventory_item_id
          AND remaining_quantity >= p_quantity_wasted;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'The original opening stock no longer covers this waste entry';
        END IF;
    ELSIF p_source_transaction_id IS NOT NULL THEN
        UPDATE public.inventory_transaction
        SET remaining_quantity = remaining_quantity - p_quantity_wasted
        WHERE transaction_id = p_source_transaction_id
          AND inventory_item_id = p_inventory_item_id
          AND transaction_type = 'Restock'
          AND order_id IS NULL
          AND remaining_quantity >= p_quantity_wasted;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'The original restock batch no longer covers this waste entry';
        END IF;
    END IF;

    IF p_source_opening_stock OR p_source_transaction_id IS NOT NULL THEN
        UPDATE public.inventory_item
        SET quantity_available = quantity_available - p_quantity_wasted
        WHERE inventory_item_id = p_inventory_item_id
          AND quantity_available >= p_quantity_wasted
        RETURNING * INTO v_item;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Available inventory no longer covers this waste entry';
        END IF;
    END IF;

    INSERT INTO public.waste_log (staff_id, log_date, log_notes)
    VALUES (p_staff_id, p_log_date, p_log_notes)
    RETURNING waste_log_id INTO v_log_id;

    INSERT INTO public.waste_log_item (
        waste_log_id,
        inventory_item_id,
        quantity_wasted,
        waste_reason,
        source_transaction_id,
        source_opening_stock
    )
    VALUES (
        v_log_id,
        p_inventory_item_id,
        p_quantity_wasted,
        trim(p_waste_reason),
        p_source_transaction_id,
        p_source_opening_stock
    )
    RETURNING waste_log_item_id INTO v_log_item_id;

    RETURN jsonb_build_object(
        'waste_log_id', v_log_id,
        'waste_log_item_id', v_log_item_id,
        'inventory_item_id', p_inventory_item_id,
        'staff_id', p_staff_id,
        'item_name', v_item.item_name,
        'quantity_wasted', p_quantity_wasted,
        'unit', v_item.unit,
        'waste_reason', trim(p_waste_reason),
        'log_date', p_log_date,
        'log_notes', p_log_notes,
        'source_transaction_id', p_source_transaction_id,
        'source_opening_stock', p_source_opening_stock
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.undo_waste_log_submission(
    p_waste_log_id integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_item_id integer;
    v_entry record;
BEGIN
    IF p_waste_log_id IS NULL OR p_waste_log_id <= 0 THEN
        RAISE EXCEPTION 'A valid waste_log_id is required';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.waste_log WHERE waste_log_id = p_waste_log_id
    ) THEN
        RAISE EXCEPTION 'Waste submission % does not exist', p_waste_log_id;
    END IF;

    FOR v_item_id IN
        SELECT DISTINCT inventory_item_id
        FROM public.waste_log_item
        WHERE waste_log_id = p_waste_log_id
        ORDER BY inventory_item_id
    LOOP
        PERFORM 1
        FROM public.inventory_item
        WHERE inventory_item_id = v_item_id
        FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Inventory item % does not exist', v_item_id;
        END IF;
    END LOOP;

    PERFORM 1
    FROM public.waste_log
    WHERE waste_log_id = p_waste_log_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Waste submission % no longer exists', p_waste_log_id;
    END IF;

    FOR v_entry IN
        SELECT *
        FROM public.waste_log_item
        WHERE waste_log_id = p_waste_log_id
        ORDER BY inventory_item_id, source_opening_stock DESC, source_transaction_id
        FOR UPDATE
    LOOP
        IF v_entry.source_opening_stock THEN
            UPDATE public.inventory_opening_stock
            SET remaining_quantity = remaining_quantity + v_entry.quantity_wasted
            WHERE inventory_item_id = v_entry.inventory_item_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'Opening stock for inventory item % is missing',
                    v_entry.inventory_item_id;
            END IF;
        ELSIF v_entry.source_transaction_id IS NOT NULL THEN
            UPDATE public.inventory_transaction
            SET remaining_quantity = remaining_quantity + v_entry.quantity_wasted
            WHERE transaction_id = v_entry.source_transaction_id
              AND inventory_item_id = v_entry.inventory_item_id
              AND transaction_type = 'Restock'
              AND remaining_quantity + v_entry.quantity_wasted <= quantity_changed;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'The original restock batch cannot be refunded safely';
            END IF;
        END IF;

        IF v_entry.source_opening_stock OR v_entry.source_transaction_id IS NOT NULL THEN
            UPDATE public.inventory_item
            SET quantity_available = quantity_available + v_entry.quantity_wasted
            WHERE inventory_item_id = v_entry.inventory_item_id;
        END IF;
    END LOOP;

    DELETE FROM public.waste_log_item
    WHERE waste_log_id = p_waste_log_id;
    DELETE FROM public.waste_log
    WHERE waste_log_id = p_waste_log_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_inventory_item_with_opening_stock(varchar, integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_inventory_item_with_opening_stock(varchar, integer)
    TO authenticated;
REVOKE ALL ON FUNCTION public.verify_payment_and_confirm_order(integer, integer, integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_payment_and_confirm_order(integer, integer, integer)
    TO authenticated;
REVOKE ALL ON FUNCTION public.create_inventory_restock_batches(jsonb, integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_inventory_restock_batches(jsonb, integer)
    TO authenticated;
REVOKE ALL ON FUNCTION public.undo_inventory_restock_submission(integer[])
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.undo_inventory_restock_submission(integer[])
    TO authenticated;
REVOKE ALL ON FUNCTION public.restore_inventory_restock_batch(
    integer, decimal, timestamp, integer, timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.restore_inventory_restock_batch(
    integer, decimal, timestamp, integer, timestamptz
) TO authenticated;
REVOKE ALL ON FUNCTION public.log_waste_batches(jsonb, integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.log_waste_batches(jsonb, integer)
    TO authenticated;
REVOKE ALL ON FUNCTION public.delete_waste_log_entry(integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_waste_log_entry(integer)
    TO authenticated;
REVOKE ALL ON FUNCTION public.restore_waste_log_entry(
    integer, integer, timestamp, varchar, decimal, varchar, integer, boolean
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.restore_waste_log_entry(
    integer, integer, timestamp, varchar, decimal, varchar, integer, boolean
) TO authenticated;
REVOKE ALL ON FUNCTION public.undo_waste_log_submission(integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.undo_waste_log_submission(integer)
    TO authenticated;

NOTIFY pgrst, 'reload schema';
