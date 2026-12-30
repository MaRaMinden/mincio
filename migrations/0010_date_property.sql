-- DB-8: date properties. SQLite cannot change a CHECK, so the table is rebuilt; cell values
-- reference it, so foreign keys are off meanwhile and checked before the commit.
-- foreign_keys: off
create table properties_new (
  id text not null primary key,
  database_id text not null references pages (id),
  name text not null,
  type text not null check (type in ('text', 'number', 'select', 'relation', 'date')),
  position integer not null,
  options text not null default '{}' check (json_valid(options))
);
insert into properties_new select * from properties;
drop table properties;
alter table properties_new rename to properties;
create index properties_database_idx on properties (database_id, position);
