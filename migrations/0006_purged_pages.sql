-- CO-4: the ids of pages deleted permanently (PG-6). A create that arrives again
-- after the purge (a resent or replayed mutation) must not bring the page back,
-- so its id stays known here. Only the id is kept, nothing of the content.

create table purged_pages (
  id text not null primary key
);
