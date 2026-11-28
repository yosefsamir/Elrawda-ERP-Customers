import sql from "mssql";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { mapReportCatalog, reportCatalogSql } from "../../../packages/erp/report-catalog.js";
import type { InventorySnapshot } from "../../../packages/erp/inventory-performance.js";

/**
 * Fast read-only inventory report SQL for live reports.
 * - Uses READ UNCOMMITTED to avoid blocking on active POS / branch invoice writes.
 * - Filters every movement source by [@baseline, @until) directly inside SQL Server
 *   instead of transferring pre-baseline history across the network and discarding it in Node.
 * - Skips the 11 full-history coverage scans and 14 unused omitted-table COUNT_BIG scans
 *   while preserving the exact 6-recordset InventorySnapshot shape.
 */
export const inventoryReportSql = `SET NOCOUNT ON;
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
SET LOCK_TIMEOUT 15000;

SELECT v.source, CAST(0 AS bigint) all_lines, CONVERT(varchar(23),@until,121) export_until,
 0 missing_headers, 0 active_lines, 0 null_deletion_flags
FROM (VALUES
 ('gard'),('ward'),('sadr'),('return_s'),('return_w'),
 ('sarf_s'),('sarf_w'),('trans'),('transstorbranch'),('manf'),('costitemsmanf')
) v(source);

SELECT 'gard' source,d.idprogramitems,d.idbranch,d.idstor,d.idno_s,d.idgard line_id,
 d.iddet,d.idunit,d.fquntity quantity,d.fbouns bonus,
 CONVERT(varchar(23),h.fdate,121) movement_date,
 CONVERT(varchar(23),h.fcoststepsdateclosed,121) manufacturing_closed_date,
 NULL destination_branch,NULL destination_store,
 NULL destination_product,NULL changes_product,
 NULL component_direction,NULL consignment_flag
FROM dbo.gard d JOIN dbo.invo_gard h
 ON h.idprogramitems=d.idprogramitems AND h.idbranch=d.idbranch AND h.idno_s=d.idno_s
WHERE d.idprogramitems=@program AND d.deleted=0 AND h.deleted=0
 AND h.fdate>=@baseline AND h.fdate<@until
UNION ALL
SELECT 'ward' source,d.idprogramitems,d.idbranch,d.idstor,d.idno_s,d.idward line_id,
 d.iddet,d.idunit,d.fquntity quantity,d.fbouns bonus,
 CONVERT(varchar(23),h.fdate,121) movement_date,
 CONVERT(varchar(23),h.fcoststepsdateclosed,121) manufacturing_closed_date,
 NULL destination_branch,NULL destination_store,
 NULL destination_product,NULL changes_product,
 NULL component_direction,NULL consignment_flag
FROM dbo.ward d JOIN dbo.invo_w h
 ON h.idprogramitems=d.idprogramitems AND h.idbranch=d.idbranch AND h.idno_s=d.idno_s
WHERE d.idprogramitems=@program AND d.deleted=0 AND h.deleted=0
 AND h.fdate>=@baseline AND h.fdate<@until
UNION ALL
SELECT 'sadr' source,d.idprogramitems,d.idbranch,d.idstor,d.idno_s,d.idsadr line_id,
 d.iddet,d.idunit,d.fquntity quantity,d.fbouns bonus,
 CONVERT(varchar(23),h.fdate,121) movement_date,
 CONVERT(varchar(23),h.fcoststepsdateclosed,121) manufacturing_closed_date,
 NULL destination_branch,NULL destination_store,
 NULL destination_product,NULL changes_product,
 NULL component_direction,NULL consignment_flag
FROM dbo.sadr d JOIN dbo.invo_s h
 ON h.idprogramitems=d.idprogramitems AND h.idbranch=d.idbranch AND h.idno_s=d.idno_s
WHERE d.idprogramitems=@program AND d.deleted=0 AND h.deleted=0
 AND h.fdate>=@baseline AND h.fdate<@until
UNION ALL
SELECT 'return_s' source,d.idprogramitems,d.idbranch,d.idstor,d.idno_s,d.idreturn_s line_id,
 d.iddet,d.idunit,d.fquntity quantity,d.fbouns bonus,
 CONVERT(varchar(23),h.fdate,121) movement_date,
 CONVERT(varchar(23),h.fcoststepsdateclosed,121) manufacturing_closed_date,
 NULL destination_branch,NULL destination_store,
 NULL destination_product,NULL changes_product,
 NULL component_direction,NULL consignment_flag
FROM dbo.return_s d JOIN dbo.invo_return_s h
 ON h.idprogramitems=d.idprogramitems AND h.idbranch=d.idbranch AND h.idno_s=d.idno_s
WHERE d.idprogramitems=@program AND d.deleted=0 AND h.deleted=0
 AND h.fdate>=@baseline AND h.fdate<@until
UNION ALL
SELECT 'return_w' source,d.idprogramitems,d.idbranch,d.idstor,d.idno_s,d.idreturn_w line_id,
 d.iddet,d.idunit,d.fquntity quantity,d.fbouns bonus,
 CONVERT(varchar(23),h.fdate,121) movement_date,
 CONVERT(varchar(23),h.fcoststepsdateclosed,121) manufacturing_closed_date,
 NULL destination_branch,NULL destination_store,
 NULL destination_product,NULL changes_product,
 NULL component_direction,NULL consignment_flag
FROM dbo.return_w d JOIN dbo.invo_return_w h
 ON h.idprogramitems=d.idprogramitems AND h.idbranch=d.idbranch AND h.idno_s=d.idno_s
WHERE d.idprogramitems=@program AND d.deleted=0 AND h.deleted=0
 AND h.fdate>=@baseline AND h.fdate<@until
UNION ALL
SELECT 'sarf_s' source,d.idprogramitems,d.idbranch,d.idstor,d.idno_s,d.idsarf_s line_id,
 d.iddet,d.idunit,d.fquntity quantity,d.fbouns bonus,
 CONVERT(varchar(23),h.fdate,121) movement_date,
 CONVERT(varchar(23),h.fcoststepsdateclosed,121) manufacturing_closed_date,
 NULL destination_branch,NULL destination_store,
 NULL destination_product,NULL changes_product,
 NULL component_direction,h.famana consignment_flag
FROM dbo.sarf_s d JOIN dbo.invo_sarf_s h
 ON h.idprogramitems=d.idprogramitems AND h.idbranch=d.idbranch AND h.idno_s=d.idno_s
WHERE d.idprogramitems=@program AND d.deleted=0 AND h.deleted=0
 AND h.fdate>=@baseline AND h.fdate<@until
UNION ALL
SELECT 'sarf_w' source,d.idprogramitems,d.idbranch,d.idstor,d.idno_s,d.idsarf_w line_id,
 d.iddet,d.idunit,d.fquntity quantity,d.fbouns bonus,
 CONVERT(varchar(23),h.fdate,121) movement_date,
 CONVERT(varchar(23),h.fcoststepsdateclosed,121) manufacturing_closed_date,
 NULL destination_branch,NULL destination_store,
 NULL destination_product,NULL changes_product,
 NULL component_direction,h.famana consignment_flag
FROM dbo.sarf_w d JOIN dbo.invo_sarf_w h
 ON h.idprogramitems=d.idprogramitems AND h.idbranch=d.idbranch AND h.idno_s=d.idno_s
WHERE d.idprogramitems=@program AND d.deleted=0 AND h.deleted=0
 AND h.fdate>=@baseline AND h.fdate<@until
UNION ALL
SELECT 'trans' source,d.idprogramitems,d.idbranch,d.idstor,d.idno_s,d.idtrans line_id,
 d.iddet,d.idunit,d.fquntity quantity,d.fbouns bonus,
 CONVERT(varchar(23),h.fdate,121) movement_date,
 CONVERT(varchar(23),h.fcoststepsdateclosed,121) manufacturing_closed_date,
 d.idbranch destination_branch,d.idstortrans destination_store,
 d.iddettrans destination_product,h.ftranssanftosanf changes_product,
 NULL component_direction,NULL consignment_flag
FROM dbo.trans d JOIN dbo.invo_trans h
 ON h.idprogramitems=d.idprogramitems AND h.idbranch=d.idbranch AND h.idno_s=d.idno_s
WHERE d.idprogramitems=@program AND d.deleted=0 AND h.deleted=0
 AND h.fdate>=@baseline AND h.fdate<@until
UNION ALL
SELECT 'transstorbranch' source,d.idprogramitems,d.idbranch,d.idstor,d.idno_s,d.idtransstorbranch line_id,
 d.iddet,d.idunit,d.fquntity quantity,d.fbouns bonus,
 CONVERT(varchar(23),h.fdate,121) movement_date,
 CONVERT(varchar(23),h.fcoststepsdateclosed,121) manufacturing_closed_date,
 d.idbranchtrans destination_branch,d.idstortrans destination_store,
 NULL destination_product,NULL changes_product,
 NULL component_direction,NULL consignment_flag
FROM dbo.transstorbranch d JOIN dbo.invo_transstorbranch h
 ON h.idprogramitems=d.idprogramitems AND h.idbranch=d.idbranch AND h.idno_s=d.idno_s
WHERE d.idprogramitems=@program AND d.deleted=0 AND h.deleted=0
 AND h.fdate>=@baseline AND h.fdate<@until
UNION ALL
SELECT 'manf' source,d.idprogramitems,d.idbranch,d.idstor,d.idno_s,d.idmanf line_id,
 d.iddet,d.idunit,d.fquntity quantity,d.fbouns bonus,
 CONVERT(varchar(23),h.fdate,121) movement_date,
 CONVERT(varchar(23),h.fcoststepsdateclosed,121) manufacturing_closed_date,
 NULL destination_branch,NULL destination_store,
 NULL destination_product,NULL changes_product,
 NULL component_direction,NULL consignment_flag
FROM dbo.manf d JOIN dbo.invo_manf h
 ON h.idprogramitems=d.idprogramitems AND h.idbranch=d.idbranch AND h.idno_s=d.idno_s
WHERE d.idprogramitems=@program AND d.deleted=0 AND h.deleted=0
 AND h.fcoststepsdateclosed IS NOT NULL
 AND h.fcoststepsdateclosed>=@baseline AND h.fcoststepsdateclosed<@until
UNION ALL
SELECT 'costitemsmanf' source,d.idprogramitems,d.idbranch,d.idstor,d.idno_s,d.id line_id,
 d.iddet,d.idunit,d.fquntity quantity,0 bonus,
 CONVERT(varchar(23),d.fdate,121) movement_date,
 CONVERT(varchar(23),h.fcoststepsdateclosed,121) manufacturing_closed_date,
 NULL destination_branch,NULL destination_store,
 NULL destination_product,NULL changes_product,
 d.faddorminus component_direction,NULL consignment_flag
FROM dbo.costitemsmanf d JOIN dbo.invo_manf h
 ON h.idprogramitems=d.idprogramitems AND h.idbranch=d.idbranch AND h.idno_s=d.idno_s
WHERE d.idprogramitems=@program AND d.deleted=0 AND h.deleted=0
 AND d.fdate>=@baseline AND d.fdate<@until;

SELECT d.iddet,f.ffarz code,n.fname section,c.fcolor classification,s.fsize size,
 k.fkind item_type,d.fservice service_item,u.price
FROM dbo.maindet d
JOIN dbo.mainfarz f ON f.idfarz=d.idfarz
JOIN dbo.mainsize s ON s.idsize=f.idsize
JOIN dbo.maincolor c ON c.idcolor=s.idcolor
JOIN dbo.main n ON n.idname=c.idname
JOIN dbo.kind k ON k.idkind=n.idkind AND k.idprogramitems=@program
OUTER APPLY (
 SELECT TOP (1) mu.fpr_r1 price
 FROM dbo.mainunits mu
 WHERE mu.iddet=d.iddet
 ORDER BY CASE WHEN mu.fpr_r1>0 THEN 0 ELSE 1 END, mu.idunit
) u;

SELECT b.idbranch,bm.fbranch branch_name
FROM dbo.branch b JOIN dbo.branchmain bm ON bm.idbranch=b.idbranch
WHERE b.idprogramitems=@program;

SELECT idbranch,idstor,fstor store_name FROM dbo.stor WHERE idprogramitems=@program;

SELECT TOP (0) CAST('' AS varchar(30)) source, CAST(0 AS bigint) all_lines;`;

