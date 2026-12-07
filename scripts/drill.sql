CREATE TABLE public.orders (
    id integer PRIMARY KEY,
    status text NOT NULL CHECK (status IN ('paid', 'pending')),
    amount_cents integer NOT NULL CHECK (amount_cents > 0)
);

INSERT INTO public.orders (id, status, amount_cents) VALUES
    (1, 'paid', 1700),
    (2, 'paid', 2500),
    (3, 'pending', 950);
