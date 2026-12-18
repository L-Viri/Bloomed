ALTER TABLE public.inventory_item
    ADD COLUMN IF NOT EXISTS unit_cost decimal(10, 2) DEFAULT 0;

NOTIFY pgrst, 'reload schema';
