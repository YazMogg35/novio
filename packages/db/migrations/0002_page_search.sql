-- Full-text search vector of a page: title (A) + derived content text (B), French config, accents ignored.
CREATE OR REPLACE FUNCTION page_search_vector(p_title text, p_content text) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$
    SELECT setweight(to_tsvector('french', immutable_unaccent(coalesce(p_title, ''))), 'A')
        || setweight(to_tsvector('french', immutable_unaccent(coalesce(p_content, ''))), 'B')
  $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION pages_search_trigger() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    NEW.search_vector := page_search_vector(
      NEW.title,
      (SELECT content_text FROM page_contents WHERE page_id = NEW.id)
    );
    RETURN NEW;
  END
  $$;--> statement-breakpoint

CREATE TRIGGER pages_search_update
  BEFORE INSERT OR UPDATE OF title ON pages
  FOR EACH ROW EXECUTE FUNCTION pages_search_trigger();--> statement-breakpoint

CREATE OR REPLACE FUNCTION page_contents_search_trigger() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    UPDATE pages SET search_vector = page_search_vector(title, NEW.content_text) WHERE id = NEW.page_id;
    RETURN NEW;
  END
  $$;--> statement-breakpoint

CREATE TRIGGER page_contents_search_update
  AFTER INSERT OR UPDATE OF content_text ON page_contents
  FOR EACH ROW EXECUTE FUNCTION page_contents_search_trigger();--> statement-breakpoint

CREATE INDEX pages_title_trgm ON pages USING gin (immutable_unaccent(title) gin_trgm_ops);
