import { demoStaticParams } from "@/demo/static-params";

import { LineageFullscreenPage } from "./lineage-view";

export const generateStaticParams = demoStaticParams("datasets");

export default function Page() {
  return <LineageFullscreenPage />;
}
