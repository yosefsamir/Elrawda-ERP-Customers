import {
  cairoDate,
  changeBranches,
  selectedLeaves,
  selectedLocationIds,
  type CatalogFilterValue,
  type CatalogIndex,
  type CatalogSelection,
  type GroupByLevel,
  type LocationOption,
  type ScopeSelection,
} from "./model";

export type RelativePeriodMode = "today" | "week" | "month" | "custom";

export type SavedFilterPreset = {
  id: string;
  name: string;
  periodMode: RelativePeriodMode;
  from?: string;
  through?: string;
  items: CatalogSelection;
  branches: ScopeSelection;
  stores: ScopeSelection;
  groupBy: GroupByLevel | null;
  groupByBranch: boolean;
  createdBy?: string;
  createdAt: string;
};

export const PERIOD_MODE_LABELS: Record<RelativePeriodMode, string> = {
  today: "اليوم",
  week: "آخر ٧ أيام",
  month: "الشهر الحالي",
  custom: "فترة ثابتة",
};

export function computePeriodRange(
  mode: Exclude<RelativePeriodMode, "custom">,
  today = cairoDate(),
): { from: string; through: string } {
  const end = new Date(`${today}T12:00:00Z`);
  const begin = new Date(end);
  if (mode === "week") begin.setUTCDate(begin.getUTCDate() - 6);
  if (mode === "month") begin.setUTCDate(1);
  return { from: begin.toISOString().slice(0, 10), through: today };
}

export function detectPeriodMode(from: string, through: string, today = cairoDate()): RelativePeriodMode {
  if (through === today) {
    if (from === today) return "today";
    if (from === computePeriodRange("week", today).from) return "week";
    if (from === computePeriodRange("month", today).from) return "month";
  }
  return "custom";
}

export function resolvePresetDates(preset: SavedFilterPreset, today = cairoDate()): { from: string; through: string } {
  if (preset.periodMode !== "custom") {
    return computePeriodRange(preset.periodMode, today);
  }
  const fallback = computePeriodRange("month", today);
  return {
    from: preset.from || fallback.from,
    through: preset.through || fallback.through,
  };
}

export function createSavedPreset(params: {
  name: string;
  value: CatalogFilterValue;
  groupBy: GroupByLevel | null;
  groupByBranch: boolean;
  periodMode?: RelativePeriodMode;
  today?: string;
}): SavedFilterPreset {
  const today = params.today ?? cairoDate();
  const trimmedName = params.name.trim().slice(0, 80);
  if (!trimmedName) {
    throw new Error("اكتب اسمًا للفلتر أولًا.");
  }
  const periodMode = params.periodMode ?? detectPeriodMode(params.value.from, params.value.through, today);
  return {
    id: `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name: trimmedName,
    periodMode,
    ...(periodMode === "custom" ? { from: params.value.from, through: params.value.through } : {}),
    items: {
      mode: params.value.items.mode,
      includeIds: [...params.value.items.includeIds],
      excludeIds: [...params.value.items.excludeIds],
    },
    branches: {
      mode: params.value.branches.mode,
      ids: [...params.value.branches.ids],
    },
    stores: {
      mode: params.value.stores.mode,
      ids: [...params.value.stores.ids],
    },
    groupBy: params.groupBy,
    groupByBranch: params.groupByBranch,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Convert a saved preset into a valid CatalogFilterValue against the current ERP catalog.
 * Any stale item/branch/store IDs that no longer exist in ERP are pruned safely instead of failing.
 */
export function materializePresetFilter(
  preset: SavedFilterPreset,
  index: CatalogIndex,
  locations: LocationOption[],
  today = cairoDate(),
): { filter: CatalogFilterValue; prunedCount: number } {
  const { from, through } = resolvePresetDates(preset, today);
  let prunedCount = 0;

  const validIncludeIds = preset.items.includeIds.filter(id => {
    const ok = index.byId.has(id);
    if (!ok) prunedCount += 1;
    return ok;
  });
  const validExcludeIds = preset.items.excludeIds.filter(id => {
    const ok = index.byId.has(id);
    if (!ok) prunedCount += 1;
    return ok;
  });
  const items: CatalogSelection =
    preset.items.mode === "selected" && validIncludeIds.length === 0
      ? { mode: "all", includeIds: [], excludeIds: validExcludeIds }
      : { mode: preset.items.mode, includeIds: validIncludeIds, excludeIds: validExcludeIds };

  const locationIdSet = new Set(locations.map(l => l.id));
  const validBranchIds = preset.branches.ids.filter(id => {
    const ok = locationIdSet.has(id);
    if (!ok) prunedCount += 1;
    return ok;
  });
  const branches: ScopeSelection =
    preset.branches.mode === "selected" && validBranchIds.length === 0
      ? { mode: "all", ids: [] }
      : { mode: preset.branches.mode, ids: validBranchIds };

  const base: CatalogFilterValue = {
    from,
    through,
    items,
    branches,
    stores: preset.stores,
  };
  const adjusted = changeBranches(base, branches, locations);
  if (preset.stores.mode === "selected" && adjusted.stores.mode === "selected") {
    prunedCount += Math.max(0, preset.stores.ids.length - adjusted.stores.ids.length);
    if (adjusted.stores.ids.length === 0 && preset.stores.ids.length > 0) {
      adjusted.stores = { mode: "all", ids: [] };
    }
  }

  return { filter: adjusted, prunedCount };
}

export function summarizePreset(
  preset: SavedFilterPreset,
  index: CatalogIndex,
  locations: LocationOption[],
  today = cairoDate(),
): string {
  const { filter } = materializePresetFilter(preset, index, locations, today);
  const periodLabel =
    preset.periodMode === "custom"
      ? `${filter.from} ← ${filter.through}`
      : PERIOD_MODE_LABELS[preset.periodMode];
  const itemLabel =
    filter.items.mode === "all" && filter.items.excludeIds.length === 0
      ? "كل الأصناف"
      : `${selectedLeaves(index, filter.items).length} صنف`;
  const branchLabel =
    filter.branches.mode === "all"
      ? "كل الفروع"
      : `${selectedLocationIds(locations, filter.branches).length} فرع`;
  return `${periodLabel} · ${itemLabel} · ${branchLabel}`;
}
