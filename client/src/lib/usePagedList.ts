import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type Page } from '../api';

const withPage = (path: string, page: number) => `${path}${path.includes('?') ? '&' : '?'}page=${page}`;

/**
 * Loads a paged list: the first page on mount or when `path` changes, then one more page per
 * `loadMore`. `reload` starts again from page 1, which also drops items a decision just cleared.
 */
export function usePagedList<T, Extra extends object = object>(path: string) {
  const [items, setItems] = useState<T[] | null>(null);
  // Anything else the first page returned, such as the choices for a filter.
  const [extra, setExtra] = useState<Extra | null>(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  const fetchPage = useCallback((n: number) => api<Page<T> & Extra>(withPage(path, n)), [path]);

  const reload = useCallback(async () => {
    setError('');
    try {
      const res = await fetchPage(1);
      const { items: first, page: _page, hasMore: _hasMore, ...rest } = res;
      setItems(first);
      setExtra(rest as unknown as Extra);
      setPage(1);
      setHasMore(res.hasMore);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load this list.');
    }
  }, [fetchPage]);

  useEffect(() => {
    setItems(null);
    void reload();
  }, [reload]);

  /** Brings the newest items to the top and keeps every page already loaded. */
  const refresh = useCallback(async () => {
    try {
      const res = await fetchPage(1);
      const newest = new Set(res.items.map((item) => (item as { id?: string }).id));
      setItems((current) => [...res.items, ...(current ?? []).filter((item) => !newest.has((item as { id?: string }).id))]);
      setHasMore((current) => current || res.hasMore);
    } catch {
      // The list on screen is still right, only a little old; the next refresh catches up.
    }
  }, [fetchPage]);

  const loadMore = useCallback(async () => {
    setLoadingMore(true);
    setError('');
    try {
      const res = await fetchPage(page + 1);
      // Items can shift between pages after a decision elsewhere, so the same id is never shown twice.
      setItems((current) => {
        const seen = new Set((current ?? []).map((item) => (item as { id?: string }).id));
        return [...(current ?? []), ...res.items.filter((item) => !seen.has((item as { id?: string }).id))];
      });
      setPage(res.page);
      setHasMore(res.hasMore);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load more.');
    } finally {
      setLoadingMore(false);
    }
  }, [fetchPage, page]);

  return { items, extra, hasMore, loadingMore, loadMore, reload, refresh, error, setError };
}
