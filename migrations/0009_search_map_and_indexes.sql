-- AI-3, SE-1: the search index is keyed by rowid, so a save no longer scans all of it to find its row
-- (`id` is unindexed in pages_fts). The map gives each page a stable rowid: an explicit integer
-- primary key survives VACUUM, unlike the implicit rowid of pages. pages_fts keeps its columns,
-- which the previous release reads (REL-1).

create table pages_fts_map (
  id integer primary key,
  page_id text not null unique
);

insert into pages_fts_map (page_id) select id from pages;

drop trigger pages_fts_insert;
drop trigger pages_fts_update;
drop trigger pages_fts_delete;

delete from pages_fts;
insert into pages_fts (rowid, id, title, plain_text)
  select m.id, p.id, p.title, p.plain_text from pages_fts_map m join pages p on p.id = m.page_id;

create trigger pages_fts_insert after insert on pages begin
  insert into pages_fts_map (page_id) values (new.id);
  insert into pages_fts (rowid, id, title, plain_text)
    select id, new.id, new.title, new.plain_text from pages_fts_map where page_id = new.id;
end;

create trigger pages_fts_update after update of title, plain_text on pages
when old.title is not new.title or old.plain_text is not new.plain_text begin
  delete from pages_fts where rowid = (select id from pages_fts_map where page_id = old.id);
  insert into pages_fts (rowid, id, title, plain_text)
    select id, new.id, new.title, new.plain_text from pages_fts_map where page_id = new.id;
end;

create trigger pages_fts_delete after delete on pages begin
  delete from pages_fts where rowid = (select id from pages_fts_map where page_id = old.id);
  delete from pages_fts_map where page_id = old.id;
end;

-- PG-1, PG-4: covering indexes for the sidebar tree and the recent pages. In the table, deleted_at and
-- the times sit behind the doc and plain_text blobs, so reading them there walks each page's overflow
-- pages. deleted_at is in the indexes too, or SQLite may still visit the table to test it.
create index pages_tree_idx on pages (created_at, id, parent_id, kind, title, ai_edited_by, deleted_at)
  where deleted_at is null and kind != 'row';

create index pages_recent_idx on pages (updated_at, id, parent_id, kind, title, deleted_at)
  where deleted_at is null;
