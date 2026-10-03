import {
  Tab as RACTab,
  TabList as RACTabList,
  type TabListProps as RACTabListProps,
  TabPanel as RACTabPanel,
  type TabPanelProps as RACTabPanelProps,
  type TabProps as RACTabProps,
  Tabs as RACTabs,
  type TabsProps as RACTabsProps,
} from "react-aria-components";
import { type GuideProps, withClassName } from "../cn.ts";

export interface TabsProps extends RACTabsProps, GuideProps {}

export function Tabs({ className, ...props }: TabsProps) {
  return (
    <RACTabs
      {...props}
      className={withClassName(className, "flex flex-col data-[orientation=vertical]:flex-row")}
    />
  );
}

export interface TabListProps<T> extends RACTabListProps<T>, GuideProps {}

export function TabList<T extends object>({ className, ...props }: TabListProps<T>) {
  return (
    <RACTabList
      {...props}
      className={withClassName(
        className,
        "flex gap-1 border-line data-[orientation=horizontal]:border-b data-[orientation=vertical]:flex-col data-[orientation=vertical]:border-e",
      )}
    />
  );
}

export interface TabProps extends RACTabProps, GuideProps {}

export function Tab({ className, ...props }: TabProps) {
  return (
    <RACTab
      {...props}
      className={withClassName(
        className,
        "-mb-px flex h-control items-center gap-1.5 border-b-2 border-transparent px-control-x text-sm font-medium text-fg-muted outline-none cursor-default data-hovered:text-fg data-selected:border-ash-600 data-selected:text-fg data-focus-visible:focus-ring data-disabled:opacity-50 [&_svg]:size-4",
      )}
    />
  );
}

export interface TabPanelProps extends RACTabPanelProps, GuideProps {}

export function TabPanel({ className, ...props }: TabPanelProps) {
  return (
    <RACTabPanel
      {...props}
      className={withClassName(className, "py-3 outline-none data-focus-visible:focus-ring")}
    />
  );
}
