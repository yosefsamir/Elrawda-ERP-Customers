import type { ItemPerformanceSummary } from "../../shared/api/reports";

const fmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

type Props = {
  summary: ItemPerformanceSummary;
  from: string;
  to: string;
  periodDays: number;
};

export function ItemPerformanceSummaryCards({ summary, to }: Props) {
  const metrics = [
    { label: "صافي البيع", value: fmt.format(summary.totalNetSold), accent: true },
    { label: "المتبقي", value: fmt.format(summary.totalClosing) },
    { label: "المباع", value: fmt.format(summary.totalSold) },
    { label: "المرتجع", value: fmt.format(summary.totalReturnSold) },
    { label: "الأصناف", value: fmt.format(summary.uniqueProductCount) },
    { label: "بلا بيع", value: fmt.format(summary.zeroSalesCount) },
  ];

  return (
    <section className="ip-summary-section" aria-label="ملخص أداء الأصناف">
      <div className="ip-kpi-strip">
        {metrics.map(item => (
          <div key={item.label} className={`ip-kpi-cell ${item.accent ? "is-accent" : ""}`}>
            <span className="ip-kpi-label">{item.label}</span>
            <strong className="ip-kpi-value">{item.value}</strong>
          </div>
        ))}
      </div>
      <p className="ip-period-note">
        الرصيد المتبقي كما في {to}
        {summary.negativeClosingCount > 0 &&
          ` · تم تصفير ${fmt.format(summary.negativeClosingCount)} رصيد سالب`}
      </p>
    </section>
  );
}
