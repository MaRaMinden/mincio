-- PG-8: the pictures a page's drawings have had. Each save of a drawing uploads a new picture; the one it
-- replaced stays, so undo can bring it back, until the page is deleted permanently (PG-6), which finds it here.

create table drawing_pictures (
  page_id text not null references pages (id) on delete cascade,
  file_id text not null,
  primary key (page_id, file_id)
) without rowid;
create index drawing_pictures_file_idx on drawing_pictures (file_id);
