-- AI-3 `search` (and later SE-1): a full-text index over page titles and page text.
-- It keeps its own copy of the text, keyed by page id, so it never depends on rowids
-- (which VACUUM may renumber for a table with a text primary key). Triggers keep it in step.
-- Trashed pages stay in the index; queries leave them out by joining pages.

create virtual table pages_fts using fts5(
  id unindexed,
  title,
  plain_text,
  tokenize = 'unicode61 remove_diacritics 2'
);

insert into pages_fts (id, title, plain_text) select id, title, plain_text from pages;

create trigger pages_fts_insert after insert on pages begin
  insert into pages_fts (id, title, plain_text) values (new.id, new.title, new.plain_text);
end;

create trigger pages_fts_update after update of title, plain_text on pages begin
  delete from pages_fts where id = old.id;
  insert into pages_fts (id, title, plain_text) values (new.id, new.title, new.plain_text);
end;

create trigger pages_fts_delete after delete on pages begin
  delete from pages_fts where id = old.id;
end;
