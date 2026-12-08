import { useEffect, useRef } from 'react';
import { subscribeDb, type DbChangeEvent, type DbTable } from '@/db/eventBus';

export function useDbSubscription(
  tables: DbTable[],
  onChange: (event: DbChangeEvent) => void
): void {
  const callbackRef = useRef(onChange);
  callbackRef.current = onChange;

  const tablesKey = tables.join(',');

  useEffect(() => {
    const tableList = tablesKey
      .split(',')
      .filter((t): t is DbTable => t.length > 0);
    if (tableList.length === 0) return;

    return subscribeDb(tableList, (event) => {
      callbackRef.current(event);
    });
  }, [tablesKey]);
}
