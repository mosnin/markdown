import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import EvaluationError from "@/app/app/evals/error";

it("holds the action and offers a read retry without automatically rerunning", () => {
  const retry = vi.fn();
  const html = renderToStaticMarkup(<EvaluationError retry={retry} />);
  expect(html).toContain('role="alert"');
  expect(html).toContain("Keep the action on hold");
  expect(html).toContain("Retry view");
  expect(html).not.toContain("<form");
  expect(retry).not.toHaveBeenCalled();
});
