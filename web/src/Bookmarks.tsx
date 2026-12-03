import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  FAVORITE_FILTER_VALUE,
  SEARCH_MAX_LENGTH,
  TAG_SEPARATOR,
  type Bookmark,
  type BookmarkUpdate,
  type ListBookmarksQuery,
  type NewBookmark,
  type ValidationError,
} from "../../contracts/types";
import { foldAscii, matchesSearch } from "./search";

type FieldErrors = ValidationError["error"]["fields"];

// Splitting is the only client-side processing (bookmark-tags D20); the server trims again, dedupes and validates.
const parseTags = (value: string) =>
  value
    .split(TAG_SEPARATOR)
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");

// Matches the server's filter: case-insensitive for ASCII letters only (bookmark-tags D18).
const sameTag = (a: string, b: string) => foldAscii(a) === foldAscii(b);

// `search` is the trimmed query; "" means no search.
type ListFilters = { tag: string | null; favoritesOnly: boolean; search: string };

// Search runs 300 ms after the last change to the search box (search D18).
const SEARCH_DEBOUNCE_MS = 300;

// Builds the exact URLs `/bookmarks`, `?tag=…`, `?favorite=true` and `?tag=…&favorite=true`, with
// `search=…` appended last when a search is set (without one the URL is unchanged, AC58). Values use
// encodeURIComponent, not URLSearchParams, which would encode a space as `+` (AC41).
function listUrl({ tag, favoritesOnly, search }: ListFilters) {
  const query: ListBookmarksQuery = {
    tag: tag ?? undefined,
    favorite: favoritesOnly ? FAVORITE_FILTER_VALUE : undefined,
    search: search !== "" ? search : undefined,
  };
  const params: string[] = [];
  if (query.tag !== undefined) params.push(`tag=${encodeURIComponent(query.tag)}`);
  if (query.favorite) params.push(`favorite=${query.favorite}`);
  if (query.search !== undefined) params.push(`search=${encodeURIComponent(query.search)}`);
  return params.length === 0 ? "/bookmarks" : `/bookmarks?${params.join("&")}`;
}

