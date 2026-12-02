import { Outlet } from "react-router-dom";

export function SettingsLayout() {
  return (
    <div className="flex h-full w-full flex-col">
      <div className="min-h-0 w-full flex-1">
        <Outlet />
      </div>
    </div>
  );
}
