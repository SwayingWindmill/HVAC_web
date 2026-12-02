import { getRouteApi, useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, Printer } from 'lucide-react';
import { useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { PeriodTabs, type PeriodOption } from '@/components/ui/period-tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { energyQueryNow, wallTime } from '@/lib/site-time';
import { recentMonths, reportWindow } from '../report-model';
import { MonthlyReport, periodRange } from './MonthlyReport';
import { monthLabel } from './ReportParts';
import { YearlyReport } from './YearlyReport';

const siteRoute = getRouteApi('/_app/_site');

type ReportView = 'month' | 'year';
const VIEWS: readonly PeriodOption<ReportView>[] = [{ value: 'month', label: '月报' }, { value: 'year', label: '年报' }];


/**
 * The report answers one question (DESIGN.md §5.3, 分析): how did the plant do this month (or year) against the
 * one before? A summary card says it in one sentence with the numbers behind it; the calendar shows where the
 * energy went, cost and savings sit beside it, then efficiency, operations and findings. The page prints as the PDF.
 */
export function ReportWorkspace() {
  const { site } = siteRoute.useRouteContext();
  const search = useSearch({ from: '/_app/_site/reports' });
  const navigate = useNavigate({ from: '/reports' });
  const now = useMemo(() => energyQueryNow(site.timezone), [site.timezone]);
  const view: ReportView = search.view ?? 'month';
  const months = useMemo(() => recentMonths(now, site.timezone), [now, site.timezone]);
  const month = search.month && months.includes(search.month) ? search.month : months[0];
  const currentYear = wallTime(now, site.timezone).year;
  const years = [currentYear, currentYear - 1, currentYear - 2];
  const year = search.year && years.includes(search.year) ? search.year : currentYear;
  const span = useMemo(() => reportWindow(month, now, site.timezone), [month, now, site.timezone]);
  const monthIndex = months.indexOf(month);

  const handlePrint = () => {
    const previousTitle = document.title;
    document.title = view === 'year'
      ? `${site.displayName} - ${year} 年能源报告`
      : `${site.displayName} - ${monthLabel(month)}能源报告`;
    try {
      globalThis.print();
    } finally {
      document.title = previousTitle;
    }
  };

  const actions = (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <PeriodTabs aria-label="报告周期" options={VIEWS} value={view} onValueChange={(value) => void navigate({ search: (previous) => ({ ...previous, view: value }), replace: true })} />
      {view === 'month' ? (
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="上一个月"
            disabled={monthIndex === months.length - 1}
            onClick={() => void navigate({ search: (previous) => ({ ...previous, month: months[monthIndex + 1] }), replace: true })}
          >
            <ChevronLeft />
          </Button>
          <Select value={month} onValueChange={(value) => void navigate({ search: (previous) => ({ ...previous, month: value }), replace: true })}>
            <SelectTrigger className="h-8 w-36" aria-label="报告月份"><SelectValue /></SelectTrigger>
            <SelectContent>{months.map((option) => <SelectItem key={option} value={option}>{monthLabel(option)}</SelectItem>)}</SelectContent>
          </Select>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="下一个月"
            disabled={monthIndex === 0}
            onClick={() => void navigate({ search: (previous) => ({ ...previous, month: months[monthIndex - 1] }), replace: true })}
          >
            <ChevronRight />
          </Button>
        </div>
      ) : (
        <Select value={String(year)} onValueChange={(value) => void navigate({ search: (previous) => ({ ...previous, year: Number(value) }), replace: true })}>
          <SelectTrigger className="h-8 w-28" aria-label="报告年份"><SelectValue /></SelectTrigger>
          <SelectContent>{years.map((option) => <SelectItem key={option} value={String(option)}>{option} 年</SelectItem>)}</SelectContent>
        </Select>
      )}
      <Button variant="outline" size="sm" onClick={handlePrint}>
        <Printer data-icon="inline-start" />
        导出 PDF
      </Button>
    </div>
  );

  if (view === 'year') {
    return (
      <YearlyReport
        key={year}
        year={year}
        now={now}
        header={{ title: '报告', description: `${site.displayName} · ${year} 年冷站能源报告`, actions }}
      />
    );
  }
  return (
    <MonthlyReport
      key={month}
      month={month}
      span={span}
      header={{ title: '报告', description: `${site.displayName} · ${monthLabel(month)}冷站能源报告 · ${periodRange(span, site.timezone).text}`, actions }}
    />
  );
}
