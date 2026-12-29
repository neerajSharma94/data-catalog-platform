import { demoStaticParams } from "@/demo/static-params";

import { DashboardPage } from "./dashboard-view";

export const generateStaticParams = demoStaticParams("dashboards");

export default function Page() {
  return <DashboardPage />;
}
