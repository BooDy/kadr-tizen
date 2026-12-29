import { memo, useCallback } from 'react';
import { DenseListWidgetNode, CardViewModel } from '../../types/ast';
import { useFocusable } from '../../navigation/useFocusable';
import { Film, Heart, Star } from 'lucide-react';

export interface DenseListWidgetProps {
  widget: DenseListWidgetNode;
  serverUrl: string;
  onSelectItem: (itemId: number) => void;
  autoFocusFirstItem?: boolean;
}

function formatImageUrl(serverUrl: string, path?: string): string | undefined {
  if (!path) return undefined;
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  const cleanServer = serverUrl.replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${cleanServer}${cleanPath}`;
}

function formatDuration(seconds?: number): string | null {
  if (!seconds || seconds <= 0) return null;
  const totalMins = Math.round(seconds / 60);
  if (totalMins < 60) return `${totalMins}m`;
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

interface DenseListRowProps {
  widgetId: string;
  item: CardViewModel;
  index: number;
  serverUrl: string;
  autoFocus?: boolean;
  onSelectItem: (itemId: number) => void;
}

const DenseListRow = memo(function DenseListRow({
  widgetId,
  item,
  index,
  serverUrl,
  autoFocus = false,
  onSelectItem,
}: DenseListRowProps) {
  const handleSelect = useCallback(() => {
    onSelectItem(item.id);
  }, [onSelectItem, item.id]);

  const { ref, isFocused } = useFocusable<HTMLButtonElement>({
    id: `dense-${widgetId}-${item.id}`,
    groupId: widgetId,
    order: index + 1,
    autoFocus,
    onEnter: handleSelect,
  });

  const thumbUrl = formatImageUrl(serverUrl, item.poster_url || item.backdrop_url);
  const durationLabel = formatDuration(item.duration_seconds);
  const progressPct =
    typeof item.playback_progress === 'number' && item.playback_progress > 0
      ? Math.min(100, Math.round(item.playback_progress * 100))
      : 0;

  return (
    <button
      ref={ref}
      id={`dense-${widgetId}-${item.id}`}
      type="button"
      tabIndex={-1}
      data-focused={isFocused ? 'true' : 'false'}
      data-testid={`dense-row-${item.id}`}
      onClick={handleSelect}
      className={`w-full flex items-center justify-between px-5 py-3.5 rounded-2xl text-left outline-none select-none cursor-pointer transition-transform duration-100 ${
        isFocused
          ? 'tv-focus-ring bg-[#3d1c10] border-2 border-[#FF6B00] ring-2 ring-[#FFB800] text-white scale-[1.01] z-10'
          : 'bg-[#1c0909]/90 border-2 border-[rgba(245,229,229,0.08)] text-[#F5E5E5] scale-100'
      }`}
      style={{ marginBottom: '12px' }}
    >
      <div className="flex items-center min-w-0 flex-1">
        <div
          className="w-12 h-16 rounded-lg overflow-hidden bg-[#120404] shrink-0 flex items-center justify-center relative"
          style={{ marginRight: '16px' }}
        >
          {thumbUrl ? (
            <img
              src={thumbUrl}
              alt={item.title}
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover"
            />
          ) : (
            <Film className="w-6 h-6 text-[#5C3C3C]" />
          )}
          {progressPct > 0 && (
            <div className="absolute bottom-0 left-0 right-0 h-1 bg-[#0d0e15]">
              <div className="h-full bg-[#FF6B00]" style={{ width: `${progressPct}%` }} />
            </div>
          )}
        </div>

        <div className="flex flex-col min-w-0 flex-1">
          <div className="flex items-center min-w-0">
            <span
              className={`text-xl font-bold truncate ${
                isFocused ? 'text-white' : 'text-[#F5E5E5]'
              }`}
            >
              {item.title}
            </span>
            {item.is_favorite && (
              <Heart
                className="w-4 h-4 text-[#FF6B00] fill-[#FF6B00] shrink-0"
                style={{ marginLeft: '10px' }}
              />
            )}
          </div>
          <div className="flex items-center text-sm text-[#a88e8e] mt-0.5 truncate">
            {item.subtitle && <span style={{ marginRight: '12px' }}>{item.subtitle}</span>}
            {item.release_year && !item.subtitle?.includes(String(item.release_year)) && (
              <span style={{ marginRight: '12px' }}>{item.release_year}</span>
            )}
            {durationLabel && <span>{durationLabel}</span>}
          </div>
        </div>
      </div>

      <div className="flex items-center shrink-0" style={{ marginLeft: '16px' }}>
        {typeof item.rating === 'number' && item.rating > 0 && (
          <span
            className="inline-flex items-center text-sm font-bold text-[#FFB800]"
            style={{ marginRight: '12px' }}
          >
            <Star className="w-4 h-4 fill-[#FFB800]" style={{ marginRight: '4px' }} />
            {item.rating.toFixed(1)}
          </span>
        )}
        {item.badge && (
          <span className="px-2.5 py-0.5 rounded bg-[#0d0e15]/90 text-xs font-bold text-[#FFB800] border border-[rgba(255,184,0,0.35)]">
            {item.badge}
          </span>
        )}
      </div>
    </button>
  );
});

export function DenseListWidget({
  widget,
  serverUrl,
  onSelectItem,
  autoFocusFirstItem = false,
}: DenseListWidgetProps) {
  const items = widget.items || [];
  if (items.length === 0) return null;

  return (
    <section className="w-full px-12 mb-10" data-testid={`dense-list-widget-${widget.id}`}>
      <div className="flex items-baseline justify-between mb-4">
        <h2 className="text-2xl font-bold text-[#F5E5E5]">{widget.title}</h2>
        {typeof widget.total_count === 'number' && widget.total_count > 0 && (
          <span className="text-sm font-semibold text-[#8a6a6a]">
            {widget.total_count} items
          </span>
        )}
      </div>
      <div className="flex flex-col">
        {items.map((item, idx) => (
          <DenseListRow
            key={item.id}
            widgetId={widget.id}
            item={item}
            index={idx}
            serverUrl={serverUrl}
            autoFocus={autoFocusFirstItem && idx === 0}
            onSelectItem={onSelectItem}
          />
        ))}
      </div>
    </section>
  );
}
