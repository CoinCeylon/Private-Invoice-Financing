/** Publish the pending promise synchronously so concurrent callers share one initialization. */
export function getOrStart<K, V>(sessions: Map<K, Promise<V>>, key: K, start: () => Promise<V>): Promise<V> {
  let pending = sessions.get(key);
  if (!pending) {
    pending = Promise.resolve().then(start);
    sessions.set(key, pending);
  }
  return pending;
}
