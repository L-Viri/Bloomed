ALTER TABLE public.inventory_transaction
    ADD COLUMN IF NOT EXISTS remaining_quantity decimal(10, 2);

DO $$
BEGIN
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
END;
$$;

CREATE TABLE IF NOT EXISTS public.inventory_opening_stock (
    inventory_item_id integer PRIMARY KEY
        REFERENCES public.inventory_item (inventory_item_id) ON DELETE CASCADE,
    remaining_quantity decimal(10, 2) NOT NULL CHECK (remaining_quantity >= 0)
);

ALTER TABLE public.inventory_opening_stock ENABLE ROW LEVEL SECURITY;
CREATE POLICY inventory_opening_stock_authenticated_full_access
    ON public.inventory_opening_stock
    FOR ALL TO authenticated USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.inventory_opening_stock TO authenticated;

DO $$
DECLARE
    v_item record;
BEGIN
    FOR v_item IN
        SELECT
            ii.inventory_item_id,
            ii.quantity_available,
            ii.quantity_available - COALESCE(SUM(it.quantity_changed), 0) AS opening_quantity,
            COALESCE(
                SUM(CASE WHEN it.quantity_changed < 0 THEN -it.quantity_changed ELSE 0 END),
                0
            ) AS total_deductions
        FROM inventory_item AS ii
        LEFT JOIN inventory_transaction AS it
            ON it.inventory_item_id = ii.inventory_item_id
        GROUP BY ii.inventory_item_id, ii.quantity_available
    LOOP
        IF v_item.opening_quantity < 0 THEN
            RAISE EXCEPTION
                'Cannot initialize FIFO stock for inventory item %: historical transactions exceed available stock',
                v_item.inventory_item_id;
        END IF;

        INSERT INTO inventory_opening_stock (inventory_item_id, remaining_quantity)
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
    FROM inventory_item AS ii
    LEFT JOIN inventory_transaction AS it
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
    FROM inventory_transaction AS it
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
UPDATE inventory_transaction AS it
SET remaining_quantity = rb.remaining_quantity
FROM remaining_batches AS rb
WHERE it.transaction_id = rb.transaction_id;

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
        FROM inventory_item AS ii
        JOIN inventory_opening_stock AS os USING (inventory_item_id)
        LEFT JOIN inventory_transaction AS it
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

