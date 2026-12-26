import { uniqBy } from 'lodash';

import { isDateTime, type RawTimeRange, store } from '@grafana/data';

const LOCAL_STORAGE_KEY = 'grafana.dashboard.timepicker.history';
const MAX_HISTORY_ITEMS = 4;

interface TimePickerHistoryItem {
  from: string;
  to: string;
}

export function subscribeToTimePickerHistory(listener: () => void) {
  return store.subscribe(LOCAL_STORAGE_KEY, listener);
}

export function getTimePickerHistorySnapshot(): string | undefined {
  return store.get(LOCAL_STORAGE_KEY);
}

export function readTimePickerHistory(snapshot: string | undefined): TimePickerHistoryItem[] {
  if (!snapshot) {
    return [];
  }

  try {
    const values: unknown = JSON.parse(snapshot);
    return Array.isArray(values) ? values.filter(isHistoryItem) : [];
  } catch {
    return [];
  }
}

// A clipboard payload may contain arbitrary strings. Only record two parsed, absolute endpoints.
export function recordPastedTimeRange(range: RawTimeRange) {
  const { from, to } = range;
  if (isDateTime(from) && from.isValid() && isDateTime(to) && to.isValid()) {
    appendToTimePickerHistory(range);
  }
}

export function appendToTimePickerHistory({ from, to }: RawTimeRange) {
  if (!isDateTime(from) && !isDateTime(to)) {
    return;
  }

  const item = {
    from: isDateTime(from) ? from.toISOString() : from,
    to: isDateTime(to) ? to.toISOString() : to,
  };
  if (!isHistoryItem(item)) {
    return;
  }

  const snapshot = getTimePickerHistorySnapshot();
  const history = readTimePickerHistory(snapshot);
  const next = uniqBy([item, ...history], (v) => v.from + v.to).slice(0, MAX_HISTORY_ITEMS);
  const serialized = JSON.stringify(next);
  if (serialized !== snapshot) {
    store.set(LOCAL_STORAGE_KEY, serialized);
  }
}

function isHistoryItem(value: unknown): value is TimePickerHistoryItem {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.keys(value).length === 2 &&
    'from' in value &&
    'to' in value &&
    typeof value.from === 'string' &&
    typeof value.to === 'string'
  );
}
