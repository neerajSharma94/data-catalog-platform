import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Highlight } from "./highlight";

describe("Highlight", () => {
  it("wraps marked fragments in <mark> elements", () => {
    const { container } = render(<Highlight html="fct_<mark>orders</mark>_daily" />);
    const marks = container.querySelectorAll("mark");
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveTextContent("orders");
    expect(container).toHaveTextContent("fct_orders_daily");
  });

  it("never injects HTML from the source text", () => {
    const { container } = render(<Highlight html="&lt;img src=x onerror=alert(1)&gt; <mark>pay</mark>ments" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("<img src=x onerror=alert(1)> payments");
  });
});
