// Reading a backup file into today's schema.
//
// Backups exist in two shapes. The pre-Firestore exports carry a single shared
// `notes` string and no per-editor comments; the current ones carry
// ykComment/acComment plus their timestamps. Normalise both to today's schema
// so a restore can accept either, and so the old `notes` — which nothing in the
// app reads any more — isn't silently dropped on the floor.
//
// A file can also opt in to *adding* places the database doesn't hold yet, by
// setting `"addMissing": true` at the top level. Ordinary backups never set it,
// so restoring an old snapshot can't bring back a place that was deliberately
// deleted. Only entries that carry a cuisine are eligible — a name alone isn't
// enough to build a whole record.
export function normalizeBackup(json) {
  const places = Array.isArray(json) ? json : json?.places
  if (!Array.isArray(places)) {
    throw new Error('Not a places backup — expected a "places" array')
  }
  const addMissing = !Array.isArray(json) && json?.addMissing === true
  return places
    .filter((p) => p && typeof p.id === 'string')
    .map((p) => ({
      id: p.id,
      name: p.name ?? p.id,
      yk: p.yk ?? null,
      ac: p.ac ?? null,
      // Legacy `notes` was written before ratings were per-editor, so it is
      // attributed on restore rather than guessed at read time.
      ykComment: String(p.ykComment ?? p.notes ?? '').trim(),
      acComment: String(p.acComment ?? '').trim(),
      newRecord:
        addMissing && typeof p.cuisine === 'string' && p.cuisine
          ? { cuisine: p.cuisine, city: String(p.city ?? '').trim(), visited: String(p.visited ?? '') }
          : null,
    }))
}

// A human summary of what a restore plan will do, for the confirm step.
export function describePlan(plan) {
  const ratings = plan.fills.filter((f) => 'yk' in f.patch || 'ac' in f.patch).length
  const comments = plan.fills.filter((f) => 'ykComment' in f.patch || 'acComment' in f.patch).length
  const added = plan.adds?.length ?? 0
  return { ratings, comments, added, places: plan.fills.length + added }
}
