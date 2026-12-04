import React, { useMemo, useState } from 'react';
import { Braces } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useIndexer } from '../utils/indexer';

interface SymbolFrequencyChartProps {
  language?: 'cs' | 'en';
}

export const SymbolFrequencyChart: React.FC<SymbolFrequencyChartProps> = ({
  language = 'en',
}) => {
  const { symbolFrequency, fileSymbolDensity, stats } = useIndexer();
  const [viewMode, setViewMode] = useState<'kind' | 'file'>('kind');

  const activeKindBuckets = useMemo(
    () => symbolFrequency.filter((b) => b.count > 0),
    [symbolFrequency]
  );

  const methodCount = useMemo(
    () => symbolFrequency.find((b) => b.kind === 'method')?.count ?? 0,
    [symbolFrequency]
  );

  const jsdocCount = useMemo(
    () => symbolFrequency.find((b) => b.kind === 'jsdoc')?.count ?? 0,
    [symbolFrequency]
  );

  const fileChartRows = useMemo(
    () =>
      fileSymbolDensity.map((f) => ({
        file: f.path.split('/').slice(-2).join('/'),
        fullPath: f.path,
        exportedSymbols: f.exportedSymbols,
        internalSymbols: Math.max(0, f.totalSymbols - f.exportedSymbols),
        methodsAndJsDoc: f.methods + f.jsdoc,
        totalSymbols: f.totalSymbols,
      })),
    [fileSymbolDensity]
  );

  return (
    <div
      data-testid="symbol-frequency-chart"
      className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
            <Braces className="w-3.5 h-3.5 text-sky-500" />
            {language === 'cs'
              ? 'Frekvence indexovaných symbolů (JSDoc, metody, třídy)'
              : 'Indexed Symbol Frequency (Functions, Methods, Classes & JSDoc)'}
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {stats.fileCount} files · {stats.symbolCount} symbols ({stats.exportedSymbolCount} exported · {methodCount} class methods · {jsdocCount} JSDoc)
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[11px] shrink-0">
          <button
            type="button"
            onClick={() => setViewMode('kind')}
            className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap ${
              viewMode === 'kind'
                ? 'bg-sky-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            By Kind
          </button>
          <button
            type="button"
            onClick={() => setViewMode('file')}
            className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap ${
              viewMode === 'file'
                ? 'bg-sky-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            By File
          </button>
        </div>
      </div>

      {viewMode === 'kind' ? (
        activeKindBuckets.length === 0 ? (
          <div className="h-56 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
            No indexed symbols detected yet. Open Agent Sandbox or click Re-index.
          </div>
        ) : (
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={activeKindBuckets}
                margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: '#94a3b8' }}
                  interval={0}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: '#94a3b8' }}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    borderRadius: '8px',
                    fontSize: '12px',
                    color: '#f1f5f9',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Bar
                  dataKey="exportedCount"
                  name="Exported"
                  stackId="symbols"
                  fill="#0ea5e9"
                  radius={[0, 0, 0, 0]}
                />
                <Bar
                  dataKey="internalCount"
                  name="Internal / Member"
                  stackId="symbols"
                  fill="#8b5cf6"
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )
      ) : fileChartRows.length === 0 ? (
        <div className="h-56 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
          No indexed files available yet.
        </div>
      ) : (
        <div className="h-60 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={fileChartRows}
              margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
              <XAxis dataKey="file" tick={{ fontSize: 11, fill: '#94a3b8' }} interval={0} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0f172a',
                  borderColor: '#334155',
                  borderRadius: '8px',
                  fontSize: '12px',
                  color: '#f1f5f9',
                }}
              />
              <Legend wrapperStyle={{ fontSize: '11px' }} />
              <Bar
                dataKey="exportedSymbols"
                name="Exported"
                stackId="fileSyms"
                fill="#10b981"
              />
              <Bar
                dataKey="internalSymbols"
                name="Internal / Member"
                stackId="fileSyms"
                fill="#f59e0b"
                radius={[4, 4, 0, 0]}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
};
