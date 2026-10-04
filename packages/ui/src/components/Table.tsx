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

export interface TableProps extends RACTableProps, GuideProps {}

/** A data table: React Aria's grid, with keyboard navigation between cells. */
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

export function Column({ className, ...props }: ColumnProps) {
  return (
    <RACColumn
      {...props}
      className={withClassName(
        className,
        "px-2 py-1.5 text-start font-medium outline-none data-focus-visible:focus-ring",
      )}
    />
  );
}

export interface TableBodyProps<T> extends RACTableBodyProps<T>, GuideProps {}

export function TableBody<T extends object>({ className, ...props }: TableBodyProps<T>) {
  return (
    <RACTableBody
      {...props}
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
        "px-2 py-1.5 align-top outline-none data-focus-visible:focus-ring",
      )}
    />
  );
}
