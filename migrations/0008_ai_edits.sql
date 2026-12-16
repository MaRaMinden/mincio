-- AI-6: the name of the API key or AI app that changed a page's title, body or cells last;
-- null once a person changes them (or when no AI ever did).
alter table pages add column ai_edited_by text;
