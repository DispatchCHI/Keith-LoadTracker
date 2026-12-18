import { safeSetItem } from "./localStorageSafe";
import { getSupabase } from "./supabase";
import {
  OUT_OF_TOWN_ROW_YEAR,
  OUT_OF_TOWN_STORE_KEY,
  docToBoard,
  normalizeDoc,
  seedDoc,
  withSeed,
  type OutOfTownDoc,
} from "./outOfTown";

export function readLocalDoc(): OutOfTownDoc {
  try {
    const raw = localStorage.getItem(OUT_OF_TOWN_STORE_KEY);
    if (!raw) return seedDoc();
    const doc = normalizeDoc(JSON.parse(raw));
    return doc ? withSeed(doc) : seedDoc();
  } catch {
    return seedDoc();
  }
}

export function writeLocalDoc(doc: OutOfTownDoc): void {
  safeSetItem(OUT_OF_TOWN_STORE_KEY, JSON.stringify(docToBoard(doc)));
}

export type OutOfTownPull = { ok: true; doc: OutOfTownDoc | null } | { ok: false };

/** null doc = the row does not exist yet. ok:false = could not read; do not upload. */
export async function fetchCloudDoc(): Promise<OutOfTownPull> {
  const supabase = getSupabase();
  if (!supabase) return { ok: false };
  const { data, error } = await supabase
    .from("dispatch_board")
    .select("board, updated_at")
    .eq("year", OUT_OF_TOWN_ROW_YEAR)
    .maybeSingle();
  if (error) return { ok: false };
  if (!data) return { ok: true, doc: null };
  return { ok: true, doc: normalizeDoc((data as { board: unknown }).board) };
}

export async function upsertCloudDoc(doc: OutOfTownDoc, userId: string | null): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase) return false;
  const { error } = await supabase.from("dispatch_board").upsert(
    {
      year: OUT_OF_TOWN_ROW_YEAR,
      board: docToBoard(doc),
      updated_at: doc.updatedAt,
      updated_by: userId,
    },
    { onConflict: "year" },
  );
  if (error) console.warn("out of town upsert failed", error.message);
  return !error;
}
