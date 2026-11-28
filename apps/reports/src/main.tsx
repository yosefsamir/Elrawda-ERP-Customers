import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Bookmark, LogOut, ScanBarcode, SlidersHorizontal } from "lucide-react";
import { BarcodeScannerFab, BarcodeScannerModal } from "./components/barcode-scanner";
import {
  CatalogFilter,
  computePeriodRange,
  createSavedPreset,
  defaultFilterValue,
  materializePresetFilter,
  summarizePreset,
  type CatalogFilterValue,
  type RelativePeriodMode,
  type SavedFilterPreset,
} from "./components/catalog-filter";
import {
  buildCatalogIndex,
  changeBranches,
  resolveBarcodeInCatalog,
  selectedLeaves,
  selectedLocationIds,
  validateFilter,
  type GroupByLevel,
} from "./components/catalog-filter/model";
import { GROUP_BY_LABELS, type DisplayPerformanceRow } from "./features/item-performance/grouping";
import {
  deletePresetApi,
  fetchFilterOptions,
  fetchItemLedger,
  fetchItemPerformance,
  fetchSavedPresetsApi,
  fetchSession,
  loginReports,
  logoutReports,
  savePresetApi,
  UnauthorizedError,
  type CatalogResponse,
  type ItemLedgerReport,
  type ItemPerformanceReport,
  type ItemPerformanceRow,
  type SessionState,
} from "./shared/api/reports";
import {
  GroupDetailsDrawer,
  ItemLedgerDrawer,
  ItemPerformanceSummaryCards,
  ItemPerformanceTable,
} from "./features/item-performance";
import { BranchComparisonTable } from "./features/branch-comparison";
import { ProductCardModal, type ProductCardTarget } from "./features/product-card";
import { StockTransfersPage } from "./features/stock-transfers";
import {
  buildPushOverlayState,
  buildReplaceOverlayState,
  buildViewState,
  isReportsHistoryState,
  pathForPage,
  ReportViewStore,
  type OverlayKind,
  type ReportsHistoryState,
  type ScanBannerState,
} from "./shared/history/reportsHistory";
import "./styles.css";
import "./features/item-performance/item-performance.css";

const LEGACY_STORAGE_KEYS = [
  "emoji.reports.itemPerformance.filter.v1",
  "emoji.reports.itemPerformance.applied.v1",
  "emoji.reports.itemPerformance.groupBy.v1",
  "emoji.reports.itemPerformance.groupByBranch.v1",
  "emoji.reports.savedFilterPresets.v1",
];