export const reportSqlConfigSchema = z.object({
  server: z.string().min(1).max(200),
  port: z.number().int().positive().optional(),
  instance: z.string().max(100).default(""),
  database: z.string().min(1).max(150),
  user: z.string().min(1).max(150),
  password: z.string().min(1).max(500),
  encrypt: z.boolean().default(true),
  trustServerCertificate: z.boolean().default(true),
  programId: z.number().int().positive().default(9),
});

export type ReportSqlConfig = z.infer<typeof reportSqlConfigSchema>;

export async function readReportSqlConfig(configPath: string): Promise<ReportSqlConfig> {
  const raw = await readFile(configPath, "utf8");
  return reportSqlConfigSchema.parse(JSON.parse(raw));
}

const sharedPools = new Map<string, { fingerprint: string; ready: Promise<sql.ConnectionPool> }>();

function configFingerprint(config: ReportSqlConfig): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        config.server,
        config.port ?? null,
        config.instance,
        config.database,
        config.user,
        config.password,
        config.encrypt,
        config.trustServerCertificate,
      ]),
    )
    .digest("hex");
}

async function getSharedPool(config: ReportSqlConfig): Promise<sql.ConnectionPool> {
  const fingerprint = configFingerprint(config);
  const existing = sharedPools.get(fingerprint);
  if (existing) {
    try {
      const pool = await existing.ready;
      if (pool.connected) return pool;
    } catch {
      // Evict failed pool and recreate
    }
    if (sharedPools.get(fingerprint) === existing) {
      sharedPools.delete(fingerprint);
    }
  }

  // Close any superseded pools from previous SQL configurations so idle resources are freed immediately
  for (const [key, entry] of sharedPools.entries()) {
    if (key !== fingerprint) {
      sharedPools.delete(key);
      void entry.ready.then(p => p.close()).catch(() => {});
    }
  }

  const connection = new sql.ConnectionPool({
    server: config.server,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    connectionTimeout: 10_000,
    requestTimeout: 60_000,
    pool: { max: 2, min: 0, idleTimeoutMillis: 30_000 },
    options: {
      instanceName: config.instance || undefined,
      encrypt: config.encrypt,
      trustServerCertificate: config.trustServerCertificate ?? true,
      appName: "Reports Read Only",
    },
  });

  connection.on("error", () => {
    if (sharedPools.get(fingerprint)?.ready === ready) {
      sharedPools.delete(fingerprint);
    }
    void connection.close().catch(() => {});
  });

  const ready = connection.connect();
  sharedPools.set(fingerprint, { fingerprint, ready });
  try {
    return await ready;
  } catch (err) {
    if (sharedPools.get(fingerprint)?.ready === ready) {
      sharedPools.delete(fingerprint);
    }
    await connection.close().catch(() => {});
    throw err;
  }
}

