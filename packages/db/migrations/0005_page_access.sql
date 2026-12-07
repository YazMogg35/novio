-- Effective access of a user to a page: 'edit', 'read' or NULL (no access).
--  * workspace members (not guests) edit shared pages and their own private pages;
--  * an explicit page_permissions row on the page or any ancestor grants read/edit (guests, or
--    another member's private page).
-- Locking (pages.locked) is applied on top of this by the application.
CREATE OR REPLACE FUNCTION page_access(p_page uuid, p_user uuid) RETURNS text
  LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_ws uuid;
  v_vis page_visibility;
  v_owner uuid;
  v_role workspace_role;
  v_edit boolean;
BEGIN
  SELECT workspace_id, visibility, owner_id INTO v_ws, v_vis, v_owner FROM pages WHERE id = p_page;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT role INTO v_role FROM workspace_members WHERE workspace_id = v_ws AND user_id = p_user;
  IF v_role IS NULL THEN RETURN NULL; END IF;
  IF v_role <> 'guest' AND (v_vis = 'workspace' OR v_owner = p_user) THEN RETURN 'edit'; END IF;

  WITH RECURSIVE anc AS (
    SELECT id, parent_id, 0 AS depth FROM pages WHERE id = p_page
    UNION ALL
    SELECT p.id, p.parent_id, a.depth + 1 FROM pages p JOIN anc a ON p.id = a.parent_id WHERE a.depth < 100
  )
  SELECT bool_or(pp.role = 'edit') INTO v_edit
    FROM page_permissions pp JOIN anc ON pp.page_id = anc.id
   WHERE pp.user_id = p_user;

  IF v_edit IS NULL THEN RETURN NULL; END IF;
  RETURN CASE WHEN v_edit THEN 'edit' ELSE 'read' END;
END
$$;
