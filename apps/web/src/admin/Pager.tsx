/**
 * Paging for the console's long tables (projects, the instance audit chain): a rows-per-page
 * select and Previous/Next. The chosen size is a convenience of this browser, kept in
 * localStorage by table; without storage the default applies.
 */
import { Button, Select, SelectItem } from "@yggdrasil/ui";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";

/** The sizes the select offers; the first is the default. */
export const PAGE_SIZES = [25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: PageSize = PAGE_SIZES[0];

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

/** The stored size of `table`, or the default when there is none (or no storage). */
export function storedPageSize(table: string): PageSize {
  try {
    const value = Number(localStorage.getItem(storageKey(table)));
    return PAGE_SIZES.find((size) => size === value) ?? DEFAULT_PAGE_SIZE;
  } catch {
    return DEFAULT_PAGE_SIZE;
  }
}

/** A table's rows per page, remembered in this browser. */
export function usePageSize(table: string): [PageSize, (size: PageSize) => void] {
  const [size, setSize] = useState(() => storedPageSize(table));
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