function clearLegacyLastReportStorage() {
  try {
    for (const key of LEGACY_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

function App() {
  const [session, setSession] = useState<SessionState | null>(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string>();
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginSubmitting, setLoginSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<string>();

  const [value, setValue] = useState<CatalogFilterValue>(() => defaultFilterValue());
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  const [savedPresets, setSavedPresets] = useState<SavedFilterPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [presetsNotice, setPresetsNotice] = useState<string | null>(null);
  const [presetsError, setPresetsError] = useState<string | null>(null);

  const [report, setReport] = useState<ItemPerformanceReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string>();
  const [activeTab, setActiveTab] = useState<"items" | "branches">("items");
  const [activePage, setActivePage] = useState<"performance" | "transfers">(() =>
    window.location.pathname.startsWith("/reports/transfers") ? "transfers" : "performance",
  );
  const [groupBy, setGroupBy] = useState<GroupByLevel | null>(null);
  const [groupByBranch, setGroupByBranch] = useState<boolean>(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const reportAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    clearLegacyLastReportStorage();
  }, []);

  useEffect(() => {
    if (!presetsNotice) return;
    const timer = window.setTimeout(() => setPresetsNotice(null), 3500);
    return () => window.clearTimeout(timer);
  }, [presetsNotice]);

  useEffect(() => {
    if (!session?.authenticated) {
      setSavedPresets([]);
      setActivePresetId(null);
      setPresetsNotice(null);
      setPresetsError(null);
      return;
    }
    const controller = new AbortController();
    setPresetsError(null);
    fetchSavedPresetsApi(controller.signal)
      .then(serverPresets => {
        if (!controller.signal.aborted) {
          setSavedPresets(serverPresets);
        }
      })
      .catch(reason => {
        if (!controller.signal.aborted) {
          if (reason instanceof UnauthorizedError) {
            handleUnauthorized(reason.message);
            return;
          }
          setPresetsError(reason instanceof Error ? reason.message : "تعذر تحميل الفلاتر المحفوظة.");
        }
      });
    return () => controller.abort();
  }, [session?.authenticated]);

  const [selectedRow, setSelectedRow] = useState<ItemPerformanceRow | null>(null);
  const [selectedGroupRow, setSelectedGroupRow] = useState<DisplayPerformanceRow | null>(null);
  const [productCardTarget, setProductCardTarget] = useState<ProductCardTarget | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanBanner, setScanBanner] = useState<ScanBannerState>(null);
  const [scanResetToken, setScanResetToken] = useState(0);
  const [ledger, setLedger] = useState<ItemLedgerReport | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerError, setLedgerError] = useState<string>();
  const ledgerAbortRef = useRef<AbortController | null>(null);

  const viewStoreRef = useRef<ReportViewStore | null>(null);
  if (!viewStoreRef.current) {
    viewStoreRef.current = new ReportViewStore(10);
  }
  const historyStateRef = useRef<ReportsHistoryState>({
    __reportsNav: true,
    seq: 0,
    viewId: 0,
    overlays: [],
  });
  const activeViewIdRef = useRef<number>(0);
  const suppressPopCountRef = useRef<number>(0);

  const syncHistoryBaseline = () => {
    const initial = viewStoreRef.current!.create({
      activePage,
      activeTab,
      value,
      groupBy,
      groupByBranch,
      activePresetId,
      scanBanner,
      report,
    });
    activeViewIdRef.current = initial.id;
    const baseState: ReportsHistoryState = {
      __reportsNav: true,
      seq: 0,
      viewId: initial.id,
      overlays: [],
    };
    historyStateRef.current = baseState;
    try {
      window.history.replaceState(baseState, "", pathForPage(activePage));
    } catch {
      // Ignore history API restrictions
    }
  };

  useEffect(() => {
    syncHistoryBaseline();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pushOverlayHistory = (overlay: OverlayKind, replaceTopOverlay = false) => {
    const curr = historyStateRef.current;
    if (curr.overlays[curr.overlays.length - 1] === overlay) return;
    const next =
      replaceTopOverlay && curr.overlays.length > 0
        ? buildReplaceOverlayState(curr, overlay)
        : buildPushOverlayState(curr, overlay);
    historyStateRef.current = next;
    try {
      if (replaceTopOverlay && curr.overlays.length > 0) {
        window.history.replaceState(next, "", window.location.pathname + window.location.search);
      } else {
        window.history.pushState(next, "", window.location.pathname + window.location.search);
      }
    } catch {
      // Ignore history API restrictions
    }
  };

  const popOverlayHistoryIfTop = (overlay: OverlayKind) => {
    const curr = historyStateRef.current;
    if (curr.overlays.length === 0 || curr.overlays[curr.overlays.length - 1] !== overlay) {
      // Overlay was not on top (or already closed via popstate); sync local stack quietly
      historyStateRef.current = {
        ...curr,
        overlays: curr.overlays.filter(o => o !== overlay),
      };
      return;
    }
    const nextOverlays = curr.overlays.slice(0, -1);
    historyStateRef.current = {
      ...curr,
      seq: Math.max(0, curr.seq - 1),
      overlays: nextOverlays,
    };
    suppressPopCountRef.current += 1;
    try {
      window.history.back();
    } catch {
      suppressPopCountRef.current = Math.max(0, suppressPopCountRef.current - 1);
    }
  };

  const recordViewHistory = (
    nextSnapshot: {
      activePage: "performance" | "transfers";
      activeTab: "items" | "branches";
      value: CatalogFilterValue;
      groupBy: GroupByLevel | null;
      groupByBranch: boolean;
      activePresetId: string | null;
      scanBanner: ScanBannerState;
      report: ItemPerformanceReport | null;
    },
  ): number => {
    const created = viewStoreRef.current!.create(nextSnapshot);
    activeViewIdRef.current = created.id;
    const curr = historyStateRef.current;
    // If transitioning from a single open overlay (e.g. applying filter or scanning barcode),
    // replace that overlay entry so pressing Back returns to the previous report instead of reopening the closed overlay.
    const replaceCurrent = curr.overlays.length === 1;
    const nextState = buildViewState(curr, created.id, replaceCurrent);
    historyStateRef.current = nextState;
    const href = pathForPage(nextSnapshot.activePage);
    try {
      if (replaceCurrent) {
        window.history.replaceState(nextState, "", href);
      } else {
        window.history.pushState(nextState, "", href);
      }
    } catch {
      // Ignore history API restrictions
    }
    return created.id;
  };

  const clearSensitiveState = () => {
    reportAbortRef.current?.abort();
    ledgerAbortRef.current?.abort();
    viewStoreRef.current?.clear();
    setCatalog(null);
    setReport(null);
    setLedger(null);
    setSelectedRow(null);
    setSelectedGroupRow(null);
    setProductCardTarget(null);
    setScannerOpen(false);
    setFilterOpen(false);
    setScanBanner(null);
    setReportError(undefined);
    setLedgerError(undefined);
    setError(undefined);
  };

  const handleUnauthorized = (message?: string) => {
    clearSensitiveState();
    setSession({
      authenticated: false,
      username: null,
      displayName: null,
    });
    if (message) setLoginError(message);
  };

  useEffect(() => {
    const controller = new AbortController();
    setSessionLoading(true);
    setSessionError(undefined);
    fetchSession(controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setSession(data);
      })
      .catch(reason => {
        if (!controller.signal.aborted) {
          setSessionError(reason instanceof Error ? reason.message : "تعذر التحقق من الجلسة.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setSessionLoading(false);
      });
    return () => controller.abort();
  }, []);

  const runReport = (
    filterValue: CatalogFilterValue,
    catalogIndex: ReturnType<typeof buildCatalogIndex>,
    catalogLocations: CatalogResponse["locations"],
    targetViewId?: number,
  ) => {
    reportAbortRef.current?.abort();
    const controller = new AbortController();
    reportAbortRef.current = controller;

    const allItemsSelected = filterValue.items.mode === "all" && filterValue.items.excludeIds.length === 0;
    const productIds = allItemsSelected
      ? null
      : selectedLeaves(catalogIndex, filterValue.items).map(n => n.code ?? n.id.replace(/^product:/, ""));
    const branchIds = filterValue.branches.mode === "all" ? null : selectedLocationIds(catalogLocations, filterValue.branches);
    const storeKeys = filterValue.stores.mode === "all" ? null : filterValue.stores.ids;

    setReportLoading(true);
    setReportError(undefined);
    setSelectedGroupRow(null);

    const viewIdToUpdate = targetViewId ?? activeViewIdRef.current;

    fetchItemPerformance(
      {
        from: filterValue.from,
        to: filterValue.through,
        productIds,
        branchIds,
        storeKeys,
      },
      controller.signal,
    )
      .then(data => {
        if (!controller.signal.aborted) {
          setReport(data);
          setFilterOpen(false);
          viewStoreRef.current?.updateReport(viewIdToUpdate, data);
        }
      })
      .catch(reason => {
        if (!controller.signal.aborted) {
          if (reason instanceof UnauthorizedError) {
            handleUnauthorized(reason.message);
            return;
          }
          setReportError(reason instanceof Error ? reason.message : "تعذر تشغيل التقرير");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setReportLoading(false);
      });
  };

  useEffect(() => {
    if (!session?.authenticated) return;
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    fetchFilterOptions(controller.signal)
      .then(data => {
        buildCatalogIndex(data.nodes);
        if (!Array.isArray(data.locations) || !data.source?.label || !Number.isFinite(Date.parse(data.source.readAt))) {
          throw new Error("بيانات المصدر غير صالحة.");
        }
        if (!controller.signal.aborted) {
          setCatalog(data);
        }
      })
      .catch(reason => {
        if (!controller.signal.aborted) {
          if (reason instanceof UnauthorizedError) {
            handleUnauthorized(reason.message);
            return;
          }
          setError(reason instanceof Error ? reason.message : "تعذر تحميل البيانات");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [attempt, session?.authenticated]);

  const openFilterDrawer = () => {
    setFilterOpen(true);
    pushOverlayHistory("filter");
  };

  const closeFilterDrawer = (fromPopState = false) => {
    setFilterOpen(false);
    if (!fromPopState) popOverlayHistoryIfTop("filter");
  };

  const openScanner = (replaceFilter = false) => {
    if (replaceFilter && filterOpen) {
      setFilterOpen(false);
      setScannerOpen(true);
      pushOverlayHistory("scanner", true);
    } else {
      setScannerOpen(true);
      pushOverlayHistory("scanner");
    }
  };

  const closeScanner = (fromPopState = false) => {
    setScannerOpen(false);
    if (!fromPopState) popOverlayHistoryIfTop("scanner");
  };

  const openGroupDrawer = (row: DisplayPerformanceRow) => {
    setSelectedGroupRow(row);
    pushOverlayHistory("group");
  };

  const closeGroupDrawer = (fromPopState = false) => {
    setSelectedGroupRow(null);
    if (!fromPopState) popOverlayHistoryIfTop("group");
  };

  const openProductCard = (target: ProductCardTarget) => {
    setProductCardTarget(target);
    pushOverlayHistory("product-card");
  };

  const closeProductCard = (fromPopState = false) => {
    setProductCardTarget(null);
    if (!fromPopState) popOverlayHistoryIfTop("product-card");
  };

  const handleSelectRow = (row: ItemPerformanceRow) => {
    if (!report) return;
    ledgerAbortRef.current?.abort();
    const controller = new AbortController();
    ledgerAbortRef.current = controller;

    setSelectedRow(row);
    setLedger(null);
    setLedgerLoading(true);
    setLedgerError(undefined);
    pushOverlayHistory("ledger");

    fetchItemLedger(
      {
        baseline: report.meta.baseline,
        from: report.meta.from,
        to: report.meta.to,
        branchId: row.branchId,
        storeId: row.storeId,
        productId: row.productId,
      },
      controller.signal,
    )
      .then(data => {
        if (!controller.signal.aborted) setLedger(data);
      })
      .catch(reason => {
        if (!controller.signal.aborted) {
          if (reason instanceof UnauthorizedError) {
            handleUnauthorized(reason.message);
            return;
          }
          setLedgerError(reason instanceof Error ? reason.message : "تعذر تحميل كارت الصنف");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLedgerLoading(false);
      });
  };

  const handleCloseLedger = (fromPopState = false) => {
    ledgerAbortRef.current?.abort();
    setSelectedRow(null);
    setLedger(null);
    setLedgerError(undefined);
    setLedgerLoading(false);
    if (!fromPopState) popOverlayHistoryIfTop("ledger");
  };

  useEffect(() => {
    if (!filterOpen || scannerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeFilterDrawer();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filterOpen, scannerOpen]);

  const nodes = catalog?.nodes ?? [];
  const locations = catalog?.locations ?? [];
  const index = useMemo(() => buildCatalogIndex(nodes), [nodes]);
  const selectedItemCount = selectedLeaves(index, value.items).length;
  const selectedBranchCount = selectedLocationIds(locations, value.branches).length;

  const handleApply = () => {
    setScanBanner(null);
    setFilterOpen(false);
    const viewId = recordViewHistory({
      activePage,
      activeTab,
      value,
      groupBy,
      groupByBranch,
      activePresetId,
      scanBanner: null,
      report: null,
    });
    runReport(value, index, locations, viewId);
  };

  const handleFilterChange = (next: CatalogFilterValue) => {
    setValue(next);
    setActivePresetId(null);
  };

  const handleSavePreset = async (name: string, periodMode: RelativePeriodMode) => {
    const preset = createSavedPreset({
      name,
      value,
      groupBy,
      groupByBranch,
      periodMode,
    });
    setPresetsError(null);
    const serverList = await savePresetApi(preset);
    setSavedPresets(serverList);
    setActivePresetId(preset.id);
    setPresetsNotice(`تم حفظ «${preset.name}» في قاعدة البيانات`);
  };

  const handleApplyPreset = (preset: SavedFilterPreset) => {
    if (!catalog) return;
    const { filter: materialized } = materializePresetFilter(preset, index, locations);
    const validationErr = validateFilter(materialized, index, locations);
    const safeFilter = validationErr ? defaultFilterValue() : materialized;
    setGroupBy(preset.groupBy);
    setGroupByBranch(preset.groupByBranch);
    setSelectedRow(null);
    setSelectedGroupRow(null);
    setProductCardTarget(null);
    setFilterOpen(false);
    setScanBanner(null);
    setPresetsNotice(null);
    setActivePresetId(preset.id);
    setActiveTab("items");
    setActivePage("performance");
    setScanResetToken(t => t + 1);
    setValue(safeFilter);
    const viewId = recordViewHistory({
      activePage: "performance",
      activeTab: "items",
      value: safeFilter,
      groupBy: preset.groupBy,
      groupByBranch: preset.groupByBranch,
      activePresetId: preset.id,
      scanBanner: null,
      report: null,
    });
    runReport(safeFilter, index, locations, viewId);
  };

  const handleDeletePreset = async (presetId: string) => {
    setPresetsError(null);
    try {
      const serverList = await deletePresetApi(presetId);
      setSavedPresets(serverList);
      if (activePresetId === presetId) setActivePresetId(null);
    } catch (reason) {
      if (reason instanceof UnauthorizedError) {
        handleUnauthorized(reason.message);
        return;
      }
      setPresetsError(reason instanceof Error ? reason.message : "تعذر حذف الفلتر.");
    }
  };

  const handleQuickPeriodRun = (mode: "today" | "week" | "month") => {
    if (!catalog) return;
    const { from, through } = computePeriodRange(mode);
    const nextFilter: CatalogFilterValue = {
      ...defaultFilterValue(),
      from,
      through,
    };
    setGroupBy(null);
    setGroupByBranch(false);
    setScanBanner(null);
    setActivePresetId(null);
    setActiveTab("items");
    setActivePage("performance");
    setScanResetToken(t => t + 1);
    setValue(nextFilter);
    const viewId = recordViewHistory({
      activePage: "performance",
      activeTab: "items",
      value: nextFilter,
      groupBy: null,
      groupByBranch: false,
      activePresetId: null,
      scanBanner: null,
      report: null,
    });
    runReport(nextFilter, index, locations, viewId);
  };

  const handleBarcodeDetected = (rawCode: string) => {
    setScannerOpen(false);
    if (!catalog) {
      popOverlayHistoryIfTop("scanner");
      setScanBanner({ kind: "not-found", code: rawCode });
      return;
    }
    const match = resolveBarcodeInCatalog(index, rawCode);
    if (!match) {
      popOverlayHistoryIfTop("scanner");
      setFilterOpen(false);
      setActivePage("performance");
      setScanBanner({ kind: "not-found", code: rawCode });
      return;
    }

    const fallbackDates = defaultFilterValue();
    const baseFilter: CatalogFilterValue = {
      from: value.from || fallbackDates.from,
      through: value.through || fallbackDates.through,
      items: { mode: "selected", includeIds: match.matchedIds, excludeIds: [] },
      branches: { mode: "all", ids: [] },
      stores: { mode: "all", ids: [] },
    };
    const nextFilter = validateFilter(baseFilter, index, locations)
      ? { ...fallbackDates, items: baseFilter.items }
      : baseFilter;

    const nextBanner: ScanBannerState = { kind: "found", code: match.cleanCode, label: match.displayLabel };
    setGroupBy(null);
    setGroupByBranch(false);
    setActivePresetId(null);
    setSelectedRow(null);
    setSelectedGroupRow(null);
    setProductCardTarget(null);
    setFilterOpen(false);
    setActivePage("performance");
    setActiveTab("items");
    setScanResetToken(t => t + 1);
    setScanBanner(nextBanner);
    setValue(nextFilter);
    const viewId = recordViewHistory({
      activePage: "performance",
      activeTab: "items",
      value: nextFilter,
      groupBy: null,
      groupByBranch: false,
      activePresetId: null,
      scanBanner: nextBanner,
      report: null,
    });
    runReport(nextFilter, index, locations, viewId);
  };

  const handleResetScanToAll = () => {
    const nextFilter: CatalogFilterValue = {
      ...value,
      items: { mode: "all", includeIds: [], excludeIds: [] },
    };
    setScanBanner(null);
    setActivePresetId(null);
    setValue(nextFilter);
    const viewId = recordViewHistory({
      activePage: "performance",
      activeTab: "items",
      value: nextFilter,
      groupBy,
      groupByBranch,
      activePresetId: null,
      scanBanner: null,
      report: null,
    });
    runReport(nextFilter, index, locations, viewId);
  };

  const handleGroupByChange = (next: GroupByLevel | null) => {
    setGroupBy(next);
    setActivePresetId(null);
    setSelectedGroupRow(null);
    if (next) handleCloseLedger(true);
  };

  const handleGroupByBranchChange = (next: boolean) => {
    setGroupByBranch(next);
    setActivePresetId(null);
    setSelectedGroupRow(null);
    if (next) handleCloseLedger(true);
  };

  const handleSelectTab = (nextTab: "items" | "branches") => {
    if (nextTab === activeTab) return;
    setActiveTab(nextTab);
    recordViewHistory({
      activePage,
      activeTab: nextTab,
      value,
      groupBy,
      groupByBranch,
      activePresetId,
      scanBanner,
      report,
    });
  };

  const handleSelectBranchFromComparison = (branchId: string) => {
    const nextFilter = changeBranches(value, { mode: "selected", ids: [branchId] }, locations);
    setValue(nextFilter);
    setActiveTab("items");
    const viewId = recordViewHistory({
      activePage: "performance",
      activeTab: "items",
      value: nextFilter,
      groupBy,
      groupByBranch,
      activePresetId: null,
      scanBanner: null,
      report: null,
    });
    runReport(nextFilter, index, locations, viewId);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginSubmitting(true);
    setLoginError(undefined);
    try {
      await loginReports(loginUsername.trim(), loginPassword);
      const nextSession = await fetchSession();
      setSession(nextSession);
      setLoginPassword("");
    } catch (reason) {
      setLoginError(reason instanceof Error ? reason.message : "تعذر تسجيل الدخول.");
    } finally {
      setLoginSubmitting(false);
    }
  };

  const handleLogout = async () => {
    try {
      await logoutReports();
    } catch {
      // Ignore network errors on logout and wipe local state anyway
    }
    handleUnauthorized();
  };

  const popStateHandlerRef = useRef<(event: PopStateEvent) => void>(() => {});
  popStateHandlerRef.current = (event: PopStateEvent) => {
    if (suppressPopCountRef.current > 0) {
      suppressPopCountRef.current -= 1;
      return;
    }

    const raw = event.state;
    if (!isReportsHistoryState(raw)) {
      // External or pre-init history entry: close overlays and sync page from URL
      setScannerOpen(false);
      setFilterOpen(false);
      setProductCardTarget(null);
      setSelectedGroupRow(null);
      handleCloseLedger(true);
      setActivePage(window.location.pathname.startsWith("/reports/transfers") ? "transfers" : "performance");
      return;
    }

    const prevViewId = historyStateRef.current.viewId;
    historyStateRef.current = raw;

    // 1. Sync overlays strictly to the target history entry's overlay stack
    const targetOverlays = new Set(raw.overlays);
    if (!targetOverlays.has("scanner")) setScannerOpen(false);
    if (!targetOverlays.has("filter")) setFilterOpen(false);
    if (!targetOverlays.has("product-card")) setProductCardTarget(null);
    if (!targetOverlays.has("ledger")) handleCloseLedger(true);
    if (!targetOverlays.has("group")) setSelectedGroupRow(null);
    if (targetOverlays.has("filter")) setFilterOpen(true);

    // 2. If viewId changed, restore that view snapshot (instant if cached in memory!)
    if (raw.viewId !== prevViewId) {
      activeViewIdRef.current = raw.viewId;
      const snap = viewStoreRef.current?.get(raw.viewId);
      if (snap) {
        reportAbortRef.current?.abort();
        setReportLoading(false);
        setReportError(undefined);
        setActivePage(snap.activePage);
        setActiveTab(snap.activeTab);
        setValue(snap.value);
        setGroupBy(snap.groupBy);
        setGroupByBranch(snap.groupByBranch);
        setActivePresetId(snap.activePresetId);
        setScanBanner(snap.scanBanner);
        setReport(snap.report);
        if (!snap.report && catalog && snap.id > 1) {
          runReport(snap.value, index, locations, snap.id);
        }
      } else {
        setActivePage(window.location.pathname.startsWith("/reports/transfers") ? "transfers" : "performance");
      }
    }
  };

  useEffect(() => {
    const listener = (event: PopStateEvent) => popStateHandlerRef.current(event);
    window.addEventListener("popstate", listener);
    return () => window.removeEventListener("popstate", listener);
  }, []);

  const navigatePage = (e: React.MouseEvent<HTMLAnchorElement>, page: "performance" | "transfers", _href: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    if (page === activePage && historyStateRef.current.overlays.length === 0) return;
    setScannerOpen(false);
    setFilterOpen(false);
    setProductCardTarget(null);
    setSelectedGroupRow(null);
    handleCloseLedger(true);
    setActivePage(page);
    recordViewHistory({
      activePage: page,
      activeTab,
      value,
      groupBy,
      groupByBranch,
      activePresetId,
      scanBanner,
      report,
    });
  };

  return (
    <div className="rf-app" dir="rtl">
      <header className="rf-topbar">
        <div className="rf-topbar-inner">
          <div className="rf-topbar-start">
            <a
              className="rf-brand"
              href="/reports/"
              aria-label="EMOJI Store"
              onClick={e => navigatePage(e, "performance", "/reports/")}
            >
              <img src={`${import.meta.env.BASE_URL}emoji-logo.png`} alt="EMOJI Store" />
            </a>
            {session?.authenticated && (
              <nav className="rf-nav" aria-label="صفحات التقارير">
                <a
                  href="/reports/"
                  className={`rf-nav-link ${activePage === "performance" ? "is-active" : ""}`}
                  onClick={e => navigatePage(e, "performance", "/reports/")}
                >
                  أداء الأصناف
                </a>
                <a
                  href="/reports/transfers"
                  className={`rf-nav-link ${activePage === "transfers" ? "is-active" : ""}`}
                  onClick={e => navigatePage(e, "transfers", "/reports/transfers")}
                >
                  إعادة التوزيع
                </a>
              </nav>
            )}
          </div>
          <div className="rf-topbar-actions">
            {session?.authenticated && (session.displayName || session.username) && (
              <span className="rf-topbar-user">
                {session.displayName || session.username}
              </span>
            )}
            {session?.authenticated && (
              <button
                type="button"
                className="rf-logout-btn"
                onClick={handleLogout}
                title={`تسجيل الخروج (${session.displayName || session.username || ""})`}
                aria-label="تسجيل الخروج"
              >
                <LogOut size={15} aria-hidden="true" />
                <span className="rf-logout-text">خروج</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {sessionLoading ? (
        <main className="rf-main">
          <div className="rf-report-loading">جارٍ التحقق من الصلاحية…</div>
        </main>
      ) : sessionError ? (
        <main className="rf-main">
          <div className="rf-report-error" role="alert">{sessionError}</div>
        </main>
      ) : !session?.authenticated ? (
        <main className="rf-auth-wrap">
          <form className="rf-auth-card" onSubmit={handleLoginSubmit}>
            <h1>تسجيل الدخول للتقارير</h1>
            <p>هذه البيانات خاصة بالإدارة. سجّل الدخول بحساب التقارير الخاص بك.</p>
            {loginError && <div className="rf-auth-error" role="alert">{loginError}</div>}
            <label className="rf-auth-field">
              اسم المستخدم
              <input
                type="text"
                autoComplete="username"
                required
                minLength={3}
                value={loginUsername}
                onChange={e => setLoginUsername(e.target.value)}
              />
            </label>
            <label className="rf-auth-field">
              كلمة المرور
              <input
                type="password"
                autoComplete="current-password"
                required
                value={loginPassword}
                onChange={e => setLoginPassword(e.target.value)}
              />
            </label>
            <button type="submit" className="rf-auth-submit" disabled={loginSubmitting}>
              {loginSubmitting ? "جارٍ التحقق…" : "دخول"}
            </button>
          </form>
        </main>
      ) : (
      <>
      <main className="rf-main">
        {loading && !catalog && (
          <div className="rf-inline-loading">جارٍ تحميل دليل الأصناف والفروع…</div>
        )}

        {error && !loading && (
          <div className="rf-report-error" role="alert" style={{ marginTop: 0, marginBottom: "10px" }}>
            <span>{error}</span>
            <button type="button" className="ip-btn-outline" onClick={() => setAttempt(v => v + 1)}>
              إعادة المحاولة
            </button>
          </div>
        )}

        <div className="rf-quick-strip" aria-label="اختصارات وفلاتر سريعة">
          {savedPresets.map(preset => (
            <div
              key={preset.id}
              className={`rf-preset-chip ${activePresetId === preset.id ? "is-active" : ""}`}
            >
              <button
                type="button"
                className="rf-preset-chip-run"
                disabled={!catalog || loading || reportLoading}
                onClick={() => handleApplyPreset(preset)}
                title={catalog ? summarizePreset(preset, index, locations) : preset.name}
              >
                <Bookmark size={12} aria-hidden="true" />
                <span>{preset.name}</span>
              </button>
              <button
                type="button"
                className="rf-preset-chip-del"
                aria-label={`حذف الفلتر المحفوظ ${preset.name}`}
                title="حذف الفلتر"
                onClick={() => handleDeletePreset(preset.id)}
              >
                ×
              </button>
            </div>
          ))}
          {savedPresets.length > 0 && <span className="rf-strip-sep" aria-hidden="true" />}
          {(
            [
              { key: "today", label: "اليوم" },
              { key: "week", label: "٧ أيام" },
              { key: "month", label: "الشهر" },
            ] as const
          ).map(p => {
            const range = computePeriodRange(p.key);
            const isActive =
              Boolean(report) &&
              !activePresetId &&
              !scanBanner &&
              report?.meta.from === range.from &&
              report?.meta.to === range.through;
            return (
              <button
                key={p.key}
                type="button"
                className={`rf-quick-chip ${isActive ? "is-active" : ""}`}
                disabled={!catalog || loading || reportLoading}
                onClick={() => handleQuickPeriodRun(p.key)}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {(presetsNotice || presetsError) && (
          <div className={`rf-strip-feedback ${presetsError ? "is-error" : ""}`} role={presetsError ? "alert" : "status"}>
            <span>{presetsError || presetsNotice}</span>
            <button
              type="button"
              onClick={() => {
                setPresetsNotice(null);
                setPresetsError(null);
              }}
              aria-label="إغلاق"
            >
              ×
            </button>
          </div>
        )}

        {activePage === "transfers" ? (
          <StockTransfersPage
            report={report}
            reportLoading={reportLoading}
            reportError={reportError}
            locations={locations}
            from={value.from}
            through={value.through}
            onRunReport={() => runReport(value, index, locations)}
            onOpenFilter={openFilterDrawer}
            onInspectProduct={openProductCard}
          />
        ) : (
        <>
        <div className="rf-scope-bar">
          <div className="rf-scope-info">
            {report ? (
              <>
                <span className="rf-scope-dates" dir="ltr">
                  {report.meta.from} → {report.meta.to}
                </span>
                <span className="rf-scope-meta">
                  {selectedItemCount} صنف · {selectedBranchCount} فروع
                  {groupBy ? ` · ${GROUP_BY_LABELS[groupBy]}` : ""}
                  {groupByBranch ? " · الفروع مجمّعة" : ""}
                </span>
              </>
            ) : (
              <span className="rf-scope-meta">
                {catalog ? `${selectedItemCount} صنف · ${selectedBranchCount} فروع` : "جاهز للعرض"}
                {catalog && (
                  <small className="rf-scope-time">
                    {" "}· قراءة{" "}
                    {new Intl.DateTimeFormat("ar-EG-u-nu-latn", { timeStyle: "short" }).format(
                      new Date(catalog.source.readAt),
                    )}
                  </small>
                )}
              </span>
            )}
          </div>
          <button
            type="button"
            className="rf-filter-btn"
            onClick={openFilterDrawer}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
            <span>فلتر</span>
          </button>
        </div>

        {scanBanner && (
          <div
            className={`rf-scan-banner ${scanBanner.kind === "found" ? "is-found" : "is-error"}`}
            role={scanBanner.kind === "not-found" ? "alert" : "status"}
          >
            <div className="rf-scan-banner-info">
              <ScanBarcode size={16} aria-hidden="true" />
              {scanBanner.kind === "found" ? (
                <>
                  <strong className="rf-scan-banner-code">{scanBanner.code}</strong>
                  <span>{scanBanner.label}</span>
                </>
              ) : (
                <>
                  <span>لا يوجد صنف مطابق للباركود</span>
                  <strong className="rf-scan-banner-code">{scanBanner.code}</strong>
                </>
              )}
            </div>
            <div className="rf-scan-banner-actions">
              {scanBanner.kind === "found" ? (
                <button type="button" className="ip-btn-outline" onClick={handleResetScanToAll}>
                  <span>كل الأصناف</span>
                </button>
              ) : (
                <button type="button" className="ip-btn-outline" onClick={() => setScanBanner(null)}>
                  <span>إغلاق</span>
                </button>
              )}
            </div>
          </div>
        )}

        <div className="rf-content">
          {reportLoading && <div className="rf-report-loading">جارٍ حساب تقرير أداء الأصناف…</div>}

          {reportError && (
            <div className="rf-report-error" role="alert">
              <span>{reportError}</span>
              <button
                type="button"
                className="ip-btn-outline"
                disabled={!catalog || loading}
                onClick={() => runReport(value, index, locations)}
              >
                إعادة المحاولة
              </button>
            </div>
          )}

          {!report && !reportLoading && !reportError && (
            <div className="rf-empty-start">
              <p>اختر فترة أو فلترًا محفوظًا من الأعلى لعرض التقرير، أو امسح باركود أي صنف بالكاميرا.</p>
              <button
                type="button"
                className="ip-btn-outline"
                disabled={!catalog || loading}
                onClick={openFilterDrawer}
              >
                <SlidersHorizontal size={15} aria-hidden="true" />
                <span>تخصيص وحفظ فلتر</span>
              </button>
            </div>
          )}

          {report && !reportLoading && (
            <>
              <ItemPerformanceSummaryCards
                summary={report.summary}
                from={report.meta.from}
                to={report.meta.to}
                periodDays={report.meta.periodDays}
              />
              {report.rows.length === 0 ? (
                <div className="rf-empty-report-note">
                  <p>
                    {scanBanner?.kind === "found"
                      ? `الصنف (${scanBanner.code}) موجود في الدليل لكن لا يوجد له رصيد أو حركة خلال الفترة من ${report.meta.from} إلى ${report.meta.to}.`
                      : `لا توجد حركات أو أرصدة مطابقة للفلاتر المختارة خلال الفترة من ${report.meta.from} إلى ${report.meta.to}.`}
                  </p>
                  <button type="button" className="ip-btn-outline" onClick={openFilterDrawer}>
                    تعديل الفترة أو الفلاتر
                  </button>
                </div>
              ) : (
                <>
                  <div className="ip-tabs" role="tablist" aria-label="نوع العرض">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === "items"}
                      className={`ip-tab ${activeTab === "items" ? "is-active" : ""}`}
                      onClick={() => handleSelectTab("items")}
                    >
                      <span>أداء الأصناف</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === "branches"}
                      className={`ip-tab ${activeTab === "branches" ? "is-active" : ""}`}
                      onClick={() => handleSelectTab("branches")}
                    >
                      <span>مقارنة الفروع</span>
                    </button>
                  </div>
                  {activeTab === "items" ? (
                    <ItemPerformanceTable
                      rows={report.rows}
                      from={report.meta.from}
                      to={report.meta.to}
                      groupBy={groupBy}
                      groupByBranch={groupByBranch}
                      onClearGroupBy={() => handleGroupByChange(null)}
                      onClearGroupByBranch={() => handleGroupByBranchChange(false)}
                      onSelectRow={handleSelectRow}
                      onSelectGroup={openGroupDrawer}
                      onInspectProduct={openProductCard}
                      resetToken={scanResetToken}
                    />
                  ) : (
                    <BranchComparisonTable
                      rows={report.rows}
                      from={report.meta.from}
                      to={report.meta.to}
                      onSelectBranch={handleSelectBranchFromComparison}
                    />
                  )}
                </>
              )}
            </>
          )}
        </div>
        </>
        )}
      </main>

      {!scannerOpen && !filterOpen && !productCardTarget && !selectedRow && !selectedGroupRow && (
        <div className="rf-fab-stack">
          <BarcodeScannerFab
            disabled={!catalog || loading}
            onClick={() => openScanner(false)}
          />
          <button
            type="button"
            className="rf-fab"
            onClick={() => (filterOpen ? closeFilterDrawer() : openFilterDrawer())}
            aria-expanded={filterOpen}
            aria-label="فتح أو إغلاق الفلاتر"
            title="الفلاتر"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <line x1="20" y1="20" x2="16" y2="16" />
            </svg>
          </button>
        </div>
      )}

      <BarcodeScannerModal
        open={scannerOpen}
        onClose={() => closeScanner()}
        onDetected={handleBarcodeDetected}
      />

      {filterOpen && (
        <div
          className="rf-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="فلاتر التقرير"
          onClick={e => {
            if (e.target === e.currentTarget) closeFilterDrawer();
          }}
        >
          <aside className="rf-drawer">
            <div className="rf-drawer-header">
              <strong>
                <span>فلاتر التقرير</span>
              </strong>
              <button
                type="button"
                className="rf-drawer-close"
                onClick={() => closeFilterDrawer()}
                aria-label="إغلاق الفلاتر"
              >
                ×
              </button>
            </div>
            <div className="rf-drawer-body">
              <CatalogFilter
                nodes={nodes}
                locations={locations}
                value={value}
                onChange={handleFilterChange}
                onApply={handleApply}
                groupBy={groupBy}
                onGroupByChange={handleGroupByChange}
                groupByBranch={groupByBranch}
                onGroupByBranchChange={handleGroupByBranchChange}
                onScanBarcode={() => openScanner(true)}
                savedPresets={savedPresets}
                activePresetId={activePresetId}
                onSavePreset={handleSavePreset}
                onApplyPreset={handleApplyPreset}
                onDeletePreset={handleDeletePreset}
                loading={loading || reportLoading}
                error={error}
                onRetry={() => setAttempt(v => v + 1)}
              />
            </div>
          </aside>
        </div>
      )}
      <GroupDetailsDrawer
        groupRow={selectedGroupRow}
        groupBy={groupBy}
        suppressEscape={Boolean(selectedRow || productCardTarget)}
        onClose={() => closeGroupDrawer()}
        onSelectItem={handleSelectRow}
        onInspectProduct={openProductCard}
      />
      <ItemLedgerDrawer
        selectedRow={selectedRow}
        ledger={ledger}
        loading={ledgerLoading}
        error={ledgerError}
        onClose={() => handleCloseLedger()}
      />
      <ProductCardModal
        target={productCardTarget}
        reportRows={report?.rows ?? []}
        onClose={() => closeProductCard()}
        onUnauthorized={handleUnauthorized}
      />
      </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
