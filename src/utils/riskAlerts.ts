import type { IndicadorRow } from '../types/mcm';
import {
  aggregateIndicadoresByEjecutivo,
  isSinRoster,
  num,
  personKey,
  SEMAFORO,
} from './mcmData';

export type RiskFilterMode = 'all' | 'risk' | 'norm_drop' | 'mora_up';

export interface ExecVariation {
  key: string;
  ejecutivo: string;
  region: string;
  agencia: string;
  currNorm: number | null;
  prevNorm: number | null;
  /** Percentage points (e.g. -2.4 means dropped 2.4 pp) */
  normDeltaPp: number | null;
  currMoraPct: number;
  prevMoraPct: number | null;
  /** Percentage points on mora rate (e.g. +1.5 means rose 1.5 pp) */
  moraPctDeltaPp: number | null;
  currMoraAmt: number;
  prevMoraAmt: number | null;
  moraAmtDelta: number | null;
  isLowNorm: boolean;
  isHighMora: boolean;
  isNormDrop: boolean;
  isMoraUp: boolean;
  isRisk: boolean;
  reasons: string[];
}

export interface KpiComparisonDeltas {
  hasPrev: boolean;
  currLabel: string;
  prevLabel: string;
  colocPct: number | null;
  moraPctPp: number | null;
  moraAmtDiff: number | null;
  creditosDiff: number | null;
  creditosPct: number | null;
  normPp: number | null;
  pagarePct: number | null;
  cobranzaPct: number | null;
  clientesPct: number | null;
  promEjPct: number | null;
}

export interface RiskEvaluationResult {
  kpiDeltas: KpiComparisonDeltas;
  prevAggRows: IndicadorRow[];
  execMap: Map<string, ExecVariation>;
  riskCount: number;
  lowNormCount: number;
  normDropCount: number;
  moraUpCount: number;
  topLowNorm: ExecVariation[];
  topNormDrops: ExecVariation[];
  topMoraSpikes: ExecVariation[];
}

const MIN_MORA_SPIKE_PP = 0.5;
const MIN_NORM_DROP_PP = -1.5;
const HIGH_MORA_THRESHOLD = 0.05;

