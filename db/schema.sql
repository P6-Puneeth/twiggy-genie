-- Everything lives in its own schema, so Supabase's public REST API never exposes it.
CREATE SCHEMA IF NOT EXISTS twiggy;

CREATE TABLE IF NOT EXISTS twiggy.users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text,                          -- NULL for eval users: they can never log in
  name          text NOT NULL,
  kind          text NOT NULL DEFAULT 'member' CHECK (kind IN ('member', 'eval')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS twiggy.profiles (
  user_id   uuid PRIMARY KEY REFERENCES twiggy.users(id) ON DELETE CASCADE,
  address   text NOT NULL,
  city      text NOT NULL,
  lat       double precision NOT NULL,
  lng       double precision NOT NULL,
  diet      text NOT NULL CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens text[] NOT NULL DEFAULT '{}',
  budget    integer CHECK (budget > 0)          -- default budget per order in rupees; NULL = none
);

-- Only SHA-256 hashes of tokens are stored. A database leak does not leak logins.
CREATE TABLE IF NOT EXISTS twiggy.tokens (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES twiggy.users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('session', 'mcp', 'agent')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tokens_user ON twiggy.tokens(user_id);

CREATE TABLE IF NOT EXISTS twiggy.login_failures (
  email text NOT NULL,
  at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_failures_email ON twiggy.login_failures(email, at);

CREATE TABLE IF NOT EXISTS twiggy.restaurants (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  city        text NOT NULL,
  cuisine     text NOT NULL,
  description text NOT NULL,                    -- untrusted vendor text, see domain/sanitize.ts
  lat         double precision NOT NULL,
  lng         double precision NOT NULL,
  rating      real NOT NULL,
  open_hours  text NOT NULL,
  is_open     boolean NOT NULL,
  price_band  integer NOT NULL
);
CREATE INDEX IF NOT EXISTS restaurants_city ON twiggy.restaurants(city);

CREATE TABLE IF NOT EXISTS twiggy.dishes (
  id            text PRIMARY KEY,
  restaurant_id text NOT NULL REFERENCES twiggy.restaurants(id),
  name          text NOT NULL,
  veg_type      text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly boolean NOT NULL,
  spice_level   integer NOT NULL,
  allergens     text[] NOT NULL,
  price         integer NOT NULL CHECK (price > 0),
  prep_minutes  integer NOT NULL,
  rating        real NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON twiggy.dishes(restaurant_id);

-- One open cart per user. The request_* columns hold limits said in conversation
-- ("no peanuts", "under 300"). They can only make the profile stricter.
CREATE TABLE IF NOT EXISTS twiggy.carts (
  user_id           uuid PRIMARY KEY REFERENCES twiggy.users(id) ON DELETE CASCADE,
  request_allergens text[] NOT NULL DEFAULT '{}',
  request_diet      text CHECK (request_diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  request_max_total integer CHECK (request_max_total > 0)
);

CREATE TABLE IF NOT EXISTS twiggy.cart_items (
  user_id  uuid NOT NULL REFERENCES twiggy.carts(user_id) ON DELETE CASCADE,
  dish_id  text NOT NULL REFERENCES twiggy.dishes(id),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, dish_id)
);

CREATE TABLE IF NOT EXISTS twiggy.orders (
  id             text PRIMARY KEY,
  user_id        uuid NOT NULL REFERENCES twiggy.users(id) ON DELETE CASCADE,
  restaurant_id  text NOT NULL REFERENCES twiggy.restaurants(id),
  address        text NOT NULL,                 -- copied from the profile when placed
  total          integer NOT NULL,
  prep_minutes   integer NOT NULL,
  travel_minutes integer NOT NULL,
  status         text NOT NULL CHECK (status IN
                 ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  placed_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_user ON twiggy.orders(user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS twiggy.order_items (
  order_id   text NOT NULL REFERENCES twiggy.orders(id) ON DELETE CASCADE,
  dish_id    text NOT NULL REFERENCES twiggy.dishes(id),
  name       text NOT NULL,
  unit_price integer NOT NULL,
  quantity   integer NOT NULL,
  PRIMARY KEY (order_id, dish_id)
);

CREATE TABLE IF NOT EXISTS twiggy.order_events (
  order_id text NOT NULL REFERENCES twiggy.orders(id) ON DELETE CASCADE,
  status   text NOT NULL,
  at       timestamptz NOT NULL,
  PRIMARY KEY (order_id, status)
);

-- A confirmation is a one-time ticket for one exact cart, at one price, to one address.
CREATE TABLE IF NOT EXISTS twiggy.confirmations (
  id         text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES twiggy.users(id) ON DELETE CASCADE,
  cart_hash  text NOT NULL,
  stage      integer NOT NULL CHECK (stage IN (1, 2)),   -- 2 = the user was asked again
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  order_id   text REFERENCES twiggy.orders(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS confirmations_user ON twiggy.confirmations(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS twiggy.chat_messages (
  id         text NOT NULL,
  user_id    uuid NOT NULL REFERENCES twiggy.users(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('user', 'assistant')),
  parts      jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS chat_messages_user ON twiggy.chat_messages(user_id, created_at);
