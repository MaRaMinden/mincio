import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { displayTitle, type SearchResult, type TitleHit } from "../shared/pages.ts";
import { api } from "./api.ts";

type Hit = TitleHit & { snippet?: string };

/** Lower case without accents, one character per character, so positions in it are positions in the text. */
const fold = (s: string) => Array.from(s, (c) => c.normalize("NFD").replace(/\p{M}/gu, "").slice(0, 1).toLowerCase() || c).join("");

/** The text with the typed words wrapped in <mark>, ignoring case and accents. */
function highlight(text: string, query: string): ReactNode {
  const terms = (query.match(/[\p{L}\p{N}_]+/gu) ?? []).map(fold);
  if (!terms.length) return text;
  const lower = fold(text);
  const marked = new Array<boolean>(text.length).fill(false);
  for (const term of terms) for (let i = lower.indexOf(term); i >= 0; i = lower.indexOf(term, i + 1)) marked.fill(true, i, i + term.length);
  const parts: ReactNode[] = [];
  for (let i = 0; i < text.length; ) {
    let j = i;
    while (j < text.length && marked[j] === marked[i]) j++;
    parts.push(marked[i] ? <mark key={i}>{text.slice(i, j)}</mark> : text.slice(i, j));
    i = j;
  }
  return parts;
}

function where(hit: Hit): string {
  if (hit.kind === "row") return hit.parentTitle !== null ? `row in ${displayTitle(hit.parentTitle)}` : "row";
  if (hit.kind === "database") return "database";
  return hit.parentTitle !== null ? displayTitle(hit.parentTitle) : "";
}

/** SE-1: the Ctrl/Cmd+K box: title hits first, then text hits with a snippet. */
export function Search({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<SearchResult>({ titles: [], text: [] });
  const [done, setDone] = useState(false);
  const [selected, setSelected] = useState(0);
  const selectedRef = useRef<HTMLDivElement | null>(null);
  const hits: Hit[] = [...result.titles, ...result.text];

  // Ask the server after a short pause; an answer to an older query is dropped.
  useEffect(() => {
    if (!query.trim()) {
      setResult({ titles: [], text: [] });
      setDone(false);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      api<SearchResult>(`/api/search?q=${encodeURIComponent(query)}`).then(
        (r) => {
          if (!current) return;
          setResult(r);
          setSelected(0);
          setDone(true);
        },
        () => {},
      );
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    selectedRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected, result]);

  function open(hit: Hit) {
    onClose();
    navigate(`/p/${hit.id}`);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length) setSelected((s) => (s + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = hits[selected];
      if (hit) open(hit);
    }
  }

  function group(title: string, list: Hit[], offset: number) {
    if (!list.length) return null;
    return (
      <div role="group" aria-label={title}>
        <div className="search-group" aria-hidden="true">{title}</div>
        {list.map((hit, i) => {
          const index = offset + i;
          const isSelected = index === selected;
          return (
            <div
              key={hit.id}
              id={`${listId}-${index}`}
              ref={isSelected ? selectedRef : undefined}
              role="option"
              aria-selected={isSelected}
              className={isSelected ? "search-hit selected" : "search-hit"}
              onMouseMove={() => setSelected(index)}
              onClick={() => open(hit)}
            >
              <span className="search-hit-title">{highlight(displayTitle(hit.title), query)}</span>
              <span className="search-hit-where">{where(hit)}</span>
              {hit.snippet ? <span className="search-hit-snippet">{highlight(hit.snippet, query)}</span> : null}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog search" role="dialog" aria-label="Search" onKeyDown={onKeyDown}>
        <div className="search-field">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5 14 14" strokeLinecap="round" />
          </svg>
          <input
            autoFocus
            role="combobox"
            aria-label="Search"
            aria-expanded={hits.length > 0}
            aria-controls={listId}
            aria-activedescendant={hits.length ? `${listId}-${selected}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <kbd>Esc</kbd>
        </div>
        <div id={listId} role="listbox" aria-label="Results" className="search-results">
          {group("Titles", result.titles, 0)}
          {group("In page text", result.text, result.titles.length)}
          {done && !hits.length && <div className="search-empty">No results</div>}
        </div>
        <div className="search-footer">
          <span>↑↓ to move</span>
          <span>Enter to open</span>
        </div>
      </div>
    </div>
  );
}