export function evaluateIndicadoresRisk(params: {
  allFilteredRows: IndicadorRow[];
  rosterAggRows: IndicadorRow[];
  selectedCortes: number[];
  cortesMeta: Array<{ CORTE: number; SEMANA: number }>;
}): RiskEvaluationResult {
  const { allFilteredRows, rosterAggRows, selectedCortes, cortesMeta } = params;

  const availableCortes = Array.from(new Set(allFilteredRows.map((r) => r.corte))).sort(
    (a, b) => a - b
  );
  const semanaByCorte = new Map<number, number>();
  cortesMeta.forEach((c) => semanaByCorte.set(c.CORTE, c.SEMANA));

  const latestSelected = selectedCortes.length
    ? Math.max(...selectedCortes)
    : availableCortes[availableCortes.length - 1] ?? 0;

  const currCorte = availableCortes.includes(latestSelected)
    ? latestSelected
    : availableCortes[availableCortes.length - 1] ?? 0;

  const prevCandidates = availableCortes.filter((c) => c < currCorte);
  const prevCorte = prevCandidates.length ? prevCandidates[prevCandidates.length - 1] : 0;

  const currCorteRows = currCorte
    ? allFilteredRows.filter((r) => r.corte === currCorte)
    : [];
  const prevCorteRows = prevCorte
    ? allFilteredRows.filter((r) => r.corte === prevCorte)
    : [];

  const currAgg = aggregateIndicadoresByEjecutivo(currCorteRows);
  const prevAgg = aggregateIndicadoresByEjecutivo(prevCorteRows);
  const hasPrev = Boolean(prevCorte && prevAgg.length > 0);

  const currLabel = currCorte
    ? `Sem ${semanaByCorte.get(currCorte) ?? currCorte}`
    : '';
  const prevLabel = prevCorte
    ? `Sem ${semanaByCorte.get(prevCorte) ?? prevCorte}`
    : '';

  const summarize = (rows: IndicadorRow[]) => {
    const roster = rows.filter((r) => !isSinRoster(r));
    const ejecCount = roster.length;
    const sum = (fn: (r: IndicadorRow) => number) => rows.reduce((a, r) => a + fn(r), 0);
    const coloc = sum((r) => num(r.monto_colocacion_semanal) || num(r.desembolso));
    const saldo = sum((r) => num(r.saldo_total));
    const mora = sum((r) => num(r.mora_total));
    const clientes = sum((r) => num(r.clientes_vigentes));
    const creditos = sum((r) => num(r.num_creditos)) || clientes;
    const pe = sum((r) => num(r.pagos_esperados));
    const pr = sum((r) => num(r.pagos_recibidos));
    const cob = sum((r) => num(r.monto_recibido));
    const pagare = sum((r) => num(r.pagare));
    return {
      coloc,
      saldo,
      mora,
      pctMora: saldo > 0 ? mora / saldo : 0,
      clientes,
      creditos,
      pctNorm: pe > 0 ? pr / pe : 0,
      pe,
      cob,
      pagare,
      promEj: ejecCount > 0 ? pagare / ejecCount : 0,
    };
  };

  const cSum = summarize(currAgg);
  const pSum = summarize(prevAgg);
  const relPct = (curr: number, prev: number) =>
    hasPrev && prev > 0 ? ((curr - prev) / prev) * 100 : null;

  const kpiDeltas: KpiComparisonDeltas = {
    hasPrev,
    currLabel,
    prevLabel,
    colocPct: relPct(cSum.coloc, pSum.coloc),
    moraPctPp: hasPrev && pSum.saldo > 0 && cSum.saldo > 0 ? (cSum.pctMora - pSum.pctMora) * 100 : null,
    moraAmtDiff: hasPrev ? cSum.mora - pSum.mora : null,
    creditosDiff: hasPrev ? cSum.creditos - pSum.creditos : null,
    creditosPct: relPct(cSum.creditos, pSum.creditos),
    normPp: hasPrev && pSum.pe > 0 && cSum.pe > 0 ? (cSum.pctNorm - pSum.pctNorm) * 100 : null,
    pagarePct: relPct(cSum.pagare, pSum.pagare),
    cobranzaPct: relPct(cSum.cob, pSum.cob),
    clientesPct: relPct(cSum.clientes, pSum.clientes),
    promEjPct: relPct(cSum.promEj, pSum.promEj),
  };

  const currRosterMap = new Map<string, IndicadorRow>();
  currAgg.filter((r) => !isSinRoster(r)).forEach((r) => currRosterMap.set(personKey(r.ejecutivo), r));

  const prevRosterMap = new Map<string, IndicadorRow>();
  prevAgg.filter((r) => !isSinRoster(r)).forEach((r) => prevRosterMap.set(personKey(r.ejecutivo), r));

  const execMap = new Map<string, ExecVariation>();
  const allEval: ExecVariation[] = [];

  for (const r of rosterAggRows) {
    const key = personKey(r.ejecutivo);
    const currSnap = currRosterMap.get(key) || r;
    const prev = hasPrev ? prevRosterMap.get(key) : undefined;

    const currNorm = currSnap.pct_normalidad;
    const prevNorm = prev ? prev.pct_normalidad : null;
    const normDeltaPp =
      currNorm !== null &&
      prevNorm !== null &&
      num(currSnap.pagos_esperados) >= 1 &&
      num(prev?.pagos_esperados) >= 1
        ? (currNorm - prevNorm) * 100
        : null;

    const currMoraPct = num(currSnap.saldo_total) > 0 ? num(currSnap.mora_total) / num(currSnap.saldo_total) : 0;
    const prevMoraPct =
      prev && num(prev.saldo_total) > 0 ? num(prev.mora_total) / num(prev.saldo_total) : null;
    const moraPctDeltaPp = prevMoraPct !== null ? (currMoraPct - prevMoraPct) * 100 : null;

    const currMoraAmt = num(currSnap.mora_total);
    const prevMoraAmt = prev ? num(prev.mora_total) : null;
    const moraAmtDelta = prevMoraAmt !== null ? currMoraAmt - prevMoraAmt : null;

    // Evaluate overall risk against the row shown in table/ranking (r) + week-over-week movement
    const displayNorm = r.pct_normalidad;
    const displayMoraPct = num(r.saldo_total) > 0 ? num(r.mora_total) / num(r.saldo_total) : 0;

    const isLowNorm = displayNorm !== null && displayNorm < SEMAFORO.amarillo;
    const isHighMora = displayMoraPct >= HIGH_MORA_THRESHOLD;
    const isNormDrop = normDeltaPp !== null && normDeltaPp <= MIN_NORM_DROP_PP;
    const isMoraUp = moraPctDeltaPp !== null && moraPctDeltaPp >= MIN_MORA_SPIKE_PP;
    const isRisk = isLowNorm || isHighMora || isNormDrop || isMoraUp;

    const reasons: string[] = [];
    if (isLowNorm) reasons.push('< 90% normalidad');
    if (isNormDrop && normDeltaPp !== null) reasons.push(`Bajó ${Math.abs(normDeltaPp).toFixed(1)} pp`);
    if (isMoraUp && moraPctDeltaPp !== null) reasons.push(`Mora +${moraPctDeltaPp.toFixed(1)} pp`);
    else if (isHighMora) reasons.push(`Mora ${(displayMoraPct * 100).toFixed(1)}%`);

    const item: ExecVariation = {
      key,
      ejecutivo: r.ejecutivo,
      region: r.region,
      agencia: r.agencia,
      currNorm: displayNorm,
      prevNorm,
      normDeltaPp,
      currMoraPct: displayMoraPct,
      prevMoraPct,
      moraPctDeltaPp,
      currMoraAmt,
      prevMoraAmt,
      moraAmtDelta,
      isLowNorm,
      isHighMora,
      isNormDrop,
      isMoraUp,
      isRisk,
      reasons,
    };
    execMap.set(key, item);
    allEval.push(item);
  }

  const riskItems = allEval.filter((x) => x.isRisk);
  const lowNormItems = allEval
    .filter((x) => x.isLowNorm)
    .sort((a, b) => (a.currNorm ?? 1) - (b.currNorm ?? 1));
  const normDropItems = allEval
    .filter((x) => x.isNormDrop)
    .sort((a, b) => (a.normDeltaPp ?? 0) - (b.normDeltaPp ?? 0));
  const moraUpItems = allEval
    .filter((x) => x.isMoraUp)
    .sort((a, b) => (b.moraPctDeltaPp ?? 0) - (a.moraPctDeltaPp ?? 0));

  return {
    kpiDeltas,
    prevAggRows: prevAgg,
    execMap,
    riskCount: riskItems.length,
    lowNormCount: lowNormItems.length,
    normDropCount: normDropItems.length,
    moraUpCount: moraUpItems.length,
    topLowNorm: lowNormItems.slice(0, 4),
    topNormDrops: normDropItems.slice(0, 4),
    topMoraSpikes: moraUpItems.slice(0, 4),
  };
}

export function matchesRiskFilter(
  ev: ExecVariation | undefined,
  mode: RiskFilterMode
): boolean {
  if (mode === 'all') return true;
  if (!ev) return false;
  if (mode === 'risk') return ev.isRisk;
  if (mode === 'norm_drop') return ev.isNormDrop || (ev.normDeltaPp !== null && ev.normDeltaPp <= -0.3);
  if (mode === 'mora_up') return ev.isMoraUp || (ev.moraPctDeltaPp !== null && ev.moraPctDeltaPp >= 0.2);
  return true;
}
