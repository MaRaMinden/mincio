-- AI-11: what a person marked as hidden from AI: a page, database or row, or a database's column.
-- Only the marked item has the flag; what is under a hidden page is hidden through its place
-- (src/server/hidden.ts), so a page that moves changes with it.
alter table pages add column hidden_from_ai integer not null default 0;
alter table properties add column hidden_from_ai integer not null default 0;

-- The few marked pages, found without reading each page past its body.
create index pages_hidden_idx on pages (id) where hidden_from_ai = 1;
