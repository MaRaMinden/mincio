-- PG-5: images live in the database. created_by sets null when a user is removed:
-- images survive their uploader (AC-1). Permanent deletion of a page removes its images (PG-6).

create table files (
  id text not null primary key,
  data blob not null,
  mime text not null check (mime in ('image/png', 'image/jpeg')),
  size integer not null,
  created_by text references "user" ("id") on delete set null,
  created_at text not null
);
