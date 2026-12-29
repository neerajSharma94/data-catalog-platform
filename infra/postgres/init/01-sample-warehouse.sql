-- A small fictional warehouse that the ingestion worker can introspect
-- ("sample-warehouse" source). Tables carry comments; views create lineage.
CREATE DATABASE sample_warehouse;
\connect sample_warehouse

CREATE SCHEMA sales;
CREATE SCHEMA marketing;
CREATE SCHEMA support;

CREATE TABLE sales.customers (
    customer_id   bigint PRIMARY KEY,
    email         text NOT NULL,
    first_name    text,
    last_name     text,
    phone_number  text,
    country_code  char(2) NOT NULL,
    signup_channel text,
    created_at    timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE sales.customers IS 'One row per registered customer account. Source of truth for customer identity.';
COMMENT ON COLUMN sales.customers.customer_id IS 'Surrogate key for the customer';
COMMENT ON COLUMN sales.customers.country_code IS 'ISO 3166-1 alpha-2 country of residence';

CREATE TABLE sales.products (
    product_id  bigint PRIMARY KEY,
    sku         text UNIQUE NOT NULL,
    name        text NOT NULL,
    category    text NOT NULL,
    list_price  numeric(12,2) NOT NULL
);
COMMENT ON TABLE sales.products IS 'Product catalogue with current list prices.';

CREATE TABLE sales.orders (
    order_id     bigint PRIMARY KEY,
    customer_id  bigint NOT NULL REFERENCES sales.customers,
    ordered_at   timestamptz NOT NULL,
    status       text NOT NULL,
    total_amount numeric(12,2) NOT NULL,
    currency     char(3) NOT NULL DEFAULT 'USD'
);
COMMENT ON TABLE sales.orders IS 'Order headers, one row per checkout.';
COMMENT ON COLUMN sales.orders.status IS 'placed | shipped | delivered | returned | cancelled';

CREATE TABLE sales.order_items (
    order_id    bigint NOT NULL REFERENCES sales.orders,
    line_number int NOT NULL,
    product_id  bigint NOT NULL REFERENCES sales.products,
    quantity    int NOT NULL,
    unit_price  numeric(12,2) NOT NULL,
    PRIMARY KEY (order_id, line_number)
);
COMMENT ON TABLE sales.order_items IS 'Order lines; join to orders on order_id.';

CREATE VIEW sales.daily_revenue AS
SELECT date_trunc('day', ordered_at)::date AS order_date, currency,
       count(*) AS orders, sum(total_amount) AS revenue
FROM sales.orders WHERE status <> 'cancelled'
GROUP BY 1, 2;
COMMENT ON VIEW sales.daily_revenue IS 'Net revenue per day and currency (excludes cancelled orders).';

CREATE VIEW sales.customer_lifetime_value AS
SELECT c.customer_id, c.country_code, count(o.order_id) AS orders,
       coalesce(sum(o.total_amount), 0) AS lifetime_value, max(o.ordered_at) AS last_order_at
FROM sales.customers c LEFT JOIN sales.orders o USING (customer_id)
GROUP BY c.customer_id, c.country_code;
COMMENT ON VIEW sales.customer_lifetime_value IS 'Lifetime order count and value per customer.';

CREATE TABLE marketing.campaigns (
    campaign_id bigint PRIMARY KEY,
    name        text NOT NULL,
    channel     text NOT NULL,
    starts_on   date NOT NULL,
    ends_on     date,
    budget      numeric(12,2)
);
COMMENT ON TABLE marketing.campaigns IS 'Marketing campaigns across paid, email and social channels.';

CREATE TABLE marketing.campaign_touches (
    touch_id     bigint PRIMARY KEY,
    campaign_id  bigint NOT NULL REFERENCES marketing.campaigns,
    customer_id  bigint NOT NULL,
    touched_at   timestamptz NOT NULL,
    ip_address   inet,
    device_type  text
);
COMMENT ON TABLE marketing.campaign_touches IS 'Every tracked interaction between a customer and a campaign.';

CREATE VIEW marketing.campaign_attribution AS
SELECT t.campaign_id, c.name AS campaign_name, count(DISTINCT o.order_id) AS attributed_orders,
       sum(o.total_amount) AS attributed_revenue
FROM marketing.campaign_touches t
JOIN marketing.campaigns c USING (campaign_id)
JOIN sales.orders o ON o.customer_id = t.customer_id
  AND o.ordered_at BETWEEN t.touched_at AND t.touched_at + interval '7 days'
GROUP BY 1, 2;
COMMENT ON VIEW marketing.campaign_attribution IS 'Last-touch (7 day window) order attribution per campaign.';

CREATE TABLE support.agents (
    agent_id  bigint PRIMARY KEY,
    full_name text NOT NULL,
    email     text NOT NULL,
    team      text NOT NULL
);
COMMENT ON TABLE support.agents IS 'Customer support agents.';

CREATE TABLE support.tickets (
    ticket_id   bigint PRIMARY KEY,
    customer_id bigint NOT NULL,
    agent_id    bigint REFERENCES support.agents,
    opened_at   timestamptz NOT NULL,
    closed_at   timestamptz,
    priority    text NOT NULL,
    category    text NOT NULL,
    csat_score  smallint
);
COMMENT ON TABLE support.tickets IS 'Support tickets with resolution timestamps and CSAT.';

CREATE VIEW support.ticket_sla AS
SELECT t.ticket_id, t.priority, a.team,
       extract(epoch FROM (t.closed_at - t.opened_at)) / 3600 AS hours_to_resolve,
       (t.closed_at - t.opened_at) <= CASE t.priority WHEN 'urgent' THEN interval '4 hours'
                                                      WHEN 'high' THEN interval '24 hours'
                                                      ELSE interval '72 hours' END AS met_sla
FROM support.tickets t LEFT JOIN support.agents a USING (agent_id);
COMMENT ON VIEW support.ticket_sla IS 'Resolution time against priority-based SLA targets.';

-- Fictional rows so row-count estimates are realistic.
INSERT INTO sales.customers
SELECT g, 'user' || g || '@example.com', 'First' || g, 'Last' || g, NULL,
       (ARRAY['US','GB','DE','IN','FR','BR'])[1 + g % 6], (ARRAY['web','ios','android'])[1 + g % 3],
       now() - (g || ' hours')::interval
FROM generate_series(1, 5000) g;
INSERT INTO sales.products
SELECT g, 'SKU-' || g, 'Product ' || g, (ARRAY['books','home','garden','toys'])[1 + g % 4], 5 + g % 200
FROM generate_series(1, 400) g;
INSERT INTO sales.orders
SELECT g, 1 + g % 5000, now() - (g % 720 || ' hours')::interval,
       (ARRAY['placed','shipped','delivered','returned','cancelled'])[1 + g % 5], 10 + g % 490, 'USD'
FROM generate_series(1, 20000) g;
INSERT INTO sales.order_items
SELECT 1 + g % 20000, g, 1 + g % 400, 1 + g % 3, 5 + g % 200 FROM generate_series(1, 30000) g;
INSERT INTO marketing.campaigns
SELECT g, 'Campaign ' || g, (ARRAY['paid_search','email','social'])[1 + g % 3], current_date - g, NULL, 1000 * g
FROM generate_series(1, 40) g;
INSERT INTO marketing.campaign_touches
SELECT g, 1 + g % 40, 1 + g % 5000, now() - (g % 900 || ' hours')::interval, NULL, 'mobile'
FROM generate_series(1, 12000) g;
INSERT INTO support.agents SELECT g, 'Agent ' || g, 'agent' || g || '@example.com', 'tier-' || (1 + g % 2) FROM generate_series(1, 25) g;
INSERT INTO support.tickets
SELECT g, 1 + g % 5000, 1 + g % 25, now() - (g % 500 || ' hours')::interval,
       now() - (g % 500 || ' hours')::interval + (g % 80 || ' hours')::interval,
       (ARRAY['low','normal','high','urgent'])[1 + g % 4], (ARRAY['billing','shipping','account'])[1 + g % 3], 1 + g % 5
FROM generate_series(1, 3000) g;
ANALYZE;
