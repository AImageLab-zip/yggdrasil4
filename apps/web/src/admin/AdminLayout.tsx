import { Outlet } from "@tanstack/react-router";

/**
 * The superadmin console's frame (spec §13). Its sections are in the navigation rail, under the
 * Console item; each page brings its own title, help line and actions (`ConsolePage`).
 */
export function AdminLayout() {
  return (
    <div className="mx-auto flex w-full frame:h-full max-w-[120rem] flex-col" data-guide="console">
      <Outlet />
    </div>
  );
}
