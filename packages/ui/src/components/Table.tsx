import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import {
  Cell as RACCell,
  type CellProps as RACCellProps,
  Column as RACColumn,
  type ColumnProps as RACColumnProps,
  Row as RACRow,
  type RowProps as RACRowProps,
  Table as RACTable,
  TableBody as RACTableBody,
  type TableBodyProps as RACTableBodyProps,
  TableHeader as RACTableHeader,
  type TableHeaderProps as RACTableHeaderProps,
  type TableProps as RACTableProps,
} from "react-aria-components";
import { type GuideProps, withClassName } from "../cn.ts";
import { EmptyState } from "./EmptyState.tsx";

export interface TableProps extends RACTableProps, GuideProps {}

/**
 * A data table: React Aria's grid, with keyboard navigation between cells. One density everywhere
 * (cells `px-3 py-2`, middle-aligned, as the plain tables): pages do not pad cells themselves. For sorting, pass
 * `sortDescriptor` and `onSortChange` and mark columns `allowsSorting`; the caller sorts the rows.
 */
export function Table({ className, ...props }: TableProps) {
  return <RACTable {...props} className={withClassName(className, "w-full text-sm")} />;
}

export interface TableHeaderProps<T> extends RACTableHeaderProps<T>, GuideProps {}

export function TableHeader<T extends object>({ className, ...props }: TableHeaderProps<T>) {
  return (
    <RACTableHeader
      {...props}
      className={withClassName(className, "border-b border-line-strong text-xs text-fg-muted")}
    />
  );
}

export interface ColumnProps extends RACColumnProps, GuideProps {}

/** A column header. Sortable columns show the current direction, or a neutral arrow. */
export function Column({ className, children, ...props }: ColumnProps) {
  return (
    <RACColumn
      {...props}
      className={withClassName(
        className,
        "px-3 py-2 text-start font-medium outline-none data-allows-sorting:cursor-pointer data-focus-visible:focus-ring",
      )}
    >
      {(renderProps) => {
        const content = typeof children === "function" ? children(renderProps) : children;
        if (!renderProps.allowsSorting) return content;
        const Icon =
          renderProps.sortDirection === "ascending"
            ? ArrowUp
            : renderProps.sortDirection === "descending"
              ? ArrowDown
              : ArrowUpDown;
        return (
          <span className="inline-flex min-h-6 items-center gap-1">
            {content}
            <Icon
              aria-hidden
              className={`size-3 shrink-0 ${renderProps.sortDirection ? "text-fg" : "text-fg-muted"}`}
            />
          </span>
        );
      }}
    </RACColumn>
  );
}

export interface TableBodyProps<T> extends RACTableBodyProps<T>, GuideProps {}

/**
 * The rows. An empty body shows `renderEmptyState`; text it returns becomes the shared compact
 * {@link EmptyState}, so every table says it is empty the same way (pass an `EmptyState` with a
 * description or an action to name the next step).
 */
export function TableBody<T extends object>({
  className,
  renderEmptyState,
  ...props
}: TableBodyProps<T>) {
  return (
    <RACTableBody
      {...props}
      {...(renderEmptyState && {
        renderEmptyState: (state) => {
          const content = renderEmptyState(state);
          return typeof content === "string" ? (
            <EmptyState size="compact" title={content} className="items-center p-4" />
          ) : (
            content
          );
        },
      })}
      className={withClassName(className, "data-empty:text-center data-empty:text-fg-muted")}
    />
  );
}

export interface RowProps<T> extends RACRowProps<T>, GuideProps {}

export function Row<T extends object>({ className, ...props }: RowProps<T>) {
  return (
    <RACRow
      {...props}
      className={withClassName(
        className,
        "border-b border-line outline-none last:border-0 data-hovered:bg-subtle data-focus-visible:focus-ring",
      )}
    />
  );
}

export interface CellProps extends RACCellProps, GuideProps {}

export function Cell({ className, ...props }: CellProps) {
  return (
    <RACCell
      {...props}
      className={withClassName(
        className,
        "px-3 py-2 align-middle outline-none data-focus-visible:focus-ring",
      )}
    />
  );
}
