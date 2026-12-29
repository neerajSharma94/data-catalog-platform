import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { MetricChart, type Series } from "./metric-chart";

const orders: Series = {
  id: "a",
  label: "Orders",
  points: [
    { date: "2026-12-01", value: 100 },
    { date: "2026-12-02", value: 120 },
  ],
};
const refunds: Series = { id: "b", label: "Refunds", points: [{ date: "2026-12-01", value: 7 }] };

describe("MetricChart", () => {
  it("omits the legend for a single series", () => {
    render(<MetricChart series={[orders]} />);
    expect(screen.queryByRole("list", { name: "Legend" })).not.toBeInTheDocument();
  });

  it("shows a legend naming every series when there are several", () => {
    render(<MetricChart series={[orders, refunds]} />);
    const legend = screen.getByRole("list", { name: "Legend" });
    expect(legend).toHaveTextContent("Orders");
    expect(legend).toHaveTextContent("Refunds");
  });

  it("switches to an accessible table view with every observation", async () => {
    render(<MetricChart series={[orders, refunds]} unit="rows" />);
    await userEvent.click(screen.getByRole("button", { name: "Show data as table" }));
    const table = screen.getByRole("table");
    expect(table).toHaveTextContent("Orders (rows)");
    // Newest first; missing values render as a dash rather than zero.
    const rows = screen.getAllByRole("row");
    expect(rows[1]).toHaveTextContent("2026-12-02");
    expect(rows[1]).toHaveTextContent("—");
  });

  it("says so when there is nothing to plot", () => {
    render(<MetricChart series={[{ id: "x", label: "Empty", points: [] }]} />);
    expect(screen.getByText("No observations yet")).toBeInTheDocument();
  });
});
