-- PG-7: which page bodies link to which pages, read from pages.doc whenever a body is saved, so
-- answering "what links here?" never reads a body. A row per linking page and target.
-- No foreign keys: a purge deletes these records explicitly (PG-6), and one by the previous release,
-- which does not know these tables, must not fail on them (REL-1).

create table page_links (
  source_id text not null,
  target_id text not null,
  primary key (source_id, target_id)
) without rowid;

create index page_links_target_idx on page_links (target_id);

-- The updated_at of each page when its links were last read. The server reads the links of every body
-- where it is missing or differs at startup: SQL cannot read Yjs, so bodies saved before this migration,
-- or by the previous release after a rollback, are caught up there.
create table page_links_read (
  page_id text not null primary key,
  updated_at text not null
) without rowid;
