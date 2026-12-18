BEGIN;

WITH
inventory_seed (item_name, category, unit, quantity_available, reorder_level) AS (
    VALUES
        ('Red Roses', 'Fresh Stems', 'stems', 120.00, 30.00),
        ('Sunflowers', 'Fresh Stems', 'stems', 72.00, 18.00),
        ('Baby''s Breath', 'Fresh Stems', 'stems', 160.00, 40.00),
        ('White Lilies', 'Fresh Stems', 'stems', 48.00, 12.00),
        ('Eucalyptus', 'Fresh Stems', 'stems', 90.00, 20.00),
        ('Kraft Wrapper', 'Materials', 'sheets', 80.00, 20.00),
        ('Satin Ribbon', 'Materials', 'meters', 100.00, 25.00),
        ('Floral Foam', 'Materials', 'blocks', 24.00, 6.00)
),
inserted_inventory AS (
    INSERT INTO inventory_item (
        item_name,
        category,
        unit,
        quantity_available,
        reorder_level
    )
    SELECT item_name, category, unit, quantity_available, reorder_level
    FROM inventory_seed
    RETURNING inventory_item_id, item_name
),
product_seed (product_name, product_type, selling_price, product_desc, active) AS (
    VALUES
        (
            'Classic Red Rose Bouquet',
            'Bouquet',
            1650.00,
            'A dozen red roses with soft filler blooms and fresh eucalyptus.',
            true
        ),
        (
            'Sunshine Sunflower Bouquet',
            'Bouquet',
            1250.00,
            'Bright sunflowers paired with baby''s breath and eucalyptus.',
            true
        ),
        (
            'Serene White Lily Bouquet',
            'Bouquet',
            1850.00,
            'Elegant white lilies with red rose accents and fresh greenery.',
            true
        )
),
inserted_products AS (
    INSERT INTO product (
        product_name,
        product_type,
        selling_price,
        product_desc,
        active
    )
    SELECT product_name, product_type, selling_price, product_desc, active
    FROM product_seed
    RETURNING product_id, product_name
),
recipe_seed (product_name, item_name, quantity_required) AS (
    VALUES
        ('Classic Red Rose Bouquet', 'Red Roses', 12.00),
        ('Classic Red Rose Bouquet', 'Baby''s Breath', 3.00),
        ('Classic Red Rose Bouquet', 'Eucalyptus', 4.00),
        ('Classic Red Rose Bouquet', 'Kraft Wrapper', 1.00),
        ('Classic Red Rose Bouquet', 'Satin Ribbon', 1.50),
        ('Sunshine Sunflower Bouquet', 'Sunflowers', 8.00),
        ('Sunshine Sunflower Bouquet', 'Baby''s Breath', 3.00),
        ('Sunshine Sunflower Bouquet', 'Eucalyptus', 2.00),
        ('Sunshine Sunflower Bouquet', 'Kraft Wrapper', 1.00),
        ('Sunshine Sunflower Bouquet', 'Satin Ribbon', 1.50),
        ('Serene White Lily Bouquet', 'White Lilies', 6.00),
        ('Serene White Lily Bouquet', 'Red Roses', 3.00),
        ('Serene White Lily Bouquet', 'Eucalyptus', 3.00),
        ('Serene White Lily Bouquet', 'Kraft Wrapper', 1.00),
        ('Serene White Lily Bouquet', 'Satin Ribbon', 1.50)
),
inserted_recipes AS (
    INSERT INTO product_material (product_id, inventory_item_id, quantity_required)
    SELECT p.product_id, i.inventory_item_id, r.quantity_required
    FROM recipe_seed r
    JOIN inserted_products p ON p.product_name = r.product_name
    JOIN inserted_inventory i ON i.item_name = r.item_name
    RETURNING product_id
),
customer_seed (
    first_name,
    last_name,
    contact_number,
    email,
    messenger_account
) AS (
    VALUES
        ('Mikaela', 'Santos', '+63 917 555 0142', 'mikaela.santos@example.com', NULL),
        ('Rafael', 'Dela Cruz', '+63 918 555 0276', 'rafael.delacruz@example.com', NULL),
        ('Althea', 'Reyes', '+63 919 555 0391', 'althea.reyes@example.com', NULL)
),
inserted_customers AS (
    INSERT INTO customer (
        first_name,
        last_name,
        contact_number,
        email,
        messenger_account
    )
    SELECT first_name, last_name, contact_number, email, messenger_account
    FROM customer_seed
    RETURNING customer_id, email
),
order_seed (
    customer_email,
    order_date,
    order_status,
    total_amount,
    payment_deadline
) AS (
    VALUES
        (
            'mikaela.santos@example.com',
            CURRENT_DATE + TIME '10:00',
            'Pending Payment',
            1650.00,
            CURRENT_DATE + TIME '10:00' + INTERVAL '24 hours'
        ),
        (
            'rafael.delacruz@example.com',
            CURRENT_DATE + TIME '13:30',
            'Pending Payment',
            1250.00,
            CURRENT_DATE + TIME '13:30' + INTERVAL '24 hours'
        ),
        (
            'althea.reyes@example.com',
            CURRENT_DATE + 1 + TIME '11:00',
            'Pending Payment',
            1850.00,
            CURRENT_DATE + 1 + TIME '11:00' + INTERVAL '24 hours'
        )
),
inserted_orders AS (
    INSERT INTO customer_order (
        customer_id,
        order_date,
        order_status,
        total_amount,
        payment_deadline
    )
    SELECT c.customer_id, o.order_date, o.order_status, o.total_amount, o.payment_deadline
    FROM order_seed o
    JOIN inserted_customers c ON c.email = o.customer_email
    RETURNING order_id, customer_id
),
order_item_seed (
    customer_email,
    product_name,
    quantity,
    unit_price,
    sub_total,
    customization_notes
) AS (
    VALUES
        (
            'mikaela.santos@example.com',
            'Classic Red Rose Bouquet',
            1,
            1650.00,
            1650.00,
            'Please include a small birthday card.'
        ),
        (
            'rafael.delacruz@example.com',
            'Sunshine Sunflower Bouquet',
            1,
            1250.00,
            1250.00,
            'Yellow wrapping, please.'
        ),
        (
            'althea.reyes@example.com',
            'Serene White Lily Bouquet',
            1,
            1850.00,
            1850.00,
            'Please use a simple ivory ribbon.'
        )
)
INSERT INTO order_item (
    order_id,
    product_id,
    quantity,
    unit_price,
    sub_total,
    customization_notes
)
SELECT
    o.order_id,
    p.product_id,
    oi.quantity,
    oi.unit_price,
    oi.sub_total,
    oi.customization_notes
FROM order_item_seed oi
JOIN inserted_customers c ON c.email = oi.customer_email
JOIN inserted_orders o ON o.customer_id = c.customer_id
JOIN inserted_products p ON p.product_name = oi.product_name;

COMMIT;
