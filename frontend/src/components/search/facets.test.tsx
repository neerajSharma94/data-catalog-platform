import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { FacetGroup, facetValueLabel } from "./facets";

const values = Array.from({ length: 8 }, (_, i) => ({ value: `tag-${i}`, count: 10 - i }));

describe("FacetGroup", () => {
  it("lists values with counts and toggles on click", async () => {
    const onToggle = vi.fn();
    render(<FacetGroup facet="tags" values={values} selected={[]} onToggle={onToggle} teamNames={{}} />);
    expect(screen.getByLabelText(/tag-0/)).not.toBeChecked();
    await userEvent.click(screen.getByLabelText(/tag-1/));
    expect(onToggle).toHaveBeenCalledWith("tag-1");
  });

  it("collapses long lists behind a 'show all' control", async () => {
    render(<FacetGroup facet="tags" values={values} selected={[]} onToggle={() => {}} teamNames={{}} />);
    expect(screen.queryByLabelText(/tag-7/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all 8" }));
    expect(screen.getByLabelText(/tag-7/)).toBeInTheDocument();
  });

  it("keeps a selected value visible even when it has no hits", () => {
    render(
      <FacetGroup
        facet="domain"
        values={[{ value: "sales", count: 3 }]}
        selected={["risk"]}
        onToggle={() => {}}
        teamNames={{}}
      />,
    );
    expect(screen.getByLabelText(/Risk/)).toBeChecked();
  });
});

describe("facetValueLabel", () => {
  it("renders boolean facets and team slugs readably", () => {
    expect(facetValueLabel("certified", "true", {})).toBe("Certified");
    expect(facetValueLabel("pii", "false", {})).toBe("No PII");
    expect(facetValueLabel("owner", "finance-data", { "finance-data": "Finance Data" })).toBe("Finance Data");
    expect(facetValueLabel("domain", "supply_chain", {})).toBe("Supply chain");
  });
});
