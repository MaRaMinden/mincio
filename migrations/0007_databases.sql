-- M2 data model (SPEC.md, Data model): properties, cell values, relations and saved views.
-- Databases are pages of kind 'database' and rows are pages of kind 'row' (0002_pages.sql).
-- No ON DELETE CASCADE anywhere: purging a set deletes these records explicitly (PG-6),
-- and none of them references "user", so removing a user never removes content.

-- DB-2: a database's columns. The title is not a property; it lives in pages.title.
-- options: JSON; for select the options, for a relation the other database and the paired property.
create table properties (
  id text not null primary key,
  database_id text not null references pages (id),
  name text not null,
  type text not null check (type in ('text', 'number', 'select', 'relation')),
  position integer not null,
  options text not null default '{}' check (json_valid(options))
);

create index properties_database_idx on properties (database_id, position);

-- DB-2: one value per row and property; select values are stored as text.
create table cell_values (
  row_id text not null references pages (id),
  property_id text not null references properties (id),
  text_value text,
  number_value real,
  primary key (row_id, property_id)
) without rowid;

create index cell_values_text_idx on cell_values (property_id, text_value);
create index cell_values_number_idx on cell_values (property_id, number_value);

-- DB-3: each link is stored once and read from both sides (the paired property of a relation).
create table relations (
  row_id text not null references pages (id),
  property_id text not null references properties (id),
  target_row_id text not null references pages (id),
  primary key (property_id, row_id, target_row_id)
) without rowid;

create index relations_target_idx on relations (target_row_id);
create index relations_row_idx on relations (row_id);

-- DB-6: saved views; filters and sort are JSON.
create table views (
  id text not null primary key,
  database_id text not null references pages (id),
  name text not null,
  filters text not null default '[]' check (json_valid(filters)),
  sort text check (sort is null or json_valid(sort))
);

create index views_database_idx on views (database_id);
