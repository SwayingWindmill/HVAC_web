import { formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { formatCelsius as celsius } from '../optimization-model';

export interface RangeTrackMarker {
  readonly value: number;
  readonly label: string;
  readonly emphasis?: boolean;
}

/** A temperature scale with its allowed band shaded and the current and proposed values marked. */
export function RangeTrack({ label, axis, band, bandLabel, markers }: {
  readonly label: string;
  readonly axis: readonly [number, number];
  readonly band: readonly [number, number];
  readonly bandLabel: string;
  readonly markers: readonly RangeTrackMarker[];
}) {
  const at = (value: number) => `${((Math.min(axis[1], Math.max(axis[0], value)) - axis[0]) / (axis[1] - axis[0])) * 100}%`;
  const summary = `${label}：${bandLabel} ${celsius(band[0])}–${celsius(band[1])}，${markers.map((marker) => `${marker.label} ${celsius(marker.value)}`).join('，')}`;
  return (
    <figure className="relative h-[68px] min-w-0 flex-1" aria-label={summary}>
      <div className="absolute top-[22px] h-2 w-full rounded-full bg-muted" aria-hidden="true" />
      <div className="absolute top-[22px] h-2 rounded-full bg-primary/20" style={{ left: at(band[0]), width: `calc(${at(band[1])} - ${at(band[0])})` }} aria-hidden="true" />
      {/* The proposal is labelled above the track and the present value below, so close values never collide. */}
      {markers.map((marker) => (
        <div
          key={marker.label}
          className={cn('absolute flex -translate-x-1/2 items-center', marker.emphasis ? 'top-0 flex-col' : 'top-[18px] flex-col-reverse')}
          style={{ left: at(marker.value) }}
          aria-hidden="true"
        >
          <span className={cn('text-micro whitespace-nowrap', marker.emphasis ? 'font-semibold text-primary' : 'font-normal text-muted-foreground')}>
            {marker.label} {formatDecimal(marker.value, 1)}
          </span>
          <span className={cn('size-3.5 rounded-full border-2 border-card shadow-sm', marker.emphasis ? 'mt-0.5 bg-primary' : 'mb-0.5 bg-muted-foreground')} />
        </div>
      ))}
      <div className="absolute inset-x-0 top-[52px] flex justify-between text-micro font-normal text-subtle-foreground tabular-nums" aria-hidden="true">
        <span>{axis[0]}</span>
        <span>{bandLabel} {formatDecimal(band[0], 0)}–{formatDecimal(band[1], 0)}</span>
        <span>{axis[1]} °C</span>
      </div>
    </figure>
  );
}
