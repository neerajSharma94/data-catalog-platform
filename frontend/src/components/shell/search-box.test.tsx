import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { server } from "@/test/server";
import { renderWithClient } from "@/test/utils";

import { SearchBox } from "./search-box";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const suggestion = (id: string, title: string) => ({
  id,
  urn: `warehouse.sales.${id}`,
  name: id,
  title,
  domain: "sales",
  certified: id === "fct_orders",
  owner_team_name: "Commerce Analytics",
  title_highlight: title.replace("Ord", "<mark>Ord</mark>"),
  name_highlight: null,
});

describe("SearchBox", () => {
  beforeEach(() => {
    push.mockReset();
    server.use(
      http.get("*/api/search/suggest", ({ request }) => {
        const q = new URL(request.url).searchParams.get("q");
        return HttpResponse.json(
          q?.startsWith("ord")
            ? [suggestion("fct_orders", "Orders (fact)"), suggestion("stg_orders", "Staging: Orders")]
            : [],
        );
      }),
    );
  });

  it("suggests datasets as you type, with highlighted matches", async () => {
    renderWithClient(<SearchBox />);
    await userEvent.type(screen.getByRole("combobox", { name: "Search datasets" }), "ord");
    const options = await screen.findAllByRole("option");
    expect(options[0]).toHaveTextContent("Orders (fact)");
    expect(options[0].querySelector("mark")).toHaveTextContent("Ord");
    expect(screen.getByLabelText("Certified")).toBeInTheDocument();
  });

  it("navigates to the highlighted suggestion with the keyboard", async () => {
    renderWithClient(<SearchBox />);
    const input = screen.getByRole("combobox", { name: "Search datasets" });
    await userEvent.type(input, "ord");
    await screen.findAllByRole("option");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(push).toHaveBeenCalledWith("/datasets/stg_orders");
  });

  it("runs a full search on Enter when nothing is highlighted", async () => {
    renderWithClient(<SearchBox />);
    await userEvent.type(screen.getByRole("combobox", { name: "Search datasets" }), "customer ltv{Enter}");
    await waitFor(() => expect(push).toHaveBeenCalledWith("/search?q=customer%20ltv"));
  });
});
