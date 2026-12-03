// Trash can stops don't use a checklist unless the owner turns it on.
//
// Owner request 2026-12-03: Will runs trash can routes on his phone and the
// job screen had "all this extra stuff". Trash Cans → Settings has a box,
// "Use a checklist on trash can stops" (settings.trashChecklistOn). It is off
// unless ticked, so every account starts with it off.
//
// When it's off, trash can stops show no checklist anywhere, never ask for
// checklist items before finishing, and aren't counted in any checklist
// totals. Checklist data already saved on a job is kept as it is.
export const trashChecklistOff = (job: any, settings: any): boolean =>
  job?.serviceCategory === "trash_can" && settings?.trashChecklistOn !== true;
