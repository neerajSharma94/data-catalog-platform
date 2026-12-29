import { demoStaticParams } from "@/demo/static-params";

import { DatasetPage } from "./dataset-view";

export const generateStaticParams = demoStaticParams("datasets");

export default function Page() {
  return <DatasetPage />;
}
