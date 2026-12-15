-- PG-1: pages, databases and rows (SPEC.md, Data model).
-- created_by sets null when a user is removed: pages survive their author (AC-1).
-- Deleting moves a page to the trash by setting deleted_at (PG-6).

create table pages (
  id text not null primary key,
  parent_id text references pages (id),
  kind text not null check (kind in ('page', 'database', 'row')),
  title text not null default '',
  doc blob,
  plain_text text not null default '',
  deleted_at text,
  created_by text references "user" ("id") on delete set null,
  created_at text not null,
  updated_at text not null
);

create index pages_parent_id_idx on pages (parent_id);