CREATE OR REPLACE FUNCTION public.restock_inventory_batch(
    p_inventory_item_id integer,
    p_quantity decimal(10, 2),
    p_staff_id integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_item inventory_item%ROWTYPE;
    v_batch inventory_transaction%ROWTYPE;
BEGIN
    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'Restock quantity must be greater than zero';
    END IF;

    UPDATE inventory_item
    SET quantity_available = quantity_available + p_quantity
    WHERE inventory_item_id = p_inventory_item_id
    RETURNING * INTO v_item;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Inventory item % does not exist', p_inventory_item_id;
    END IF;

    INSERT INTO inventory_transaction (
        inventory_item_id,
        staff_id,
        order_id,
        transaction_type,
        quantity_changed,
        remaining_quantity,
        transaction_date
    )
    VALUES (
        p_inventory_item_id,
        p_staff_id,
        NULL,
        'Restock',
        p_quantity,
        p_quantity,
        now()
    )
    RETURNING * INTO v_batch;

    RETURN jsonb_build_object(
        'batch', jsonb_build_object(
            'transaction_id', v_batch.transaction_id,
            'inventory_item_id', v_batch.inventory_item_id,
            'staff_id', v_batch.staff_id,
            'quantity_changed', v_batch.quantity_changed,
            'remaining_quantity', v_batch.remaining_quantity,
            'transaction_date', v_batch.transaction_date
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

CREATE OR REPLACE FUNCTION public.delete_inventory_restock_batch(
    p_transaction_id integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_inventory_item_id integer;
    v_item inventory_item%ROWTYPE;
    v_batch inventory_transaction%ROWTYPE;
BEGIN
    SELECT inventory_item_id
    INTO v_inventory_item_id
    FROM inventory_transaction
    WHERE transaction_id = p_transaction_id
      AND transaction_type = 'Restock'
      AND order_id IS NULL;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Restock batch % does not exist', p_transaction_id;
    END IF;

    SELECT *
    INTO v_item
    FROM inventory_item
    WHERE inventory_item_id = v_inventory_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Inventory item % does not exist', v_inventory_item_id;
    END IF;

    SELECT *
    INTO v_batch
    FROM inventory_transaction
    WHERE transaction_id = p_transaction_id
      AND inventory_item_id = v_inventory_item_id
      AND transaction_type = 'Restock'
      AND order_id IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Restock batch % no longer exists', p_transaction_id;
    END IF;

    IF v_batch.remaining_quantity IS DISTINCT FROM v_batch.quantity_changed THEN
        RAISE EXCEPTION 'This stock batch has already been used and cannot be safely deleted';
    END IF;
    IF v_item.quantity_available < v_batch.quantity_changed THEN
        RAISE EXCEPTION 'Available stock is inconsistent with this batch; it cannot be safely deleted';
    END IF;

    DELETE FROM inventory_transaction
    WHERE transaction_id = v_batch.transaction_id;

    UPDATE inventory_item
    SET quantity_available = quantity_available - v_batch.quantity_changed
    WHERE inventory_item_id = v_item.inventory_item_id
    RETURNING * INTO v_item;

    RETURN jsonb_build_object(
        'batch', jsonb_build_object(
            'transaction_id', v_batch.transaction_id,
            'inventory_item_id', v_batch.inventory_item_id,
            'staff_id', v_batch.staff_id,
            'quantity_changed', v_batch.quantity_changed,
            'remaining_quantity', v_batch.remaining_quantity,
            'transaction_date', v_batch.transaction_date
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

CREATE OR REPLACE FUNCTION public.restore_inventory_restock_batch(
    p_inventory_item_id integer,
    p_quantity decimal(10, 2),
    p_transaction_date timestamp,
    p_staff_id integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_item inventory_item%ROWTYPE;
    v_batch inventory_transaction%ROWTYPE;
BEGIN
    IF p_quantity IS NULL OR p_quantity <= 0 OR p_transaction_date IS NULL THEN
        RAISE EXCEPTION 'Valid restock details are required';
    END IF;

    UPDATE inventory_item
    SET quantity_available = quantity_available + p_quantity
    WHERE inventory_item_id = p_inventory_item_id
    RETURNING * INTO v_item;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Inventory item % does not exist', p_inventory_item_id;
    END IF;

    INSERT INTO inventory_transaction (
        inventory_item_id,
        staff_id,
        order_id,
        transaction_type,
        quantity_changed,
        remaining_quantity,
        transaction_date
    )
    VALUES (
        p_inventory_item_id,
        p_staff_id,
        NULL,
        'Restock',
        p_quantity,
        p_quantity,
        p_transaction_date
    )
    RETURNING * INTO v_batch;

    RETURN jsonb_build_object(
        'batch', jsonb_build_object(
            'transaction_id', v_batch.transaction_id,
            'inventory_item_id', v_batch.inventory_item_id,
            'staff_id', v_batch.staff_id,
            'quantity_changed', v_batch.quantity_changed,
            'remaining_quantity', v_batch.remaining_quantity,
            'transaction_date', v_batch.transaction_date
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

CREATE OR REPLACE FUNCTION public.restock_inventory_item(
    p_inventory_item_id integer,
    p_quantity decimal(10, 2),
    p_staff_id integer
)
RETURNS public.inventory_item
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_item inventory_item%ROWTYPE;
BEGIN
    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'Restock quantity must be greater than zero';
    END IF;

    UPDATE inventory_item
    SET quantity_available = quantity_available + p_quantity
    WHERE inventory_item_id = p_inventory_item_id
    RETURNING * INTO v_item;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Inventory item % does not exist', p_inventory_item_id;
    END IF;

    INSERT INTO inventory_transaction (
        inventory_item_id,
        staff_id,
        order_id,
        transaction_type,
        quantity_changed,
        remaining_quantity,
        transaction_date
    )
    VALUES (
        p_inventory_item_id,
        p_staff_id,
        NULL,
        'Restock',
        p_quantity,
        p_quantity,
        now()
    );

    RETURN v_item;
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
    v_order customer_order%ROWTYPE;
    v_payment payment%ROWTYPE;
    v_requirement record;
    v_batch record;
    v_available decimal(10, 2);
    v_opening_available decimal(10, 2);
    v_deduction_remaining decimal(10, 2);
    v_deduction decimal(10, 2);
BEGIN
    SELECT *
    INTO v_order
    FROM customer_order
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
    FROM payment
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
        FROM order_item
        WHERE order_id = p_order_id
    ) THEN
        RAISE EXCEPTION 'Order % has no items', p_order_id;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM order_item AS oi
        WHERE oi.order_id = p_order_id
          AND NOT EXISTS (
              SELECT 1
              FROM product_material AS pm
              WHERE pm.product_id = oi.product_id
          )
    ) THEN
        RAISE EXCEPTION 'One or more products in order % have no material recipe', p_order_id;
    END IF;

    FOR v_requirement IN
        SELECT
            pm.inventory_item_id,
            SUM(pm.quantity_required * oi.quantity) AS quantity_required
        FROM order_item AS oi
        JOIN product_material AS pm ON pm.product_id = oi.product_id
        WHERE oi.order_id = p_order_id
        GROUP BY pm.inventory_item_id
        ORDER BY pm.inventory_item_id
    LOOP
        SELECT quantity_available
        INTO v_available
        FROM inventory_item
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
        FROM inventory_opening_stock
        WHERE inventory_item_id = v_requirement.inventory_item_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'FIFO opening stock is missing for inventory item %',
                v_requirement.inventory_item_id;
        END IF;

        v_deduction_remaining := v_requirement.quantity_required;
        v_deduction := LEAST(v_opening_available, v_deduction_remaining);
        UPDATE inventory_opening_stock
        SET remaining_quantity = remaining_quantity - v_deduction
        WHERE inventory_item_id = v_requirement.inventory_item_id;
        v_deduction_remaining := v_deduction_remaining - v_deduction;

        IF v_deduction_remaining > 0 THEN
            FOR v_batch IN
                SELECT transaction_id, remaining_quantity
                FROM inventory_transaction
                WHERE inventory_item_id = v_requirement.inventory_item_id
                  AND transaction_type = 'Restock'
                  AND remaining_quantity > 0
                ORDER BY transaction_date, transaction_id
                FOR UPDATE
            LOOP
                v_deduction := LEAST(v_batch.remaining_quantity, v_deduction_remaining);
                UPDATE inventory_transaction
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

        UPDATE inventory_item
        SET quantity_available = quantity_available - v_requirement.quantity_required
        WHERE inventory_item_id = v_requirement.inventory_item_id;

        INSERT INTO inventory_transaction (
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

    UPDATE payment
    SET payment_status = 'Verified',
        verified_by_staff_id = p_staff_id
    WHERE payment_id = p_payment_id;

    UPDATE customer_order
    SET order_status = 'Confirmed'
    WHERE order_id = p_order_id;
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
    v_entry record;
BEGIN
    SELECT
        wli.waste_log_id,
        wli.waste_log_item_id,
        wli.inventory_item_id,
        wli.quantity_wasted,
        wli.waste_reason,
        wl.staff_id,
        wl.log_date,
        wl.log_notes,
        ii.item_name,
        ii.unit
    INTO v_entry
    FROM waste_log_item AS wli
    JOIN waste_log AS wl ON wl.waste_log_id = wli.waste_log_id
    JOIN inventory_item AS ii ON ii.inventory_item_id = wli.inventory_item_id
    WHERE wli.waste_log_item_id = p_waste_log_item_id
    FOR UPDATE OF wli, wl;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Waste entry % does not exist', p_waste_log_item_id;
    END IF;

    DELETE FROM waste_log_item
    WHERE waste_log_item_id = v_entry.waste_log_item_id;

    IF NOT EXISTS (
        SELECT 1
        FROM waste_log_item
        WHERE waste_log_id = v_entry.waste_log_id
    ) THEN
        DELETE FROM waste_log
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
        'log_notes', v_entry.log_notes
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_waste_log_entry(
    p_inventory_item_id integer,
    p_staff_id integer,
    p_log_date timestamp,
    p_log_notes varchar,
    p_quantity_wasted decimal(10, 2),
    p_waste_reason varchar
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_log_id integer;
    v_log_item_id integer;
    v_inventory_item inventory_item%ROWTYPE;
BEGIN
    IF p_quantity_wasted IS NULL OR p_quantity_wasted <= 0
       OR p_log_date IS NULL
       OR p_waste_reason IS NULL
       OR length(trim(p_waste_reason)) = 0 THEN
        RAISE EXCEPTION 'Valid waste entry details are required';
    END IF;

    SELECT *
    INTO v_inventory_item
    FROM inventory_item
    WHERE inventory_item_id = p_inventory_item_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Inventory item % does not exist', p_inventory_item_id;
    END IF;

    INSERT INTO waste_log (staff_id, log_date, log_notes)
    VALUES (p_staff_id, p_log_date, p_log_notes)
    RETURNING waste_log_id INTO v_log_id;

    INSERT INTO waste_log_item (
        waste_log_id,
        inventory_item_id,
        quantity_wasted,
        waste_reason
    )
    VALUES (
        v_log_id,
        p_inventory_item_id,
        p_quantity_wasted,
        p_waste_reason
    )
    RETURNING waste_log_item_id INTO v_log_item_id;

    RETURN jsonb_build_object(
        'waste_log_id', v_log_id,
        'waste_log_item_id', v_log_item_id,
        'inventory_item_id', p_inventory_item_id,
        'staff_id', p_staff_id,
        'item_name', v_inventory_item.item_name,
        'quantity_wasted', p_quantity_wasted,
        'unit', v_inventory_item.unit,
        'waste_reason', p_waste_reason,
        'log_date', p_log_date,
        'log_notes', p_log_notes
    );
END;
$$;

REVOKE ALL ON FUNCTION public.restock_inventory_batch(integer, decimal, integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.restock_inventory_batch(integer, decimal, integer)
    TO authenticated;
REVOKE ALL ON FUNCTION public.delete_inventory_restock_batch(integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_inventory_restock_batch(integer)
    TO authenticated;
REVOKE ALL ON FUNCTION public.restore_inventory_restock_batch(integer, decimal, timestamp, integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.restore_inventory_restock_batch(integer, decimal, timestamp, integer)
    TO authenticated;
REVOKE ALL ON FUNCTION public.delete_waste_log_entry(integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_waste_log_entry(integer)
    TO authenticated;
REVOKE ALL ON FUNCTION public.restore_waste_log_entry(integer, integer, timestamp, varchar, decimal, varchar)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.restore_waste_log_entry(integer, integer, timestamp, varchar, decimal, varchar)
    TO authenticated;