export function Bookmarks() {
  const [bookmarks, setBookmarks] = useState<Bookmark[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // A set, not a single id: each star is disabled only while its own request is in flight (AC19).
  const [favoritingIds, setFavoritingIds] = useState<ReadonlySet<number>>(new Set());
  const [favoriteError, setFavoriteError] = useState<string | null>(null);
  // Component state only, so a reload always starts unfiltered (bookmark-tags D9, AC43).
  const [activeTag, setActiveTag] = useState<string | null>(null);
  // Also component state only, so a reload always shows the full list (favorites D9, AC33).
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  // Component state only, so a reload starts with an empty search (search D10, AC42). `searchText` is the raw
  // input value; `appliedSearch` is the trimmed query of the latest list request ("" = no search), so
  // status text describes the list being shown, never what is still being typed.
  const [searchText, setSearchText] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");

  // Read after an await (in handleSubmit, and after the star's PATCH in handleFavorite,
  // applyFavoriteResult and removeStarredRow), where the closure's state may be stale. activeTagRef and
  // favoritesOnlyRef are also read by requestSearch, which runs from the debounce timer.
  const bookmarksRef = useRef(bookmarks);
  bookmarksRef.current = bookmarks;
  const activeTagRef = useRef(activeTag);
  activeTagRef.current = activeTag;
  const favoritesOnlyRef = useRef(favoritesOnly);
  favoritesOnlyRef.current = favoritesOnly;
  // Also set directly in the search handlers, so code running before the next render (the debounce
  // timer, filterBy) sees the latest value.
  const searchTextRef = useRef(searchText);
  searchTextRef.current = searchText;
  // The search of the latest list request, and whether that request failed (search D12, D24). Written only by
  // loadList; read by requestSearch, which runs from a timer where state would be stale.
  const appliedSearchRef = useRef("");
  const lastLoadFailedRef = useRef(false);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Only the latest list request may update the list; earlier responses are dropped as stale.
  // loadList also records which search the latest request is for, so no caller can forget it.
  const latestRequest = useRef(0);
  const loadList = useCallback((filters: ListFilters) => {
    const request = ++latestRequest.current;
    appliedSearchRef.current = filters.search;
    setAppliedSearch(filters.search);
    lastLoadFailedRef.current = false;
    setBookmarks(null);
    setLoadError(null);
    fetch(listUrl(filters))
      .then((res) => {
        if (!res.ok) throw new Error(`Request failed (${res.status})`);
        return res.json() as Promise<Bookmark[]>;
      })
      .then((list) => {
        if (request !== latestRequest.current) return;
        lastLoadFailedRef.current = false;
        setBookmarks(list);
      })
      .catch((err: Error) => {
        if (request !== latestRequest.current) return;
        lastLoadFailedRef.current = true;
        setLoadError(err.message);
      });
  }, []);

  useEffect(() => {
    loadList({ tag: null, favoritesOnly: false, search: "" });
    return () => {
      latestRequest.current++;
      if (searchTimer.current !== null) clearTimeout(searchTimer.current);
    };
  }, [loadList]);

  function cancelPendingSearch() {
    if (searchTimer.current !== null) clearTimeout(searchTimer.current);
    searchTimer.current = null;
  }

  // The current trimmed value of the search box. Any list load other than a search change uses it, and
  // cancels the pending debounce, so the list always matches what the box shows (search D25).
  function currentSearch() {
    cancelPendingSearch();
    return searchTextRef.current.trim();
  }

  // Sends a list request for `trimmed` with the current filters, unless it is the search already
  // requested and that request did not fail (search D12, D24). Reads only refs: it runs from the debounce timer.
  function requestSearch(trimmed: string) {
    if (trimmed === appliedSearchRef.current && !lastLoadFailedRef.current) return;
    loadList({ tag: activeTagRef.current, favoritesOnly: favoritesOnlyRef.current, search: trimmed });
  }

  function handleSearchChange(value: string) {
    searchTextRef.current = value;
    setSearchText(value);
    cancelPendingSearch();
    searchTimer.current = setTimeout(() => {
      searchTimer.current = null;
      requestSearch(searchTextRef.current.trim());
    }, SEARCH_DEBOUNCE_MS);
  }

  // Enter: search now; cancelling the timer keeps the 300 ms pause from sending it again (AC27).
  function handleSearchSubmit(event: FormEvent) {
    event.preventDefault();
    cancelPendingSearch();
    requestSearch(searchTextRef.current.trim());
  }

  // Escape and "Clear search" (AC34, AC35): empty the box and load the list without a search at once.
  function clearSearch() {
    cancelPendingSearch();
    searchTextRef.current = "";
    setSearchText("");
    requestSearch("");
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Escape during IME composition cancels the composition, not the search.
    if (event.key !== "Escape" || event.nativeEvent.isComposing || searchTextRef.current === "") return;
    // Browsers clear a type="search" input on Escape themselves and fire an extra input event, which
    // would start a second, debounced request.
    event.preventDefault();
    clearSearch();
  }

  // The clicked button unmounts, so focus moves to the search input, which stays rendered (search D15).
  function handleClearSearchClick() {
    clearSearch();
    searchInputRef.current?.focus();
  }

  // Sets both filters and loads the matching list. The ref is read (not the closure) so the default
  // always reflects the latest toggle, even before the next render.
  function filterBy(tag: string | null, favorites = favoritesOnlyRef.current) {
    setActiveTag(tag);
    setFavoritesOnly(favorites);
    loadList({ tag, favoritesOnly: favorites, search: currentSearch() });
  }

  // favorites D5: changes only the favorites view; the tag filter stays. The button is not unmounted, so focus
  // stays on it.
  function toggleFavoritesOnly() {
    filterBy(activeTagRef.current, !favoritesOnlyRef.current);
  }

  // A tag click or "Clear filter" (favorites D5: clears only the tag) unmounts the focused button, so move focus
  // to something that is rendered after the change: "Clear filter" (shown whenever a filter is set) or
  // the "Saved" heading.
  const clearFilterRef = useRef<HTMLButtonElement>(null);
  const savedHeadingRef = useRef<HTMLHeadingElement>(null);
  const pendingFocus = useRef<"clear" | "heading" | null>(null);
  useEffect(() => {
    if (pendingFocus.current === null) return;
    (pendingFocus.current === "clear" ? clearFilterRef : savedHeadingRef).current?.focus();
    pendingFocus.current = null;
  });

  function filterByAndFocus(tag: string | null) {
    pendingFocus.current = tag === null ? "heading" : "clear";
    filterBy(tag);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setFieldErrors({});
    setSubmitError(null);
    try {
      const res = await fetch("/bookmarks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, title, tags: parseTags(tags) } satisfies NewBookmark),
      });
      if (res.status === 400) {
        const body = (await res.json()) as ValidationError;
        setFieldErrors(body.error.fields);
        if (Object.keys(body.error.fields).length === 0) setSubmitError(body.error.message);
        return;
      }
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      const created = (await res.json()) as Bookmark;
      // Every filter is decided so that the new bookmark is visible in the resulting list.
      // Search (search D22, D25, D26): the active search is the current trimmed input, even if its debounce had
      // not fired yet (the pending one is cancelled). It stays only if the bookmark the server returned
      // matches it under the server's rules; otherwise the box is emptied (AC54, AC55).
      let search = currentSearch();
      if (search !== "" && !matchesSearch(created, search)) {
        searchTextRef.current = "";
        setSearchText("");
        search = "";
      }
      // Favorites (favorites D11): a new bookmark is never a favorite, so the view always turns off. A
      // "Favorites only" click made while the create was pending is intentionally undone here.
      // Tag (bookmark-tags D11, AC41, AC42): it stays only if the new bookmark has it (any case).
      const filter = activeTagRef.current;
      const tag = filter !== null && created.tags.some((t) => sameTag(t, filter)) ? filter : null;
      // Prepend only when the shown list is loaded and already has exactly these filters (AC41, AC54,
      // favorites AC39). Otherwise refetch with the new filters and let the response put the new bookmark
      // at the top: a favorites-only list, a list for a different search or tag, or one still loading or
      // failed would not show the right bookmarks.
      const unchanged =
        search === appliedSearchRef.current &&
        tag === filter &&
        !favoritesOnlyRef.current &&
        bookmarksRef.current !== null;
      if (unchanged) {
        setBookmarks((current) => current && [created, ...current.filter((b) => b.id !== created.id)]);
      } else {
        setActiveTag(tag);
        setFavoritesOnly(false);
        loadList({ tag, favoritesOnly: false, search });
      }
      setUrl("");
      setTitle("");
      setTags("");
    } catch (err) {
      setSubmitError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(bookmark: Bookmark) {
    if (!window.confirm(`Delete "${bookmark.title}"?`)) return;
    setDeletingId(bookmark.id);
    setDeleteError(null);
    try {
      const res = await fetch(`/bookmarks/${bookmark.id}`, { method: "DELETE" });
      // 404 means it is already gone, so drop it from the list either way.
      if (!res.ok && res.status !== 404) throw new Error(`Request failed (${res.status})`);
      // A null list is still loading (or failed); leave it so the loading text or error stays.
      setBookmarks((current) => current && current.filter((b) => b.id !== bookmark.id));
    } catch (err) {
      setDeleteError((err as Error).message);
    } finally {
      setDeletingId(null);
    }
  }

  // Drops a bookmark from the shown list after a star request (404, or an unmark in the favorites view).
  // If focus is still in that row (or was already lost to <body>, e.g. when the browser blurs the
  // disabled star), it would go with the row, so move it to the "Saved" heading. Focus the user moved
  // elsewhere is left alone, and nothing moves when the list is null (loading or failed), because no
  // row is removed then.
  function removeStarredRow(id: number, row: Element | null) {
    const active = document.activeElement;
    const focusInRow = active === null || active === document.body || (row?.contains(active) ?? false);
    if (focusInRow && bookmarksRef.current?.some((b) => b.id === id)) pendingFocus.current = "heading";
    setBookmarks((current) => current && current.filter((b) => b.id !== id));
  }

  // The one place a successful PATCH changes the shown list. Replaces the bookmark in place, so its
  // position and the count stay the same (AC17, AC18), except in the "Favorites only" view, where an
  // unmarked bookmark is removed; the view stays on, and the favorites empty state shows when it was
  // the last one (favorites D10, AC31).
  // Accepted race: the result is applied by id to whatever list is shown when it resolves, so a mark
  // that resolves after "Favorites only" was turned on can be missing from that view until the next
  // load. No refetch for this.
  function applyFavoriteResult(updated: Bookmark, row: Element | null) {
    if (favoritesOnlyRef.current && !updated.favorite) {
      removeStarredRow(updated.id, row);
      return;
    }
    // A null list is still loading (or failed); leave it so the loading text or error stays. A 200 that
    // arrives during a reload is dropped; the reload shows the server's state, and the next click sends
    // the absolute value again (favorites D3).
    setBookmarks((current) => current && current.map((b) => (b.id === updated.id ? updated : b)));
  }

  async function handleFavorite(bookmark: Bookmark, button: HTMLButtonElement) {
    const id = bookmark.id;
    const row = button.closest("li");
    setFavoritingIds((current) => new Set(current).add(id));
    setFavoriteError(null);
    try {
      // Sets the opposite of what is shown; it does not ask the server to toggle (favorites D3).
      const res = await fetch(`/bookmarks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorite: !bookmark.favorite } satisfies BookmarkUpdate),
      });
      if (res.status === 404) {
        // The bookmark is gone (favorites D8): drop it like handleDelete does.
        removeStarredRow(id, row);
        return;
      }
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      // No optimistic update (favorites D7): the star changes only from the server's answer.
      applyFavoriteResult((await res.json()) as Bookmark, row);
    } catch (err) {
      setFavoriteError((err as Error).message);
    } finally {
      setFavoritingIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  }

  // Result status text (AC28, AC31, AC44): only for a loaded search list, never while loading, after an
  // error or with no search. Uses `appliedSearch`, the query of the shown list, not the live input (AC39).
  let searchStatus = "";
  if (appliedSearch !== "" && bookmarks !== null && !loadError) {
    const n = bookmarks.length;
    searchStatus =
      n === 0
        ? `No results for “${appliedSearch}”`
        : `${n} ${n === 1 ? "result" : "results"} for “${appliedSearch}”`;
  }
  // Exactly one empty state at a time; during a search only the search one shows (search D13, AC32, AC33).
  const showEmpty = bookmarks !== null && bookmarks.length === 0;
  const noSearch = appliedSearch === "";

  return (
    <section className="bookmarks">
      <form className="card add-form" onSubmit={handleSubmit} noValidate>
        <h2 className="card-title">Add a bookmark</h2>
        <div className="fields">
          <div className="field">
            <label htmlFor="bookmark-url">URL</label>
            <input
              id="bookmark-url"
              type="url"
              placeholder="https://example.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              aria-invalid={fieldErrors.url ? true : undefined}
              aria-describedby={fieldErrors.url ? "bookmark-url-error" : undefined}
            />
            {fieldErrors.url && (
              <p id="bookmark-url-error" className="field-error">
                {fieldErrors.url}
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="bookmark-title">Title</label>
            <input
              id="bookmark-title"
              placeholder="A name to remember it by"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              aria-invalid={fieldErrors.title ? true : undefined}
              aria-describedby={fieldErrors.title ? "bookmark-title-error" : undefined}
            />
            {fieldErrors.title && (
              <p id="bookmark-title-error" className="field-error">
                {fieldErrors.title}
              </p>
            )}
          </div>
          <div className="field field-wide">
            <label htmlFor="bookmark-tags">Tags</label>
            <input
              id="bookmark-tags"
              placeholder="work, reading"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              aria-invalid={fieldErrors.tags ? true : undefined}
              aria-describedby={fieldErrors.tags ? "bookmark-tags-error bookmark-tags-hint" : "bookmark-tags-hint"}
            />
            <p id="bookmark-tags-hint" className="field-hint">
              Separate tags with commas
            </p>
            {fieldErrors.tags && (
              <p id="bookmark-tags-error" className="field-error">
                {fieldErrors.tags}
              </p>
            )}
          </div>
        </div>
        <div className="form-actions">
          <button className="button-primary" type="submit" disabled={submitting}>
            Add bookmark
          </button>
          {submitError && (
            <p className="banner banner-error" role="alert">
              Error: {submitError}
            </p>
          )}
        </div>
      </form>

      <div className="card list-card">
        <div className="list-header">
          <h2 className="card-title" ref={savedHeadingRef} tabIndex={-1}>
            Saved
          </h2>
          {bookmarks && bookmarks.length > 0 && <span className="count">{bookmarks.length}</span>}
          {/* Always rendered (loading, error, empty) so the view can always be turned off (favorites D13). */}
          <button
            className="button-toggle"
            type="button"
            aria-pressed={favoritesOnly ? "true" : "false"}
            onClick={toggleFavoritesOnly}
          >
            Favorites only
          </button>
        </div>
        {/* Always rendered and enabled (loading, error, empty list) (search D15). A separate form, so Enter here
            never submits "Add a bookmark". */}
        <form className="search" role="search" onSubmit={handleSearchSubmit}>
          <input
            ref={searchInputRef}
            type="search"
            aria-label="Search bookmarks"
            placeholder="Search titles, URLs and tags"
            maxLength={SEARCH_MAX_LENGTH}
            value={searchText}
            onChange={(e) => handleSearchChange(e.target.value)}
            onKeyDown={handleSearchKeyDown}
          />
          {searchText !== "" && (
            <button className="button-link" type="button" onClick={handleClearSearchClick}>
              Clear search
            </button>
          )}
        </form>
        {/* Always mounted (empty when there is nothing to say) so the result text is announced when it
            appears or changes (AC44, search D23). Separate from the "Tag filter" region; "Clear search" stays
            outside it. Loading, results and errors never move focus out of the search input (AC45). */}
        <p className="search-status" role="status" aria-label="Search results">
          {searchStatus}
        </p>
        {/* The status region is always mounted (empty when unfiltered) so screen readers announce the
            "Tag: <tag>" text when it appears or changes; "Clear filter" stays outside it. */}
        <div className={activeTag !== null ? "filter-indicator" : undefined}>
          <span role="status" aria-label="Tag filter">
            {activeTag !== null && (
              <>
                Tag: <strong>{activeTag}</strong>
              </>
            )}
          </span>
          {activeTag !== null && (
            <button className="button-link" type="button" ref={clearFilterRef} onClick={() => filterByAndFocus(null)}>
              Clear filter
            </button>
          )}
        </div>
        {loadError && (
          <p className="banner banner-error" role="alert">
            Could not load bookmarks: {loadError}
          </p>
        )}
        {deleteError && (
          <p className="banner banner-error" role="alert">
            Could not delete bookmark: {deleteError}
          </p>
        )}
        {favoriteError && (
          <p className="banner banner-error" role="alert">
            Could not update favorite: {favoriteError}
          </p>
        )}
        {!loadError && !bookmarks && <p className="muted">Loading bookmarks…</p>}
        {showEmpty && !noSearch && (
          <div className="empty">
            <p>No bookmarks match “{appliedSearch}”.</p>
            <p className="muted">Try a different search, or clear it.</p>
          </div>
        )}
        {showEmpty && noSearch && favoritesOnly && activeTag === null && (
          <div className="empty">
            <p>No favorite bookmarks yet.</p>
            <p className="muted">Star a bookmark to see it here.</p>
          </div>
        )}
        {showEmpty && noSearch && favoritesOnly && activeTag !== null && (
          <div className="empty">
            <p>No favorite bookmarks tagged “{activeTag}”.</p>
          </div>
        )}
        {showEmpty && noSearch && !favoritesOnly && activeTag !== null && (
          <div className="empty">
            <p>No bookmarks tagged “{activeTag}”.</p>
          </div>
        )}
        {showEmpty && noSearch && !favoritesOnly && activeTag === null && (
          <div className="empty">
            <p>No bookmarks yet.</p>
            <p className="muted">Save your first link above.</p>
          </div>
        )}
        {bookmarks && bookmarks.length > 0 && (
          <ul className="bookmark-list" aria-label="Saved bookmarks">
            {bookmarks.map((b) => (
              <li className="bookmark" key={b.id}>
                <span className="avatar" aria-hidden="true">
                  {[...b.title][0]?.toUpperCase()}
                </span>
                <div className="bookmark-text">
                  <a className="bookmark-title" href={b.url} target="_blank" rel="noreferrer">
                    {b.title}
                  </a>
                  <span className="bookmark-host">{hostOf(b.url)}</span>
                  {b.tags.length > 0 && (
                    <ul className="bookmark-tags" aria-label={`Tags for ${b.title}`}>
                      {b.tags.map((tag, i) => (
                        <li key={`${i}-${tag}`}>
                          <button
                            className={activeTag !== null && sameTag(tag, activeTag) ? "tag tag-active" : "tag"}
                            type="button"
                            aria-label={`Filter by tag ${tag}`}
                            aria-current={activeTag !== null && sameTag(tag, activeTag) ? "true" : undefined}
                            title={tag}
                            onClick={() => filterByAndFocus(tag)}
                          >
                            {tag}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <button
                  className={b.favorite ? "button-icon button-star button-star-on" : "button-icon button-star"}
                  type="button"
                  onClick={(e) => handleFavorite(b, e.currentTarget)}
                  disabled={favoritingIds.has(b.id)}
                  aria-label={`Favorite ${b.title}`}
                  aria-pressed={b.favorite ? "true" : "false"}
                  title={b.favorite ? "Remove from favorites" : "Add to favorites"}
                >
                  <StarIcon filled={b.favorite} />
                </button>
                <button
                  className="button-icon"
                  type="button"
                  onClick={() => handleDelete(b)}
                  disabled={deletingId === b.id}
                  aria-label={`Delete ${b.title}`}
                  title="Delete"
                >
                  <TrashIcon />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function TrashIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  );
}

function StarIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
    </svg>
  );
}
