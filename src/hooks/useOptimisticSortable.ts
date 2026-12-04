import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable';

/**
 * Shared accessible optimistic sorting hook for BlockStack & SetlistDetailPage:
 * - Single PointerSensor (distance constraint) + KeyboardSensor (sortableKeyboardCoordinates)
 * - Zero redundant TouchSensor
 * - Exposes activeDragId/activeDragItem for crisp <DragOverlay> rendering
 */
export function useOptimisticSortable<T extends { id: string }>(
  items: T[],
  resetKey: string,
  onCommitOrder: (orderedIds: string[]) => Promise<void>,
  onError?: (err: unknown) => void,
) {
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);

  useEffect(() => {
    setOptimisticOrder(null);
  }, [resetKey, items]);

  const orderedItems = useMemo<T[]>(() => {
    if (!optimisticOrder) return items;
    const byId = new Map(items.map((item) => [item.id, item]));
    const next: T[] = [];
    const seen = new Set<string>();
    for (const id of optimisticOrder) {
      const item = byId.get(id);
      if (item && !seen.has(id)) {
        next.push(item);
        seen.add(id);
      }
    }
    for (const item of items) {
      if (!seen.has(item.id)) next.push(item);
    }
    return next;
  }, [items, optimisticOrder]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveDragId(String(event.active.id));
  }, []);

  const handleDragCancel = useCallback(() => {
    setActiveDragId(null);
  }, []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setActiveDragId(null);
      const { active, over } = event;
      if (!over || active.id === over.id) return;

      const ids = orderedItems.map((i) => i.id);
      const oldIndex = ids.indexOf(String(active.id));
      const newIndex = ids.indexOf(String(over.id));
      if (oldIndex === -1 || newIndex === -1) return;

      const nextIds = arrayMove(ids, oldIndex, newIndex);
      setOptimisticOrder(nextIds);
      void onCommitOrder(nextIds).catch((err) => {
        setOptimisticOrder(null);
        onError?.(err);
      });
    },
    [orderedItems, onCommitOrder, onError],
  );

  const activeDragItem = useMemo(
    () => (activeDragId ? orderedItems.find((i) => i.id === activeDragId) ?? null : null),
    [activeDragId, orderedItems],
  );

  return {
    orderedItems,
    sensors,
    activeDragId,
    activeDragItem,
    handleDragStart,
    handleDragEnd,
    handleDragCancel,
  };
}
