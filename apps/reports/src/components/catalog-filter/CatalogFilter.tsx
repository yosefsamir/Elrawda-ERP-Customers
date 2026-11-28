import "./catalog-filter.css";
import { useEffect, useMemo, useState } from "react";
import { Bookmark, BookmarkPlus, ScanBarcode, Trash2 } from "lucide-react";
import { Autocomplete } from "../ui/Autocomplete";
import { MultiSelect } from "../ui/MultiSelect";
import { TreePicker } from "./TreePicker";
import { ancestors, buildCatalogIndex, cairoDate, catalogLevels, changeBranches, defaultFilterValue, isWithin, selectedIdsAtLevel, selectedLeaves, selectedLocationIds, setCascadeLevelIds, storeOptions, validateFilter, type CatalogFilterValue, type CatalogNode, type GroupByLevel, type LocationOption } from "./model";
import { detectPeriodMode, PERIOD_MODE_LABELS, summarizePreset, type RelativePeriodMode, type SavedFilterPreset } from "./presets";
export type CatalogFilterProps = {
  nodes: CatalogNode[]; locations: LocationOption[]; value: CatalogFilterValue;
  onChange: (next: CatalogFilterValue) => void; onApply: (value: CatalogFilterValue) => void;
  groupBy?: GroupByLevel | null; onGroupByChange?: (next: GroupByLevel | null) => void;
  groupByBranch?: boolean; onGroupByBranchChange?: (next: boolean) => void;
  onScanBarcode?: () => void;
  savedPresets?: SavedFilterPreset[];
  activePresetId?: string | null;
  onSavePreset?: (name: string, periodMode: RelativePeriodMode) => Promise<void> | void;
  onApplyPreset?: (preset: SavedFilterPreset) => void;
  onDeletePreset?: (presetId: string) => Promise<void> | void;
  today?: string; loading?: boolean; error?: string; onRetry?: () => void;
};
const levelLabels = ["النوع", "القسم", "التصنيف", "المقاس / الوصف", "كود الموديل"];
export function CatalogFilter({ nodes, locations, value, onChange, onApply, groupBy = null, onGroupByChange, groupByBranch = false, onGroupByBranchChange, onScanBarcode, savedPresets = [], activePresetId = null, onSavePreset, onApplyPreset, onDeletePreset, today = cairoDate(), loading = false, error, onRetry }: CatalogFilterProps) {
  const index = useMemo(() => buildCatalogIndex(nodes), [nodes]);
  const [treeOpen, setTreeOpen] = useState(false), [validation, setValidation] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false), [presetName, setPresetName] = useState(""), [savePeriodMode, setSavePeriodMode] = useState<RelativePeriodMode>("month"), [savingPreset, setSavingPreset] = useState(false), [saveError, setSaveError] = useState<string | null>(null), [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  useEffect(() => {
    if (!saveSuccess) return;
    const timer = window.setTimeout(() => setSaveSuccess(null), 3500);
    return () => window.clearTimeout(timer);
  }, [saveSuccess]);
  const activeNode = value.items.mode === "selected" && value.items.includeIds.length === 1 && value.items.excludeIds.length === 0 ? value.items.includeIds[0] : null;
  const path = activeNode ? ancestors(index, activeNode) : [];
  const count = useMemo(() => selectedLeaves(index, value.items).length, [index, value.items]);
  const stores = useMemo(() => storeOptions(locations, value.branches), [locations, value.branches]);
  const branchIds = useMemo(() => selectedLocationIds(locations, value.branches), [locations, value.branches]);
  const detectedPeriod = detectPeriodMode(value.from, value.through, today);
  function update(next: CatalogFilterValue) { setValidation(null); onChange(next); }
  function chooseNode(id: string | null, level?: number) {
    if (!id) {
      const previous = level !== undefined && level > 0 ? path.find(n => n.level === catalogLevels[level - 1]) : null;
      update({
        ...value,
        items: previous ? { mode: "selected", includeIds: [previous.id], excludeIds: [] } : { mode: "all", includeIds: [], excludeIds: [] },
      });
      return;
    }
    update({ ...value, items: { mode: "selected", includeIds: [id], excludeIds: [] } });
  }
  function preset(key: "today" | "week" | "month") {
    const end = new Date(`${today}T12:00:00Z`); const begin = new Date(end);
    if (key === "week") begin.setUTCDate(begin.getUTCDate() - 6);
    if (key === "month") begin.setUTCDate(1);
    update({ ...value, from: begin.toISOString().slice(0, 10), through: today });
  }
  const presets = useMemo(() => [
    { key: "today" as const, label: "اليوم", from: today },
    { key: "week" as const, label: "آخر ٧ أيام", from: new Date(new Date(`${today}T12:00:00Z`).getTime() - 6 * 86400000).toISOString().slice(0, 10) },
    { key: "month" as const, label: "الشهر الحالي", from: `${today.slice(0, 7)}-01` },
  ], [today]);
  const globalOptions = useMemo(() => nodes.map(n => ({ id: n.id, label: n.label, description: ancestors(index, n.id).slice(0, -1).map(p => p.label).join(" / "), badge: n.level === "product" ? "كود رقمي" : levelLabels[catalogLevels.indexOf(n.level)] })), [nodes, index]);
  const cascadeLevelsData = useMemo(() => {
    const nodesByLevel = new Map<string, CatalogNode[]>();
    for (const n of nodes) {
      const list = nodesByLevel.get(n.level);
      if (list) list.push(n);
      else nodesByLevel.set(n.level, [n]);
    }
    return levelLabels.map((label, i) => {
      const level = catalogLevels[i] as GroupByLevel;
      const selectedAtLevel = selectedIdsAtLevel(index, value.items, i);
      const parentLevel = [...Array(i).keys()].reverse().find(p => selectedIdsAtLevel(index, value.items, p).length > 0);
      const parentIds = parentLevel !== undefined ? selectedIdsAtLevel(index, value.items, parentLevel) : null;
      const levelNodes = nodesByLevel.get(level) ?? [];
      const options = levelNodes
        .filter(n => !parentIds || parentIds.some(pid => isWithin(index, n.id, pid)))
        .map(n => ({ id: n.id, label: n.label, description: !i || parentLevel === i - 1 ? undefined : ancestors(index, n.id).slice(0, -1).map(p => p.label).join(" / ") }));
      const allLabel = `كل ${i === 0 ? "الأنواع" : i === 1 ? "الأقسام" : i === 2 ? "التصنيفات" : i === 3 ? "المقاسات والأوصاف" : "الموديلات"}`;
      return { label, i, level, selectedAtLevel, options, allLabel };
    });
  }, [nodes, index, value.items]);

  async function handleSaveCurrentPreset() {
    if (!onSavePreset || savingPreset) return;
    const message = validateFilter(value, index, locations);
    if (message) {
      setValidation(message);
      return;
    }
    const clean = presetName.trim();
    if (!clean) {
      setSaveError("اكتب اسمًا لمجموعة الفلاتر أولًا.");
      return;
    }
    setSaveError(null);
    setSavingPreset(true);
    const chosenPeriodMode = detectedPeriod === "custom" ? savePeriodMode : detectedPeriod;
    try {
      await onSavePreset(clean, chosenPeriodMode);
      setPresetName("");
      setSaveOpen(false);
      setSaveSuccess(`تم حفظ «${clean}» في قاعدة البيانات (${PERIOD_MODE_LABELS[chosenPeriodMode]}) — متاح الآن للجميع من «الفلاتر المحفوظة».`);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "تعذر حفظ الفلتر في قاعدة البيانات.");
    } finally {
      setSavingPreset(false);
    }
  }

  return <form className="rf-filter" onSubmit={e => { e.preventDefault(); const message = validateFilter(value, index, locations); setValidation(message); if (!message) onApply(value); }}>
    <div className="rf-card-heading"><div><h2>حدد نطاق الاختيار</h2></div><button type="button" className="rf-text-button" onClick={() => { onGroupByChange?.(null); onGroupByBranchChange?.(false); update(defaultFilterValue(today)); }}>إعادة ضبط</button></div>
    {error && <div className="rf-data-error" role="alert">{error}{onRetry && <button type="button" onClick={onRetry}>إعادة المحاولة</button>}</div>}
    {onApplyPreset && savedPresets.length > 0 && (
      <section className="rf-section rf-saved-section" aria-label="الفلاتر المحفوظة">
        <div className="rf-section-heading">
          <Bookmark size={14} aria-hidden="true" />
          <h3>مجموعات الفلاتر المحفوظة ({savedPresets.length})</h3>
        </div>
        <div className="rf-saved-list">
          {savedPresets.map(item => (
            <div key={item.id} className={`rf-saved-item ${activePresetId === item.id ? "is-active" : ""}`}>
              <button
                type="button"
                className="rf-saved-item-btn"
                disabled={loading || !!error}
                onClick={() => onApplyPreset(item)}
                title={summarizePreset(item, index, locations, today)}
              >
                <strong>{item.name}</strong>
                <span>{summarizePreset(item, index, locations, today)}</span>
              </button>
              {onDeletePreset && (
                <button
                  type="button"
                  className="rf-saved-delete"
                  aria-label={`حذف الفلتر ${item.name}`}
                  title="حذف الفلتر المحفوظ"
                  onClick={() => onDeletePreset(item.id)}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    )}
    <fieldset disabled={loading || !!error} className="rf-fields">
      <section className="rf-section rf-period-section" aria-labelledby="rf-period-title">
        <div className="rf-section-heading"><div><h3 id="rf-period-title">الفترة الزمنية</h3></div></div>
        <div className="rf-period-content"><div className="rf-presets">{presets.map(p => <button key={p.key} type="button" className={value.from === p.from && value.through === today ? "is-selected" : ""} aria-pressed={value.from === p.from && value.through === today} onClick={() => preset(p.key)}>{p.label}</button>)}</div>
          <div className="rf-dates"><label>من تاريخ<input type="date" aria-label="من تاريخ" value={value.from} onChange={e => update({ ...value, from: e.target.value })} required /></label><span className="rf-date-arrow" aria-hidden="true">←</span><label>إلى تاريخ<input type="date" aria-label="إلى تاريخ" min={value.from || undefined} value={value.through} onChange={e => update({ ...value, through: e.target.value })} required /></label></div></div>
      </section>
      <section className="rf-section rf-items-section" aria-labelledby="rf-items-title">
        <div className="rf-section-heading"><div><h3 id="rf-items-title">الأصناف والتصنيفات</h3></div></div>
        <div className="rf-item-toolbar">
          <Autocomplete label="بحث سريع في الشجرة" searchIcon searchDescriptions placeholder="ابحث باسم، قسم، أو كود صنف…" options={globalOptions} value={null} onChange={chooseNode} />
          <div className="rf-item-toolbar-actions">
            <button type="button" className="rf-button rf-tree-button" onClick={() => setTreeOpen(true)}>تصفح الشجرة</button>
            {onScanBarcode && (
              <button
                type="button"
                className="rf-barcode-btn is-icon-only"
                onClick={onScanBarcode}
                title="مسح باركود الصنف بالكاميرا"
                aria-label="مسح باركود الصنف بالكاميرا"
              >
                <ScanBarcode size={20} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        <div className="rf-cascade">{cascadeLevelsData.map(({ label, i, level, selectedAtLevel, options, allLabel }) => {
          const isGrouped = groupBy === level;
          return <div className="rf-cascade-field" key={label}><MultiSelect label={label} labelAction={onGroupByChange ? <button type="button" className={`rf-group-btn ${isGrouped ? "is-active" : ""}`} aria-pressed={isGrouped} title={`تجميع التقرير حسب ${label}`} onClick={() => onGroupByChange(isGrouped ? null : level)}>تجميع</button> : undefined} allLabel={allLabel} emptyMeansAll options={options} value={selectedAtLevel.length ? { mode: "selected", ids: selectedAtLevel } : { mode: "all", ids: [] }} onChange={next => update({ ...value, items: setCascadeLevelIds(index, value.items, i, next.mode === "all" ? [] : next.ids) })} /></div>;
        })}</div>
      </section>
      <section className="rf-section rf-locations-section" aria-labelledby="rf-locations-title">
        <div className="rf-section-heading"><div><h3 id="rf-locations-title">الفروع والمخازن</h3></div></div>
        <div className="rf-location-fields"><MultiSelect label="الفروع" labelAction={onGroupByBranchChange ? <button type="button" className={`rf-group-btn ${groupByBranch ? "is-active" : ""}`} aria-pressed={groupByBranch} title="تجميع كل الفروع المحددة معًا" onClick={() => onGroupByBranchChange(!groupByBranch)}>تجميع</button> : undefined} allLabel="كل الفروع" options={locations.map(b => ({ id: b.id, label: b.label }))} value={value.branches} onChange={branches => update(changeBranches(value, branches, locations))} /><MultiSelect label="المخازن" allLabel="كل المخازن التابعة للفروع" options={stores} value={value.stores} disabled={!branchIds.length} onChange={next => update({ ...value, stores: next })} /></div>
        <div className="rf-location-note"><span>{branchIds.length} فروع · {selectedLocationIds(stores, value.stores).length} مخازن ضمن الاختيار</span></div>
      </section>
    </fieldset>
    {validation && <p className="rf-validation" role="alert">{validation}</p>}
    {saveSuccess && <p className="rf-save-success" role="status">{saveSuccess}</p>}
    {onSavePreset && saveOpen && (
      <div className="rf-save-preset-box">
        <label className="rf-save-preset-label">
          اسم مجموعة الفلاتر
          <input
            type="text"
            autoFocus
            maxLength={80}
            placeholder="مثال: مبيعات المنصورة - أسبوعي"
            value={presetName}
            onChange={e => { setPresetName(e.target.value); setSaveError(null); }}
            onKeyDown={e => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSaveCurrentPreset();
              } else if (e.key === "Escape") {
                e.stopPropagation();
                setSaveOpen(false);
                setSaveError(null);
              }
            }}
          />
        </label>
        {detectedPeriod === "custom" ? (
          <div className="rf-save-period-picker">
            <p className="rf-save-period-title">
              أنت محدد تاريخ مخصص (<strong>{value.from}</strong> ← <strong>{value.through}</strong>) — اختار طريقة حفظ الفترة:
            </p>
            <div className="rf-save-period-options" role="radiogroup" aria-label="طريقة حفظ الفترة الزمنية">
              {[
                { key: "custom" as const, label: "نفس التاريخ المحدد (ثابت)" },
                { key: "today" as const, label: "اليوم (متجدد)" },
                { key: "week" as const, label: "آخر ٧ أيام (متجدد)" },
                { key: "month" as const, label: "الشهر الحالي (متجدد)" },
              ].map(opt => (
                <button
                  key={opt.key}
                  type="button"
                  role="radio"
                  aria-checked={savePeriodMode === opt.key}
                  className={`rf-save-period-opt ${savePeriodMode === opt.key ? "is-selected" : ""}`}
                  onClick={() => setSavePeriodMode(opt.key)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="rf-save-preset-hint">
              {savePeriodMode === "custom"
                ? `سيُفتح الفلتر دائمًا على نفس الفترة الثابتة (${value.from} إلى ${value.through}).`
                : `لن يحفظ تاريخًا ثابتًا — سيُحسب «${PERIOD_MODE_LABELS[savePeriodMode]}» تلقائيًا حسب تاريخ كل يوم عند تشغيله.`}
            </p>
          </div>
        ) : (
          <p className="rf-save-preset-hint">
            الفترة ستُحفظ كفترة متجددة: <strong>{PERIOD_MODE_LABELS[detectedPeriod]}</strong> (تتحسب تلقائيًا على تاريخ اليوم الحالي كل مرة تشغّل الفلتر).
          </p>
        )}
        {saveError && <p className="rf-save-preset-error" role="alert">{saveError}</p>}
        <div className="rf-save-preset-actions">
          <button type="button" className="rf-button rf-button-dark" disabled={savingPreset} onClick={() => void handleSaveCurrentPreset()}>
            {savingPreset ? "جارٍ الحفظ…" : "تأكيد الحفظ"}
          </button>
          <button type="button" className="rf-button rf-button-light" disabled={savingPreset} onClick={() => { setSaveOpen(false); setSaveError(null); }}>إلغاء</button>
        </div>
      </div>
    )}
    <div className="rf-filter-footer">
      <span>{count} صنف · {branchIds.length} فروع</span>
      <div className="rf-filter-footer-actions">
        {onSavePreset && !saveOpen && (
          <button
            type="button"
            className="rf-button rf-button-light"
            disabled={loading || !!error}
            onClick={() => { setSavePeriodMode(detectedPeriod); setSaveOpen(true); setSaveError(null); setSaveSuccess(null); }}
            title="حفظ مجموعة الفلاتر الحالية للوصول السريع لاحقًا"
          >
            <BookmarkPlus size={16} aria-hidden="true" />
            <span>حفظ الفلتر</span>
          </button>
        )}
        <button type="submit" className="rf-button rf-button-yellow" disabled={loading || !!error}>{loading ? "جارٍ تحميل الاختيارات…" : "تطبيق الفلاتر"}</button>
      </div>
    </div>
    {treeOpen && <TreePicker index={index} value={value.items} onClose={() => setTreeOpen(false)} onApply={items => { update({ ...value, items }); setTreeOpen(false); }} />}
  </form>;
}
