/**
 * Paging for long lists (the console's projects and instance audit chain, the upload's patients):
 * a rows-per-page select and Previous/Next. The chosen size is a convenience of this browser, kept in
 * localStorage by table; without storage the default applies.
 */
import { Button, Select, SelectItem } from "@yggdrasil/ui";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";

/** The sizes the select offers. */
export const PAGE_SIZES = [10, 25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
/** A table's size until this browser chooses another (the projects table's). */
export const DEFAULT_PAGE_SIZE: PageSize = 25;
/** The instance audit chain's default: a short page of the newest events (owner, 5 Nov 2026). */
export const AUDIT_PAGE_SIZE: PageSize = 10;

const messages = defineMessages({
  rowsPerPage: { id: "admin.pager.rowsPerPage", defaultMessage: "Rows per page" },
  previous: { id: "admin.pager.previous", defaultMessage: "Previous" },
  next: { id: "admin.pager.next", defaultMessage: "Next" },
});

const pageOf = defineMessage<{ page: number; pages: number }>({
  id: "admin.pager.pageOf",
  defaultMessage: "Page {page, number} of {pages, number}",
});

const pageOnly = defineMessage<{ page: number }>({
  id: "admin.pager.page",
  defaultMessage: "Page {page, number}",
});

const storageKey = (table: string) => `ygg-console-page-size-${table}`;

/** The stored size of `table`, or `fallback` when there is none (or no storage). */
export function storedPageSize(table: string, fallback: PageSize = DEFAULT_PAGE_SIZE): PageSize {
  try {
    const value = Number(localStorage.getItem(storageKey(table)));
    return PAGE_SIZES.find((size) => size === value) ?? fallback;
  } catch {
    return fallback;
  }
}

/** A table's rows per page, remembered in this browser; `fallback` until one is chosen. */
export function usePageSize(
  table: string,
  fallback: PageSize = DEFAULT_PAGE_SIZE,
): [PageSize, (size: PageSize) => void] {
  const [size, setSize] = useState(() => storedPageSize(table, fallback));
  const choose = (next: PageSize) => {
    setSize(next);
    try {
      localStorage.setItem(storageKey(table), String(next));
    } catch {
      // Storage is a convenience: the size holds for this page view.
    }
  };
  return [size, choose];
}

/**
 * The rows-per-page select and Previous/Next. `pages` is the page count when the table knows its
 * total; without it (a chain read by cursor) the label shows the page number only.
 */
export function Pager({
  label,
  page,
  pages,
  hasNext,
  onPage,
  size,
  onSize,
  guide,
}: {
  label: string;
  page: number;
  pages?: number;
  hasNext: boolean;
  onPage: (page: number) => void;
  size: PageSize;
  onSize: (size: PageSize) => void;
  guide: string;
}) {
  const intl = useIntl();
  return (
    <nav aria-label={label} className="flex flex-wrap items-end gap-3" data-guide={guide}>
      <Select
        label={intl.formatMessage(messages.rowsPerPage)}
        value={size}
        onChange={(key) => {
          const next = PAGE_SIZES.find((value) => value === Number(key));
          if (next) onSize(next);
        }}
        className="w-32"
      >
        {PAGE_SIZES.map((value) => (
          <SelectItem key={value} id={value} textValue={intl.formatNumber(value)}>
            {intl.formatNumber(value)}
          </SelectItem>
        ))}
      </Select>
      <div className="ms-auto flex items-center gap-2">
        <Button onPress={() => onPage(page - 1)} isDisabled={page === 0}>
          <ChevronLeft aria-hidden />
          <FormattedMessage {...messages.previous} />
        </Button>
        <span className="text-xs text-fg-muted">
          {pages === undefined ? (
            <FormattedMessage {...pageOnly} values={{ page: page + 1 }} />
          ) : (
            <FormattedMessage {...pageOf} values={{ page: page + 1, pages }} />
          )}
        </span>
        <Button onPress={() => onPage(page + 1)} isDisabled={!hasNext}>
          <FormattedMessage {...messages.next} />
          <ChevronRight aria-hidden />
        </Button>
      </div>
    </nav>
  );
}

/** What `usePaged` hands the `Pager`, besides its label and guide. */
export interface Paging {
  readonly page: number;
  readonly pages: number;
  readonly hasNext: boolean;
  readonly onPage: (page: number) => void;
  readonly size: PageSize;
  readonly onSize: (size: PageSize) => void;
}

/**
 * `items` a page at a time, for a list held whole in memory: the page's items and, when they
 * fill more than the smallest page, the pager's props. The page stays in range as the list
 * shrinks (a filter, a removal).
 */
export function usePaged<T>(
  items: readonly T[],
  table: string,
): { shown: readonly T[]; paging: Paging | undefined } {
  const [size, setSize] = usePageSize(table);
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(page, pages - 1);
  const shown = items.slice(current * size, (current + 1) * size);
  if (items.length <= PAGE_SIZES[0]) return { shown: items, paging: undefined };
  return {
    shown,
    paging: {
      page: current,
      pages,
      hasNext: current < pages - 1,
      onPage: setPage,
      size,
      onSize: (next) => {
        setSize(next);
        setPage(0);
      },
    },
  };
}
