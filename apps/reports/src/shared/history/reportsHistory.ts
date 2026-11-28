import type { CatalogFilterValue, GroupByLevel } from "../../components/catalog-filter/model";
import type { ItemPerformanceReport } from "../api/reports";

export type OverlayKind = "filter" | "group" | "ledger" | "product-card" | "scanner";

export type ScanBannerState =
  | { kind: "found"; code: string; label: string }
  | { kind: "not-found"; code: string }
  | null;

export type ReportViewSnapshot = {
  id: number;
  activePage: "performance" | "transfers";
  activeTab: "items" | "branches";
  value: CatalogFilterValue;
  groupBy: GroupByLevel | null;
  groupByBranch: boolean;
  activePresetId: string | null;
  scanBanner: ScanBannerState;
  report: ItemPerformanceReport | null;
};

export type ReportsHistoryState = {
  __reportsNav: true;
  seq: number;
  viewId: number;
  overlays: OverlayKind[];
};

export function isReportsHistoryState(raw: unknown): raw is ReportsHistoryState {
  if (!raw || typeof raw !== "object") return false;
  const s = raw as Record<string, unknown>;
  return (
    s.__reportsNav === true &&
    typeof s.seq === "number" &&
    typeof s.viewId === "number" &&
    Array.isArray(s.overlays)
  );
}

/**
 * Pure in-memory ring buffer for recent report view snapshots (max 10).
 * Allows instant Back/Forward restoration without re-querying SQL Server,
 * while keeping memory strictly bounded.
 */
export class ReportViewStore {
  private readonly maxViews: number;
  private readonly map = new Map<number, ReportViewSnapshot>();
  private nextId = 1;

  constructor(maxViews = 10) {
    this.maxViews = maxViews;
  }

  create(snapshot: Omit<ReportViewSnapshot, "id">): ReportViewSnapshot {
    const id = this.nextId++;
    const full: ReportViewSnapshot = { ...snapshot, id };
    this.set(full);
    return full;
  }

  set(snapshot: ReportViewSnapshot): void {
    if (this.map.has(snapshot.id)) {
      this.map.delete(snapshot.id);
    }
    this.map.set(snapshot.id, snapshot);
    while (this.map.size > this.maxViews) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      this.map.delete(oldestKey);
    }
  }

  get(id: number): ReportViewSnapshot | undefined {
    return this.map.get(id);
  }

  updateReport(id: number, report: ItemPerformanceReport | null): void {
    const existing = this.map.get(id);
    if (existing) {
      this.map.set(id, { ...existing, report });
    }
  }

  clear(): void {
    this.map.clear();
  }
}

export function buildPushOverlayState(
  current: ReportsHistoryState,
  overlay: OverlayKind,
): ReportsHistoryState {
  const withoutDup = current.overlays.filter(o => o !== overlay);
  return {
    __reportsNav: true,
    seq: current.seq + 1,
    viewId: current.viewId,
    overlays: [...withoutDup, overlay],
  };
}

export function buildReplaceOverlayState(
  current: ReportsHistoryState,
  overlay: OverlayKind,
): ReportsHistoryState {
  const base = current.overlays.slice(0, -1).filter(o => o !== overlay);
  return {
    __reportsNav: true,
    seq: current.seq,
    viewId: current.viewId,
    overlays: [...base, overlay],
  };
}

export function buildViewState(
  current: ReportsHistoryState,
  viewId: number,
  replaceCurrent: boolean,
): ReportsHistoryState {
  return {
    __reportsNav: true,
    seq: replaceCurrent ? current.seq : current.seq + 1,
    viewId,
    overlays: [],
  };
}

export function pathForPage(page: "performance" | "transfers"): string {
  return page === "transfers" ? "/reports/transfers" : "/reports/";
}
