-- Additive guards only. Does not modify or delete any data rows.
-- Re-apply this file immediately after an in-place project restore,
-- which may roll the triggers back with the schema.

-- 1) Reject a single DELETE on customer_lanes that would remove more than 3 rows.
CREATE OR REPLACE FUNCTION public.customer_lanes_reject_mass_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM old_table;
  IF n > 3 THEN
    RAISE EXCEPTION 'customer_lanes mass delete rejected: % rows (max 3 per statement)', n
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS customer_lanes_reject_mass_delete ON public.customer_lanes;
CREATE TRIGGER customer_lanes_reject_mass_delete
  AFTER DELETE ON public.customer_lanes
  REFERENCING OLD TABLE AS old_table
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.customer_lanes_reject_mass_delete();

-- 2) Reject inserts/updates of tombstones in the 2026-11-30 20:27 UTC wipe window.
CREATE OR REPLACE FUNCTION public.customer_lane_tombstones_reject_wipe_window()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.deleted_at >= TIMESTAMPTZ '2026-11-30 20:27:00+00'
     AND NEW.deleted_at < TIMESTAMPTZ '2026-11-30 20:29:00+00' THEN
    RAISE EXCEPTION 'customer_lane_tombstones insert rejected: deleted_at % is in the accidental wipe window', NEW.deleted_at
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS customer_lane_tombstones_reject_wipe_window ON public.customer_lane_tombstones;
CREATE TRIGGER customer_lane_tombstones_reject_wipe_window
  BEFORE INSERT OR UPDATE OF deleted_at ON public.customer_lane_tombstones
  FOR EACH ROW
  EXECUTE FUNCTION public.customer_lane_tombstones_reject_wipe_window();