export async function closeReportSqlPools(): Promise<void> {
  const entries = [...sharedPools.values()];
  sharedPools.clear();
  await Promise.allSettled(
    entries.map(async entry => {
      const pool = await entry.ready;
      await pool.close();
    }),
  );
}

function parseSqlDateString(ymd: string, label: string): string {
  const compact = ymd.replace(/-/g, "");
  if (!/^\d{8}$/.test(compact)) throw new Error(`Invalid ${label} date`);
  return compact;
}

function evictBrokenPool(config: ReportSqlConfig, err: unknown) {
  const code = String((err as { code?: string })?.code ?? "");
  if (/ESOCKET|ECONNCLOSED|ECONNRESET|ENOTOPEN|ETIMEOUT|ELOGIN/i.test(code)) {
    const fingerprint = configFingerprint(config);
    const entry = sharedPools.get(fingerprint);
    if (entry) {
      sharedPools.delete(fingerprint);
      void entry.ready.then(p => p.close()).catch(() => {});
    }
  }
}

export async function loadReportCatalogFromSql(config: ReportSqlConfig, signal?: AbortSignal) {
  const pool = await getSharedPool(config);
  const request = pool.request();
  const onAbort = () => {
    try {
      request.cancel();
    } catch {
      // Ignore cancel errors
    }
  };
  if (signal?.aborted) throw new Error("Request aborted");
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const queryText = `SET NOCOUNT ON; SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED; SET LOCK_TIMEOUT 15000;\n${reportCatalogSql}`;
    const result = await request.input("program", sql.Int, config.programId).query(queryText);
    const sets = result.recordsets as sql.IRecordSet<Record<string, unknown>>[];
    const catalog = mapReportCatalog(sets[0], sets[1]);
    return {
      ...catalog,
      source: {
        label: `ERP SQL (${config.database})`,
        readAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    evictBrokenPool(config, err);
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function loadInventoryFromSql(
  config: ReportSqlConfig,
  _root: string,
  untilDateExclusive: string,
  baselineDate = "2026-08-01",
  signal?: AbortSignal,
): Promise<InventorySnapshot> {
  const untilYmd = parseSqlDateString(untilDateExclusive, "until");
  const baselineYmd = parseSqlDateString(baselineDate, "baseline");

  const pool = await getSharedPool(config);
  const request = pool.request();
  const onAbort = () => {
    try {
      request.cancel();
    } catch {
      // Ignore cancel errors
    }
  };
  if (signal?.aborted) throw new Error("Request aborted");
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const batch = `DECLARE @program bigint=${config.programId}, @baseline datetime='${baselineYmd}', @until datetime='${untilYmd}';\n${inventoryReportSql}`;
    const result = await request.query(batch);
    const recordsets = result.recordsets as unknown as InventorySnapshot["recordsets"];
    if (!Array.isArray(recordsets) || recordsets.length < 6) {
      throw new Error("Unexpected SQL recordsets returned for inventory report");
    }
    return {
      source: `ERP SQL (${config.database})`,
      checkedAt: new Date().toISOString(),
      recordsets,
    };
  } catch (err) {
    evictBrokenPool(config, err);
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}
