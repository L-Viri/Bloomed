ALTER TABLE public.inventory_item
    ADD COLUMN IF NOT EXISTS typical_shelf_life_days integer;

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
            CHECK (
                typical_shelf_life_days IS NULL
                OR typical_shelf_life_days > 0
            );
    END IF;
END;
$$;

UPDATE public.inventory_item
SET typical_shelf_life_days = 7
WHERE category = 'Fresh Stems'
  AND typical_shelf_life_days IS NULL;

CREATE OR REPLACE FUNCTION public.initialize_inventory_opening_stock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
    INSERT INTO public.inventory_opening_stock (
        inventory_item_id,
        remaining_quantity
    )
    VALUES (NEW.inventory_item_id, NEW.quantity_available);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS inventory_item_initialize_opening_stock
    ON public.inventory_item;

CREATE TRIGGER inventory_item_initialize_opening_stock
AFTER INSERT ON public.inventory_item
FOR EACH ROW
EXECUTE FUNCTION public.initialize_inventory_opening_stock();

NOTIFY pgrst, 'reload schema';
